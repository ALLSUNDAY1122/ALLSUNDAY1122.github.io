#!/usr/bin/env python3
"""逐語バンク正本 (ap-bank/bank.json) -> FE型アプリ生成バンドル変換。

生成物 (ap-app/data/):
  questions.generated.json  シリーズ共通バンドル形式 (Models.swift NativeContentBundle)
  figures-1..4.json         図版PNG Base64 (キー=アセットファイル名から拡張子を除いたもの)

解説の差し込み: --explanations explanations.json
  形式 {"<questionId>": {"point": "...", "detail": "..."}, ...}
  未指定・欠落分は point/detail とも空文字 (FE版 detail 空と同型)。
手編集禁止: 生成物はこのスクリプトの再実行でのみ更新する。
"""
import argparse
import base64
import json
import pathlib
import sys
from collections import Counter

HERE = pathlib.Path(__file__).resolve().parent
BANK = HERE.parent / "ap-bank" / "bank.json"
ASSETS = HERE.parent / "ap-bank" / "assets"
OUT = HERE / "data"

SESSION_LABEL = {
    "2023h": "令和5年度春期", "2023a": "令和5年度秋期",
    "2024h": "令和6年度春期", "2024a": "令和6年度秋期",
    "2025h": "令和7年度春期", "2025a": "令和7年度秋期",
}
# 無料サンプル: 最新回 (令和7年度秋期=2025a) から分野比例40問、等間隔抽出
# テクノロジ25 (問1,3,...,49) / マネジメント5 (問51,53,55,57,59) / ストラテジ10 (問61,63,...,79)
FREE_SESSION = "2025a"
FREE_QUESTION_NOS = list(range(1, 50, 2)) + list(range(51, 60, 2)) + list(range(61, 80, 2))
FIGURE_FILES = 4  # FE版 project.yml / MediaStore.swift が figures-1..4 を固定参照


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--explanations", type=pathlib.Path, default=None)
    ap.add_argument("--content-version", default="2026-12-07")
    args = ap.parse_args()

    bank = json.loads(BANK.read_text(encoding="utf-8"))
    questions = bank["questions"]
    explanations = {}
    if args.explanations:
        explanations = json.loads(args.explanations.read_text(encoding="utf-8"))

    out_questions = []
    figure_b64: dict[str, str] = {}
    for q in questions:
        media = []
        for asset in q["mediaAssets"]:
            name = pathlib.Path(asset["file"]).name  # ap-2023a-q004-fig1.png
            path = ASSETS / name
            if not path.exists():
                print(f"FAIL: missing asset {path}", file=sys.stderr)
                return 1
            key = name.removesuffix(".png")
            figure_b64[key] = base64.b64encode(path.read_bytes()).decode("ascii")
            media.append(name)
        exp = explanations.get(q["id"], {})
        attribution = q["citation"]
        if q["modified"] and q["modificationNote"]:
            attribution += f"（改変：{q['modificationNote']}）"
        out_questions.append({
            "id": q["id"],
            "sourceExam": int(q["sourceExam"]),
            "session": SESSION_LABEL[q["session"]],
            "questionNo": q["questionNo"],
            # FE型では category=模試区分 (午前/科目A/科目B)。分野は majorSubject 側に置く
            "category": "午前",
            # 解答例PDFの分野表示 (T/M/S) 由来。細分大分類は問番号範囲で機械確定できないため付けない
            "majorSubject": q["category"],
            "subject": q["category"],
            "answerType": "singleChoice",
            "selectCount": None,
            "question": q["question"],
            "choices": q["choices"],
            "acceptedChoiceSets": q["acceptedChoiceSets"],
            "numericAnswer": None,
            "tolerance": 0.0,
            "unit": "",
            "point": exp.get("point") or q["point"] or "",
            "detail": exp.get("detail") or q["detail"] or "",
            "scenario": "",
            "scenarioId": "",
            "scenarioIndex": 0,
            "scenarioTotal": 0,
            "scoringMode": "standard",
            "mediaAssets": media,
            "mediaAttribution": attribution,
            # 以下はFE型スキーマ外の追加保持 (Swift Decodable は未知キーを無視する)
            "citation": q["citation"],
            "modified": q["modified"],
            "modificationNote": q["modificationNote"],
        })

    # 最新回を先頭に、回内は問番号順 (FE版 exams 降順と同型)
    out_questions.sort(key=lambda x: (-x["sourceExam"], x["questionNo"]))
    exams = sorted({q["sourceExam"] for q in out_questions}, reverse=True)
    free_ids = [f"ap-{FREE_SESSION}-q{n:03d}" for n in FREE_QUESTION_NOS]

    bundle = {
        "schemaVersion": 1,
        "qualification": "応用情報技術者試験",
        "contentVersion": args.content_version,
        "totalQuestions": len(out_questions),
        "exams": exams,
        "freeSampleQuestionIds": free_ids,
        "questions": out_questions,
    }

    # ---- 検証ゲート ----
    ids = [q["id"] for q in out_questions]
    assert len(ids) == 480 and len(set(ids)) == 480, (len(ids), len(set(ids)))
    assert Counter(q["sourceExam"] for q in out_questions) == {e: 80 for e in exams} and len(exams) == 6
    assert len(free_ids) == 40 and set(free_ids) <= set(ids)
    by_id = {q["id"]: q for q in out_questions}
    free_fields = Counter(by_id[i]["majorSubject"] for i in free_ids)
    assert free_fields == {"テクノロジ系": 25, "マネジメント系": 5, "ストラテジ系": 10}, free_fields
    refs = [m for q in out_questions for m in q["mediaAssets"]]
    assert len(refs) == 88 and len(set(refs)) == 88
    assert {r.removesuffix(".png") for r in refs} == set(figure_b64)
    assert all(len(q["choices"]) == 4 for q in out_questions)
    assert all(q["acceptedChoiceSets"] and len(q["acceptedChoiceSets"][0]) == 1 for q in out_questions)

    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "questions.generated.json").write_text(
        json.dumps(bundle, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    # 図版をサイズ均等に4分割 (キー順固定で再現可能に)
    keys = sorted(figure_b64)
    chunks: list[dict[str, str]] = [dict() for _ in range(FIGURE_FILES)]
    sizes = [0] * FIGURE_FILES
    for key in keys:
        i = sizes.index(min(sizes))
        chunks[i][key] = figure_b64[key]
        sizes[i] += len(figure_b64[key])
    for i, chunk in enumerate(chunks, 1):
        (OUT / f"figures-{i}.json").write_text(
            json.dumps(chunk, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    explained = sum(1 for q in out_questions if q["detail"])
    print(f"OK: 480 questions, exams={exams}, free=40 {dict(free_fields)}, "
          f"figures=88 in {FIGURE_FILES} files, detail filled={explained}")
    for name in ["questions.generated.json"] + [f"figures-{i}.json" for i in range(1, 5)]:
        print(f"  data/{name}: {(OUT / name).stat().st_size:,} bytes")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
