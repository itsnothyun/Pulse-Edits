"""Cheap per-frame visual features and shot segmentation.

One decode, small frames, no provider calls. OpenCV is used for dense flow
when available; a NumPy fallback keeps the layer working on minimal installs.
"""

from __future__ import annotations

import logging
import os
import subprocess
import time
from dataclasses import dataclass
from typing import Iterator, Optional

import numpy as np

from clip_engine.services.event_model import Shot, VisualSample
from clip_engine.services.media_process import media_child_env

logger = logging.getLogger(__name__)

ANALYSIS_WIDTH = 320
DEFAULT_FPS = 4.0
SCENE_CUT_THRESHOLD = 0.32
MIN_SHOT_MS = 500
MOVING_CAMERAS = {"pan", "tilt", "zoom_in", "zoom_out", "dolly", "handheld"}

try:  # pragma: no cover - exercised by import on installs with/without OpenCV
    import cv2
except Exception:  # noqa: BLE001 - a missing OpenCV must not break the engine
    cv2 = None  # type: ignore[assignment]


@dataclass
class Frame:
    t_ms: int
    rgb: np.ndarray
    luma: np.ndarray


def scaled_height(width: int, height: int, target_width: int = ANALYSIS_WIDTH) -> int:
    if width <= 0 or height <= 0:
        return 180
    value = int(round(target_width * height / width / 2)) * 2
    return max(2, value)


def read_exact(stream, size: int) -> Optional[bytes]:
    buffer = bytearray(size)
    view = memoryview(buffer)
    filled = 0
    while filled < size:
        chunk = stream.read(size - filled)
        if not chunk:
            return None if filled == 0 else bytes(buffer[:filled])
        view[filled:filled + len(chunk)] = chunk
        filled += len(chunk)
    return bytes(buffer)


def iter_frames(
    video_path: str,
    frame_width: int,
    frame_height: int,
    fps: float = DEFAULT_FPS,
    start_ms: int = 0,
    end_ms: Optional[int] = None,
    deadline_seconds: float = 900.0,
) -> Iterator[Frame]:
    """Decode small RGB frames once, at `fps`, between source times."""
    if frame_width <= 0 or frame_height <= 0:
        return
    frame_size = frame_width * frame_height * 3
    command = ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error"]
    if start_ms > 0:
        command += ["-ss", f"{start_ms / 1000:.3f}"]
    if end_ms is not None and end_ms > start_ms:
        command += ["-t", f"{(end_ms - start_ms) / 1000:.3f}"]
    command += [
        "-i", video_path, "-an",
        "-vf", f"fps={fps},scale={frame_width}:{frame_height}",
        "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1",
    ]
    started = time.monotonic()
    try:
        process = subprocess.Popen(
            command,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            env=media_child_env(),
        )
    except OSError as exc:
        logger.warning("Frame stream could not start: %s", exc)
        return
    index = 0
    try:
        assert process.stdout is not None
        while time.monotonic() - started < deadline_seconds:
            data = read_exact(process.stdout, frame_size)
            if data is None or len(data) < frame_size:
                break
            rgb = np.frombuffer(data, dtype=np.uint8).reshape(frame_height, frame_width, 3)
            luma = (
                rgb[:, :, 0].astype(np.float32) * 0.299
                + rgb[:, :, 1].astype(np.float32) * 0.587
                + rgb[:, :, 2].astype(np.float32) * 0.114
            )
            yield Frame(
                t_ms=int(start_ms + index * 1000 / fps),
                rgb=rgb,
                luma=luma,
            )
            index += 1
    finally:
        try:
            process.kill()
        except OSError:
            pass
        try:
            process.wait(timeout=5)
        except (OSError, subprocess.TimeoutExpired):
            pass


def _hasler_colorfulness(rgb: np.ndarray) -> float:
    red = rgb[:, :, 0].astype(np.float32)
    green = rgb[:, :, 1].astype(np.float32)
    blue = rgb[:, :, 2].astype(np.float32)
    rg = red - green
    yb = 0.5 * (red + green) - blue
    std = float(np.sqrt(rg.std() ** 2 + yb.std() ** 2))
    mean = float(np.sqrt(rg.mean() ** 2 + yb.mean() ** 2))
    return min(1.0, (std + 0.3 * mean) / 110.0)


def _sharpness(luma: np.ndarray) -> float:
    if cv2 is not None:
        variance = float(cv2.Laplacian(luma, cv2.CV_32F).var())
    else:
        gy, gx = np.gradient(luma)
        variance = float(np.mean(gx * gx + gy * gy))
    return min(1.0, float(np.log1p(variance) / np.log1p(2000.0)))


def _brightness_score(mean: float) -> float:
    # Well-exposed footage sits around mid-grey; fully clipped frames score low.
    return float(np.clip(1.0 - abs(mean - 0.55) / 0.55, 0.0, 1.0))


def _flow(gray: np.ndarray, previous: Optional[np.ndarray]) -> tuple[float, float, float, float, float]:
    """Return (flow_x, flow_y, magnitude, zoom, direction_consistency)."""
    if cv2 is None or previous is None:
        return 0.0, 0.0, 0.0, 0.0, 0.0
    small = cv2.resize(gray, (160, 90), interpolation=cv2.INTER_AREA)
    previous_small = cv2.resize(previous, (160, 90), interpolation=cv2.INTER_AREA)
    flow = cv2.calcOpticalFlowFarneback(
        previous_small, small, None,
        pyr_scale=0.5, levels=2, winsize=13, iterations=2,
        poly_n=5, poly_sigma=1.1, flags=0,
    )
    fx = flow[:, :, 0]
    fy = flow[:, :, 1]
    median_x = float(np.median(fx))
    median_y = float(np.median(fy))
    magnitude = float(np.median(np.sqrt(fx * fx + fy * fy)))
    height, width = fx.shape
    ys, xs = np.mgrid[0:height, 0:width]
    xn = (xs - width / 2) / (width / 2)
    yn = (ys - height / 2) / (height / 2)
    zoom = float(np.mean(fx * xn + fy * yn)) / (width / 2)
    angles = np.arctan2(fy, fx)
    resultant = float(np.hypot(np.mean(np.cos(angles)), np.mean(np.sin(angles))))
    return median_x, median_y, magnitude, zoom, resultant


def classify_camera(
    median_x: float,
    median_y: float,
    magnitude: float,
    zoom: float,
    consistency: float,
) -> str:
    if magnitude < 0.22 and abs(zoom) < 0.012:
        return "static"
    if abs(zoom) >= 0.035 and magnitude < 1.5:
        return "zoom_in" if zoom > 0 else "zoom_out"
    if magnitude >= 0.2:
        if consistency < 0.35:
            return "handheld"
        if abs(median_x) > 2.0 * abs(median_y):
            return "pan"
        if abs(median_y) > 2.0 * abs(median_x):
            return "tilt"
        if abs(zoom) >= 0.02:
            return "dolly"
        if consistency < 0.6:
            return "handheld"
        return "pan" if abs(median_x) >= abs(median_y) else "tilt"
    return "static"


def analyse_frame(frame: Frame, previous_luma: Optional[np.ndarray]) -> VisualSample:
    luma = frame.luma
    if previous_luma is not None and previous_luma.shape == luma.shape:
        scene = float(np.mean(np.abs(luma - previous_luma)) / 255.0)
    else:
        scene = 0.0
    flow_x, flow_y, magnitude, zoom, consistency = _flow(luma, previous_luma)
    motion = min(1.0, magnitude / 8.0)
    mean = float(np.mean(luma) / 255.0)
    contrast = min(1.0, float(np.std(luma) / 90.0))
    sharpness = _sharpness(luma)
    colorfulness = _hasler_colorfulness(frame.rgb)
    aesthetic = float(np.clip(
        0.30 * contrast + 0.22 * sharpness + 0.20 * colorfulness
        + 0.28 * _brightness_score(mean) - 0.20 * scene,
        0.0, 1.0,
    ))
    return VisualSample(
        t_ms=frame.t_ms,
        scene=scene,
        motion=motion,
        camera=classify_camera(flow_x, flow_y, magnitude, zoom, consistency),
        brightness=mean,
        sharpness=sharpness,
        colorfulness=colorfulness,
        aesthetic=aesthetic,
        flow_x=flow_x,
        flow_y=flow_y,
        zoom=zoom,
    )


def analyse_frames(
    video_path: str,
    work_dir: str,
    source_width: int,
    source_height: int,
    duration_ms: int,
    fps: float = DEFAULT_FPS,
    start_ms: int = 0,
    end_ms: Optional[int] = None,
    progress=None,
) -> list[VisualSample]:
    """Stream small frames and return one sample per analysis frame."""
    frame_width = ANALYSIS_WIDTH
    frame_height = scaled_height(source_width, source_height, frame_width)
    samples: list[VisualSample] = []
    previous = None
    total = max(1, int(((end_ms or duration_ms) - start_ms) / 1000 * fps))
    for index, frame in enumerate(iter_frames(
        video_path, frame_width, frame_height, fps=fps,
        start_ms=start_ms, end_ms=end_ms, deadline_seconds=1800.0,
    )):
        samples.append(analyse_frame(frame, previous))
        previous = frame.luma
        if progress is not None and index % 200 == 0:
            progress(min(0.99, index / total))
    if progress is not None:
        progress(1.0)
    return samples


def segment_shots(samples: list[VisualSample], duration_ms: int, min_shot_ms: int = MIN_SHOT_MS) -> list[Shot]:
    if not samples:
        return []
    cuts = [sample.t_ms for sample in samples if sample.scene >= SCENE_CUT_THRESHOLD]
    boundaries = [0]
    for cut in cuts:
        if cut - boundaries[-1] >= min_shot_ms:
            boundaries.append(cut)
    if duration_ms > boundaries[-1]:
        boundaries.append(duration_ms)
    shots: list[Shot] = []
    for start, end in zip(boundaries, boundaries[1:]):
        inside = [sample for sample in samples if start <= sample.t_ms < end]
        if not inside:
            continue
        moving = [sample for sample in inside if sample.camera in MOVING_CAMERAS and sample.motion >= 0.18]
        camera = "static"
        if moving:
            counts: dict[str, float] = {}
            for sample in moving:
                counts[sample.camera] = counts.get(sample.camera, 0.0) + sample.motion
            camera = max(counts, key=counts.get)
        shots.append(Shot(
            start_ms=start,
            end_ms=end,
            camera=camera,
            motion=float(np.mean([sample.motion for sample in inside])),
            aesthetic=float(np.mean([sample.aesthetic for sample in inside])),
            moving=bool(moving),
        ))
    return shots


def frame_at(samples: list[VisualSample], t_ms: int) -> Optional[VisualSample]:
    if not samples:
        return None
    index = min(len(samples) - 1, max(0, int(t_ms / 1000 * 4)))
    return samples[index]
