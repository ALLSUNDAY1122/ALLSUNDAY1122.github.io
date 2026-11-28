#!/usr/bin/env bash
# 星詠みアプリのビルド前準備:
# app-web/hoshiyomi.html を Resources/ へコピーし、アプリ版の条件を検証する。
set -euo pipefail
cd "$(dirname "$0")"

mkdir -p Resources
cp ../app-web/hoshiyomi.html Resources/hoshiyomi.html
test -s Resources/hoshiyomi.html

python3 - <<'PY'
from pathlib import Path

html = Path("Resources/hoshiyomi.html").read_text(encoding="utf-8")
assert len(html) > 500_000, f"FAIL: html too small ({len(html)})"
assert "星詠み" in html, "FAIL: title missing"
assert "alert(" not in html, "FAIL: alert() must not be used (in-app preview shows nothing)"
assert "messageHandlers.shareCard" in html, "FAIL: native share bridge missing"
assert "鑑定内容を見る" not in html.replace("本人・多層鑑定の内容を見る", "").replace("関係・相性鑑定の内容を見る", ""), "FAIL: priced CTA wording remains"
assert "480円の鑑定" not in html and "980円の鑑定" not in html, "FAIL: price wording remains in app build"
print(f"PASS: hoshiyomi.html {len(html)} bytes, free build, share bridge present, no alert()")
PY
