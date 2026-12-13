#!/usr/bin/env python3
"""Generate missing English Listening Sprint MP3 files with Azure Speech REST API.

Required: AZURE_SPEECH_KEY, AZURE_SPEECH_REGION
Optional: REGION_FILTER, SLOT_FILTER, EXPECTED_AUDIO_COUNT,
          AZURE_SPEECH_CONCURRENCY (default 5), FORCE_REGEN=1
"""
import concurrent.futures
import json
import os
import pathlib
import sys
import time

import requests

ROOT = pathlib.Path(__file__).resolve().parents[1]
ROOT_RESOLVED = ROOT.resolve()
KEY = os.getenv("AZURE_SPEECH_KEY")
REGION = os.getenv("AZURE_SPEECH_REGION")
FORCE = os.getenv("FORCE_REGEN") == "1"
REGION_FILTER = os.getenv("REGION_FILTER")
SLOT_FILTER = os.getenv("SLOT_FILTER")
EXPECTED_AUDIO_COUNT = os.getenv("EXPECTED_AUDIO_COUNT")
MAX_WORKERS = int(os.getenv("AZURE_SPEECH_CONCURRENCY", "5"))
MAX_ATTEMPTS = 5

if not KEY or not REGION:
    sys.exit("AZURE_SPEECH_KEY と AZURE_SPEECH_REGION を設定してください。")
if not 1 <= MAX_WORKERS <= 10:
    sys.exit("AZURE_SPEECH_CONCURRENCY は1〜10にしてください。")

lessons = json.loads((ROOT / "data" / "lessons.json").read_text(encoding="utf-8"))
if REGION_FILTER:
    lessons = [lesson for lesson in lessons if lesson["region"] == REGION_FILTER]
if SLOT_FILTER:
    slots = {item.strip().zfill(2) for item in SLOT_FILTER.split(",") if item.strip()}
    lessons = [lesson for lesson in lessons if lesson["id"][-2:] in slots]

if not lessons:
    sys.exit("音声生成対象のレッスンがありません。")

jobs = []
seen_paths = set()
for lesson in lessons:
    for audio_map in (lesson.get("audio", {}), lesson.get("short", {}).get("audio", {})):
        for voice_id, audio in audio_map.items():
            path = audio.get("path")
            azure_voice = audio.get("azureVoice")
            ssml = audio.get("ssml")
            if not path or not azure_voice or not ssml:
                raise SystemExit(f"{lesson['id']}/{voice_id}: path・azureVoice・SSMLのいずれかが欠落")
            if f'<voice name="{azure_voice}">' not in ssml:
                raise SystemExit(f"{lesson['id']}/{voice_id}: SSMLとazureVoiceが一致しません")
            output = (ROOT / path).resolve()
            try:
                output.relative_to(ROOT_RESOLVED)
            except ValueError:
                raise SystemExit(f"音声パスがプロジェクト外を指しています: {path}")
            if path in seen_paths:
                raise SystemExit(f"音声パスが重複しています: {path}")
            seen_paths.add(path)
            jobs.append((lesson["id"], voice_id, path, azure_voice, ssml, output))

if EXPECTED_AUDIO_COUNT:
    expected = int(EXPECTED_AUDIO_COUNT)
    if len(jobs) != expected:
        raise SystemExit(f"音声参照件数が不一致: expected={expected}, actual={len(jobs)}")

url = f"https://{REGION}.tts.speech.microsoft.com/cognitiveservices/v1"
headers = {
    "Ocp-Apim-Subscription-Key": KEY,
    "Content-Type": "application/ssml+xml",
    "X-Microsoft-OutputFormat": "audio-24khz-96kbitrate-mono-mp3",
    "User-Agent": "manabi-sprint-audio-builder",
}


def generate_one(job):
    lesson_id, voice_id, relative_path, azure_voice, ssml, output = job
    output.parent.mkdir(parents=True, exist_ok=True)

    if not FORCE and output.is_file() and output.stat().st_size > 1000:
        return "skipped", relative_path, None

    temp_output = output.with_name(output.name + ".tmp")
    last_error = None
    for attempt in range(MAX_ATTEMPTS):
        try:
            response = requests.post(
                url, headers=headers, data=ssml.encode("utf-8"), timeout=(15, 90)
            )
            if response.status_code == 200 and len(response.content) > 1000:
                temp_output.write_bytes(response.content)
                if temp_output.stat().st_size <= 1000:
                    raise RuntimeError("生成されたMP3が小さすぎます")
                temp_output.replace(output)
                return "generated", relative_path, None

            if response.status_code == 200:
                last_error = f"HTTP 200 but MP3 payload is too small: {len(response.content)} bytes"
            else:
                message = f"HTTP {response.status_code}: {response.text[:250]}"
                if response.status_code != 429 and not 500 <= response.status_code <= 599:
                    return "failed", relative_path, message
                last_error = message
            retry_after = response.headers.get("Retry-After")
            delay = min(int(retry_after), 30) if retry_after and retry_after.isdigit() else min(2 ** attempt, 20)
        except Exception as error:
            last_error = str(error)
            delay = min(2 ** attempt, 20)

        if attempt < MAX_ATTEMPTS - 1:
            time.sleep(delay)

    try:
        temp_output.unlink(missing_ok=True)
    except Exception:
        pass
    return "failed", relative_path, last_error or "unknown Azure Speech error"


generated = 0
skipped = 0
failures = []
completed = 0
with concurrent.futures.ThreadPoolExecutor(max_workers=MAX_WORKERS) as executor:
    futures = [executor.submit(generate_one, job) for job in jobs]
    for future in concurrent.futures.as_completed(futures):
        completed += 1
        status, path, error = future.result()
        if status == "generated":
            generated += 1
            print(f"[{completed}/{len(jobs)}] GENERATED {path}", flush=True)
        elif status == "skipped":
            skipped += 1
            print(f"[{completed}/{len(jobs)}] SKIPPED   {path}", flush=True)
        else:
            failures.append((path, error))
            print(f"[{completed}/{len(jobs)}] FAILED    {path}: {error}", flush=True)

missing = [
    job[2] for job in jobs
    if not job[5].is_file() or job[5].stat().st_size <= 1000
]
print(
    f"SUMMARY: references={len(jobs)} generated={generated} "
    f"skipped={skipped} failed={len(failures)} missing={len(missing)}",
    flush=True,
)
if failures:
    print("FAILED FILES:", flush=True)
    for path, error in failures:
        print(f"- {path}: {error}", flush=True)
if missing:
    print("MISSING OR INVALID MP3 FILES:", flush=True)
    for path in missing[:30]:
        print(f"- {path}", flush=True)
if failures or missing or generated + skipped != len(jobs):
    sys.exit(1)
print(f"PASS: {len(jobs)}件の音声参照をすべて確認しました。", flush=True)
