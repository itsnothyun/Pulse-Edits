# Sounds panel: Trending · Saved · Recent

Create → Format → Background music has a **Sounds** panel with three tabs.

- **Trending**: a chart of trending sounds for a country (default Philippines)
  over 7, 30 or 120 days. Each card shows cover, rank, rise/fall with the number
  of places moved (or "New"), title, artist and length. Tap the cover to play a
  short preview (one at a time, a thin ring shows progress). **Use** sends the
  sound's public TikTok video through the existing link import (preview →
  audio-only import → trim on the beat grid), the same flow as Paste link. The
  bookmark adds it to Saved.
- **Saved**: sounds you keep, stored in `userData/trending-sounds/saved.json`.
  Rename (pencil), tags (e.g. "fast cuts", "slow"; filter chips appear once
  there are tags), drag to reorder (or focus the grip and use ↑/↓), remove, Use.
  A saved sound is a snapshot, so it outlives the chart it came from.
- **Recent**: imported and trimmed sounds, as before. After a sound is used it
  opens here with the soundtrack selected.

The panel notes its data source and "Use audio you have the rights to."

## Where the chart comes from

All chart work happens in main, behind one adapter interface
(`src/main/trending/adapter.ts`). The renderer only ever names a sound id;
preview and video URLs stay in main.

| Adapter | File | Status |
|---|---|---|
| TikTok Creative Center (free, no login) | `src/main/trending/creative-center.ts` | **Retired by TikTok** (see below) |
| Keyed source (paid, any provider) | `src/main/trending/keyed-source.ts` | Ready; needs an endpoint + key |

Pick the source in the panel (**Source**, shown with the retired note or in the
footer). The key is encrypted with the OS keychain (`safeStorage`) in
`userData/trending-sounds/source.json` and never sent to the renderer.

### TikTok Creative Center (retired)

The adapter reads the chart the way the Creative Center web page does: a
hidden, sandboxed window in its own throw-away session opens a Creative Center
page (images, media, fonts and styles blocked, no permissions, no popups), the
page signs its own API calls, and those headers (`timestamp`, `user-sign`,
`anonymous-user-id`, `lang`) are reused for one `rank_list` request.

Checked 2026-12-04: the Trending Songs page now redirects to TikTok's new
"Trends" app (Hashtag, Creator "coming soon", Video, and no songs), and a
signed `creative_radar_api/v1/popular_trend/sound/rank_list` request answers
`{"code":0,"data":null,"msg":"deprecated"}`. The adapter maps that to
`retired`; the panel shows "TikTok retired its public trending-songs chart",
the last saved chart (if any) with its time, a quiet Try again, and Source.

The parser stays tested against the last known response shape
(`tests/fixtures/trending/creative-center-rank-list.json`) in case the
endpoint returns. Field mapping: `clip_id` → id, `title`, `author`, `duration`,
`cover`, `rank`, `rank_diff` (places moved, positive = rose),
`rank_diff_type` 4 = new entry, `link` (the `tiktok.com/music/…` page),
`related_items[].item_id` → the video Use imports from, `music_url`/`play_url`
→ preview when present.

### Keyed source contract

`GET <endpoint>?country=PH&period=7&limit=50` with
`Authorization: Bearer <key>`, answering:

```json
{ "sounds": [ {
  "id": "string, [A-Za-z0-9_.:-]{1,80}",
  "title": "string", "artist": "string|null", "durationSeconds": 31,
  "coverUrl": "https://…jpg|png|webp", "rank": 1, "rankDelta": 3, "isNew": false,
  "pageUrl": "https://www.tiktok.com/music/…",
  "useUrl": "https://www.tiktok.com/@user/video/…",
  "previewUrl": "https://…mp3|m4a"
} ] }
```

A provider with a different API gets either a small proxy that maps to this
shape (e.g. a Cloudflare Worker holding the provider key), or its own adapter
file next to these two.

## Validation and limits

- Every field is checked: text is stripped of control and bidi characters and
  capped; numbers are integers in range; URLs must be https with no
  credentials or port, covers/previews from the source's allowed hosts (TikTok
  CDNs for Creative Center; public addresses only for a keyed source);
  `useUrl` must pass the same TikTok/YouTube link parser as Paste link.
  Duplicate and id-less rows are dropped; at most 50 sounds.
- Covers are fetched by main (≤400 KB, jpeg/png/webp) and stored as data URLs
  in the chart cache. Previews (≤4 MB, mp3/m4a/wav) are downloaded on first
  play into `userData/trending-sounds/previews` (60 newest kept) and played via
  `local-file://`.
- **Cache**: one chart per source/country/period in
  `userData/trending-sounds/charts`, read at most once a day.
- **Rate limits**: one read at a time; after a failure, automatic reads wait
  30 minutes; a manual Try again is allowed every 2 minutes (persisted in
  `attempts.json`, so a restart does not hammer the source). No polling.
- **Never empty**: on any failure the last good chart is shown with its fetched
  time; with no chart at all the panel says why and points to Saved, Recent
  and Paste link.

## Tests

- `tests/main/trending-sounds.test.cjs`: fixture parsing and sanitising, the
  deprecated answer, keyed parsing, key storage, cache/fallback/rate limit,
  Saved persistence.
- `tests/main/trending-sounds.e2e.cjs` (`BRIDGECLIP_E2E_TRENDING=1`, uses the
  network): the live Creative Center state for PH/7 days, a fixture chart with
  local previews (`BRIDGECLIP_TRENDING_FIXTURE`, honoured only in unpackaged
  builds), Saved edits, Use → import → trim on beats → Recent, restart, and an
  offline launch showing the cached chart.
