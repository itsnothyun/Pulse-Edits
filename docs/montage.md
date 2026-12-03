# Montage: highlights cut on the beat

Create → **Montage** turns one or more videos (and photos) into a short
highlight montage on a chosen sound. Clips mode is unchanged.

Everything runs on this Mac. Moments are ranked from local signals only, with no
OpenRouter or other AI call, so a montage costs no credits and works offline
(except importing a sound from a link).

## Flow

1. **Footage**: Add files… (videos and JPEG/PNG/WebP photos), Recent videos
   (including Library exports) and Photos from Stills (HEIC converted). Up to 24
   inputs; at least one video, or two photos.
2. **Sound**: Trending / Saved / Recent (the Sounds panel), Paste link
   (TikTok/YouTube import, see [soundtrack-links.md](soundtrack-links.md)) or
   Choose file (m4a/mp3/wav).
3. **Format**: 15 / 30 / 60 s or the sound's own (trimmed) length, never longer
   than the sound; aspect 9:16, 4:5, 1:1 or 16:9. Switches: punch-in on strong
   hits (on), speed ramp on drops (off), keep a little original audio (off,
   mixed at −18 dB).
4. **Review**: a timeline with beat ticks (downbeats taller, drops in accent) and
   the chosen shots. Select a shot to Swap (next alternative, or click one of
   the other moments), move it Earlier/Later, Lock it, or Remove it. Regenerate
   makes a new take and keeps locked shots. Preview renders a half-size H.264
   file. Export to Library renders 1080p H.264 or HEVC into a new Library run,
   with Post or schedule right there (and in Library).

Work runs in `bridge/montage_runner.py`, a separate process, with progress and
Cancel; main (`src/main/montage.ts`) runs one step at a time.

## Engine

| Step | Code | Reuses |
| --- | --- | --- |
| Per-input signals | `montage_analysis.analyze_source` | `visual_features.analyse_frame` (scene change, optical-flow motion, sharpness, colourfulness, exposure, aesthetic), YuNet faces from `photo_analysis.detect_faces`, audio RMS |
| Long inputs | `analysis_windows` | over 5 min: 4 s windows every ~15 s (max 150), so a 43-min phone video analyses in ~3 min |
| Music | `montage_analysis.analyze_music` | the Sounds beat detector (`beat_detection` onset envelope + tempo lattice), then `refine_beats` snaps every beat to its own onset and follows tempo drift |
| Structure | `montage_plan.music_structure` | downbeat phase (strongest onsets), drops (bar energy jumps ≥ 1.22× the two bars before), phrases (every 4 bars + drops) |
| Moments | `montage_plan.build_moments` | frame score = percentile-ranked motion, audio, sharpness, aesthetic + faces; black and frozen frames score 0; moments never cross a scene cut |
| Ranking | `montage_plan.rank_moments` | greedy, skips near-duplicates (same source within 2.5 s, or 8×8 luma + colour signature similarity ≥ 0.86), every input gets a shot before any gets a third; seed 0 = best take, other seeds jitter scores |
| Beat cuts | `montage_plan.plan_slots` | every cut on a detected beat, rounded to the nearest frame at 30 fps; opening and phrase starts hold ~2.6 s, high energy and two bars after a drop cut fast (≥ 0.38 s), others ~1.5 s; drops and phrases always open a new shot; ends on a downbeat near the target |
| Assignment | `montage_plan.assign_moments` | strongest moments on drops, the opening, phrases and the last shot; neighbours avoid the same input and look-alikes |
| Reframe | `montage_plan.crop_box` | Stills' smart-crop rule: faces whole, eye line on the upper third; otherwise the centre of edge energy |
| Render | `montage_render.render_montage` | each shot rendered alone with its exact frame count (punch-in: scale pulse 1.14→1.04; ramp: 1× to the hit then 0.5×; photos: slow push), concatenated, encoded once; music faded in 40 ms / out 0.8 s |

Encoders follow the clip renderer: VideoToolbox on macOS (the app's LGPL FFmpeg
has no x264/x265), OpenH264 elsewhere, x264/x265 only in developer builds.

## Fixes found while building it

- `beat_detection.decode_audio` passed `-ss 0`, which makes FFmpeg drop AAC
  encoder priming a second time: every beat was reported 21.3 ms (1024 samples)
  early against what players hear. It now seeks only past 0.
- The tempo lattice alone drifted up to ~2.8 frames from the real beats over a
  24 s track (tempo off by a fraction of a BPM); `refine_beats` fixes that for
  montages. The Clips path still uses the plain lattice.
- `decode_audio`'s input whitelist (mov/matroska/…) cannot read mp3 or wav, so
  the montage worker first copies the chosen sound to AAC in its work folder.
  The Sounds panel's own beat analysis of a chosen mp3 still fails (not changed
  here).

## Tests

- `engine/tests/test_montage.py`: beat-cut planning and highlight ranking on
  fixtures in `engine/tests/fixtures/montage/`, beat refinement, a frame-exact
  render.
- `bridge/test_montage_runner.py`: request validation and fixed error codes.
- `tests/main/montage.test.cjs`: review edits (swap, reorder, lock, remove).
- `tests/main/montage.e2e.cjs`: the whole flow in the built app.
