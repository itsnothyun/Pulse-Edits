# Soundtrack from a link

Create → Clips → Highlight intelligence → **Paste link** turns a public TikTok or
YouTube video into the clip's soundtrack. A link pasted anywhere on the Create
page (outside a text field) opens the same dialog.

**Use audio you have the rights to.** Pulse Edit never posts a sound or a clip
anywhere on its own.

## Links

- YouTube: `youtube.com/watch?v=…`, `youtu.be/…`, `youtube.com/shorts/…`,
  `music.youtube.com/watch?v=…` (`m.` and `embed/` too).
- TikTok: `tiktok.com/@user/video/…`, `vm.tiktok.com/…`, `vt.tiktok.com/…`,
  `tiktok.com/t/…`.

Anything else is rejected before any request is made
(`src/shared/sound-link.ts`, tested in `tests/main/sound-link.test.cjs`).

## How it works

1. **Preview** – main runs yt-dlp with `--skip-download` and shows the title,
   creator, length and thumbnail (thumbnails are fetched by main from the known
   YouTube/TikTok CDNs only and passed as data URLs).
2. **Import** – yt-dlp downloads the best audio-only stream into a private temp
   folder; the bundled FFmpeg converts it to AAC 256 kb/s `.m4a` with the
   title, creator and `Source: <url>` tags. The file lands in
   `<library>/Soundtracks/` with a `<file>.json` sidecar (title, author,
   platform, source URL, duration, thumbnail, BPM). Temp files are always
   removed, including on cancel. Live streams and videos over 20 minutes are
   refused.
3. **Trim** – the engine's beat detector (`beat_detection.track_beats`, the
   same onset envelope and tempo lattice as the clip editor's beat scan) draws
   the waveform and beat grid. The range edges snap to beats (⌥ to move freely).
   A trim is saved as a new file next to the original.
4. **Soundtrack** – the chosen file becomes `musicPath`, exactly like a local
   audio file, and turns on highlight intelligence, the Highlight edit style
   and Cut on the beat (Talking switches to Vlog, since talking content has no
   beat pass). With a soundtrack and Cut on the beat, the engine fits each
   clip's length to the soundtrack's beats (the music bed starts at each clip
   start and loops), instead of snapping to the source video's own beats.

## Errors

Private, region-locked, login/age-restricted, rate-limited (including YouTube's
"confirm you're not a bot"), unavailable, live and too-long videos each get a
plain message. yt-dlp output is never shown raw.

## The downloader

yt-dlp (Unlicense) is **not bundled**. Sites change often and a stale copy
breaks, so on first use Pulse Edit downloads the latest release from
`github.com/yt-dlp/yt-dlp` into `<userData>/tools/` and checks it against the
release's `SHA2-256SUMS` (and GitHub's asset digest) before making it
executable. On macOS it uses the one-folder build (`yt-dlp_macos.zip`,
extracted with `/usr/bin/ditto`): the one-file build unpacks itself on every
run and costs ~15 s per call. The hash of the installed program is recorded and
checked before each use; a changed file is replaced, never run. **Check for
update** in the dialog footer fetches a newer release.

Every yt-dlp call runs from an argument array with `--ignore-config
--no-cookies --no-cache-dir --no-playlist`, a fixed extractor list, and the URL
after `--`. No cookies, browser logins or user config are ever used.
