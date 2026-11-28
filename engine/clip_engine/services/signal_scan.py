"""Whole-video signal pass: features -> scored, typed events.

Tier A of two-tier detection. Cheap, deterministic, local. Tier B lives in
`sports_signals` and runs only on the candidates produced here.

See docs/HIGHLIGHT_INTELLIGENCE.md.
"""

from __future__ import annotations

import logging
from typing import Callable, Optional

import numpy as np

from clip_engine.services.audio_analysis import analyze_audio
from clip_engine.services.event_model import (
    CONTENT_TYPES,
    Event,
    SignalTimeline,
    VisualSample,
    assign_event_ids,
    merge_events,
)
from clip_engine.services.visual_features import DEFAULT_FPS, analyse_frames, segment_shots

logger = logging.getLogger(__name__)

SMOOTH_SAMPLES = 4
MIN_EVENT_CONFIDENCE = 0.45
SPORTS_MIN_SCORE = 0.55
VLOG_MIN_SCORE = 0.55

SPORTS_PAD_BEFORE_MS = 1200
SPORTS_PAD_AFTER_MS = 1600
SPORTS_MIN_EVENT_MS = 2400
SPORTS_MAX_EVENT_MS = 9000

VLOG_PAD_BEFORE_MS = 500
VLOG_PAD_AFTER_MS = 900
VLOG_MIN_EVENT_MS = 1800
VLOG_MAX_EVENT_MS = 8000

SCENIC_CAMERAS = {"pan", "tilt", "zoom_in", "zoom_out", "dolly"}
HANDHELD_PENALTY = 0.25


def _normalize(values: np.ndarray) -> np.ndarray:
    if values.size == 0:
        return values
    median = float(np.median(values))
    deviation = float(np.median(np.abs(values - median)))
    if deviation < 1e-6:
        deviation = float(values.std())
    if deviation < 1e-6:
        return np.zeros_like(values)
    return np.clip((values - median) / (2.5 * deviation), 0.0, 1.0)


def _rolling_mean(values: np.ndarray, window: int) -> np.ndarray:
    if window <= 1 or values.size == 0:
        return values
    kernel = np.ones(window, dtype=np.float64) / window
    return np.convolve(values, kernel, mode="same")


def _crowd_flags(samples: list[VisualSample], timeline_audio) -> np.ndarray:
    flags = np.zeros(len(samples), dtype=np.float64)
    for surge in timeline_audio.crowd_surges:
        for index, sample in enumerate(samples):
            if surge.start_ms <= sample.t_ms <= surge.end_ms:
                flags[index] = 1.0
    return flags


def _cut_flags(samples: list[VisualSample]) -> np.ndarray:
    return np.array([1.0 if sample.scene >= 0.32 else 0.0 for sample in samples], dtype=np.float64)


def _score_samples(
    samples: list[VisualSample],
    crowd: np.ndarray,
    cuts: np.ndarray,
    content_type: str,
) -> np.ndarray:
    if not samples:
        return np.zeros(0)
    motion = _normalize(np.array([sample.motion for sample in samples], dtype=np.float64))
    aesthetic = _normalize(np.array([sample.aesthetic for sample in samples], dtype=np.float64))
    colorfulness = _normalize(np.array([sample.colorfulness for sample in samples], dtype=np.float64))
    scenic = np.array([
        sample.motion if sample.camera in SCENIC_CAMERAS else 0.0
        for sample in samples
    ], dtype=np.float64)
    scenic_score = _normalize(scenic)
    handheld = np.array([1.0 if sample.camera == "handheld" else 0.0 for sample in samples], dtype=np.float64)

    if content_type == "sports":
        raw = 0.48 * motion + 0.38 * crowd + 0.08 * cuts + 0.06 * aesthetic
    elif content_type == "vlog":
        raw = (
            0.34 * aesthetic + 0.28 * scenic_score
            + 0.16 * colorfulness + 0.12 * cuts
            + 0.10 * motion - HANDHELD_PENALTY * handheld
        )
    else:
        return np.zeros(0)
    return _rolling_mean(raw, SMOOTH_SAMPLES)


def _group_events(
    samples: list[VisualSample],
    scores: np.ndarray,
    crowd: np.ndarray,
    cuts: np.ndarray,
    content_type: str,
    duration_ms: int,
) -> list[Event]:
    if not samples or scores.size == 0:
        return []
    threshold = max(
        SPORTS_MIN_SCORE if content_type == "sports" else VLOG_MIN_SCORE,
        float(np.percentile(scores, 88)),
    )
    active = scores >= threshold
    if not active.any():
        return []

    pad_before = SPORTS_PAD_BEFORE_MS if content_type == "sports" else VLOG_PAD_BEFORE_MS
    pad_after = SPORTS_PAD_AFTER_MS if content_type == "sports" else VLOG_PAD_AFTER_MS
    min_ms = SPORTS_MIN_EVENT_MS if content_type == "sports" else VLOG_MIN_EVENT_MS
    max_ms = SPORTS_MAX_EVENT_MS if content_type == "sports" else VLOG_MAX_EVENT_MS

    events: list[Event] = []
    index = 0
    while index < active.size:
        if not active[index]:
            index += 1
            continue
        start = index
        while index < active.size and active[index]:
            index += 1
        stop = index
        start_ms = max(0, samples[start].t_ms - pad_before)
        end_ms = min(duration_ms, samples[stop - 1].t_ms + int(1000 / DEFAULT_FPS) + pad_after)
        if end_ms - start_ms < min_ms:
            center = (start_ms + end_ms) // 2
            start_ms = max(0, center - min_ms // 2)
            end_ms = min(duration_ms, start_ms + min_ms)
        if end_ms - start_ms > max_ms:
            end_ms = start_ms + max_ms

        window = scores[start:stop]
        peak = int(start + int(np.argmax(window)))
        motion = float(np.mean([sample.motion for sample in samples[start:stop]]))
        aesthetic = float(np.mean([sample.aesthetic for sample in samples[start:stop]]))
        crowd_ratio = float(np.mean(crowd[start:stop]))
        cut_ratio = float(np.mean(cuts[start:stop]))
        scenic_ratio = float(np.mean([
            1.0 if sample.camera in SCENIC_CAMERAS else 0.0
            for sample in samples[start:stop]
        ]))
        peak_score = float(np.max(window))

        if content_type == "sports":
            subtype = "crowd_peak" if crowd_ratio >= 0.4 else "motion_peak"
            event_type = "action_peak"
            shot_type = "broadcast"
        else:
            event_type = "scenic_shot" if scenic_ratio >= 0.5 else "b_roll"
            subtype = "moving_shot" if scenic_ratio >= 0.5 else "static_scene"
            shot_type = "vlog"

        evidence = {
            "motion": min(1.0, motion / 0.6),
            "crowd": min(1.0, crowd_ratio),
            "aesthetic": min(1.0, aesthetic),
            "cut": min(1.0, cut_ratio),
            "scenic": min(1.0, scenic_ratio),
        }
        agreement = float(np.mean(sorted(evidence.values(), reverse=True)[:2]))
        confidence = float(np.clip(0.55 * peak_score + 0.45 * agreement, 0.0, 1.0))
        if confidence < MIN_EVENT_CONFIDENCE:
            continue
        events.append(Event(
            start_ms=start_ms,
            end_ms=end_ms,
            type=event_type,
            subtype=subtype,
            score=peak_score,
            confidence=confidence,
            evidence=evidence,
            shot_type=shot_type,
            thumbnail_ms=samples[peak].t_ms,
            tags=[subtype],
        ))
    return events


def _dedupe(events: list[Event]) -> list[Event]:
    kept: list[Event] = []
    for event in sorted(events, key=lambda e: e.confidence, reverse=True):
        overlap = False
        for other in kept:
            intersection = max(0, min(event.end_ms, other.end_ms) - max(event.start_ms, other.start_ms))
            shortest = max(1, min(event.duration_ms, other.duration_ms))
            if intersection / shortest > 0.5:
                overlap = True
                break
        if not overlap:
            kept.append(event)
    return sorted(kept, key=lambda e: e.start_ms)


def scan_timeline(
    video_path: str,
    work_dir: str,
    source_width: int,
    source_height: int,
    duration_ms: int,
    content_type: str = "sports",
    fps: float = DEFAULT_FPS,
    progress: Optional[Callable[[str], None]] = None,
    start_ms: int = 0,
    end_ms: Optional[int] = None,
) -> SignalTimeline:
    """Run the full local signal pass for one source.

    Never raises for silent audio or unreadable frames: the timeline reports
    what was available so the planner and director can degrade gracefully.
    """
    if content_type not in CONTENT_TYPES:
        content_type = "auto"
    if content_type == "auto":
        content_type = "sports"

    if progress:
        progress("Analyzing audio and beats")
    audio_result = analyze_audio(video_path, work_dir, duration_ms)

    if progress:
        progress("Analyzing motion and shots")
    samples = analyse_frames(
        video_path, work_dir, source_width, source_height, duration_ms,
        fps=fps, start_ms=start_ms, end_ms=end_ms, progress=None,
    )
    shots = segment_shots(samples, duration_ms)

    timeline = SignalTimeline(
        content_type=content_type,
        duration_ms=duration_ms,
        analysis_fps=fps,
        visual=samples,
        shots=shots,
        audio=audio_result.features,
        beats=audio_result.beats,
    )

    if samples and content_type in ("sports", "vlog"):
        crowd = _crowd_flags(samples, timeline.audio)
        cuts = _cut_flags(samples)
        scores = _score_samples(samples, crowd, cuts, content_type)
        events = _group_events(samples, scores, crowd, cuts, content_type, duration_ms)
        timeline.events = assign_event_ids(_dedupe(merge_events(events)))
        timeline.diagnostics["candidates"] = len(events)
        timeline.diagnostics["kept"] = len(timeline.events)
        timeline.diagnostics["score_p95"] = round(float(np.percentile(scores, 95)), 4) if scores.size else 0.0
    else:
        timeline.diagnostics["candidates"] = 0

    timeline.diagnostics["shots"] = len(shots)
    timeline.diagnostics["has_audio"] = audio_result.features.has_audio
    timeline.diagnostics["beat_source"] = timeline.beats.source
    return timeline
