#!/bin/bash
# ビルド前準備: シリーズ版アイコンのデコード、問題・図表JSONの配置、データ検証。
set -euo pipefail
cd "$(dirname "$0")"
python3 - << 'PYEOF'
import base64, json, pathlib, shutil

icon_b64 = pathlib.Path("AppIcon1024.png.b64").read_text().strip()
icon_path = pathlib.Path("Assets.xcassets/AppIcon.appiconset/AppIcon1024.png")
icon_path.write_bytes(base64.b64decode(icon_b64))
print("icon decoded:", icon_path.stat().st_size, "bytes")

pathlib.Path("GeneratedResources").mkdir(exist_ok=True)
for name in ("questions.generated.json",) + ("figures-1.json", "figures-2.json", "figures-3.json", "figures-4.json"):
    shutil.copyfile(f"../data/{name}", f"GeneratedResources/{name}")

bundle = json.load(open("GeneratedResources/questions.generated.json"))
assert bundle["totalQuestions"] == 664, bundle["totalQuestions"]
assert len(bundle["questions"]) == 664
assert len(bundle["freeSampleQuestionIds"]) == 26
sessions = {}
for q in bundle["questions"]:
    sessions[q["sourceExam"]] = sessions.get(q["sourceExam"], 0) + 1
assert sessions == {201910: 80, 201904: 80, 201810: 80, 201804: 80, 201710: 80, 201704: 80, 202600: 26, 202500: 26, 202400: 26, 202300: 26, 200000: 80}, sessions
figs = {}
for name in ("figures-1.json", "figures-2.json", "figures-3.json", "figures-4.json"):
    figs.update(json.load(open(f"GeneratedResources/{name}")))
assert len(figs) == 141, len(figs)
print("prepare-ios: OK (664 questions, 26 free, 141 figures)")
PYEOF
