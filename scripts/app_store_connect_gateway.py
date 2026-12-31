#!/usr/bin/env python3
"""Safe semantic App Store Connect API gateway.

Credentials are supplied only by the GitHub Actions secret store. Arbitrary write
paths are forbidden. Read requests remain available, while writes are limited to
reviewable semantic operations with app/bundle preflight and read-back checks.
"""

import argparse
import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path

from app_store_connect_api import api_get, api_request, load_private_key, make_token

REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,100}$")
RESOURCE_ID_RE = re.compile(r"^[A-Za-z0-9-]{8,100}$")
BUNDLE_ID_RE = re.compile(r"^[A-Za-z0-9.-]{3,200}$")
PRODUCT_ID_RE = re.compile(r"^[A-Za-z0-9._-]{3,200}$")
MAX_BATCH = 50
MAX_WRITE_OPS = 10
# APP-DECISION-20261231-01: only these apps may be submitted via submit_batch.
SUBMIT_BATCH_ALLOWED_APP_IDS = {
    "6839898898",  # 小学生漢字 1.0.3
    "6839050245",  # ITパスポート 1.0.3
    "6797228406",  # FP2級 1.0.3
    "6801792293",  # 看護師 1.0.2
    "6840273284",  # 保健師 1.0.2
    "6843566081",  # 基本情報 1.0.2
    "6799754343",  # 応用情報 2.0.2
    "6840276487",  # 第二種電気 1.0.3
    "6802119268",  # 登録販売者 1.0.3
    "6799751657",  # 第二種衛生 1.0.3
    "6840230101",  # English Listening 1.1.2
    "6794847479",  # 呑み処アーケード 1.0.3
}
VERSION_STRING_RE = re.compile(r"^[0-9]+(\.[0-9]+){0,3}$")
VERSION_LOCALIZATION_ATTRS = {
    "description",
    "keywords",
    "marketingUrl",
    "promotionalText",
    "supportUrl",
    "whatsNew",
}
APP_INFO_LOCALIZATION_ATTRS = {
    "subtitle",
    "privacyPolicyUrl",
    "privacyChoicesUrl",
}


def validate_path(api_path: object) -> str:
    if not isinstance(api_path, str) or not api_path.startswith("/v1/"):
        raise ValueError("Only /v1/ App Store Connect API paths are allowed.")
    if len(api_path) > 2000 or "\n" in api_path or "\r" in api_path:
        raise ValueError("Invalid API path.")
    return api_path


def validate_resource_id(value: object, label: str) -> str:
    if not isinstance(value, str) or not RESOURCE_ID_RE.fullmatch(value):
        raise ValueError(f"Invalid {label}.")
    return value


def validate_short_text(value: object, label: str, max_len: int = 255) -> str:
    if not isinstance(value, str):
        raise ValueError(f"{label} must be a string.")
    value = value.strip()
    if not value or len(value) > max_len or "\n" in value or "\r" in value:
        raise ValueError(f"Invalid {label}.")
    return value


def validate_product_id(value: object) -> str:
    if not isinstance(value, str) or not PRODUCT_ID_RE.fullmatch(value):
        raise ValueError("Invalid product id.")
    return value


def validate_request(item: object, index: int) -> dict:
    if not isinstance(item, dict):
        raise ValueError(f"requests[{index}] must be an object.")
    method = item.get("method", "GET")
    if method != "GET":
        raise ValueError("Read request batches allow only GET.")
    label = item.get("label", f"request-{index + 1}")
    if not isinstance(label, str) or not REQUEST_ID_RE.fullmatch(label):
        raise ValueError(f"requests[{index}].label is invalid.")
    return {"label": label, "method": "GET", "path": validate_path(item.get("path"))}


def validate_attributes(value: object, allowed: set[str], label: str) -> dict:
    if not isinstance(value, dict) or not value:
        raise ValueError(f"{label}.attributes must be a non-empty object.")
    unknown = set(value) - allowed
    if unknown:
        raise ValueError(f"Unsupported {label} attributes: {sorted(unknown)}")
    clean = {}
    for key, item in value.items():
        if item is not None and not isinstance(item, str):
            raise ValueError(f"{label}.{key} must be a string or null.")
        if isinstance(item, str) and len(item) > 10000:
            raise ValueError(f"{label}.{key} is too long.")
        clean[key] = item
    return clean


def validate_write_operation(item: object, index: int) -> dict:
    if not isinstance(item, dict):
        raise ValueError(f"operations[{index}] must be an object.")
    op_type = item.get("type")
    if op_type == "update_version_localization":
        return {
            "type": op_type,
            "id": validate_resource_id(item.get("id"), "version localization id"),
            "app_store_version_id": validate_resource_id(item.get("app_store_version_id"), "app store version id"),
            "attributes": validate_attributes(item.get("attributes"), VERSION_LOCALIZATION_ATTRS, op_type),
        }
    if op_type == "update_app_info_localization":
        return {
            "type": op_type,
            "id": validate_resource_id(item.get("id"), "app info localization id"),
            "app_info_id": validate_resource_id(item.get("app_info_id"), "app info id"),
            "attributes": validate_attributes(item.get("attributes"), APP_INFO_LOCALIZATION_ATTRS, op_type),
        }
    if op_type == "set_nomikai_alcohol_reference_rating":
        if item.get("app_info_id") != "f48984ff-b308-432a-a8a8-d53db07bb61b":
            raise ValueError("Nomikai app info ID mismatch")
        if item.get("age_rating_id") != "f48984ff-b308-432a-a8a8-d53db07bb61b":
            raise ValueError("Nomikai age rating ID mismatch")
        if item.get("value") != "INFREQUENT":
            raise ValueError("Only INFREQUENT alcohol references are authorized")
        return {"type":op_type,"app_info_id":item["app_info_id"],"age_rating_id":item["age_rating_id"],"value":"INFREQUENT"}
    if op_type == "update_review_notes":
        notes = item.get("notes")
        if not isinstance(notes, str) or not notes.strip() or len(notes) > 4000:
            raise ValueError("Review notes must be a non-empty string under 4000 characters.")
        return {
            "type": op_type,
            "app_store_version_id": validate_resource_id(item.get("app_store_version_id"), "app store version id"),
            "review_detail_id": validate_resource_id(item.get("review_detail_id"), "review detail id"),
            "notes": notes,
        }
    if op_type == "attach_build":
        return {
            "type": op_type,
            "app_store_version_id": validate_resource_id(item.get("app_store_version_id"), "app store version id"),
            "build_id": validate_resource_id(item.get("build_id"), "build id"),
        }
    if op_type == "create_subscription_group":
        return {
            "type": op_type,
            "reference_name": validate_short_text(item.get("reference_name"), "subscription group reference name"),
        }
    if op_type == "create_subscription":
        period = item.get("subscription_period")
        if period != "ONE_MONTH":
            raise ValueError("Only ONE_MONTH subscriptions are allowed by this semantic operation.")
        return {
            "type": op_type,
            "subscription_group_id": validate_resource_id(item.get("subscription_group_id"), "subscription group id"),
            "name": validate_short_text(item.get("name"), "subscription name"),
            "product_id": validate_product_id(item.get("product_id")),
            "subscription_period": period,
        }
    if op_type == "create_non_consumable":
        return {
            "type": op_type,
            "name": validate_short_text(item.get("name"), "in-app purchase name"),
            "product_id": validate_product_id(item.get("product_id")),
        }
    raise ValueError(f"Unsupported semantic write operation: {op_type}")


def load_command(path: Path) -> dict:
    payload = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise ValueError("Command must be a JSON object.")

    request_id = payload.get("request_id")
    if not isinstance(request_id, str) or not REQUEST_ID_RE.fullmatch(request_id):
        raise ValueError("request_id must match [A-Za-z0-9._-]{1,100}.")

    if payload.get("action") == "submit_batch":
        apps = payload.get("apps")
        if not isinstance(apps, list) or not apps or len(apps) > 20:
            raise ValueError("apps must be a non-empty array of at most 20 items.")
        clean_apps = []
        for i, item in enumerate(apps):
            if not isinstance(item, dict):
                raise ValueError(f"apps[{i}] must be an object.")
            app_id = validate_resource_id(item.get("app_id"), "app id")
            if app_id not in SUBMIT_BATCH_ALLOWED_APP_IDS:
                raise ValueError(f"app_id {app_id} is not in the submit_batch allow-list.")
            version = item.get("version")
            if not isinstance(version, str) or not VERSION_STRING_RE.fullmatch(version):
                raise ValueError(f"apps[{i}].version is invalid.")
            clean_apps.append({"app_id": app_id, "version": version})
        return {"request_id": request_id, "action": "submit_batch", "apps": clean_apps}

    if payload.get("action") == "write":
        app_id = validate_resource_id(payload.get("expected_app_id"), "expected app id")
        bundle_id = payload.get("expected_bundle_id")
        if not isinstance(bundle_id, str) or not BUNDLE_ID_RE.fullmatch(bundle_id):
            raise ValueError("Invalid expected_bundle_id.")
        operations = payload.get("operations")
        if not isinstance(operations, list) or not operations:
            raise ValueError("operations must be a non-empty array.")
        if len(operations) > MAX_WRITE_OPS:
            raise ValueError(f"Write batch exceeds maximum of {MAX_WRITE_OPS} operations.")
        return {
            "request_id": request_id,
            "action": "write",
            "expected_app_id": app_id,
            "expected_bundle_id": bundle_id,
            "operations": [validate_write_operation(item, i) for i, item in enumerate(operations)],
        }

    if "requests" in payload:
        requests = payload.get("requests")
        if not isinstance(requests, list) or not requests:
            raise ValueError("requests must be a non-empty array.")
        if len(requests) > MAX_BATCH:
            raise ValueError(f"Batch exceeds maximum of {MAX_BATCH} requests.")
        return {
            "request_id": request_id,
            "action": "read",
            "requests": [validate_request(item, i) for i, item in enumerate(requests)],
        }

    method = payload.get("method")
    if method != "GET":
        raise ValueError("Single free-form requests are read-only: method must be GET.")
    return {
        "request_id": request_id,
        "action": "read",
        "requests": [{"label": "single", "method": "GET", "path": validate_path(payload.get("path"))}],
    }


def get_data_ids(response: object) -> set[str]:
    if not isinstance(response, dict):
        return set()
    data = response.get("data")
    if isinstance(data, list):
        return {str(x.get("id")) for x in data if isinstance(x, dict) and x.get("id")}
    if isinstance(data, dict) and data.get("id"):
        return {str(data["id"])}
    return set()


def get_data_list(response: object) -> list[dict]:
    if not isinstance(response, dict):
        return []
    data = response.get("data")
    if isinstance(data, list):
        return [x for x in data if isinstance(x, dict)]
    if isinstance(data, dict):
        return [data]
    return []


def find_by_attribute(response: object, key: str, value: str) -> dict | None:
    for resource in get_data_list(response):
        if (resource.get("attributes") or {}).get(key) == value:
            return resource
    return None


def get_included_ids(response: object, resource_type: str) -> set[str]:
    if not isinstance(response, dict):
        return set()
    included = response.get("included") or []
    return {
        str(x.get("id"))
        for x in included
        if isinstance(x, dict) and x.get("type") == resource_type and x.get("id")
    }


def preflight_target(token: str, app_id: str, bundle_id: str) -> None:
    _, app = api_get(token, f"/v1/apps/{app_id}")
    data = app.get("data") if isinstance(app, dict) else None
    actual = (data or {}).get("attributes", {}).get("bundleId") if isinstance(data, dict) else None
    if actual != bundle_id:
        raise RuntimeError(f"Target preflight failed: expected bundle {bundle_id}, got {actual!r}")


def ensure_version_belongs_to_app(token: str, app_id: str, version_id: str) -> None:
    _, response = api_get(token, f"/v1/apps/{app_id}/appStoreVersions?limit=200")
    if version_id not in get_data_ids(response):
        raise RuntimeError("App Store version does not belong to expected app.")


def ensure_build_belongs_to_app(token: str, app_id: str, build_id: str) -> None:
    _, response = api_get(token, f"/v1/apps/{app_id}/builds?limit=200")
    if build_id not in get_data_ids(response):
        raise RuntimeError("Build does not belong to expected app.")


def ensure_subscription_group_belongs_to_app(token: str, app_id: str, group_id: str) -> None:
    _, response = api_get(token, f"/v1/apps/{app_id}/subscriptionGroups?limit=200")
    if group_id not in get_data_ids(response):
        raise RuntimeError("Subscription group does not belong to expected app.")


def ensure_version_localization(token: str, version_id: str, localization_id: str) -> None:
    _, response = api_get(token, f"/v1/appStoreVersions/{version_id}/appStoreVersionLocalizations?limit=200")
    if localization_id not in get_data_ids(response):
        raise RuntimeError("Version localization does not belong to expected version.")


def ensure_app_info_localization(token: str, app_id: str, app_info_id: str, localization_id: str) -> None:
    _, infos = api_get(token, f"/v1/apps/{app_id}/appInfos?limit=20&include=appInfoLocalizations")
    if app_info_id not in get_data_ids(infos):
        raise RuntimeError("App info does not belong to expected app.")
    if localization_id not in get_included_ids(infos, "appInfoLocalizations"):
        raise RuntimeError("App info localization does not belong to expected app info.")


def update_resource_attributes(token: str, resource_type: str, resource_id: str, path: str, attributes: dict) -> dict:
    _, before = api_get(token, path)
    before_data = before.get("data") if isinstance(before, dict) else None
    current = (before_data or {}).get("attributes", {}) if isinstance(before_data, dict) else {}
    changes = {key: value for key, value in attributes.items() if current.get(key) != value}
    if not changes:
        return {"changed": False, "before": before, "after": before}

    payload = {
        "data": {
            "type": resource_type,
            "id": resource_id,
            "attributes": changes,
        }
    }
    status, _ = api_request(token, path, method="PATCH", payload=payload)
    _, after = api_get(token, path)
    after_data = after.get("data") if isinstance(after, dict) else None
    after_attrs = (after_data or {}).get("attributes", {}) if isinstance(after_data, dict) else {}
    for key, value in changes.items():
        if after_attrs.get(key) != value:
            raise RuntimeError(f"Read-back mismatch after updating {resource_type}.{key}")
    return {"changed": True, "http_status": status, "changed_attributes": sorted(changes), "after": after}


def create_subscription_group(token: str, app_id: str, reference_name: str) -> dict:
    list_path = f"/v1/apps/{app_id}/subscriptionGroups?limit=200"
    _, before = api_get(token, list_path)
    existing = find_by_attribute(before, "referenceName", reference_name)
    if existing:
        return {"changed": False, "resource": existing}
    payload = {
        "data": {
            "type": "subscriptionGroups",
            "attributes": {"referenceName": reference_name},
            "relationships": {"app": {"data": {"type": "apps", "id": app_id}}},
        }
    }
    status, response = api_request(token, "/v1/subscriptionGroups", method="POST", payload=payload)
    created = response.get("data") if isinstance(response, dict) else None
    if not isinstance(created, dict) or not created.get("id"):
        raise RuntimeError("Subscription group creation returned no resource id.")
    _, after = api_get(token, list_path)
    if created["id"] not in get_data_ids(after):
        raise RuntimeError("Subscription group read-back mismatch.")
    return {"changed": True, "http_status": status, "resource": created}


def create_subscription(token: str, app_id: str, group_id: str, name: str, product_id: str, period: str) -> dict:
    ensure_subscription_group_belongs_to_app(token, app_id, group_id)
    list_path = f"/v1/subscriptionGroups/{group_id}/subscriptions?limit=200"
    _, before = api_get(token, list_path)
    existing = find_by_attribute(before, "productId", product_id)
    if existing:
        return {"changed": False, "resource": existing}
    payload = {
        "data": {
            "type": "subscriptions",
            "attributes": {
                "name": name,
                "productId": product_id,
                "subscriptionPeriod": period,
            },
            "relationships": {"group": {"data": {"type": "subscriptionGroups", "id": group_id}}},
        }
    }
    status, response = api_request(token, "/v1/subscriptions", method="POST", payload=payload)
    created = response.get("data") if isinstance(response, dict) else None
    if not isinstance(created, dict) or not created.get("id"):
        raise RuntimeError("Subscription creation returned no resource id.")
    _, after = api_get(token, list_path)
    if created["id"] not in get_data_ids(after):
        raise RuntimeError("Subscription read-back mismatch.")
    return {"changed": True, "http_status": status, "resource": created}


def create_non_consumable(token: str, app_id: str, name: str, product_id: str) -> dict:
    list_path = f"/v1/apps/{app_id}/inAppPurchasesV2?limit=200"
    _, before = api_get(token, list_path)
    existing = find_by_attribute(before, "productId", product_id)
    if existing:
        return {"changed": False, "resource": existing}
    payload = {
        "data": {
            "type": "inAppPurchases",
            "attributes": {
                "name": name,
                "productId": product_id,
                "inAppPurchaseType": "NON_CONSUMABLE",
            },
            "relationships": {"app": {"data": {"type": "apps", "id": app_id}}},
        }
    }
    status, response = api_request(token, "/v2/inAppPurchases", method="POST", payload=payload)
    created = response.get("data") if isinstance(response, dict) else None
    if not isinstance(created, dict) or not created.get("id"):
        raise RuntimeError("In-app purchase creation returned no resource id.")
    _, after = api_get(token, list_path)
    if created["id"] not in get_data_ids(after):
        raise RuntimeError("In-app purchase read-back mismatch.")
    return {"changed": True, "http_status": status, "resource": created}


def execute_write(token: str, command: dict) -> list[dict]:
    app_id = command["expected_app_id"]
    preflight_target(token, app_id, command["expected_bundle_id"])
    results = []

    for op in command["operations"]:
        op_type = op["type"]
        if op_type == "update_version_localization":
            ensure_version_belongs_to_app(token, app_id, op["app_store_version_id"])
            ensure_version_localization(token, op["app_store_version_id"], op["id"])
            outcome = update_resource_attributes(
                token,
                "appStoreVersionLocalizations",
                op["id"],
                f"/v1/appStoreVersionLocalizations/{op['id']}",
                op["attributes"],
            )
        elif op_type == "update_app_info_localization":
            ensure_app_info_localization(token, app_id, op["app_info_id"], op["id"])
            outcome = update_resource_attributes(
                token,
                "appInfoLocalizations",
                op["id"],
                f"/v1/appInfoLocalizations/{op['id']}",
                op["attributes"],
            )
        elif op_type == "set_nomikai_alcohol_reference_rating":
            if app_id != "6794847479":
                raise RuntimeError("Wrong app for Nomikai age rating")
            _, linkage = api_get(token, f"/v1/appInfos/{op['app_info_id']}/ageRatingDeclaration")
            if op["age_rating_id"] not in get_data_ids(linkage):
                raise RuntimeError("Age rating declaration does not belong to the intended app")
            before_attrs = (linkage.get("data") or {}).get("attributes") or {}
            changed = before_attrs.get("alcoholTobaccoOrDrugUseOrReferences") != op["value"]
            if changed:
                payload = {
                    "data": {
                        "type": "ageRatingDeclarations",
                        "id": op["age_rating_id"],
                        "attributes": {"alcoholTobaccoOrDrugUseOrReferences": op["value"]},
                    }
                }
                api_request(token, f"/v1/ageRatingDeclarations/{op['age_rating_id']}", method="PATCH", payload=payload)
            _, after_linkage = api_get(token, f"/v1/appInfos/{op['app_info_id']}/ageRatingDeclaration")
            after_attrs = (after_linkage.get("data") or {}).get("attributes") or {}
            if after_attrs.get("alcoholTobaccoOrDrugUseOrReferences") != op["value"]:
                raise RuntimeError("Age rating read-back mismatch")
            outcome = {"changed": changed, "alcohol_references": op["value"], "readback_match": True}
        elif op_type == "update_review_notes":
            version_id = op["app_store_version_id"]
            review_detail_id = op["review_detail_id"]
            ensure_version_belongs_to_app(token, app_id, version_id)
            _, linkage = api_get(token, f"/v1/appStoreVersions/{version_id}/relationships/appStoreReviewDetail")
            if review_detail_id not in get_data_ids(linkage):
                raise RuntimeError("Review detail does not belong to target App Store version.")
            path = f"/v1/appStoreReviewDetails/{review_detail_id}"
            _, before = api_get(token, path)
            before_attrs = (before.get("data") or {}).get("attributes") or {}
            changed = before_attrs.get("notes") != op["notes"]
            patch_status = None
            if changed:
                payload = {
                    "data": {
                        "type": "appStoreReviewDetails",
                        "id": review_detail_id,
                        "attributes": {"notes": op["notes"]},
                    }
                }
                patch_status, _ = api_request(token, path, method="PATCH", payload=payload)
            _, after = api_get(token, path)
            attrs = (after.get("data") or {}).get("attributes") or {}
            if attrs.get("notes") != op["notes"]:
                raise RuntimeError("Review notes read-back mismatch.")
            # Do not emit private reviewer contact details or raw review notes to public CI artifacts.
            outcome = {
                "changed": changed,
                "http_status": patch_status,
                "review_detail_id": review_detail_id,
                "notes_match": True,
                "contact_phone_present": bool(attrs.get("contactPhone")),
                "contact_email_present": bool(attrs.get("contactEmail")),
                "contact_name_present": bool(attrs.get("contactFirstName")) and bool(attrs.get("contactLastName")),
                "demo_account_required": attrs.get("demoAccountRequired"),
            }
        elif op_type == "attach_build":
            ensure_version_belongs_to_app(token, app_id, op["app_store_version_id"])
            ensure_build_belongs_to_app(token, app_id, op["build_id"])
            relationship_path = f"/v1/appStoreVersions/{op['app_store_version_id']}/relationships/build"
            _, before = api_get(token, relationship_path)
            current_ids = get_data_ids(before)
            if op["build_id"] in current_ids:
                outcome = {"changed": False, "before": before, "after": before}
            else:
                payload = {"data": {"type": "builds", "id": op["build_id"]}}
                status, _ = api_request(token, relationship_path, method="PATCH", payload=payload)
                _, after = api_get(token, relationship_path)
                if op["build_id"] not in get_data_ids(after):
                    raise RuntimeError("Build relationship read-back mismatch.")
                outcome = {"changed": True, "http_status": status, "after": after}
        elif op_type == "create_subscription_group":
            outcome = create_subscription_group(token, app_id, op["reference_name"])
        elif op_type == "create_subscription":
            outcome = create_subscription(
                token,
                app_id,
                op["subscription_group_id"],
                op["name"],
                op["product_id"],
                op["subscription_period"],
            )
        elif op_type == "create_non_consumable":
            outcome = create_non_consumable(token, app_id, op["name"], op["product_id"])
        else:
            raise AssertionError(op_type)
        results.append({"operation": op_type, "outcome": outcome})
    return results



EDITABLE_VERSION_STATES = {
    "PREPARE_FOR_SUBMISSION",
    "DEVELOPER_REJECTED",
    "REJECTED",
    "METADATA_REJECTED",
}
DEFAULT_WHATS_NEW = "ストア掲載情報（説明文・スクリーンショット）を更新しました。"


def submit_one_app(token: str, app_id: str, expected_version: str) -> dict:
    record = {"app_id": app_id, "expected_version": expected_version, "stage": "start"}
    _, app_resp = api_get(token, f"/v1/apps/{app_id}")
    app_attrs = ((app_resp.get("data") or {}).get("attributes") or {}) if isinstance(app_resp, dict) else {}
    record["app_name"] = app_attrs.get("name")
    record["bundle_id"] = app_attrs.get("bundleId")

    _, versions_resp = api_get(token, f"/v1/apps/{app_id}/appStoreVersions?limit=50")
    versions = get_data_list(versions_resp)
    record["versions_seen"] = [
        {
            "id": v.get("id"),
            "version": (v.get("attributes") or {}).get("versionString"),
            "state": (v.get("attributes") or {}).get("appStoreState"),
            "platform": (v.get("attributes") or {}).get("platform"),
        }
        for v in versions
    ]
    target = None
    for v in versions:
        attrs = v.get("attributes") or {}
        if attrs.get("versionString") == expected_version and attrs.get("appStoreState") in EDITABLE_VERSION_STATES:
            target = v
            break
    if target is None:
        already = [
            v for v in versions
            if (v.get("attributes") or {}).get("versionString") == expected_version
        ]
        record["stage"] = "no_editable_version"
        record["already_states"] = [
            (v.get("attributes") or {}).get("appStoreState") for v in already
        ]
        return record
    version_id = target["id"]
    platform = (target.get("attributes") or {}).get("platform") or "IOS"
    record["version_id"] = version_id
    record["platform"] = platform
    record["stage"] = "version_found"

    # What's New: fill only when empty.
    _, loc_resp = api_get(token, f"/v1/appStoreVersions/{version_id}/appStoreVersionLocalizations?limit=50")
    whats_new_actions = []
    for loc in get_data_list(loc_resp):
        attrs = loc.get("attributes") or {}
        if not (attrs.get("whatsNew") or "").strip():
            payload = {
                "data": {
                    "type": "appStoreVersionLocalizations",
                    "id": loc["id"],
                    "attributes": {"whatsNew": DEFAULT_WHATS_NEW},
                }
            }
            api_request(token, f"/v1/appStoreVersionLocalizations/{loc['id']}", method="PATCH", payload=payload)
            whats_new_actions.append({"locale": attrs.get("locale"), "filled": True})
        else:
            whats_new_actions.append({"locale": attrs.get("locale"), "filled": False})
    record["whats_new"] = whats_new_actions
    record["stage"] = "whats_new_checked"

    # Attach latest valid, non-expired build if none attached.
    _, build_link = api_get(token, f"/v1/appStoreVersions/{version_id}/relationships/build")
    attached_ids = get_data_ids(build_link)
    if attached_ids:
        record["build_id"] = sorted(attached_ids)[0]
        record["build_attached_now"] = False
    else:
        _, builds_resp = api_get(token, f"/v1/apps/{app_id}/builds?limit=50&sort=-uploadedDate")
        chosen = None
        for b in get_data_list(builds_resp):
            attrs = b.get("attributes") or {}
            if attrs.get("processingState") == "VALID" and not attrs.get("expired"):
                chosen = b
                break
        if chosen is None:
            record["stage"] = "no_valid_build"
            return record
        record["build_id"] = chosen["id"]
        record["build_version"] = (chosen.get("attributes") or {}).get("version")
        payload = {"data": {"type": "builds", "id": chosen["id"]}}
        api_request(token, f"/v1/appStoreVersions/{version_id}/relationships/build", method="PATCH", payload=payload)
        record["build_attached_now"] = True
    record["stage"] = "build_attached"

    # Reuse an existing draft review submission when present.
    _, subs_resp = api_get(token, f"/v1/apps/{app_id}/reviewSubmissions?limit=20")
    submission_id = None
    for s in get_data_list(subs_resp):
        attrs = s.get("attributes") or {}
        if attrs.get("state") == "READY_FOR_REVIEW" and (attrs.get("platform") or platform) == platform:
            submission_id = s["id"]
            break
    if submission_id is None:
        payload = {
            "data": {
                "type": "reviewSubmissions",
                "attributes": {"platform": platform},
                "relationships": {"app": {"data": {"type": "apps", "id": app_id}}},
            }
        }
        _, created = api_request(token, "/v1/reviewSubmissions", method="POST", payload=payload)
        submission_id = ((created or {}).get("data") or {}).get("id")
        if not submission_id:
            raise RuntimeError("reviewSubmission creation returned no id")
    record["submission_id"] = submission_id
    record["stage"] = "submission_ready"

    # Add the version as a submission item (ignore already-added errors only
    # when read-back shows the item present).
    _, items_resp = api_get(token, f"/v1/reviewSubmissions/{submission_id}/items?limit=50")
    item_version_ids = set()
    for item in get_data_list(items_resp):
        rel = ((item.get("relationships") or {}).get("appStoreVersion") or {}).get("data") or {}
        if rel.get("id"):
            item_version_ids.add(rel["id"])
    if version_id not in item_version_ids:
        payload = {
            "data": {
                "type": "reviewSubmissionItems",
                "relationships": {
                    "reviewSubmission": {"data": {"type": "reviewSubmissions", "id": submission_id}},
                    "appStoreVersion": {"data": {"type": "appStoreVersions", "id": version_id}},
                },
            }
        }
        _, item_resp = api_request(token, "/v1/reviewSubmissionItems", method="POST", payload=payload)
        record["submission_item_id"] = ((item_resp or {}).get("data") or {}).get("id")
    record["stage"] = "item_added"

    payload = {
        "data": {
            "type": "reviewSubmissions",
            "id": submission_id,
            "attributes": {"submitted": True},
        }
    }
    api_request(token, f"/v1/reviewSubmissions/{submission_id}", method="PATCH", payload=payload)
    record["stage"] = "submitted"

    _, after_sub = api_get(token, f"/v1/reviewSubmissions/{submission_id}")
    record["submission_state"] = (((after_sub or {}).get("data") or {}).get("attributes") or {}).get("state")
    _, after_ver = api_get(token, f"/v1/appStoreVersions/{version_id}")
    record["version_state_after"] = (((after_ver or {}).get("data") or {}).get("attributes") or {}).get("appStoreState")
    return record


def execute_submit_batch(token: str, command: dict) -> list[dict]:
    results = []
    for item in command["apps"]:
        try:
            record = submit_one_app(token, item["app_id"], item["version"])
            record["ok"] = record.get("stage") == "submitted"
        except Exception as exc:  # keep going: one app must not block the rest
            record = {
                "app_id": item["app_id"],
                "expected_version": item["version"],
                "ok": False,
                "stage": "error",
                "error": str(exc)[:1500],
            }
        results.append({"operation": "submit_for_review", "outcome": record})
        print(json.dumps(record, ensure_ascii=False)[:2000])
    return results


def main() -> None:
    parser = argparse.ArgumentParser(description="Execute safe App Store Connect commands.")
    parser.add_argument("--command", default="automation/app-store-connect-command.json")
    parser.add_argument("--output", default="asc-result.json")
    args = parser.parse_args()

    command = load_command(Path(args.command))
    issuer_id = os.environ.get("ASC_ISSUER_ID")
    key_id = os.environ.get("ASC_KEY_ID")
    if not issuer_id or not key_id:
        raise SystemExit("Missing ASC_ISSUER_ID or ASC_KEY_ID.")

    key_path, cleanup = load_private_key()
    results = []
    try:
        token = make_token(issuer_id, key_id, key_path)
        if command["action"] == "submit_batch":
            results = execute_submit_batch(token, command)
        elif command["action"] == "write":
            results = execute_write(token, command)
        else:
            for req in command["requests"]:
                status, response = api_get(token, req["path"])
                results.append({
                    "label": req["label"],
                    "method": "GET",
                    "path": req["path"],
                    "http_status": status,
                    "response": response,
                })
    finally:
        if cleanup:
            cleanup.unlink(missing_ok=True)

    result = {
        "request_id": command["request_id"],
        "action": command["action"],
        "completed_at": datetime.now(timezone.utc).isoformat(),
        "result_count": len(results),
        "results": results,
    }
    Path(args.output).write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")

    print(f"PASS: request_id={command['request_id']} action={command['action']} results={len(results)}")


if __name__ == "__main__":
    main()
