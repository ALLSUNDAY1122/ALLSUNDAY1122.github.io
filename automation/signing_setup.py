#!/usr/bin/env python3
"""Create iOS Distribution cert + App Store profiles via ASC API.
Env: ASC_KEY_ID, ASC_ISSUER_ID, ASC_PRIVATE_KEY (p8 contents)
Output dir: signing-assets/ with cert.p12 (password: signing), profiles/, mapping.json
"""
import base64, json, os, subprocess, sys, time, urllib.request, urllib.error, pathlib

BUNDLES = {
    "kanji": "jp.allsunday1122.kanjisprint",
    "itpassport": "jp.allsunday1122.itpassportstudy",
    "fp2": "com.allsunday1122.fp2manabisprint",
    "kangoshi": "jp.allsunday1122.kangoshi",
    "hokenshi": "jp.allsunday1122.hokenshisprint",
    "fe": "jp.allsunday1122.fesprint",
    "ap": "jp.allsunday1122.apmanabisprint",
    "electrician2": "jp.allsunday1122.electrician2sprint",
    "touhan": "com.allsunday1122.tourokuhanbaisha",
    "health2": "jp.allsunday1122.healthmanager2",
    "nomidokoro": "jp.allsunday1122.nomikaiarcade",
}
API = "https://api.appstoreconnect.apple.com/v1"
OUT = pathlib.Path("signing-assets")

def b64u(b): return base64.urlsafe_b64encode(b).rstrip(b"=").decode()

def make_jwt(key_path):
    header = {"alg": "ES256", "kid": os.environ["ASC_KEY_ID"], "typ": "JWT"}
    now = int(time.time())
    payload = {"iss": os.environ["ASC_ISSUER_ID"], "iat": now, "exp": now + 1200,
               "aud": "appstoreconnect-v1"}
    signing_input = f"{b64u(json.dumps(header).encode())}.{b64u(json.dumps(payload).encode())}"
    der = subprocess.run(["openssl", "dgst", "-sha256", "-sign", str(key_path)],
                         input=signing_input.encode(), capture_output=True, check=True).stdout
    # DER ECDSA sig -> raw r||s
    assert der[0] == 0x30
    i = 2
    if der[1] & 0x80: i += der[1] & 0x7f
    assert der[i] == 0x02; rlen = der[i+1]; r = der[i+2:i+2+rlen]; i += 2 + rlen
    assert der[i] == 0x02; slen = der[i+1]; s = der[i+2:i+2+slen]
    raw = r.rjust(32, b"\0")[-32:] + s.rjust(32, b"\0")[-32:]
    return f"{signing_input}.{b64u(raw)}"

TOKEN = None
def api(method, path, body=None):
    req = urllib.request.Request(API + path, method=method,
        data=json.dumps(body).encode() if body else None,
        headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req) as resp:
            return json.loads(resp.read() or b"{}")
    except urllib.error.HTTPError as e:
        print(f"API {method} {path} -> {e.code}: {e.read().decode()[:2000]}", file=sys.stderr)
        raise

def main():
    global TOKEN
    OUT.mkdir(exist_ok=True); (OUT / "profiles").mkdir(exist_ok=True)
    key_path = OUT / "AuthKey.p8"
    key_path.write_text(os.environ["ASC_PRIVATE_KEY"])
    TOKEN = make_jwt(key_path)

    # existing distribution certs
    certs = api("GET", "/certificates?filter[certificateType]=IOS_DISTRIBUTION&limit=50")
    rows = certs.get("data", [])
    print("existing IOS_DISTRIBUTION certs:", len(rows))
    for c in rows:
        a = c.get("attributes", {})
        print("cert", c["id"], a.get("name"), a.get("expirationDate"), a.get("serialNumber"))
    if len(rows) >= 2:
        # revoke newest (created by previous run, private key not retained)
        rows_sorted = sorted(rows, key=lambda c: c.get("attributes", {}).get("expirationDate", ""), reverse=True)
        victim = rows_sorted[0]["id"]
        print("revoking newest cert", victim)
        api("DELETE", f"/certificates/{victim}")

    subprocess.run(["openssl", "genrsa", "-out", str(OUT / "dist.key"), "2048"], check=True)
    subprocess.run(["openssl", "req", "-new", "-key", str(OUT / "dist.key"),
                    "-out", str(OUT / "dist.csr"), "-subj", "/CN=APP-BUILD-20270101/O=ALLSUNDAY1122"], check=True)
    csr = (OUT / "dist.csr").read_text()
    created = api("POST", "/certificates", {"data": {"type": "certificates", "attributes": {
        "certificateType": "IOS_DISTRIBUTION", "csrContent": csr}}})
    cert_id = created["data"]["id"]
    cert_der = base64.b64decode(created["data"]["attributes"]["certificateContent"])
    (OUT / "dist.cer").write_bytes(cert_der)
    subprocess.run(["openssl", "x509", "-inform", "DER", "-in", str(OUT / "dist.cer"),
                    "-out", str(OUT / "dist.pem")], check=True)
    subprocess.run(["openssl", "pkcs12", "-export", "-inkey", str(OUT / "dist.key"),
                    "-in", str(OUT / "dist.pem"), "-out", str(OUT / "cert.p12"),
                    "-passout", "pass:signing", "-name", "Apple Distribution",
                    "-certpbe", "PBE-SHA1-3DES", "-keypbe", "PBE-SHA1-3DES", "-macalg", "sha1"], check=True)
    print("cert created:", cert_id)

    mapping = {}
    for app, bundle in BUNDLES.items():
        found = api("GET", f"/bundleIds?filter[identifier]={bundle}&limit=5")
        rows = [d for d in found.get("data", []) if d["attributes"]["identifier"] == bundle]
        if not rows:
            print(f"bundleId not found: {app} {bundle}", file=sys.stderr); continue
        bid = rows[0]["id"]
        name = f"APPBUILD20270101 {app} {int(time.time())}"
        prof = api("POST", "/profiles", {"data": {"type": "profiles", "attributes": {
            "name": name, "profileType": "IOS_APP_STORE"},
            "relationships": {
                "bundleId": {"data": {"type": "bundleIds", "id": bid}},
                "certificates": {"data": [{"type": "certificates", "id": cert_id}]}}}})
        content = base64.b64decode(prof["data"]["attributes"]["profileContent"])
        (OUT / "profiles" / f"{app}.mobileprovision").write_bytes(content)
        mapping[app] = {"bundle": bundle, "profileName": name}
        print("profile created:", app, bundle)
    (OUT / "mapping.json").write_text(json.dumps(mapping, indent=2))
    for f in ["AuthKey.p8", "dist.key", "dist.csr", "dist.cer", "dist.pem"]:
        (OUT / f).unlink(missing_ok=True)
    print("mapping:", json.dumps(mapping))
    if len(mapping) != len(BUNDLES):
        sys.exit(1)

if __name__ == "__main__":
    main()
