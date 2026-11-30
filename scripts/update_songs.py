#!/usr/bin/env python3
"""Refresh every god's song lists from YouTube search.

For each god and language in data/gods.json this searches YouTube, keeps only
songs that match the god and the language, drops Shorts / live streams / junk,
checks that the video is allowed to play on other websites, merges the result
with the previous list and writes data/songs/<god>.<lang>.json.

Usage:
  python scripts/update_songs.py                 # all gods
  python scripts/update_songs.py --only shiva,kali
"""
import argparse
import concurrent.futures as cf
import json
import re
import sys
import unicodedata
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from yt_dlp import YoutubeDL

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
SONGS = DATA / "songs"
EMBED_CACHE = DATA / "embed-cache.json"

MAX_SONGS = 150
MIN_SECONDS = 90
MAX_SECONDS = 4 * 60 * 60

TEMPLATES = {
    "ml": ["{0} devotional songs malayalam", "{1} ഭക്തിഗാനങ്ങൾ", "{1} പാട്ടുകൾ"],
    "ta": ["{0} songs tamil devotional", "{1} பக்தி பாடல்கள்"],
    "hi": ["{0} bhajan", "{1} भजन"],
}

SCRIPT_RANGES = {
    "ml": r"ഀ-ൿ",
    "ta": r"஀-௿",
    "hi": r"ऀ-ॿ",
    "te": r"ఀ-౿",
    "kn": r"ಀ-೿",
    "bn": r"ঀ-৿",
    "gu": r"઀-૿",
    "pa": r"਀-੿",
}
# Scripts and words that mean a title belongs to a different language.
FOREIGN = {
    "ml": (["ta", "hi", "te", "kn"], ["tamil", "hindi", "telugu", "kannada", "marathi", "bhojpuri"]),
    "ta": (["ml", "hi", "te", "kn"], ["malayalam", "hindi", "telugu", "kannada", "marathi", "bhojpuri"]),
    "hi": (["ml", "ta", "te", "kn", "bn", "gu", "pa"],
           ["malayalam", "tamil", "telugu", "kannada", "marathi", "gujarati", "bengali", "odia", "bhojpuri", "punjabi"]),
}
JUNK = [
    "#shorts", "shorts", "status", "ringtone", "karaoke", "reaction", "trailer", "teaser", "promo",
    "whatsapp", "dance", "speech", "prabhashanam", "പ്രഭാഷണം", "pravachan", "प्रवचन", "katha", "कथा",
    "कहानी", "story", "news", "vlog", "documentary", "comedy", "interview", "making of",
    "dj ", "remix", "bass", "edm", "tapori", "slowed", "reverb", "lofi", "lo-fi", "8d ",
]

# Malayalam chillu letters can be typed two ways; make them the same before matching.
CHILLU = {"ണ്‍": "ൺ", "ന്‍": "ൻ", "ര്‍": "ർ", "ല്‍": "ൽ", "ള്‍": "ൾ", "ക്‍": "ൿ"}


def norm(text):
    text = unicodedata.normalize("NFC", text or "")
    for old, new in CHILLU.items():
        text = text.replace(old, new)
    return text.replace("‍", "").replace("‌", "").lower()


def queries_for(god, lang):
    if lang in god.get("qx", {}):
        return god["qx"][lang]
    en, native = god["q"][lang]
    return [t.format(en, native) for t in TEMPLATES[lang]]


def languages_of(god):
    return list(dict.fromkeys(list(god.get("q", {})) + list(god.get("qx", {}))))


def search(query, count):
    opts = {"quiet": True, "no_warnings": True, "extract_flat": True, "skip_download": True}
    try:
        with YoutubeDL(opts) as ydl:
            info = ydl.extract_info(f"ytsearch{count}:{query}", download=False)
        return [e for e in (info or {}).get("entries") or [] if e and e.get("id")]
    except Exception as exc:  # network trouble or YouTube blocking: keep the old list
        print(f"  ! search failed for {query!r}: {exc}", file=sys.stderr)
        return None


def keep(entry, god, lang):
    title = norm(entry.get("title"))
    duration = entry.get("duration")
    if not duration or not (MIN_SECONDS <= duration <= MAX_SECONDS):
        return False
    if entry.get("live_status") in ("is_live", "is_upcoming"):
        return False
    if any(word in title for word in JUNK):
        return False
    scripts, words = FOREIGN[lang]
    if any(re.search(f"[{SCRIPT_RANGES[s]}]", title) for s in scripts):
        return False
    if any(re.search(rf"\b{w}\b", title) for w in words):
        return False
    return any(norm(alias) in title for alias in god["match"])


def interleave(lists):
    seen, out = set(), []
    for i in range(max((len(l) for l in lists), default=0)):
        for l in lists:
            if i < len(l) and l[i]["id"] not in seen:
                seen.add(l[i]["id"])
                out.append(l[i])
    return out


def embeddable(video_id):
    url = f"https://www.youtube.com/oembed?format=json&url=https://www.youtube.com/watch?v={video_id}"
    try:
        with urllib.request.urlopen(url, timeout=15) as resp:
            return resp.status == 200
    except urllib.error.HTTPError as err:
        if err.code in (401, 403, 404):
            return False
        return None
    except Exception:
        return None


def load_json(path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", help="comma separated god ids")
    parser.add_argument("--per-query", type=int, default=100)
    parser.add_argument("--workers", type=int, default=6)
    args = parser.parse_args()

    config = load_json(DATA / "gods.json", None)
    gods = config["gods"]
    if args.only:
        wanted = set(args.only.split(","))
        gods = [g for g in gods if g["id"] in wanted]
    SONGS.mkdir(parents=True, exist_ok=True)

    jobs = [(g, lang) for g in gods for lang in languages_of(g)]
    print(f"Searching {len(jobs)} lists…")

    def run(job):
        god, lang = job
        results = [search(q, args.per_query) for q in queries_for(god, lang)]
        if all(r is None for r in results):
            return god, lang, None
        fresh = [e for e in interleave([r or [] for r in results]) if keep(e, god, lang)]
        return god, lang, fresh

    found = {}
    with cf.ThreadPoolExecutor(args.workers) as pool:
        for god, lang, fresh in pool.map(run, jobs):
            found[(god["id"], lang)] = fresh
            print(f"  {god['id']}.{lang}: {'failed' if fresh is None else len(fresh)}")

    cache = load_json(EMBED_CACHE, {})
    to_check = {e["id"] for fresh in found.values() if fresh for e in fresh if e["id"] not in cache}
    print(f"Checking {len(to_check)} new videos can play on other sites…")
    with cf.ThreadPoolExecutor(16) as pool:
        for vid, ok in zip(to_check, pool.map(embeddable, to_check)):
            if ok is not None:
                cache[vid] = 1 if ok else 0
    EMBED_CACHE.write_text(json.dumps(cache, separators=(",", ":"), sort_keys=True), encoding="utf-8")

    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    counts_path = DATA / "counts.json"
    counts = load_json(counts_path, {"counts": {}})["counts"]
    by_id = {g["id"]: g for g in gods}
    for (gid, lang), fresh in found.items():
        path = SONGS / f"{gid}.{lang}.json"
        old = load_json(path, {"songs": []})["songs"]
        if fresh is None:  # search failed, keep what we had
            continue
        songs, seen = [], set()
        for e in fresh:
            if cache.get(e["id"]) == 0 or e["id"] in seen:
                continue
            seen.add(e["id"])
            songs.append({"id": e["id"], "t": e.get("title", "").strip(),
                          "c": (e.get("channel") or e.get("uploader") or "").strip(),
                          "d": int(e["duration"])})
        for s in old:
            still_ok = keep({"title": s["t"], "duration": s["d"]}, by_id[gid], lang)
            if s["id"] not in seen and cache.get(s["id"]) != 0 and still_ok:
                seen.add(s["id"])
                songs.append(s)
        songs = songs[:MAX_SONGS]
        if songs:
            path.write_text(json.dumps({"updated": now, "songs": songs}, ensure_ascii=False, indent=0),
                            encoding="utf-8")
        counts.setdefault(gid, {})[lang] = len(songs)
    # Picture for each god's tile when there is no painting or photo for it:
    # the thumbnail of the top song in its first language.
    covers = {}
    for god in config["gods"]:
        for lang in ("ml", "ta", "hi"):
            top = load_json(SONGS / f"{god['id']}.{lang}.json", {"songs": []})["songs"]
            if top:
                covers[god["id"]] = top[0]["id"]
                break
    counts_path.write_text(json.dumps({"updated": now, "counts": counts, "covers": covers}, indent=1, sort_keys=True),
                           encoding="utf-8")
    print("Done.")


if __name__ == "__main__":
    main()
