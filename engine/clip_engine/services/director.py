"""Director layer: turn events and a beat grid into an edit decision list.

Deterministic rules only. The LLM planner may choose *which* moments matter,
but boundaries, snapping, roles, pacing and the music mix are decided here so
results are reproducible and auditable.

See docs/HIGHLIGHT_INTELLIGENCE.md §7.
"""

from __future__ import annotations

import bisect
import logging
from dataclasses import dataclass, field
from typing import Any, Optional

from clip_engine.services.event_model import (
    BeatGrid,
    EditDecision,
    Event,
    SignalTimeline,
)

logger = logging.getLogger(__name__)

BEAT_SNAP_TOLERANCE_MS = 80
MIN_SHOT_MS = 500

PACING_PRESETS = {
    "hype": {"shot_ms": (1500, 4000), "ramp_rate": 0.5, "ramp_ms": 700},
    "cinematic": {"shot_ms": (3000, 6000), "ramp_rate": 0.75, "ramp_ms": 900},
    "documentary": {"shot_ms": (5000, 10000), "ramp_rate": 1.0, "ramp_ms": 0},
}

SPORTS_ROLES = {
    "buildup": {"action_peak", "celebration"},
    "payoff": {"made_basket", "score_change", "action_peak"},
    "reaction": {"celebration", "reaction"},
}
VLOG_ROLES = {
    "hook": {"scenic_shot", "b_roll"},
    "payoff": {"scenic_shot", "reaction"},
}


def snap_to_beat(value_ms: int, beats: list[int], tolerance_ms: int = BEAT_SNAP_TOLERANCE_MS) -> int:
    """Return the nearest beat inside tolerance, else the original value."""
    if not beats:
        return value_ms
    index = bisect.bisect_left(beats, value_ms)
    candidates = []
    if index < len(beats):
        candidates.append(beats[index])
    if index > 0:
        candidates.append(beats[index - 1])
    if not candidates:
        return value_ms
    nearest = min(candidates, key=lambda beat: abs(beat - value_ms))
    if abs(nearest - value_ms) <= tolerance_ms:
        return int(nearest)
    return value_ms


def snap_segment_bounds(
    segments,
    beats: list[int],
    duration_ms: int,
    tolerance_ms: int = BEAT_SNAP_TOLERANCE_MS,
) -> list[dict[str, int]]:
    """Snap planned boundaries to the grid without creating overlaps.

    Returns one record per changed boundary for the edit audit. Only boundaries
    that stay inside the source and preserve minimum durations are moved.
    """
    if not beats or not segments:
        return []
    changes: list[dict[str, int]] = []
    ordered = sorted(segments, key=lambda segment: segment.start_time_ms)
    previous_end = 0
    for index, segment in enumerate(ordered):
        start = segment.start_time_ms
        end = segment.end_time_ms
        next_start = ordered[index + 1].start_time_ms if index + 1 < len(ordered) else duration_ms
        new_start = snap_to_beat(start, beats, tolerance_ms)
        new_end = snap_to_beat(end, beats, tolerance_ms)
        if new_start < max(0, previous_end) or new_start >= end - MIN_SHOT_MS:
            new_start = start
        if new_end > min(duration_ms, next_start) or new_end <= start + MIN_SHOT_MS:
            new_end = end
        if new_start != start:
            changes.append({"clip": index, "boundary": "start", "from": start, "to": new_start})
            segment.start_time_ms = new_start
        if new_end != end:
            changes.append({"clip": index, "boundary": "end", "from": end, "to": new_end})
            segment.end_time_ms = new_end
        previous_end = segment.end_time_ms
    return changes


def _events_for_range(events: list[Event], start_ms: int, end_ms: int) -> list[Event]:
    return [event for event in events if event.end_ms > start_ms and event.start_ms < end_ms]


def _roles_for(
    clip_events: list[Event],
    start_ms: int,
    end_ms: int,
    content_type: str,
) -> list[dict[str, Any]]:
    roles: list[dict[str, Any]] = []
    used: set[str] = set()
    mapping = SPORTS_ROLES if content_type == "sports" else VLOG_ROLES
    for role, types in mapping.items():
        for event in clip_events:
            if event.type not in types or event.id in used:
                continue
            role_start = max(start_ms, event.start_ms)
            role_end = min(end_ms, event.end_ms)
            if role_end - role_start < MIN_SHOT_MS:
                continue
            roles.append({
                "role": role,
                "event": event.id,
                "start": role_start - start_ms,
                "end": role_end - start_ms,
                "confidence": round(event.confidence, 3),
            })
            used.add(event.id)
            break
    return roles


def _speed_ramps(
    clip_events: list[Event],
    start_ms: int,
    end_ms: int,
    pacing: str,
) -> list[dict[str, Any]]:
    preset = PACING_PRESETS.get(pacing, PACING_PRESETS["cinematic"])
    rate = float(preset["ramp_rate"])
    hold = int(preset["ramp_ms"])
    if rate >= 1.0 or hold <= 0:
        return []
    ramps = []
    for event in clip_events:
        if event.type not in ("action_peak", "made_basket", "reaction"):
            continue
        peak = event.thumbnail_ms
        ramp_start = max(start_ms, peak - hold // 2)
        ramp_end = min(end_ms, peak + hold // 2)
        if ramp_end - ramp_start < MIN_SHOT_MS:
            continue
        ramps.append({
            "from_ms": ramp_start - start_ms,
            "to_ms": ramp_end - start_ms,
            "rate": rate,
            "event": event.id,
        })
    return ramps


def _beats_in_range(beats: list[int], start_ms: int, end_ms: int) -> list[int]:
    return [beat - start_ms for beat in beats if start_ms <= beat <= end_ms]


def build_edit_decision(
    start_ms: int,
    end_ms: int,
    timeline: SignalTimeline,
    content_type: str,
    edit_style: str = "highlight",
    pacing: str = "cinematic",
    music_path: Optional[str] = None,
    music_gain_db: float = -18.0,
    duck_db: float = -9.0,
    snap: bool = True,
    tolerance_ms: int = BEAT_SNAP_TOLERANCE_MS,
) -> EditDecision:
    """Compose one clip's edit decision from events and the beat grid."""
    if edit_style not in ("highlight", "narrative"):
        edit_style = "highlight"
    if content_type == "talking":
        content_type = "vlog" if edit_style == "highlight" else "talking"

    start_ms, end_ms = max(0, start_ms), max(start_ms, end_ms)
    beats = timeline.beats.beats_ms
    clip_start = start_ms
    if snap and beats:
        clip_start = snap_to_beat(start_ms, beats, tolerance_ms)
        clip_end = snap_to_beat(end_ms, beats, tolerance_ms)
        if clip_end > clip_start + MIN_SHOT_MS:
            start_ms, end_ms = clip_start, clip_end

    clip_events = _events_for_range(timeline.events, start_ms, end_ms)
    roles = _roles_for(clip_events, start_ms, end_ms, content_type)
    ramps = _speed_ramps(clip_events, start_ms, end_ms, pacing)
    transitions = []
    if len(roles) > 1 and beats:
        for role in roles[1:]:
            absolute = start_ms + int(role["start"])
            snapped = snap_to_beat(absolute, beats, tolerance_ms)
            transitions.append({
                "at_ms": snapped - start_ms,
                "kind": "cut_on_beat" if snapped == absolute else "cut",
            })

    return EditDecision(
        start_ms=start_ms,
        end_ms=end_ms,
        content_type=content_type,
        edit_style=edit_style,
        pacing=pacing,
        roles=roles,
        ranges=[[start_ms, end_ms]],
        speed_ramps=ramps,
        transitions=transitions,
        beats_ms=_beats_in_range(beats, start_ms, end_ms),
        beat_source=timeline.beats.source,
        music_path=music_path,
        music_gain_db=music_gain_db,
        duck_db=duck_db,
        events=[event.to_dict() for event in clip_events],
    )


def apply_beat_sync(
    segments,
    timeline: SignalTimeline,
    duration_ms: int,
    tolerance_ms: int = BEAT_SNAP_TOLERANCE_MS,
) -> list[dict[str, int]]:
    """Snap planned clip boundaries when the layer is enabled."""
    if not timeline.beats.available:
        return []
    changes = snap_segment_bounds(segments, timeline.beats.beats_ms, duration_ms, tolerance_ms)
    if changes:
        logger.info("Beat sync moved %s clip boundaries", len(changes))
    return changes
