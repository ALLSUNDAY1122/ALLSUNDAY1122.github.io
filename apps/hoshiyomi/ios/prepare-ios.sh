#!/usr/bin/env bash
# 星詠みアプリのビルド前準備:
# app-web/hoshiyomi.html を Resources/ へコピーし、アプリ版の条件を検証する。
set -euo pipefail
cd "$(dirname "$0")"

mkdir -p Resources
cp ../app-web/hoshiyomi.html Resources/hoshiyomi.html
cp ../app-web/hoshiyomi-7-11.js Resources/hoshiyomi-7-11.js
test -s Resources/hoshiyomi.html

python3 - <<'PY'
from pathlib import Path

html = Path("Resources/hoshiyomi.html").read_text(encoding="utf-8")
assert len(html) > 500_000, f"FAIL: html too small ({len(html)})"
assert "星詠み" in html, "FAIL: title missing"
assert "alert(" not in html, "FAIL: alert() must not be used"
assert "messageHandlers.shareCard" in html, "FAIL: native share bridge missing"
assert "messageHandlers.store" in html, "FAIL: store bridge missing"
assert "__hyStoreReceive" in html, "FAIL: store state receiver missing"
for pid in ["jp.allsunday1122.hoshiyomi.premium.monthly",
            "jp.allsunday1122.hoshiyomi.reading.self",
            "jp.allsunday1122.hoshiyomi.reading.pair"]:
    assert pid in html, f"FAIL: product id missing: {pid}"
# Round 2: ステージ1の弱りの日向け受け止め文（無理に前向きに変えなくても大丈夫です）を採用したため2回が正
assert html.count("大丈夫") == 2, "FAIL: 大丈夫 must appear exactly twice"
assert "backdrop-filter" not in html, "FAIL: backdrop-filter must not be used"
if "【要確定" in html:
    print("WARN: 特商法の事業者情報に【要確定】が残っています（本審査提出前に確定が必要）")
print(f"PASS: hoshiyomi.html {len(html)} bytes, premium build, share+store bridges present")
PY
