# Highlight Intelligence: signal-driven, beat-synced editing

[Overview](../README.md) · [Architecture](ARCHITECTURE.md) · [Usage](usage.md) · [Editor](editor.md)

This document specifies the *Highlight Intelligence* layer: a signal-driven
understanding stage and a director stage that let BridgeClip find real visual
highlights (basketball plays, scenic/moving shots in vlogs) and assemble them
the way a human editor would — on the beat, with correct pacing, transitions
and audio.

It is written to be implementable against the current engine. Every new stage
is local-first, MIT/Apache-compatible, and gated behind a feature flag so the
existing transcript-first workflow is unchanged when the layer is off.

---

## 1. Problem

The current pipeline is transcript-first:

```
download → source context → transcribe → LLM plans moments from transcript → render
```

It is excellent for podcasts, interviews and streams, and deliberately
conservative elsewhere:

- Moments come from numbered transcript segments (`intelligence_planner.py`).
- When there is no speech, a visual-only fallback samples **at most 24
  uniformly spaced frames** (≈ one every 15–45 s) and asks a vision model to
  find "a distinct action" (`visual_clip_sampling.py`,
  `intelligence_planner.py::_build_visual_only_system_prompt`).
- There is no motion, object, score, crowd or beat understanding, and the
  renderer has no music bed, beat grid or transitions.

Consequences:

- **Sports:** commentary audio activates the transcript path, so the planner
  clips talking-head/commentary moments, not dunks, blocks or buzzer-beaters.
- **Vlogs / cinematic footage:** the 24-frame sampling cannot see pans, drone
  moves or shot rhythm, and nothing rewards "beautiful, well-composed shot".
- **Pacing:** cut points are arbitrary seconds, not musical beats. Audio is
  never mixed, ducked or accented.

## 2. Goals and non-goals

### Goals

1. Detect **typed, scored events** from video and audio without needing speech:
   basketball plays, celebrations, replays; scenic/moving shots and b-roll.
2. Fuse multiple cheap signals into candidates, then verify only candidates
   with expensive analysis (two-tier detection).
3. Compose clips like an editor: story roles, beat-aligned cuts, continuity
   rules, music with ducking, speed ramps and transitions.
4. Keep everything local and deterministic by default; use OpenRouter only for
   optional editorial ranking/titles.
5. Degrade gracefully: no models, no GPU, no music, no scoreboard → still
   produce a sensible edit.

### Non-goals

- Replacing the transcript-first path for talking content.
- Frame-accurate broadcast production, multi-cam switching, or audio mastering.
- Shoplifting licensed music; the app never bundles copyrighted tracks.
- Real-time processing. Jobs remain batch, local, bounded by memory/time budgets.

## 3. Architecture

```mermaid
flowchart LR
  A[decode once @4 fps] --> V[visual features]
  B[audio extract] --> W[audio features]
  C[transcript / OCR] --> T[text features]
  V --> S[signal fusion]
  W --> S
  T --> S
  S --> E[(events.json)]
  E --> D[director]
  D --> X[(edl.json)]
  X --> R[renderer: cuts, speed, music, transitions]
  E --> P[planner prompt context]
```

Two new stages around the existing pipeline:

1. **Signal layer** — produces a `SignalTimeline` of measurements and a list
   of `Event`s. Fully local, deterministic, cached per run.
2. **Director layer** — turns events plus a beat grid into an `EDL`
   (edit decision list) using deterministic rules, with an optional LLM pass
   that only orders/labels candidates.

The planner and renderer consume these artifacts; neither computes signals.

## 4. Signal layer

### 4.1 Decode once

Reuse the `LayoutAnalyzer` pattern: one FFmpeg decode at `ANALYSIS_FPS = 4`
producing downscaled frames (320 px short side) streamed to Python. Never
decode the source twice; if framing analysis already ran for a window, reuse
its samples.

### 4.2 Visual features (per frame, then per interval)

| Feature | Method | Used for |
| --- | --- | --- |
| \`scene_score\` | mean absolute luma diff of successive analysis frames (same idea as FFmpeg's \`scene\`), threshold 0.35 for a cut | shot segmentation, cut points, pacing |
| \`motion_energy\` | mean absolute diff + global displacement estimate | action peaks, "moving shot" detection, dead-time |
| \`camera_motion\` | classify global motion from dominant flow vector + zoom estimate: \`static / pan / tilt / zoom_in / zoom_out / dolly / handheld\` | never cut mid-move; scenic pick; shot-type tags |
| \`brightness / contrast / colorfulness / sharpness\` | cheap image stats | aesthetics, avoid blown/dark frames |
| \`horizon / composition\` | edge orientation + rule-of-thirds subject placement | scenic shot quality |
| \`aesthetic\` (optional) | SigLIP/CLIP embedding score against prompts, or a small NIMA-style ONNX model | b-roll ranking |

Zero-shot semantics (optional, local ONNX): embed every Nth analysis frame and
score against a per-content-type prompt set, e.g.

- sports: "a basketball going through a hoop", "players celebrating on court".
- vlog: "drone shot over mountains", "smooth camera pan across scenery".
- generic: "a clear hero shot", "a person showing something to camera".

### 4.3 Audio features

Extract a 16 kHz mono PCM stream through FFmpeg (the transcription service
already extracts audio; reuse the file when present). All analysis is pure
NumPy: no librosa/Numba dependency in the shipped bundle.

- \`rms\` and \`spectral_flux\` at 20 ms hop / 40 ms window.
- \`crowd_surge\` = short-term energy in 200–2000 Hz relative to a 30 s rolling
  median, ≥ 2.5× baseline for ≥ 0.4 s.
- \`applause_like\` = high zero-crossing rate + broad spectrum + sustained.
- \`whistle / buzzer\` = narrowband peak in 3–5 kHz or 400–800 Hz with fast
  attack (optional classifier later).
- \`beat_grid\`: onset envelope → tempo via autocorrelation (60–200 BPM) →
  dynamic-programming beat tracking → downbeat estimate. Persisted as
  \`beats[]\` (ms) plus tempo.
- \`speech_rate\` from the transcript (already available).

### 4.4 Text features

- Transcript segments (existing) → word rate, question/exclamation density.
- Commentary keyword hits per content type ("bang", "from downtown", "what a
  shot"; "look at this", "wow", "oh my god").
- Optional scoreboard OCR: detect the persistent overlay region by temporal
  stability, OCR at 1–2 s cadence, track `(home, away, clock)`; a score delta
  is a high-confidence event anchor. OCR is ONNX-based (TrOCR/Doctr), local,
  and skipped when no stable overlay is found.

## 5. Two-tier detection

**Tier A — whole video, cheap.** Compute features at 4 fps and score candidate
windows with a content-type fusion function. Merge overlapping windows and keep
top-K (default 40, bounded by duration).

**Tier B — candidates only, expensive.** For each candidate:

1. Sample 10–15 fps between `start - 3 s` and `end + 2 s`.
2. Run the optional action/object detector, pose phases, ball trajectory and
   scoreboard confirmation.
3. Emit an `Event` with confidence and evidence, or drop it.

Default budgets (per job): ≤ 4096 Tier-A candidate frames, ≤ 320 Tier-B frames,
≤ 10 s CPU inference per candidate on Apple silicon, hard timeout 90 s for the
whole Tier-B pass. All limits are configurable and recorded in diagnostics.

## 6. Data model

Artifacts live in the run folder next to `transcript.json` and `plan.json`.
All timestamps are milliseconds unless noted.

```jsonc
// signals.json
{
  "version": 1,
  "content_type": "sports",
  "duration_ms": 3600000,
  "analysis_fps": 4,
  "visual": [{ "t": 0, "scene": 0.02, "motion": 0.11, "camera": "static",
               "brightness": 0.52, "sharpness": 0.31, "aesthetic": 0.44 }],
  "audio": { "hop_ms": 20, "rms": [0.01, 0.02], "flux": [0.0, 0.4],
             "crowd_surge": [[412000, 417000, 3.1]] },
  "beats": { "tempo": 92.4, "beats_ms": [0, 650, 1300], "downbeats_ms": [0, 2600] },
  "ocr": { "available": true, "scores": [[412000, "88-86"]] }
}
```

```jsonc
// events.json
{ "version": 1, "events": [{
  "id": "evt_0007", "start": 412300, "end": 417800,
  "type": "action_peak", "subtype": "made_basket",
  "score": 0.87, "confidence": 0.81,
  "evidence": { "crowd": 0.91, "scoreboard": 1.0, "ball_track": 0.8, "commentary": 0.6 },
  "shot_type": "broadcast", "replay": false,
  "tags": ["clutch", "three_pointer"], "thumbnail_ms": 414600 }]}
```

```jsonc
// edl.json (per clip)
{ "version": 1, "clip": 0, "title": "Buzzer beater",
  "ranges": [[409800, 417800], [418200, 420500]],
  "speed": [{"from_ms": 0, "to_ms": 2100, "rate": 0.5}],
  "transitions": [{"at_ms": 2100, "kind": "cut_on_beat"}],
  "music": { "path": null, "gain_db": -18, "duck_db": -9 },
  "roles": [{"role": "buildup", "range": 0}, {"role": "payoff", "range": 1}]}
```

`Event` types: `action_peak`, `made_basket`, `score_change`, `celebration`,
`replay`, `scenic_shot`, `b_roll`, `talking`, `reaction`, `beat`,
`scene_boundary`.

## 7. Director layer

Deterministic rules first; the LLM never invents timestamps.

### 7.1 Story roles (per content type)

| Content | Hook | Buildup | Payoff | Reaction | Outro |
| --- | --- | --- | --- | --- | --- |
| Sports | best early crowd/motion spike | pre-release (≈0.4 s before) | release → result | celebration/crowd | scoreboard hold |
| Vlog | strongest scenic wide | motion/move | human/detail moment | reaction/gesture | resolution shot |
| Talking | existing transcript behavior | — | — | laughter/applause | — |

### 7.2 Beat grid and snapping

1. Use the source's own beat grid when music is present; otherwise use a
   default grid (120 BPM) purely for cut regularization, marked
   `beat_source: "default"`.
2. Snap every cut to the nearest beat within ±80 ms; never violate a
   minimum shot length (≥ 500 ms) or a protected action interval.
3. Convert each shot's duration into beats (2 beats, 1 bar, 2 bars) when the
   content allows; report actual vs target.

### 7.3 Continuity rules

- No cut inside a continuous `pan / tilt / zoom / dolly` segment.
- Alternate wide → tight → wide across shots; avoid same-size back-to-back.
- Keep the same subject across a cut (face/object match) unless it is a
  deliberate reveal.
- J-cut/L-cut: audio may lead or trail picture by ≤ 300 ms when commentary
  carries across.
- Match motion direction when cutting from one moving shot to the next.

### 7.4 Pacing presets

`hype` (2–4 s shots, speed ramps), `cinematic` (3–6 s holds, music-led),
`documentary` (6–10 s, commentary-led). Selected from content type defaults,
overridable in the UI.

### 7.5 Audio

- Music bed at −18 dB with `sidechaincompress` ducking (attack 20 ms, release
  400 ms, ratio 8) under speech/crowd.
- Accent hits on downbeats at event peaks; riser into the payoff when the
  preset is `hype`.
- Preserve source audio unless the user explicitly wants music-only.

## 8. Renderer changes

Add to `RenderRequest`: `music_path`, `music_gain_db`, `duck_db`,
`beat_grid_ms`, `transitions`. Implement as a **post-render mix pass** so the
existing graph and fallback ladder are untouched:

1. Render as today to `output_path`.
2. If music is present, mix into `output_path.tmp.mp4`:
   `[music] atrim,volume,fade → [0:a] sidechaincompress → amix → [aout]`,
   `-c:v copy`, then atomically replace the output and re-validate duration.
3. Beat-synced highlight clips mark each internal cut with a one-frame white
   flash and dissolve across the cut (`xfade`/`acrossfade`, default 120 ms,
   `HIGHLIGHT_CROSSFADE_MS`). Both sides borrow frames from the removed gap,
   so the edit clock, captions and duration are unchanged. A junction with no
   removed time (or one shorter than a frame) stays a hard cut.

Speed ramps reuse `video_speed.py` semantics per interval; caption timing is
re-mapped on the output clock.

## 9. UX

- **Create → Content type:** `Talking · Sports · Travel/Cinematic`.
  Sets default signals, prompts, pacing and role weights.
- **Create → Edit style:** `Highlight` (short, music-forward, beat-synced) vs
  `Narrative` (longer, commentary-led). Shown only when the flags are on.
- **Create → Background music:** optional local track chosen per run; mixed
  under the clip and ducked under speech.
- **Highlight signals** (Library/Details): event lanes with type and
  confidence, read from the run's metrics. Toggling/merging events before a
  run is still roadmap work.
- **Editor:** beat grid and event track; "Snap cuts to beat", "Cut on action",
  "Auto-arrange to music" actions; manual trim unchanged.
- **Settings → Highlighting:** sports object detection and scoreboard OCR
  switches, plus the local model pack folder. Background music is chosen per
  run in Create. CPU/GPU budgets are still roadmap work.

## 10. Feature flags and compatibility

All new behavior is opt-in and default-off, so upstream merges stay clean:

| Flag | Default | Meaning |
| --- | --- | --- |
| `highlightIntelligence` | off | run the signal layer |
| `contentType` | `talking` | selects signal fusion + prompts |
| `editStyle` | `narrative` | highlight vs narrative composition |
| `beatSync` | on, only with `highlightIntelligence` | snap cuts to the beat grid |
| `background_music_path` | unset | mix this track into highlight-style clips |
| `sportsVision` | off | Tier-B object/pose/score detection (needs a model pack) |
| `scoreboardOcr` | off | OCR the overlay |
| `preferenceLearning` | off | not implemented yet (roadmap P3) |

The transcript-first path is byte-identical when `highlightIntelligence` is off.

## 11. Local models and licensing

| Purpose | Candidate | License | Notes |
| --- | --- | --- | --- |
| Objects/pose | RT-DETR, RTMPose (ONNX) | Apache-2.0 | ball, person, rim, keypoints |
| Zero-shot semantics | SigLIP / CLIP (ONNX) | Apache-2.0 / MIT | frame vs prompt scoring |
| OCR | TrOCR / Doctr (ONNX) | MIT / Apache-2.0 | scoreboard digits |
| Action classification | MoViNet / VideoMAE (ONNX) | Apache-2.0 / MIT | P3 fine-tune |
| DSP | NumPy only | BSD | no librosa/Numba in bundle |
| Audio mix | FFmpeg `sidechaincompress`, `xfade` | LGPL (as shipped) | already available |

Forbidden in shipped builds: Ultralytics YOLO (AGPL-3.0), Essentia (AGPL-3.0),
aubio (GPL). Models are downloaded on first use with SHA-256 checks, cached in
app data, and never required for the pipeline to run.

## 12. Performance budgets

- One decode, 4 fps, ≤ 320 px short side.
- Signal pass: target ≤ 0.05 × source duration on Apple silicon (a 60 min VOD
  ≤ 3 min), memory ≤ 512 MB, streaming frames never fully materialized.
- Tier-B inference: ≤ 320 frames/job, ≤ 10 s/candidate, 90 s total.
- Everything runs in the existing worker; no new process, no new network path.
- Models absent or too slow → signals still produce motion/audio/beat events.

## 13. Evaluation

- **Sports:** ~20 labelled games, target ≥ 0.75 recall@3 for made baskets and
  ≥ 0.60 window IoU; false-positive rate reported.
- **Vlog/cinematic:** human A/B against the current visual-only baseline on 50
  clips; win rate ≥ 65 %, "cut feels on beat" ≥ 80 %.
- **Talking:** regression suite must show no change when the flags are off.
- Metrics stored in `highlight_eval.json` next to the run; the evaluation
  script stays local and reproducible.

## 14. Roadmap

| Phase | Deliverable | Acceptance |
| --- | --- | --- |
| P0 | signal layer (motion/scene/audio/beat), event model, director cuts, music ducking, content type + edit style | a sports clip and a vlog export beat-aligned with ducked music, no transcript |
| P1 | shot-type + aesthetics + zero-shot scoring, vlog rules, editor beat grid | no mid-move cuts; wide→tight→wide continuity passes A/B |
| P2 | sports vision (detector/pose/OCR/trajectory), two-tier densify, replay detect | recall/IoU targets on labelled games |
| P3 | learned action classifier, preference learning from edits | measurable lift over P2 |
| P4 | cut flash + gap-borrowing crossfades (done); SFX, LUTs, beat-emphasized captions | subjective quality + no A/V regressions |

## 15. Integration map

| Area | File |
| --- | --- |
| Signal layer | new `engine/clip_engine/services/signal_scan.py`, `audio_analysis.py`, `visual_features.py` |
| Event model | new `engine/clip_engine/services/event_model.py` |
| Director | new `engine/clip_engine/services/director.py` |
| Sports signals | new `engine/clip_engine/services/sports_signals.py` |
| Orchestration | `engine/clip_engine/services/ai_clipping_pipeline.py` |
| Planning | `engine/clip_engine/services/intelligence_planner.py` |
| Rendering | `engine/clip_engine/services/rendering_service.py` |
| Config | `engine/clip_engine/config.py` |
| Bridge | `bridge/bridge_runner.py`, `src/main/pipeline-runner.ts`, `src/main/validation.ts` |
| Desktop contract | `src/shared/jobs.ts`, `src/shared/job-contract.ts` |
| UI | `src/renderer/components/JobForm.tsx`, `src/renderer/store/use-draft-store.ts` |

## 16. Risks

- **Licensing:** local model and music licensing must stay MIT/Apache-compatible.
- **False confidence:** a crowd surge is not always a highlight. Events carry
  evidence and confidence; the director prefers multiple agreeing cues.
- **Compute:** ONNX on CPU can be slow on long VODs. Budgets and graceful
  fallback are mandatory.
- **Footage variance:** broadcast overlays, handheld phone video, vertical
  sports clips. Each detector must report `unavailable` rather than guess.
- **Upstream drift:** keep everything behind flags and additive modules.

## 17. Implementation status

Snapshot of this branch (`feat/highlight-intelligence`). Everything is additive
and behind `highlightIntelligence`; with the flag off the transcript-first
pipeline is unchanged.

| Area | Status | Notes |
| --- | --- | --- |
| P0 signal layer | Done | One ffmpeg rawvideo pass at 4 fps, NumPy audio features, crowd surges, beat grid with prominence-based confidence, shot segmentation |
| Event model | Done | `signals.json` / `events.json` round-trip and `summary_text()` prompt context |
| Director cuts | Done | Beat snapping, roles, speed-ramp hints, pacing presets; EDL persisted in local mode |
| Beat-synced boundaries | Done | `apply_beat_sync` moves planned clip edges within the tolerance |
| Music bed + ducking | Done | Per-run picker in Create; post-render `sidechaincompress` + `amix`; a mix failure keeps the rendered clip |
| Library signal lanes | Done | Run metrics carry a sanitized `signal_summary`; Library details draw the event lane and chips |
| Planner integration | Done | Signal timeline, signal rules, content type and edit style in prompts; planning works without a transcript |
| Sports vision (Tier B) | Scaffold | ONNX Runtime loads a local model pack; Settings → Highlighting selects the pack and opts into vision/OCR; without one the pass reports `unavailable` |
| Transitions | Done | Beat-synced highlight clips flash and dissolve each cut by borrowing removed frames; the output clock and captions do not shift. SFX/LUTs remain future work |

Environment notes: caption burn-in needs an FFmpeg build with `ass`; the
Homebrew build used during development does not ship libass. The desktop
contract stays at version 3 because every new field is optional.
