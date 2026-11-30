# ഭക്തിഗാനം Bhaktiganam

Devotional songs for every god worshipped in Kerala, in Malayalam, Tamil and Hindi.
Pick a god, pick a language, and the songs play one after another on the page,
for use during pooja.

## How it works

- `data/gods.json` lists every god, the group it belongs to, the temple's own gods
  (shown first), the YouTube searches for each language, and the words a song title
  must contain to count as that god's song.
- `scripts/update_songs.py` searches YouTube for every god and language, drops
  Shorts, live streams, remixes, other-language songs and videos that can't play on
  other websites, and writes `data/songs/<god>.<language>.json`.
- `.github/workflows/update-songs.yml` runs that script every night at 3 AM India
  time and saves any new songs, so the lists stay up to date on their own.
- The site (`index.html`, `styles.css`, `app.js`) plays songs inside the page with
  the YouTube player. Nothing links out to YouTube, so the YouTube app never opens.

## Adding a god

Add an entry to `gods` in `data/gods.json` (copy a similar one), then run the
**Update songs** workflow from the Actions tab, or locally:

```
pip install yt-dlp
python scripts/update_songs.py --only newgodid
```

## Run locally

```
python3 -m http.server 8000
```

Then open http://localhost:8000.
