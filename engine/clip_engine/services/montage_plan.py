"""Montage planning: rank highlight moments and cut them on the music's beats.

Pure and deterministic (a seed varies a take). No decoding here: analysis
(`montage_analysis`) produces per-frame features and the music grid, the
renderer (`montage_render`) turns the plan into frames. Everything is local;
no provider call is needed to rank or plan.

Vocabulary
    moment   a usable window in one source with a peak and a score
    slot     one shot position on the output clock, start and end on beats
    shot     a slot with a moment assigned
"""

from __future__ import annotations

import random
from dataclasses import asdict, dataclass, field
from typing import Any, Iterable, Optional, Sequence

import numpy as np

FPS = 30
ASPECTS = {"9:16": (1080, 1920), "4:5": (1080, 1350), "1:1": (1080, 1080), "16:9": (1920, 1080)}
TARGETS_MS = (15000, 30000, 60000)

# Frame score weights. Signals are percentile-normalised across every input so
# a calm phone clip and a busy long video compete on the same scale.
WEIGHTS = {"motion": 0.27, "audio": 0.17, "faces": 0.20, "sharpness": 0.17, "aesthetic": 0.19}
SCENE_CUT = 0.32          # luma diff that marks a hard cut inside a source
FROZEN_DIFF = 0.0012      # mean |Δluma| below this between 4 fps samples = a repeated frame
BLACK_LUMA = 0.07
DARK_LUMA = 0.16
MOMENT_HALF_MS = 2000     # a moment spans up to ±2 s around its peak
MIN_MOMENT_MS = 700
MAX_MOMENTS_PER_SEGMENT = 4
MAX_MOMENTS_PER_SOURCE = 48
DUPLICATE_SIMILARITY = 0.86
SAME_SOURCE_GAP_MS = 2500

# Pacing
MIN_SHOT_MS = 380
BASE_SHOT_MS = 1500
PHRASE_SHOT_MS = 2600
MAX_SHOT_MS = 4200


@dataclass
class Moment:
    id: str
    source: int
    kind: str                 # "video" | "photo"
    start_ms: int             # usable window inside the source
    end_ms: int
    peak_ms: int
    score: float
    signals: dict[str, float]
    focus: tuple[float, float]  # subject centre, 0..1 of the displayed frame
    face: Optional[list[float]]  # union of faces [x, y, w, h], 0..1, or None
    signature: list[float]

    def to_dict(self) -> dict[str, Any]:
        data = asdict(self)
        data["focus"] = [round(self.focus[0], 4), round(self.focus[1], 4)]
        data["score"] = round(self.score, 4)
        data["signals"] = {k: round(v, 4) for k, v in self.signals.items()}
        data["signature"] = [round(v, 4) for v in self.signature]
        return data

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "Moment":
        return cls(
            id=str(data["id"]), source=int(data["source"]), kind=str(data.get("kind", "video")),
            start_ms=int(data["start_ms"]), end_ms=int(data["end_ms"]), peak_ms=int(data["peak_ms"]),
            score=float(data["score"]), signals={k: float(v) for k, v in (data.get("signals") or {}).items()},
            focus=(float(data["focus"][0]), float(data["focus"][1])),
            face=[float(v) for v in data["face"]] if data.get("face") else None,
            signature=[float(v) for v in data.get("signature") or []],
        )


@dataclass
class MusicGrid:
    duration_ms: int
    beats: list[int]
    bpm: float
    period_ms: float
    downbeat_phase: int = 0
    energy: list[float] = field(default_factory=list)    # per beat, 0..1
    strength: list[float] = field(default_factory=list)  # onset strength at each beat, 0..1
    drops: list[int] = field(default_factory=list)       # beat indices where a section lifts
    phrases: list[int] = field(default_factory=list)     # beat indices that open a 4-bar phrase

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "MusicGrid":
        return cls(**{k: data[k] for k in cls.__dataclass_fields__ if k in data})

    def is_downbeat(self, index: int) -> bool:
        return index >= 0 and (index - self.downbeat_phase) % 4 == 0


@dataclass
class Slot:
    index: int
    start_ms: int
    end_ms: int
    start_frame: int
    end_frame: int
    start_beat: int   # beat index at the slot start (-1: the montage start)
    end_beat: int     # beat index the cut lands on
    kind: str         # opening | phrase | drop | high | low
    energy: float
    hit: bool         # a strong hit opens this slot
    punch: bool = False
    ramp: bool = False

    @property
    def frames(self) -> int:
        return self.end_frame - self.start_frame

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


# ---------------------------------------------------------------- moments

def _percentile_rank(values: np.ndarray) -> np.ndarray:
    if values.size == 0:
        return values
    order = np.argsort(values, kind="mergesort")
    ranks = np.empty(values.size, dtype=np.float64)
    ranks[order] = np.arange(values.size, dtype=np.float64)
    # Ties share their mean rank so a constant signal maps to 0.5, not a ramp.
    _, inverse, counts = np.unique(values, return_inverse=True, return_counts=True)
    sums = np.bincount(inverse, weights=ranks)
    ranks = (sums / counts)[inverse]
    return ranks / max(1, values.size - 1)


def frame_scores(sources: Sequence[dict[str, Any]]) -> list[np.ndarray]:
    """Fused 0..1 score per analysis frame for each video source.

    `sources[i]["frames"]` holds dicts with motion, audio, sharpness, aesthetic,
    brightness, scene, faces (area fraction). Black and frozen frames score 0.
    """
    keys = ("motion", "audio", "sharpness", "aesthetic")
    pooled = {k: np.array([float(f.get(k, 0.0)) for s in sources for f in s.get("frames", [])]) for k in keys}
    ranked = {k: _percentile_rank(v) for k, v in pooled.items()}
    # A source without audio must not borrow rank from the others' silence.
    has_audio = np.array([bool(s.get("has_audio", True)) for s in sources for _ in s.get("frames", [])])
    if has_audio.size:
        ranked["audio"] = np.where(has_audio, ranked["audio"], 0.35)
    out: list[np.ndarray] = []
    offset = 0
    for source in sources:
        frames = source.get("frames", [])
        n = len(frames)
        scores = np.zeros(n)
        for i, frame in enumerate(frames):
            j = offset + i
            face = float(frame.get("faces", 0.0))
            face_score = 0.0 if face <= 0 else min(1.0, 0.55 + face * 6.0)
            value = (WEIGHTS["motion"] * ranked["motion"][j] + WEIGHTS["audio"] * ranked["audio"][j]
                     + WEIGHTS["faces"] * face_score + WEIGHTS["sharpness"] * ranked["sharpness"][j]
                     + WEIGHTS["aesthetic"] * ranked["aesthetic"][j])
            brightness = float(frame.get("brightness", 0.5))
            if brightness < BLACK_LUMA or frame.get("frozen"):
                value = 0.0
            elif brightness < DARK_LUMA:
                value *= 0.5
            scores[i] = value
        out.append(scores)
        offset += n
    return out


def _segments(frames: list[dict[str, Any]], step_ms: int) -> list[tuple[int, int]]:
    """[start, stop) frame index ranges without a hard cut or a time gap inside."""
    if not frames:
        return []
    bounds, start = [], 0
    for i in range(1, len(frames)):
        gap = frames[i]["t"] - frames[i - 1]["t"] > step_ms * 1.6
        if gap or float(frames[i].get("scene", 0.0)) >= SCENE_CUT:
            bounds.append((start, i))
            start = i
    bounds.append((start, len(frames)))
    return bounds


def build_moments(sources: Sequence[dict[str, Any]]) -> list[Moment]:
    """Candidate moments across all inputs, best first.

    Each source dict: {"index", "kind", "duration_ms", "step_ms", "frames": [...]} for
    video, or {"index", "kind": "photo", "photo": {...}} for a still.
    """
    videos = [s for s in sources if s.get("kind") != "photo"]
    scores = frame_scores(videos)
    moments: list[Moment] = []
    for source, score in zip(videos, scores):
        frames = source.get("frames", [])
        step = int(source.get("step_ms", 250))
        duration = int(source.get("duration_ms", 0))
        found: list[Moment] = []
        smooth = np.convolve(score, np.ones(3) / 3, mode="same") if score.size >= 3 else score
        for a, b in _segments(frames, step):
            local = smooth[a:b].copy()
            picked = 0
            # One continuous phone take has no cuts: allow a moment per ~4 s of it.
            limit = max(MAX_MOMENTS_PER_SEGMENT, int((b - a) * step / 4000))
            while picked < limit and local.size and local.max() > 0.05:
                k = int(np.argmax(local))
                peak = frames[a + k]["t"]
                seg_start = frames[a]["t"]
                seg_end = min(duration, frames[b - 1]["t"] + step) if duration else frames[b - 1]["t"] + step
                start, end = max(seg_start, peak - MOMENT_HALF_MS), min(seg_end, peak + MOMENT_HALF_MS)
                # Blank out this peak's neighbourhood before looking for the next one.
                lo = max(0, k - int(MOMENT_HALF_MS / step))
                hi = min(local.size, k + int(MOMENT_HALF_MS / step) + 1)
                window = [f for f in frames[a:b] if start <= f["t"] <= end]
                window_scores = score[a:b][lo:hi]
                local[lo:hi] = 0
                if end - start < MIN_MOMENT_MS or not window:
                    continue
                bad = sum(1 for f in window if f.get("frozen") or float(f.get("brightness", 0.5)) < BLACK_LUMA)
                if bad / len(window) > 0.25:
                    continue
                top = np.sort(window_scores)[::-1][:max(1, window_scores.size // 2)] if window_scores.size else np.zeros(1)
                value = float(0.55 * top.mean() + 0.45 * score[a + k])
                peak_frame = frames[a + k]
                faces = [f["face"] for f in window if f.get("face")]
                focus_x = float(np.median([f.get("focus", [0.5, 0.5])[0] for f in window]))
                focus_y = float(np.median([f.get("focus", [0.5, 0.5])[1] for f in window]))
                face_box = None
                if faces:
                    box = np.median(np.array(faces, dtype=np.float64), axis=0)
                    face_box = [float(v) for v in box]
                signals = {
                    "motion": float(np.mean([f.get("motion", 0.0) for f in window])),
                    "audio": float(np.mean([f.get("audio", 0.0) for f in window])),
                    "faces": float(np.mean([f.get("faces", 0.0) for f in window])),
                    "sharpness": float(np.mean([f.get("sharpness", 0.0) for f in window])),
                    "aesthetic": float(np.mean([f.get("aesthetic", 0.0) for f in window])),
                    "brightness": float(np.mean([f.get("brightness", 0.0) for f in window])),
                }
                found.append(Moment(
                    id=f"s{source['index']}m{int(peak)}", source=int(source["index"]), kind="video",
                    start_ms=int(start), end_ms=int(end), peak_ms=int(peak), score=value, signals=signals,
                    focus=(focus_x, focus_y), face=face_box, signature=list(peak_frame.get("signature") or []),
                ))
                picked += 1
        found.sort(key=lambda m: m.score, reverse=True)
        moments.extend(found[:MAX_MOMENTS_PER_SOURCE])
    for source in sources:
        if source.get("kind") != "photo":
            continue
        photo = source.get("photo") or {}
        face = float(photo.get("faces", 0.0))
        value = 0.25 + 0.3 * float(photo.get("sharpness", 0.5)) + 0.25 * float(photo.get("aesthetic", 0.5)) + (0.2 if face > 0 else 0.0)
        moments.append(Moment(
            id=f"s{source['index']}photo", source=int(source["index"]), kind="photo",
            start_ms=0, end_ms=MAX_SHOT_MS * 2, peak_ms=0, score=min(1.0, value),
            signals={"sharpness": float(photo.get("sharpness", 0.5)), "aesthetic": float(photo.get("aesthetic", 0.5)), "faces": face},
            focus=tuple(photo.get("focus") or (0.5, 0.4)), face=photo.get("face"),
            signature=list(photo.get("signature") or []),
        ))
    moments.sort(key=lambda m: m.score, reverse=True)
    return moments


# ---------------------------------------------------------------- ranking

def similarity(a: Sequence[float], b: Sequence[float]) -> float:
    """0..1 look-alike score of two frame signatures (64 luma + 24 colour bins)."""
    if len(a) < 88 or len(b) < 88:
        return 0.0
    la, lb = np.asarray(a[:64]), np.asarray(b[:64])
    corr = float(np.dot(la - la.mean(), lb - lb.mean()) / (np.linalg.norm(la - la.mean()) * np.linalg.norm(lb - lb.mean()) + 1e-9))
    hist = float(np.minimum(np.asarray(a[64:88]), np.asarray(b[64:88])).sum())
    return float(np.clip(0.6 * max(0.0, corr) + 0.4 * hist, 0.0, 1.0))


def near_duplicate(a: Moment, b: Moment) -> bool:
    if a.id == b.id:
        return True
    if a.source == b.source and a.kind == "video" and abs(a.peak_ms - b.peak_ms) < SAME_SOURCE_GAP_MS:
        return True
    return similarity(a.signature, b.signature) >= DUPLICATE_SIMILARITY


def rank_moments(
    moments: Sequence[Moment],
    count: int,
    seed: int = 0,
    keep: Sequence[str] = (),
    exclude: Iterable[str] = (),
) -> list[Moment]:
    """Pick `count` moments: strong, not near-duplicates, spread across sources.

    `keep` ids are taken first (locked shots). Seed 0 is the deterministic best
    take; any other seed jitters scores for a different but still strong take.
    """
    excluded = set(exclude)
    by_id = {m.id: m for m in moments}
    picked: list[Moment] = [by_id[i] for i in keep if i in by_id]
    pool = [m for m in moments if m.id not in excluded and m.id not in {p.id for p in picked}]
    rng = random.Random(seed)
    jitter = 0.0 if seed == 0 else 0.22
    effective = {m.id: m.score * (1.0 + jitter * (2 * rng.random() - 1)) for m in pool}
    sources = sorted({m.source for m in moments})
    used: dict[int, int] = {}
    for m in picked:
        used[m.source] = used.get(m.source, 0) + 1
    def value(m: Moment, fair: float) -> float:
        look_alike = max((similarity(m.signature, p.signature) for p in picked), default=0.0)
        share = used.get(m.source, 0)
        v = effective[m.id] - 0.30 * look_alike - 0.22 * max(0.0, share - fair + 1) / max(1.0, fair)
        return v + (0.25 if share == 0 else 0.0)  # every input gets a shot before any input gets a third

    while len(picked) < count and pool:
        fair = (len(picked) + 1) / max(1, len(sources))
        strict = [m for m in pool if not any(near_duplicate(m, p) for p in picked)]
        if not strict:
            # Strict pool exhausted (e.g. a fixed camera where every moment looks
            # alike): a different moment that merely looks similar still beats
            # repeating one. Only true repeats (same take within 2.5 s) stay out.
            strict = [m for m in pool if not any(m.id == p.id or (m.source == p.source and m.kind == "video"
                      and abs(m.peak_ms - p.peak_ms) < SAME_SOURCE_GAP_MS) for p in picked)]
        if not strict:
            break
        best = max(strict, key=lambda m: value(m, fair))
        picked.append(best)
        pool.remove(best)
        used[best.source] = used.get(best.source, 0) + 1
    return picked


# ---------------------------------------------------------------- music

def music_structure(
    beats: Sequence[int],
    beat_energy: Sequence[float],
    beat_strength: Sequence[float],
) -> tuple[int, list[int], list[int]]:
    """Downbeat phase, phrase starts and drops from per-beat energy and onset strength.

    The phase whose beats carry the most onset strength is taken as the bar's
    "one". A drop is a bar whose energy jumps well above the two bars before it.
    Phrases open every four bars from the first downbeat, and at every drop.
    """
    n = len(beats)
    if n == 0:
        return 0, [], []
    strength = np.asarray(beat_strength, dtype=np.float64) if len(beat_strength) == n else np.ones(n)
    energy = np.asarray(beat_energy, dtype=np.float64) if len(beat_energy) == n else np.ones(n)
    phase = int(max(range(min(4, n)), key=lambda p: float(strength[p::4].mean()) if strength[p::4].size else 0.0))
    bars = [(i, float(energy[i:i + 4].mean())) for i in range(phase, n, 4)]
    drops: list[int] = []
    if len(bars) >= 3:
        level = float(np.percentile([e for _, e in bars], 55))
        for k in range(2, len(bars)):
            index, value = bars[k]
            before = (bars[k - 1][1] + bars[k - 2][1]) / 2
            if value >= level and value >= 1.22 * before + 0.03:
                if not drops or index - drops[-1] >= 8:
                    drops.append(index)
    phrases = sorted(set(list(range(phase, n, 16)) + drops))
    return phase, phrases, drops


def _beats_for(ms: float, period: float, low: int = 1) -> int:
    return max(low, int(round(ms / max(1.0, period))))


def plan_slots(grid: MusicGrid, target_ms: int, fps: int = FPS, punch: bool = True, ramp: bool = False) -> list[Slot]:
    """Shot positions on the output clock, every cut on a detected beat.

    - phrase starts (and the opening) hold longer
    - high-energy beats and the two bars after a drop cut faster
    - strong hits that open a drop/phrase shot get a punch-in (and a speed ramp if asked)
    - the montage ends on a downbeat when one is close to the target, else on a beat
    """
    beats = [int(b) for b in grid.beats]
    period = grid.period_ms or (60000.0 / grid.bpm if grid.bpm else 500.0)
    limit = min(int(target_ms), int(grid.duration_ms)) if grid.duration_ms else int(target_ms)
    usable = [i for i, b in enumerate(beats) if MIN_SHOT_MS <= b <= limit]
    if not usable:
        frames = int(round(limit * fps / 1000))
        return [Slot(0, 0, limit, 0, frames, -1, -1, "opening", 1.0, False)]
    # End: the last downbeat within one bar of the limit, else the last beat.
    last = usable[-1]
    for i in reversed(usable):
        if beats[last] - beats[i] > 4 * period + 1:
            break
        if grid.is_downbeat(i):
            last = i
            break
    energy = list(grid.energy) if len(grid.energy) == len(beats) else [0.5] * len(beats)
    strength = list(grid.strength) if len(grid.strength) == len(beats) else [0.5] * len(beats)
    high = float(np.percentile(energy[: last + 1], 60)) if energy else 1.0
    hit_level = float(np.percentile(strength[: last + 1], 85)) if strength else 1.0
    base = _beats_for(BASE_SHOT_MS, period)
    fast = max(_beats_for(MIN_SHOT_MS, period), base // 2)
    while fast * period < MIN_SHOT_MS:
        fast += 1
    phrase = min(_beats_for(PHRASE_SHOT_MS, period), max(base, _beats_for(MAX_SHOT_MS, period) - 1))
    anchors = set(grid.phrases) | set(grid.drops)
    after_drop = set()
    for d in grid.drops:
        after_drop.update(range(d, d + 8))
    slots: list[Slot] = []
    current = -1  # beat index at the slot start; -1 is t=0
    while True:
        start_ms = 0 if current < 0 else beats[current]
        e = energy[current] if current >= 0 else energy[usable[0]]
        if current < 0:
            kind, hold = "opening", phrase
        elif current in grid.drops or (current in after_drop):
            kind, hold = "drop", fast
        elif current in anchors:
            kind, hold = "phrase", phrase
        elif e >= high:
            kind, hold = "high", fast
        else:
            kind, hold = "low", base
        # Candidate cut: `hold` beats on, measured from the montage start for the opening.
        if current < 0:
            target = start_ms + hold * period
            nxt = min(usable, key=lambda i: abs(beats[i] - target))
        else:
            nxt = current + hold
        # Never run over a phrase start or a drop: they open a fresh shot.
        lo = usable[0] if current < 0 else current + 1
        for anchor in sorted(anchors):
            if lo < anchor < nxt and beats[anchor] - start_ms >= MIN_SHOT_MS:
                nxt = anchor
                break
        while nxt <= last and beats[nxt] - start_ms < MIN_SHOT_MS:
            nxt += 1
        if nxt > last or beats[last] - beats[min(nxt, last)] < MIN_SHOT_MS:
            nxt = last
        hit = current >= 0 and strength[current] >= hit_level
        end_ms = beats[nxt]
        slots.append(Slot(
            index=len(slots), start_ms=start_ms, end_ms=end_ms,
            start_frame=int(round(start_ms * fps / 1000)), end_frame=int(round(end_ms * fps / 1000)),
            start_beat=current, end_beat=nxt, kind=kind, energy=round(float(e), 4), hit=bool(hit),
            punch=bool(punch and hit and kind in ("drop", "phrase", "high")),
            ramp=bool(ramp and hit and kind in ("drop", "phrase") and end_ms - start_ms >= 900),
        ))
        if nxt >= last:
            break
        current = nxt
    return slots


SLOT_IMPORTANCE = {"drop": 1.0, "opening": 0.95, "phrase": 0.8, "high": 0.55, "low": 0.35}


def assign_moments(slots: Sequence[Slot], ranked: Sequence[Moment], locks: Optional[dict[int, str]] = None,
                   moments: Sequence[Moment] = ()) -> list[Optional[str]]:
    """Moment id per slot: strongest moments on drops, the opening, phrases and the ending.

    Neighbouring slots avoid the same source and look-alikes when the pool
    allows. With fewer moments than slots, moments repeat (render takes a
    different part of the window each time).
    """
    locks = dict(locks or {})
    by_id = {m.id: m for m in list(moments) + list(ranked)}
    order = sorted(range(len(slots)), key=lambda i: (
        -(SLOT_IMPORTANCE.get(slots[i].kind, 0.3) + (0.3 if i == len(slots) - 1 else 0.0) + 0.1 * slots[i].hit), i))
    result: list[Optional[str]] = [None] * len(slots)
    used: set[str] = set()
    for i, moment_id in locks.items():
        if 0 <= i < len(slots) and moment_id in by_id:
            result[i] = moment_id
            used.add(moment_id)
    queue = [m for m in ranked if m.id not in used]
    uses: dict[str, int] = {m: 1 for m in used}
    for i in order:
        if result[i] is not None:
            continue
        neighbours = [by_id[result[j]] for j in (i - 1, i + 1) if 0 <= j < len(slots) and result[j] in by_id]
        candidates = [m for m in queue if m.id not in used]
        if not candidates:
            # Pool exhausted: repeat, least-used first, never next to itself.
            pool = sorted({m.id: m for m in list(ranked) + list(moments)}.values(), key=lambda m: (uses.get(m.id, 0), -m.score))
            candidates = [m for m in pool if all(m.id != n.id for n in neighbours)] or pool
        if not candidates:
            continue

        def fits(m: Moment) -> bool:
            return all(m.source != n.source and not near_duplicate(m, n) for n in neighbours)

        def soft(m: Moment) -> bool:
            return all(not near_duplicate(m, n) for n in neighbours)

        choice = next((m for m in candidates if fits(m)), None) or next((m for m in candidates if soft(m)), None) or candidates[0]
        result[i] = choice.id
        used.add(choice.id)
        uses[choice.id] = uses.get(choice.id, 0) + 1
    return result


def source_window(moment: Moment, slot: Slot, source_duration_ms: int, repeat: int = 0, fps: int = FPS) -> dict[str, Any]:
    """Where a shot reads its source, and how fast.

    Normal shots play at 1x around the peak (40 % before it). A ramp plays 1x up
    to the hit, then 0.5x after it. A repeated moment shifts along its window.
    """
    out_ms = slot.frames * 1000 / fps
    if moment.kind == "photo":
        return {"src_start_ms": 0, "src_ms": int(round(out_ms)), "ramp_at_ms": None, "speed_after": 1.0}
    if slot.ramp:
        before, after_out = out_ms * 0.4, out_ms * 0.6
        src_ms = before + after_out * 0.5
        start = moment.peak_ms - before
    else:
        src_ms = out_ms
        start = moment.peak_ms - 0.4 * src_ms
    if repeat:
        start += repeat * src_ms * 0.85 * (1 if repeat % 2 else -1)
    lo = 0.0
    hi = max(0.0, float(source_duration_ms) - src_ms - 1000.0 / fps)
    start = float(np.clip(start, lo, hi))
    return {"src_start_ms": int(round(start)), "src_ms": int(round(src_ms)),
            "ramp_at_ms": int(round(out_ms * 0.4)) if slot.ramp else None, "speed_after": 0.5 if slot.ramp else 1.0}


def crop_box(moment: Moment, src_w: int, src_h: int, aspect: str) -> list[int]:
    """Largest crop of the target aspect, keeping the subject centred.

    With faces the eye line sits on the upper third and the whole face group
    stays inside when it fits (the same composition rule as Stills' smart crops).
    """
    out_w, out_h = ASPECTS[aspect]
    ratio = out_w / out_h
    cw = min(float(src_w), src_h * ratio)
    ch = cw / ratio
    fx, fy = moment.focus
    x = fx * src_w - cw / 2
    if moment.face:
        left, top, w, h = moment.face
        eye_y = (top + h * 0.38) * src_h
        y = eye_y - ch / 3
        if w * src_w <= cw:
            x = min(max(x, (left + w) * src_w - cw), left * src_w)
        if h * src_h <= ch:
            y = min(max(y, (top + h) * src_h - ch), top * src_h)
    else:
        y = fy * src_h - ch / 2
    x = float(np.clip(x, 0, src_w - cw))
    y = float(np.clip(y, 0, src_h - ch))
    even = lambda v: int(v) // 2 * 2
    return [even(x), even(y), even(cw), even(ch)]


def make_plan(
    analysis: dict[str, Any],
    grid: MusicGrid,
    target_ms: int,
    aspect: str = "9:16",
    seed: int = 0,
    punch: bool = True,
    ramp: bool = False,
    locks: Optional[dict[int, str]] = None,
    slots: Optional[list[Slot]] = None,
    alternatives: int = 12,
) -> dict[str, Any]:
    """A full montage plan: slots on beats, a moment per slot, crops and source windows."""
    if aspect not in ASPECTS:
        raise ValueError("Unsupported aspect")
    sources = analysis["sources"]
    moments = [Moment.from_dict(m) for m in analysis["moments"]]
    by_id = {m.id: m for m in moments}
    slots = slots or plan_slots(grid, target_ms, punch=punch, ramp=ramp)
    locks = {int(k): v for k, v in (locks or {}).items() if v in by_id}
    ranked = rank_moments(moments, len(slots), seed=seed, keep=list(locks.values()))
    assigned = assign_moments(slots, ranked, locks, moments)
    seen: dict[str, int] = {}
    shots = []
    for slot, moment_id in zip(slots, assigned):
        if moment_id is None:
            continue
        moment = by_id[moment_id]
        repeat = seen.get(moment_id, 0)
        seen[moment_id] = repeat + 1
        info = sources[moment.source]
        shots.append(shot_record(slot, moment, info, aspect, repeat, locked=slot.index in locks))
    chosen = {s["moment"] for s in shots}
    extra = [m.id for m in rank_moments(moments, len(chosen) + alternatives, seed=seed, keep=list(chosen)) if m.id not in chosen]
    total_frames = slots[-1].end_frame if slots else 0
    return {
        "version": 1,
        "aspect": aspect,
        "fps": FPS,
        "size": list(ASPECTS[aspect]),
        "seed": seed,
        "target_ms": int(target_ms),
        "duration_ms": int(round(total_frames * 1000 / FPS)),
        "frames": total_frames,
        "music": {"bpm": grid.bpm, "period_ms": grid.period_ms, "beats": [b for b in grid.beats if b <= (slots[-1].end_ms if slots else 0)],
                  "downbeat_phase": grid.downbeat_phase, "drops": grid.drops, "phrases": grid.phrases},
        "shots": shots,
        "alternatives": extra,
    }


def shot_record(slot: Slot, moment: Moment, info: dict[str, Any], aspect: str, repeat: int = 0, locked: bool = False) -> dict[str, Any]:
    window = source_window(moment, slot, int(info.get("duration_ms", 0)), repeat)
    data = slot.to_dict()
    data["slot_kind"] = data.pop("kind")
    return {
        **data,
        "moment": moment.id,
        "source": moment.source,
        "kind": moment.kind,
        "crop": crop_box(moment, int(info["width"]), int(info["height"]), aspect),
        "locked": locked,
        "score": round(moment.score, 4),
        **window,
    }


def retime_shots(plan: dict[str, Any], analysis: dict[str, Any]) -> dict[str, Any]:
    """Recompute source windows and crops after the review screen changed shots.

    The review may swap moments, reorder them across slots or remove a slot
    (its time joins the previous shot, so every cut stays on a beat).
    """
    moments = {m["id"]: Moment.from_dict(m) for m in analysis["moments"]}
    sources = analysis["sources"]
    shots = [s for s in plan["shots"] if s.get("moment") in moments]
    merged: list[dict[str, Any]] = []
    for shot in shots:
        if merged and merged[-1]["end_frame"] != shot["start_frame"]:
            # A removed slot left a gap: the previous shot holds to this cut.
            merged[-1]["end_frame"] = shot["start_frame"]
            merged[-1]["end_ms"] = shot["start_ms"]
        merged.append(dict(shot))
    if merged and merged[0]["start_frame"] != 0:
        merged[0]["start_frame"], merged[0]["start_ms"] = 0, 0
    seen: dict[str, int] = {}
    out = []
    for index, shot in enumerate(merged):
        moment = moments[shot["moment"]]
        repeat = seen.get(moment.id, 0)
        seen[moment.id] = repeat + 1
        slot = Slot(index, shot["start_ms"], shot["end_ms"], shot["start_frame"], shot["end_frame"],
                    shot.get("start_beat", -1), shot.get("end_beat", -1), shot_kind(shot),
                    float(shot.get("energy", 0.5)), bool(shot.get("hit")), bool(shot.get("punch")), bool(shot.get("ramp")))
        out.append(shot_record(slot, moment, sources[moment.source], plan["aspect"], repeat, bool(shot.get("locked"))))
    result = dict(plan)
    result["shots"] = out
    result["frames"] = out[-1]["end_frame"] if out else 0
    result["duration_ms"] = int(round(result["frames"] * 1000 / plan.get("fps", FPS)))
    return result


def shot_kind(shot: dict[str, Any]) -> str:
    """The slot kind of a shot record (shot["kind"] holds the moment kind)."""
    return str(shot.get("slot_kind") or "low")


def beat_offsets(cut_frames: Sequence[int], beats_ms: Sequence[int], fps: int = FPS) -> list[float]:
    """Signed distance in frames from each cut to the nearest beat."""
    out = []
    for frame in cut_frames:
        t = frame * 1000 / fps
        nearest = min(beats_ms, key=lambda b: abs(b - t)) if beats_ms else t
        out.append(round((t - nearest) * fps / 1000, 3))
    return out


def clamp_target(target_ms: int, sound_ms: int) -> int:
    """The output length: the chosen target, never longer than the sound."""
    if target_ms <= 0:
        return int(sound_ms)
    return int(min(target_ms, sound_ms)) if sound_ms > 0 else int(target_ms)


def describe(plan: dict[str, Any]) -> str:
    kinds: dict[str, int] = {}
    for s in plan.get("shots", []):
        kinds[shot_kind(s)] = kinds.get(shot_kind(s), 0) + 1
    return f"{len(plan.get('shots', []))} shots, {plan.get('duration_ms', 0) / 1000:.1f}s, " + ", ".join(f"{k} {v}" for k, v in sorted(kinds.items()))


__all__ = [
    "ASPECTS", "FPS", "Moment", "MusicGrid", "Slot", "assign_moments", "beat_offsets", "build_moments",
    "clamp_target", "crop_box", "frame_scores", "make_plan", "music_structure", "near_duplicate",
    "plan_slots", "rank_moments", "retime_shots", "similarity", "source_window",
]
