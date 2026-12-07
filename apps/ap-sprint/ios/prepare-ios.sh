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
assert bundle["totalQuestions"] == 480, bundle["totalQuestions"]
assert len(bundle["questions"]) == 480
assert len(bundle["freeSampleQuestionIds"]) == 40
sessions = {}
for q in bundle["questions"]:
    sessions[q["sourceExam"]] = sessions.get(q["sourceExam"], 0) + 1
assert sessions == {202510: 80, 202504: 80, 202410: 80, 202404: 80, 202310: 80, 202304: 80}, sessions
figs = {}
for name in ("figures-1.json", "figures-2.json", "figures-3.json", "figures-4.json"):
    figs.update(json.load(open(f"GeneratedResources/{name}")))
assert len(figs) == 88, len(figs)
print("prepare-ios: OK (480 questions, 40 free, 88 figures)")
PYEOF
