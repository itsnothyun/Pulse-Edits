"""Director layer: turn events and a beat grid into an edit decision list.

Deterministic rules only. The LLM planner may choose *which* moments matter,
but boundaries, snapping, roles, pacing and the music mix are decided here so
results are reproducible and auditable.

See docs/HIGHLIGHT_INTELLIGENCE.md §7.
"""

from __future__ import annotations

import bisect
import logging
from dataclasses import dataclass, field, replace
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


def music_track_grid(track: dict[str, Any], span_ms: int) -> BeatGrid:
    """A soundtrack's beat grid repeated to cover ``span_ms``.

    The music bed starts at 0:00 of every clip and loops, so a short TikTok
    hook keeps its beat positions across each loop.
    """
    beats = [int(b) for b in track.get("beats") or [] if isinstance(b, (int, float)) and b >= 0]
    length = int(track.get("duration_ms") or 0)
    if not beats or length <= 0:
        return BeatGrid()
    span_ms = max(0, int(span_ms))
    looped: list[int] = []
    loop = 0
    while loop * length <= span_ms and len(looped) < 20000:
        for beat in beats:
            at = loop * length + beat
            if at > span_ms:
                break
            if not looped or at > looped[-1]:
                looped.append(at)
        loop += 1
    bpm = float(track.get("bpm") or 0.0)
    return BeatGrid(tempo_bpm=bpm, beats_ms=looped, downbeats_ms=looped[::4], source="music", confidence=1.0)


def music_tolerance_ms(track: dict[str, Any], base_ms: int = BEAT_SNAP_TOLERANCE_MS) -> int:
    """Half a beat (capped), so a clip end always lands on the music's beat."""
    period = float(track.get("period_ms") or 0.0)
    return int(max(base_ms, min(400.0, period / 2))) if period > 0 else base_ms


def shift_grid(grid: BeatGrid, offset_ms: int) -> BeatGrid:
    """Move a clip-relative music grid onto the source clock at ``offset_ms``."""
    return BeatGrid(
        tempo_bpm=grid.tempo_bpm,
        beats_ms=[offset_ms + b for b in grid.beats_ms],
        downbeats_ms=[offset_ms + b for b in grid.downbeats_ms],
        source=grid.source,
        confidence=grid.confidence,
    )


def apply_music_beat_sync(
    segments,
    track: dict[str, Any],
    duration_ms: int,
    tolerance_ms: int = BEAT_SNAP_TOLERANCE_MS,
) -> list[dict[str, int]]:
    """Fit each clip's length to the soundtrack's beats.

    The music bed starts at the clip start, so a clip ends on the beat when its
    length lands on a music beat. Only ends move (never into the next clip or
    past the source), and only within half a beat.
    """
    if not segments or not track.get("beats"):
        return []
    tolerance = music_tolerance_ms(track, tolerance_ms)
    ordered = sorted(segments, key=lambda segment: segment.start_time_ms)
    changes: list[dict[str, int]] = []
    for index, segment in enumerate(ordered):
        start, end = segment.start_time_ms, segment.end_time_ms
        next_start = ordered[index + 1].start_time_ms if index + 1 < len(ordered) else duration_ms
        grid = music_track_grid(track, end - start + tolerance)
        if not grid.available:
            continue
        length = snap_to_beat(end - start, grid.beats_ms, tolerance)
        new_end = start + length
        if new_end == end or new_end > min(duration_ms, next_start) or length < MIN_SHOT_MS:
            continue
        changes.append({"clip": index, "boundary": "end", "from": end, "to": new_end, "source": "music"})
        segment.end_time_ms = new_end
    if changes:
        logger.info("Music beat sync moved %s clip ends", len(changes))
    return changes


def music_timeline(timeline: SignalTimeline, track: dict[str, Any], start_ms: int, end_ms: int) -> SignalTimeline:
    """A copy of ``timeline`` whose beat grid is the soundtrack, placed at the clip start."""
    grid = shift_grid(music_track_grid(track, max(0, end_ms - start_ms)), start_ms)
    return replace(timeline, beats=grid)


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
