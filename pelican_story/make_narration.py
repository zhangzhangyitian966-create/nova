#!/usr/bin/env python3
"""Generate, voice-change, and time all story lines."""
import concurrent.futures
import hashlib
import json
import os
import subprocess
import time
import urllib.parse
from pathlib import Path

import requests
import urllib3

urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)

ROOT = Path(__file__).resolve().parent
AUDIO = ROOT / "audio" / "lines_v2"
RAW = ROOT / "audio" / "lines" / "raw"
AUDIO.mkdir(parents=True, exist_ok=True)
RAW.mkdir(parents=True, exist_ok=True)
STORY = json.loads((ROOT / "story_draft.json").read_text(encoding="utf-8"))

PITCH = {
    "narrator": 0.96,
    "adou": 1.06,
    "xiaoman": 1.16,
    "bailu": 0.91,
    "ali": 1.20,
    "tao": 0.82,
}
TEMPO = 1.36


def line_items():
    for chapter in STORY["chapters"]:
        for si, scene in enumerate(chapter["scenes"], 1):
            for li, line in enumerate(scene["lines"], 1):
                lid = f"c{chapter['number']:02d}s{si:02d}l{li:02d}"
                yield chapter, si, scene, li, line, lid


def fetch(line, lid):
    raw = RAW / f"{lid}.mp3"
    out = AUDIO / f"{lid}.wav"
    if out.exists() and out.stat().st_size > 1000:
        return lid
    text = line["text"].strip()
    query = urllib.parse.urlencode({
        "tex": text,
        "cuid": "baike",
        "lan": "ZH",
        "ctp": "1",
        "pdt": "301",
        "vol": "9",
        "rate": "32",
        "per": "0",
    })
    url = "https://tts.baidu.com/text2audio?" + query
    headers = {
        "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131 Safari/537.36",
        "Referer": "https://fanyi.baidu.com/",
    }
    last = None
    for attempt in range(6):
        try:
            resp = requests.get(url, headers=headers, timeout=40, verify=False)
            ctype = resp.headers.get("content-type", "")
            if resp.status_code == 200 and len(resp.content) > 1500 and (
                "audio" in ctype or resp.content[:3] == b"ID3"
            ):
                raw.write_bytes(resp.content)
                break
            last = f"HTTP {resp.status_code} {ctype} {resp.text[:160]}"
        except Exception as exc:
            last = f"{type(exc).__name__}: {exc}"
        time.sleep(1.5 * (attempt + 1))
    else:
        raise RuntimeError(f"{lid}: TTS failed: {last}")

    pitch = PITCH[line["speaker"]]
    # asetrate raises pitch and speed; the second tempo restores/controls pacing.
    af = (
        f"asetrate=16000*{pitch:.4f},aresample=48000,"
        f"atempo={TEMPO / pitch:.5f}, loudnorm=I=-18:TP=-2.5:LRA=7"
    )
    cmd = [
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(raw),
        "-af", af, "-ar", "48000", "-ac", "1", "-c:a", "pcm_s16le", str(out),
    ]
    subprocess.run(cmd, check=True)
    return lid


def duration(path):
    result = subprocess.check_output([
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1", str(path),
    ], text=True)
    return float(result.strip())


def main():
    items = list(line_items())
    print(f"Generating {len(items)} lines", flush=True)
    failed = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        futures = {pool.submit(fetch, line, lid): lid for *_, line, lid in items}
        for n, future in enumerate(concurrent.futures.as_completed(futures), 1):
            lid = futures[future]
            try:
                future.result()
            except Exception as exc:
                failed.append(str(exc))
                print("FAIL", exc, flush=True)
            if n % 20 == 0 or n == len(items):
                print(f"{n}/{len(items)} complete", flush=True)
    if failed:
        raise SystemExit(f"{len(failed)} failed")

    timeline = {"title": STORY["title"], "tempo": TEMPO, "chapters": []}
    cursor = 0.0
    opening = 11.0
    cursor += opening
    total_speech = 0.0
    for chapter in STORY["chapters"]:
        cdata = {
            "number": chapter["number"], "title": chapter["title"],
            "start": cursor, "title_duration": 3.6, "scenes": [],
        }
        cursor += cdata["title_duration"]
        for si, scene in enumerate(chapter["scenes"], 1):
            scene_start = cursor
            cursor += 0.65
            sdata = {
                "index": si, "background": scene["background"], "mood": scene["mood"],
                "start": scene_start, "lines": [],
            }
            for li, line in enumerate(scene["lines"], 1):
                lid = f"c{chapter['number']:02d}s{si:02d}l{li:02d}"
                path = AUDIO / f"{lid}.wav"
                d = duration(path)
                total_speech += d
                gap = 0.24 if line["speaker"] == "narrator" else 0.20
                entry = dict(line)
                entry.update({
                    "id": lid, "audio": str(path.relative_to(ROOT)),
                    "start": cursor, "duration": d, "gap": gap,
                    "end": cursor + d,
                })
                sdata["lines"].append(entry)
                cursor += d + gap
            cursor += 0.85
            sdata["duration"] = cursor - scene_start
            sdata["end"] = cursor
            cdata["scenes"].append(sdata)
        cdata["end"] = cursor
        cdata["duration"] = cursor - cdata["start"]
        timeline["chapters"].append(cdata)
        print(f"Chapter {chapter['number']}: {cdata['duration']:.1f}s, cursor {cursor/60:.2f}min", flush=True)
    ending = 13.0
    timeline["opening_duration"] = opening
    timeline["ending_duration"] = ending
    timeline["duration"] = cursor + ending
    timeline["speech_duration"] = total_speech
    (ROOT / "timeline.json").write_text(
        json.dumps(timeline, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(f"TOTAL {timeline['duration']:.2f}s = {timeline['duration']/60:.2f} min")
    print(f"SPEECH {total_speech:.1f}s = {total_speech/60:.2f} min")


if __name__ == "__main__":
    main()
