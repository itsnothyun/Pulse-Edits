"""Typed signal timeline and event model for highlight intelligence.

The transcript planner answers "what was said"; this model answers "what
happened, where, and how sure are we". It is deliberately provider-free: every
field is produced by local analysis so it can be persisted, audited and replayed
without spending OpenRouter credit.

All times are milliseconds unless a field says otherwise. The JSON shape is
part of the run contract (`signals.json`, `events.json`, `edl.json`); see
docs/HIGHLIGHT_INTELLIGENCE.md.
"""

from __future__ import annotations

import json
import math
from dataclasses import asdict, dataclass, field
from typing import Any, Iterable, Optional

SIGNAL_MODEL_VERSION = 1

CONTENT_TYPES = ("talking", "sports", "vlog", "auto")
EDIT_STYLES = ("narrative", "highlight")
CAMERA_MOTIONS = (
    "static", "pan", "tilt", "zoom_in", "zoom_out", "dolly", "handheld", "unknown",
)
EVENT_TYPES = (
    "action_peak", "made_basket", "score_change", "celebration", "replay",
    "scenic_shot", "b_roll", "talking", "reaction", "beat", "scene_boundary",
)


def _finite(value: Any, default: float = 0.0) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    return number if math.isfinite(number) else default


def _clamp(value: float, low: float = 0.0, high: float = 1.0) -> float:
    return max(low, min(high, value))


@dataclass
class VisualSample:
    """One analysis frame (4 fps by default)."""

    t_ms: int
    scene: float = 0.0
    motion: float = 0.0
    camera: str = "unknown"
    brightness: float = 0.0
    sharpness: float = 0.0
    colorfulness: float = 0.0
    aesthetic: float = 0.0
    flow_x: float = 0.0
    flow_y: float = 0.0
    zoom: float = 0.0

    def to_dict(self) -> dict[str, Any]:
        return {
            "t": int(self.t_ms),
            "scene": round(self.scene, 4),
            "motion": round(self.motion, 4),
            "camera": self.camera,
            "brightness": round(self.brightness, 4),
            "sharpness": round(self.sharpness, 4),
            "colorfulness": round(self.colorfulness, 4),
            "aesthetic": round(self.aesthetic, 4),
            "flow_x": round(self.flow_x, 4),
            "flow_y": round(self.flow_y, 4),
            "zoom": round(self.zoom, 4),
        }


@dataclass
class Shot:
    """A continuous camera shot between scene cuts."""

    start_ms: int
    end_ms: int
    camera: str = "unknown"
    motion: float = 0.0
    aesthetic: float = 0.0
    moving: bool = False

    @property
    def duration_ms(self) -> int:
        return max(0, self.end_ms - self.start_ms)

    def to_dict(self) -> dict[str, Any]:
        return {
            "start": self.start_ms,
            "end": self.end_ms,
            "duration": self.duration_ms,
            "camera": self.camera,
            "motion": round(self.motion, 4),
            "aesthetic": round(self.aesthetic, 4),
            "moving": self.moving,
        }


@dataclass
class CrowdSurge:
    start_ms: int
    end_ms: int
    ratio: float

    def to_dict(self) -> dict[str, Any]:
        return {"start": self.start_ms, "end": self.end_ms, "ratio": round(self.ratio, 2)}


@dataclass
class AudioFeatures:
    hop_ms: int = 20
    sample_rate: int = 16000
    duration_ms: int = 0
    rms: list[float] = field(default_factory=list)
    flux: list[float] = field(default_factory=list)
    crowd_surges: list[CrowdSurge] = field(default_factory=list)
    has_audio: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "hop_ms": self.hop_ms,
            "sample_rate": self.sample_rate,
            "duration_ms": self.duration_ms,
            "has_audio": self.has_audio,
            # Store a decimated envelope: enough to redraw the waveform lane
            # without bloating run folders (one value per 100 ms).
            "rms": _decimate(self.rms, 5),
            "flux": _decimate(self.flux, 5),
            "crowd_surges": [surge.to_dict() for surge in self.crowd_surges],
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "AudioFeatures":
        return cls(
            hop_ms=int(data.get("hop_ms", 20)),
            sample_rate=int(data.get("sample_rate", 16000)),
            duration_ms=int(data.get("duration_ms", 0)),
            rms=[_finite(v) for v in data.get("rms", [])],
            flux=[_finite(v) for v in data.get("flux", [])],
            crowd_surges=[CrowdSurge(int(s["start"]), int(s["end"]), _finite(s.get("ratio"), 1.0))
                          for s in data.get("crowd_surges", [])],
            has_audio=bool(data.get("has_audio", False)),
        )


@dataclass
class BeatGrid:
    tempo_bpm: float = 0.0
    beats_ms: list[int] = field(default_factory=list)
    downbeats_ms: list[int] = field(default_factory=list)
    source: str = "none"  # "audio", "default", "none"
    confidence: float = 0.0

    @property
    def available(self) -> bool:
        return bool(self.beats_ms)

    def to_dict(self) -> dict[str, Any]:
        return {
            "tempo": round(self.tempo_bpm, 2),
            "beats_ms": list(self.beats_ms),
            "downbeats_ms": list(self.downbeats_ms),
            "source": self.source,
            "confidence": round(self.confidence, 3),
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "BeatGrid":
        return cls(
            tempo_bpm=_finite(data.get("tempo"), 0.0),
            beats_ms=[int(v) for v in data.get("beats_ms", [])],
            downbeats_ms=[int(v) for v in data.get("downbeats_ms", [])],
            source=str(data.get("source", "none")),
            confidence=_finite(data.get("confidence"), 0.0),
        )


@dataclass
class Event:
    """A typed, scored moment with the evidence that produced it."""

    start_ms: int
    end_ms: int
    type: str = "action_peak"
    subtype: str = ""
    score: float = 0.0
    confidence: float = 0.0
    evidence: dict[str, float] = field(default_factory=dict)
    shot_type: str = "unknown"
    replay: bool = False
    tags: list[str] = field(default_factory=list)
    id: str = ""
    thumbnail_ms: int = 0

    def __post_init__(self) -> None:
        if self.end_ms < self.start_ms:
            self.start_ms, self.end_ms = self.end_ms, self.start_ms
        if not self.subtype:
            self.subtype = self.type
        if not self.thumbnail_ms:
            self.thumbnail_ms = self.start_ms + (self.end_ms - self.start_ms) // 2

    @property
    def duration_ms(self) -> int:
        return max(0, self.end_ms - self.start_ms)

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "start": int(self.start_ms),
            "end": int(self.end_ms),
            "type": self.type,
            "subtype": self.subtype,
            "score": round(_clamp(self.score), 4),
            "confidence": round(_clamp(self.confidence), 4),
            "evidence": {key: round(_clamp(value), 3) for key, value in self.evidence.items()},
            "shot_type": self.shot_type,
            "replay": bool(self.replay),
            "tags": list(self.tags),
            "thumbnail_ms": int(self.thumbnail_ms),
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "Event":
        return cls(
            start_ms=int(data.get("start", 0)),
            end_ms=int(data.get("end", 0)),
            type=str(data.get("type", "action_peak")),
            subtype=str(data.get("subtype", "")),
            score=_finite(data.get("score"), 0.0),
            confidence=_finite(data.get("confidence"), 0.0),
            evidence={str(k): _finite(v) for k, v in (data.get("evidence") or {}).items()},
            shot_type=str(data.get("shot_type", "unknown")),
            replay=bool(data.get("replay", False)),
            tags=[str(t) for t in data.get("tags", [])],
            id=str(data.get("id", "")),
            thumbnail_ms=int(data.get("thumbnail_ms", 0)),
        )


@dataclass
class SignalTimeline:
    """Everything the local signal pass measured for one source."""

    content_type: str = "talking"
    duration_ms: int = 0
    analysis_fps: float = 4.0
    version: int = SIGNAL_MODEL_VERSION
    visual: list[VisualSample] = field(default_factory=list)
    shots: list[Shot] = field(default_factory=list)
    audio: AudioFeatures = field(default_factory=AudioFeatures)
    beats: BeatGrid = field(default_factory=BeatGrid)
    events: list[Event] = field(default_factory=list)
    ocr: dict[str, Any] = field(default_factory=dict)
    diagnostics: dict[str, Any] = field(default_factory=dict)

    # ---- queries -------------------------------------------------------
    def events_in(self, start_ms: int, end_ms: int) -> list[Event]:
        return [e for e in self.events if e.end_ms > start_ms and e.start_ms < end_ms]

    def crowd_coverage(self, start_ms: int, end_ms: int) -> float:
        """Fraction of [start, end] covered by a crowd surge."""
        if end_ms <= start_ms:
            return 0.0
        covered = 0
        for surge in self.audio.crowd_surges:
            lo, hi = max(start_ms, surge.start_ms), min(end_ms, surge.end_ms)
            if hi > lo:
                covered += hi - lo
        return _clamp(covered / (end_ms - start_ms))

    def shot_at(self, t_ms: int) -> Optional[Shot]:
        for shot in self.shots:
            if shot.start_ms <= t_ms < shot.end_ms:
                return shot
        return None

    def moving_at(self, start_ms: int, end_ms: int) -> bool:
        return any(
            shot.moving and shot.start_ms < end_ms and shot.end_ms > start_ms
            for shot in self.shots
        )

    # ---- persistence ---------------------------------------------------
    def to_dict(self, *, include_visual: bool = True) -> dict[str, Any]:
        data: dict[str, Any] = {
            "version": self.version,
            "content_type": self.content_type,
            "duration_ms": int(self.duration_ms),
            "analysis_fps": self.analysis_fps,
            "shots": [shot.to_dict() for shot in self.shots],
            "audio": self.audio.to_dict(),
            "beats": self.beats.to_dict(),
            "events": [event.to_dict() for event in self.events],
            "ocr": self.ocr,
            "diagnostics": self.diagnostics,
        }
        if include_visual:
            data["visual"] = [sample.to_dict() for sample in self.visual]
        return data

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "SignalTimeline":
        visual = [
            VisualSample(
                t_ms=int(v.get("t", 0)),
                scene=_finite(v.get("scene")),
                motion=_finite(v.get("motion")),
                camera=str(v.get("camera", "unknown")),
                brightness=_finite(v.get("brightness")),
                sharpness=_finite(v.get("sharpness")),
                colorfulness=_finite(v.get("colorfulness")),
                aesthetic=_finite(v.get("aesthetic")),
                flow_x=_finite(v.get("flow_x")),
                flow_y=_finite(v.get("flow_y")),
                zoom=_finite(v.get("zoom")),
            )
            for v in data.get("visual", [])
        ]
        shots = [
            Shot(
                start_ms=int(s.get("start", 0)),
                end_ms=int(s.get("end", 0)),
                camera=str(s.get("camera", "unknown")),
                motion=_finite(s.get("motion")),
                aesthetic=_finite(s.get("aesthetic")),
                moving=bool(s.get("moving", False)),
            )
            for s in data.get("shots", [])
        ]
        return cls(
            content_type=str(data.get("content_type", "talking")),
            duration_ms=int(data.get("duration_ms", 0)),
            analysis_fps=_finite(data.get("analysis_fps"), 4.0),
            version=int(data.get("version", SIGNAL_MODEL_VERSION)),
            visual=visual,
            shots=shots,
            audio=AudioFeatures.from_dict(data.get("audio") or {}),
            beats=BeatGrid.from_dict(data.get("beats") or {}),
            events=[Event.from_dict(e) for e in data.get("events", [])],
            ocr=dict(data.get("ocr") or {}),
            diagnostics=dict(data.get("diagnostics") or {}),
        )

    def to_json(self, *, include_visual: bool = True) -> str:
        return json.dumps(self.to_dict(include_visual=include_visual), separators=(",", ":"))

    @classmethod
    def from_json(cls, text: str) -> "SignalTimeline":
        return cls.from_dict(json.loads(text))

    # ---- prompt context ------------------------------------------------
    def summary_text(self, max_events: int = 40) -> str:
        """Compact, bounded description for the planner prompt.

        The planner sees events as *evidence*, never as transcript. Times are
        seconds so it can return clip boundaries without unit conversion.
        """
        if not self.events:
            return ""
        lines = []
        for index, event in enumerate(sorted(self.events, key=lambda e: e.score, reverse=True)[:max_events]):
            cues = ",".join(f"{key}:{value:.2f}" for key, value in sorted(event.evidence.items()))
            tags = f" tags={','.join(event.tags)}" if event.tags else ""
            lines.append(
                f"{index + 1}. [{event.start_ms / 1000:.1f}-{event.end_ms / 1000:.1f}s] "
                f"{event.type}/{event.subtype} confidence={event.confidence:.2f} "
                f"cues=({cues}) shot={event.shot_type}{tags}"
            )
        beat_note = ""
        if self.beats.beats_ms:
            beat_note = (
                f"\nBeat grid: {self.beats.tempo_bpm:.1f} BPM "
                f"({len(self.beats.beats_ms)} beats, source={self.beats.source}). "
                "Prefer boundaries within 80 ms of a beat and cut inside a continuous moving shot never."
            )
        return (
            "SIGNAL TIMELINE (local analysis; evidence, not speech):\n"
            + "\n".join(lines)
            + beat_note
        )


@dataclass
class EditDecision:
    """One clip's beat-aware edit decision (persisted as edl.json entries)."""

    version: int = SIGNAL_MODEL_VERSION
    start_ms: int = 0
    end_ms: int = 0
    content_type: str = "talking"
    edit_style: str = "narrative"
    pacing: str = "cinematic"
    roles: list[dict[str, Any]] = field(default_factory=list)
    ranges: list[list[int]] = field(default_factory=list)
    speed_ramps: list[dict[str, Any]] = field(default_factory=list)
    transitions: list[dict[str, Any]] = field(default_factory=list)
    beats_ms: list[int] = field(default_factory=list)
    beat_source: str = "none"
    music_path: Optional[str] = None
    music_gain_db: float = -18.0
    duck_db: float = -9.0
    events: list[dict[str, Any]] = field(default_factory=list)

    @property
    def duration_ms(self) -> int:
        return max(0, self.end_ms - self.start_ms)

    def to_dict(self) -> dict[str, Any]:
        return {
            "version": self.version,
            "start": self.start_ms,
            "end": self.end_ms,
            "duration": self.duration_ms,
            "content_type": self.content_type,
            "edit_style": self.edit_style,
            "pacing": self.pacing,
            "roles": self.roles,
            "ranges": self.ranges,
            "speed_ramps": self.speed_ramps,
            "transitions": self.transitions,
            "beats_ms": self.beats_ms,
            "beat_source": self.beat_source,
            "music": {
                "path": self.music_path,
                "gain_db": self.music_gain_db,
                "duck_db": self.duck_db,
            },
            "events": self.events,
        }


def _decimate(values: list[float], factor: int) -> list[float]:
    """Max-pool an envelope so stored lane data stays proportional to duration."""
    if factor <= 1 or not values:
        return [round(float(v), 4) for v in values]
    out = []
    for start in range(0, len(values), factor):
        chunk = values[start:start + factor]
        out.append(round(max(chunk), 4))
    return out


def merge_events(events: Iterable[Event], max_gap_ms: int = 400) -> list[Event]:
    """Merge overlapping events of the same type, keeping the strongest cues."""
    ordered = sorted(events, key=lambda e: e.start_ms)
    merged: list[Event] = []
    for event in ordered:
        if (
            merged
            and merged[-1].type == event.type
            and event.start_ms - merged[-1].end_ms <= max_gap_ms
        ):
            prev = merged[-1]
            prev.end_ms = max(prev.end_ms, event.end_ms)
            prev.score = max(prev.score, event.score)
            prev.confidence = max(prev.confidence, event.confidence)
            for key, value in event.evidence.items():
                prev.evidence[key] = max(prev.evidence.get(key, 0.0), value)
            prev.tags = sorted(set(prev.tags) | set(event.tags))
            prev.thumbnail_ms = prev.start_ms + (prev.end_ms - prev.start_ms) // 2
        else:
            merged.append(event)
    return merged


def assign_event_ids(events: list[Event]) -> list[Event]:
    for index, event in enumerate(events):
        event.id = f"evt_{index:04d}"
    return events
