"""Montage analysis: local per-frame signals for each input and the music's beat grid.

Reuses the highlight-intelligence signal layer (`visual_features.analyse_frame`:
scene change, optical-flow motion, sharpness, colourfulness, exposure,
aesthetic), the Stills face detector (YuNet via `photo_analysis.detect_faces`)
and the Sounds beat detector (`beat_detection`), so the montage ranks the same
evidence the clip pipeline does. Nothing here calls a provider.

Long sources (over LONG_SOURCE_MS) are sampled in evenly spaced windows so a
40-minute video costs a few minutes, not a full decode.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import subprocess
import threading
from typing import Any, Callable, Optional

import numpy as np

from clip_engine.services.media_process import media_child_env
from clip_engine.services.montage_plan import MusicGrid, music_structure
from clip_engine.services.visual_features import Frame, analyse_frame, read_exact

logger = logging.getLogger(__name__)

try:  # pragma: no cover - import guard
    import cv2
except Exception:  # noqa: BLE001
    cv2 = None  # type: ignore[assignment]

ANALYSIS_FPS = 4.0
ANALYSIS_WIDTH = 320
LONG_SOURCE_MS = 5 * 60 * 1000
WINDOW_MS = 4000
MAX_WINDOWS = 150
FACE_EVERY = 2           # run the face detector on every 2nd analysis frame
AUDIO_RATE = 8000
CACHE_VERSION = 3
PHOTO_EXTENSIONS = (".jpg", ".jpeg", ".png", ".webp")


class Cancelled(Exception):
    pass


class Canceller:
    """Shared flag plus the running child, so SIGTERM stops FFmpeg at once."""

    def __init__(self) -> None:
        self.flag = threading.Event()
        self.child: Optional[subprocess.Popen] = None

    def cancel(self) -> None:
        self.flag.set()
        child = self.child
        if child is not None:
            try:
                child.kill()
            except OSError:
                pass

    def check(self) -> None:
        if self.flag.is_set():
            raise Cancelled()


NO_CANCEL = Canceller()


# ------------------------------------------------------------------ probing

def probe(path: str) -> dict[str, Any]:
    """Display size (rotation applied), duration and audio presence."""
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries",
         "format=duration:stream=codec_type,width,height:stream_side_data=rotation",
         "-of", "json", path],
        capture_output=True, text=True, timeout=60, env=media_child_env(),
    )
    if out.returncode != 0:
        raise ValueError("unreadable")
    data = json.loads(out.stdout or "{}")
    video = next((s for s in data.get("streams", []) if s.get("codec_type") == "video"), None)
    if not video or not video.get("width"):
        raise ValueError("no_video")
    width, height = int(video["width"]), int(video["height"])
    rotation = 0
    for side in video.get("side_data_list", []) or []:
        if "rotation" in side:
            rotation = int(side["rotation"])
    if abs(rotation) % 180 == 90:
        width, height = height, width
    duration = float(data.get("format", {}).get("duration") or 0.0)
    has_audio = any(s.get("codec_type") == "audio" for s in data.get("streams", []))
    return {"width": width, "height": height, "duration_ms": int(duration * 1000), "has_audio": has_audio}


def file_key(path: str) -> str:
    stat = os.stat(path)
    raw = f"{CACHE_VERSION}|{os.path.realpath(path)}|{stat.st_size}|{int(stat.st_mtime)}"
    return hashlib.sha256(raw.encode()).hexdigest()[:24]


# ------------------------------------------------------------------ frames

def _signature(rgb: np.ndarray, luma: np.ndarray) -> list[float]:
    """64 z-scored luma cells + 24 colour bins (8 per channel), for look-alike checks."""
    h, w = luma.shape
    cells = luma[: h - h % 8, : w - w % 8].reshape(8, h // 8, 8, w // 8).mean(axis=(1, 3)).ravel()
    cells = (cells - cells.mean()) / (cells.std() + 1e-6)
    hist = []
    for c in range(3):
        counts, _ = np.histogram(rgb[:, :, c], bins=8, range=(0, 256))
        hist.extend(counts / max(1, counts.sum()) / 3)
    return [float(v) for v in cells] + [float(v) for v in hist]


def _saliency_focus(luma: np.ndarray) -> tuple[float, float]:
    """Centre of edge energy, pulled 40 % toward the frame centre."""
    gy, gx = np.gradient(luma.astype(np.float32))
    energy = np.hypot(gx, gy)
    energy = np.where(energy > np.percentile(energy, 80), energy, 0)
    total = float(energy.sum())
    if total <= 1e-6:
        return 0.5, 0.5
    h, w = luma.shape
    ys, xs = np.mgrid[0:h, 0:w]
    cx = float((energy * xs).sum() / total / w)
    cy = float((energy * ys).sum() / total / h)
    return 0.6 * cx + 0.4 * 0.5, 0.6 * cy + 0.4 * 0.5


class FaceFinder:
    def __init__(self) -> None:
        self.detector = None
        self.size = (0, 0)
        if cv2 is None:
            return
        try:
            from clip_engine.services.photo_analysis import _model_path
            self.model = _model_path()
            if not os.path.exists(self.model):
                self.model = None
        except Exception:  # noqa: BLE001
            self.model = None

    def find(self, rgb: np.ndarray) -> list[tuple[float, float, float, float, float]]:
        """Faces as (x, y, w, h, score) in 0..1 of the frame."""
        if cv2 is None or not getattr(self, "model", None):
            return []
        h, w = rgb.shape[:2]
        # Upscale small analysis frames: YuNet misses faces under ~20 px.
        scale = 2 if max(w, h) < 700 else 1
        image = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
        if scale > 1:
            image = cv2.resize(image, (w * scale, h * scale), interpolation=cv2.INTER_LINEAR)
        size = (image.shape[1], image.shape[0])
        if self.detector is None or self.size != size:
            self.detector = cv2.FaceDetectorYN.create(self.model, "", size, 0.72, 0.3, 20)
            self.size = size
        from clip_engine.services.photo_analysis import detect_faces
        faces = detect_faces(image, self.detector)
        out = []
        for f in faces:
            if f.w * f.h < 0.0012 * size[0] * size[1]:
                continue
            out.append((f.x / size[0], f.y / size[1], f.w / size[0], f.h / size[1], f.score))
        return out


def _stream_frames(path: str, width: int, height: int, start_ms: int, length_ms: Optional[int],
                   canceller: Canceller) -> Any:
    command = ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error"]
    if start_ms > 0:
        command += ["-ss", f"{start_ms / 1000:.3f}"]
    command += ["-i", path]
    if length_ms:
        command += ["-t", f"{length_ms / 1000:.3f}"]
    command += ["-an", "-sn", "-dn", "-vf", f"fps={ANALYSIS_FPS},scale={width}:{height}:flags=area",
                "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"]
    process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                               stderr=subprocess.DEVNULL, env=media_child_env())
    canceller.child = process
    size = width * height * 3
    index = 0
    try:
        assert process.stdout is not None
        while True:
            canceller.check()
            data = read_exact(process.stdout, size)
            if data is None or len(data) < size:
                break
            rgb = np.frombuffer(data, dtype=np.uint8).reshape(height, width, 3)
            luma = rgb[:, :, 0] * 0.299 + rgb[:, :, 1] * 0.587 + rgb[:, :, 2] * 0.114
            yield Frame(t_ms=int(start_ms + index * 1000 / ANALYSIS_FPS), rgb=rgb, luma=luma.astype(np.float32))
            index += 1
    finally:
        canceller.child = None
        try:
            process.kill()
        except OSError:
            pass
        process.wait()


def _audio_envelope(path: str, duration_ms: int, canceller: Canceller) -> Optional[np.ndarray]:
    """RMS per 250 ms of the first audio stream, or None without audio."""
    command = ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-i", path, "-map", "0:a:0?",
               "-vn", "-ac", "1", "-ar", str(AUDIO_RATE), "-f", "s16le", "pipe:1"]
    process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                               stderr=subprocess.DEVNULL, env=media_child_env())
    canceller.child = process
    try:
        data = bytearray()
        assert process.stdout is not None
        while chunk := process.stdout.read(1 << 20):
            canceller.check()
            data.extend(chunk)
            if len(data) > (duration_ms / 1000 + 5) * AUDIO_RATE * 2:
                break
    finally:
        canceller.child = None
        try:
            process.kill()
        except OSError:
            pass
        process.wait()
    pcm = np.frombuffer(bytes(data[: len(data) // 2 * 2]), dtype="<i2").astype(np.float32) / 32768
    hop = AUDIO_RATE // 4
    if pcm.size < hop * 2:
        return None
    count = pcm.size // hop
    rms = np.sqrt((pcm[: count * hop].reshape(count, hop) ** 2).mean(axis=1))
    if float(rms.max()) < 1e-4:
        return None
    return rms


def analysis_windows(duration_ms: int) -> list[tuple[int, Optional[int]]]:
    """Whole-file pass for short sources; evenly spaced windows for long ones."""
    if duration_ms <= LONG_SOURCE_MS:
        return [(0, None)]
    count = min(MAX_WINDOWS, max(1, duration_ms // 15000))
    span = duration_ms - WINDOW_MS - 1000
    return [(int(1000 + span * (i + 0.5) / count), WINDOW_MS) for i in range(count)]


def analyze_video(path: str, index: int, canceller: Canceller = NO_CANCEL,
                  progress: Optional[Callable[[float], None]] = None) -> dict[str, Any]:
    info = probe(path)
    width = ANALYSIS_WIDTH if info["width"] >= info["height"] else int(ANALYSIS_WIDTH * 0.75)
    height = max(16, int(round(width * info["height"] / info["width"] / 2)) * 2)
    width = int(width) // 2 * 2
    rms = _audio_envelope(path, info["duration_ms"], canceller) if info["has_audio"] else None
    windows = analysis_windows(info["duration_ms"])
    total_frames = sum(((length or info["duration_ms"]) / 1000 * ANALYSIS_FPS) for _, length in windows)
    faces = FaceFinder()
    frames: list[dict[str, Any]] = []
    done = 0
    last_face: list = []
    for start, length in windows:
        previous = None
        for count, frame in enumerate(_stream_frames(path, width, height, start, length, canceller)):
            sample = analyse_frame(frame, previous)
            frozen = previous is not None and sample.scene < 0.0012 and sample.motion < 0.002
            previous = frame.luma
            if count % FACE_EVERY == 0:
                last_face = faces.find(frame.rgb)
            found = last_face
            area = float(sum(f[2] * f[3] for f in found))
            if found:
                weights = np.array([f[2] * f[3] for f in found])
                fx = float(np.average([f[0] + f[2] / 2 for f in found], weights=weights))
                fy = float(np.average([f[1] + f[3] / 2 for f in found], weights=weights))
                left = min(f[0] for f in found)
                top = min(f[1] for f in found)
                box = [left, top, max(f[0] + f[2] for f in found) - left, max(f[1] + f[3] for f in found) - top]
                focus = (fx, fy)
            else:
                box = None
                focus = _saliency_focus(frame.luma)
            audio = 0.0
            if rms is not None:
                k = min(rms.size - 1, int(frame.t_ms / 250))
                audio = float(rms[max(0, k - 1): k + 2].mean())
            frames.append({
                "t": frame.t_ms, "scene": round(sample.scene if count else 0.0, 5), "motion": round(sample.motion, 5),
                "sharpness": round(sample.sharpness, 4), "aesthetic": round(sample.aesthetic, 4),
                "brightness": round(sample.brightness, 4), "audio": round(audio, 5), "faces": round(area, 5),
                "face": [round(v, 4) for v in box] if box else None, "focus": [round(focus[0], 4), round(focus[1], 4)],
                "frozen": bool(frozen), "signature": [round(v, 4) for v in _signature(frame.rgb, frame.luma)],
            })
            done += 1
            if progress and done % 20 == 0:
                progress(min(0.99, done / max(1.0, total_frames)))
    if not frames:
        raise ValueError("no_frames")
    if progress:
        progress(1.0)
    return {"index": index, "kind": "video", "path": path, **info, "step_ms": int(1000 / ANALYSIS_FPS),
            "has_audio": rms is not None, "sampled": len(windows) > 1, "frames": frames}


def analyze_photo(path: str, index: int, cache_dir: str) -> dict[str, Any]:
    """Faces, focus and quality of a still, plus an upright render copy (EXIF applied)."""
    if cv2 is None:
        raise ImportError("OpenCV is not available")
    from clip_engine.services.photo_analysis import detect_faces, load_image
    data = np.fromfile(path, dtype=np.uint8)
    full = cv2.imdecode(data, cv2.IMREAD_COLOR) if data.size else None
    if full is None:
        raise ValueError("unreadable")
    fh, fw = full.shape[:2]
    scale = min(1.0, 2400 / max(fw, fh))
    if scale < 1.0:
        full = cv2.resize(full, (max(2, int(fw * scale)) // 2 * 2, max(2, int(fh * scale)) // 2 * 2), interpolation=cv2.INTER_AREA)
    fh, fw = full.shape[:2]
    render_path = os.path.join(cache_dir, f"{file_key(path)}.jpg")
    cv2.imwrite(render_path, full, [cv2.IMWRITE_JPEG_QUALITY, 93])
    image = load_image(render_path)
    h, w = image.shape[:2]
    rgb = cv2.cvtColor(image, cv2.COLOR_BGR2RGB)
    small = cv2.resize(rgb, (ANALYSIS_WIDTH, max(16, int(ANALYSIS_WIDTH * h / w))), interpolation=cv2.INTER_AREA)
    luma = (small[:, :, 0] * 0.299 + small[:, :, 1] * 0.587 + small[:, :, 2] * 0.114).astype(np.float32)
    sample = analyse_frame(Frame(0, small, luma), None)
    faces = detect_faces(image)
    face_box = None
    if faces:
        left = min(f.x for f in faces) / w
        top = min(f.y for f in faces) / h
        face_box = [left, top, max(f.x + f.w for f in faces) / w - left, max(f.y + f.h for f in faces) / h - top]
        focus = (face_box[0] + face_box[2] / 2, face_box[1] + face_box[3] / 2)
    else:
        focus = _saliency_focus(luma)
    return {"index": index, "kind": "photo", "path": path, "render_path": render_path, "width": fw, "height": fh,
            "duration_ms": 0, "has_audio": False,
            "photo": {"sharpness": sample.sharpness, "aesthetic": sample.aesthetic,
                      "faces": float(sum(f.w * f.h for f in faces) / (w * h)) if faces else 0.0,
                      "face": face_box, "focus": list(focus), "signature": _signature(small, luma)}}


def analyze_source(path: str, index: int, cache_dir: str, canceller: Canceller = NO_CANCEL,
                   progress: Optional[Callable[[float], None]] = None) -> dict[str, Any]:
    """Analysis of one input, cached by file identity."""
    os.makedirs(cache_dir, exist_ok=True)
    cache = os.path.join(cache_dir, f"{file_key(path)}.json")
    if os.path.isfile(cache):
        try:
            with open(cache, encoding="utf-8") as handle:
                data = json.load(handle)
            data["index"] = index
            if data.get("kind") == "photo" and not os.path.isfile(data.get("render_path", "")):
                raise ValueError("stale")
            if progress:
                progress(1.0)
            return data
        except (OSError, ValueError):
            pass
    if path.lower().endswith(PHOTO_EXTENSIONS):
        data = analyze_photo(path, index, cache_dir)
    else:
        data = analyze_video(path, index, canceller, progress)
    tmp = f"{cache}.tmp"
    with open(tmp, "w", encoding="utf-8") as handle:
        json.dump(data, handle)
    os.replace(tmp, cache)
    return data


# ------------------------------------------------------------------ music

def refine_beats(lattice: list[int], flux: np.ndarray, hop_ms: float, period_ms: float,
                 duration_ms: int) -> list[int]:
    """Move each lattice beat onto its own onset.

    The tempo lattice is one period and one phase for the whole track, so a
    tempo that is off by a fraction of a BPM drifts by several frames over 30 s.
    Each beat snaps to the strongest onset peak within ±18 % of a period
    (parabolic sub-hop peak); beats without a clear onset follow the running
    median drift of their neighbours, so the grid stays evenly spaced.
    """
    if not lattice or flux.size < 3:
        return list(lattice)
    radius = max(1, int(round(0.18 * period_ms / hop_ms)))
    level = float(np.percentile(flux, 60))
    recent: list[float] = []
    refined: list[int] = []
    for beat in lattice:
        # Follow the drift seen on the last few beats, so a slightly wrong tempo
        # cannot walk the search window off the music.
        drift = float(np.median(recent[-4:])) if recent else 0.0
        centre = int(round((beat + drift) / hop_ms))
        lo, hi = max(1, centre - radius), min(flux.size - 1, centre + radius + 1)
        best, best_value = None, level
        for i in range(lo, hi):
            if flux[i] >= flux[i - 1] and flux[i] > flux[i + 1] and flux[i] > best_value:
                best, best_value = i, float(flux[i])
        if best is None:
            at = beat + drift
        else:
            a, b, c = float(flux[best - 1]), float(flux[best]), float(flux[best + 1])
            den = a - 2 * b + c
            delta = max(-0.5, min(0.5, 0.5 * (a - c) / den)) if den else 0.0
            at = (best + delta) * hop_ms
            recent.append(at - beat)
        at_ms = int(round(min(max(0.0, at), float(duration_ms))))
        if refined and at_ms - refined[-1] < 0.5 * period_ms:
            continue
        refined.append(at_ms)
    return refined


def analyze_music(path: str, limit_ms: int = 600000) -> MusicGrid:
    """Beats (same detector as Sounds), per-beat energy and strength, downbeats, phrases, drops."""
    from clip_engine.services.beat_detection import SAMPLE_RATE, decode_audio, onset_envelope, tempo_grid
    pcm = decode_audio(path, 0, limit_ms)
    duration_ms = int(len(pcm) / SAMPLE_RATE * 1000)
    flux, hop_ms = onset_envelope(pcm)
    period, offset, bpm = tempo_grid(flux, hop_ms)
    beats: list[int] = []
    index = float(offset)
    while index < len(flux):
        at = int(round(int(round(index)) * hop_ms))
        if at > duration_ms:
            break
        if not beats or at > beats[-1]:
            beats.append(at)
        index += period
    period_ms = float(period * hop_ms)
    beats = refine_beats(beats, flux, hop_ms, period_ms, duration_ms)
    # Per-beat loudness (RMS over the beat) and onset strength at the beat.
    hop = int(SAMPLE_RATE * hop_ms / 1000)
    frames = len(pcm) // hop
    rms = np.sqrt((pcm[: frames * hop].reshape(frames, hop) ** 2).mean(axis=1))
    energy, strength = [], []
    for i, b in enumerate(beats):
        lo = int(b / hop_ms)
        hi = int((beats[i + 1] if i + 1 < len(beats) else b + period_ms) / hop_ms)
        energy.append(float(rms[lo:max(lo + 1, hi)].mean()) if lo < rms.size else 0.0)
        k = min(len(flux) - 1, lo)
        strength.append(float(flux[max(0, k - 2): k + 3].max()) if len(flux) else 0.0)
    top = max(energy) if energy else 1.0
    energy = [round(e / top, 4) if top > 0 else 0.0 for e in energy]
    peak = max(strength) if strength else 1.0
    strength = [round(s / peak, 4) if peak > 0 else 0.0 for s in strength]
    phase, phrases, drops = music_structure(beats, energy, strength)
    return MusicGrid(duration_ms=duration_ms, beats=beats, bpm=float(bpm), period_ms=round(period_ms, 3),
                     downbeat_phase=phase, energy=energy, strength=strength, drops=drops, phrases=phrases)


def thumbnail(path: str, kind: str, at_ms: int, out_path: str, width: int = 320) -> Optional[str]:
    """A small JPEG of a moment for the review timeline."""
    if kind == "photo":
        command = ["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", path, "-vf", f"scale={width}:-2", "-frames:v", "1", out_path]
    else:
        command = ["ffmpeg", "-nostdin", "-v", "error", "-y", "-ss", f"{max(0, at_ms) / 1000:.3f}", "-i", path,
                   "-vf", f"scale={width}:-2", "-frames:v", "1", "-q:v", "5", out_path]
    result = subprocess.run(command, capture_output=True, timeout=60, env=media_child_env())
    return out_path if result.returncode == 0 and os.path.isfile(out_path) else None
