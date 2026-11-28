"""Tier B sports verification: object/ball detection and scoreboard OCR hooks.

The signal pass already produces candidates from motion, crowd and cut
density. This module is where *expensive* confirmation belongs, and it runs
only on those candidates.

Local model packs are optional. When no compatible ONNX model pack is present
the module reports `unavailable` and leaves the Tier-A events untouched, so the
pipeline still works offline and without downloading anything. See
docs/HIGHLIGHT_INTELLIGENCE.md §5 and §11 for the model/licensing contract.

Model pack layout (directory from BRIDGECLIP_SPORTS_MODELS or the
`sports_model_dir` setting):

    detector.onnx      YOLO-family export, output [1, N, 6+classes]
    classes.json       ["person", "basketball", "rim", ...]
    ocr.onnx           optional text recogniser for the scoreboard crop
    pack.json          {"name": ..., "input_size": [640, 640], "license": ...}
"""

from __future__ import annotations

import json
import logging
import os
from dataclasses import dataclass
from typing import Any, Optional

import numpy as np

from clip_engine.services.event_model import Event, SignalTimeline

logger = logging.getLogger(__name__)

BALL_LABELS = {"basketball", "ball", "sports ball"}
RIM_LABELS = {"rim", "hoop", "basketball hoop", "backboard"}
COURT_LABELS = {"person", "player"}


@dataclass
class ModelPack:
    directory: str
    detector_path: Optional[str] = None
    classes: list[str] = None  # type: ignore[assignment]
    ocr_path: Optional[str] = None
    input_size: tuple[int, int] = (640, 640)
    name: str = ""

    def __post_init__(self) -> None:
        if self.classes is None:
            self.classes = []

    @property
    def available(self) -> bool:
        return bool(self.detector_path and os.path.isfile(self.detector_path) and self.classes)


def discover_model_pack(directory: Optional[str]) -> ModelPack:
    pack = ModelPack(directory=directory or "")
    if not directory or not os.path.isdir(directory):
        return pack
    detector = os.path.join(directory, "detector.onnx")
    pack.detector_path = detector if os.path.isfile(detector) else None
    classes_path = os.path.join(directory, "classes.json")
    if os.path.isfile(classes_path):
        try:
            with open(classes_path, "r", encoding="utf-8") as handle:
                value = json.load(handle)
            if isinstance(value, list):
                pack.classes = [str(item) for item in value]
        except (OSError, ValueError):
            logger.warning("Sports model classes could not be read")
    ocr = os.path.join(directory, "ocr.onnx")
    pack.ocr_path = ocr if os.path.isfile(ocr) else None
    manifest = os.path.join(directory, "pack.json")
    if os.path.isfile(manifest):
        try:
            with open(manifest, "r", encoding="utf-8") as handle:
                data = json.load(handle)
            size = data.get("input_size")
            if isinstance(size, list) and len(size) == 2:
                pack.input_size = (int(size[0]), int(size[1]))
            pack.name = str(data.get("name", ""))
        except (OSError, ValueError, TypeError):
            logger.warning("Sports model manifest could not be read")
    return pack


class SportsVision:
    """Runs candidate-level verification when a model pack is installed."""

    def __init__(self, directory: Optional[str] = None):
        self.pack = discover_model_pack(directory)
        self._session = None
        self._load_error: Optional[str] = None

    @property
    def available(self) -> bool:
        return self._session is not None

    def _load(self) -> bool:
        if self._session is not None:
            return True
        if not self.pack.available:
            return False
        try:
            import onnxruntime  # type: ignore
        except Exception as exc:  # noqa: BLE001 - optional dependency
            self._load_error = f"onnxruntime unavailable: {exc}"
            return False
        try:
            self._session = onnxruntime.InferenceSession(
                self.pack.detector_path,
                providers=["CoreMLExecutionProvider", "CPUExecutionProvider"],
            )
        except Exception as exc:  # noqa: BLE001 - provider/engine failures must degrade
            self._load_error = f"model load failed: {exc}"
            logger.warning("Sports model could not load: %s", exc)
            return False
        return True

    def _detect(self, image: np.ndarray) -> list[tuple[str, float, float, float, float, float]]:
        """Return (label, confidence, x, y, w, h) in normalized coordinates."""
        assert self._session is not None
        import cv2  # local import; engine already depends on OpenCV

        width, height = self.pack.input_size
        resized = cv2.resize(image, (width, height))
        tensor = resized[:, :, ::-1].astype(np.float32) / 255.0
        tensor = np.transpose(tensor, (2, 0, 1))[None, ...]
        inputs = {self._session.get_inputs()[0].name: tensor}
        outputs = self._session.run(None, inputs)
        if not outputs:
            return []
        raw = np.asarray(outputs[0])
        if raw.ndim == 3:
            raw = raw[0]
        detections = []
        for row in raw:
            if row.size < 6:
                continue
            x, y, w, h, confidence = (float(v) for v in row[:5])
            scores = row[5:]
            if scores.size:
                class_index = int(np.argmax(scores))
                confidence = float(scores[class_index])
            else:
                class_index = 0
            if confidence < 0.35 or class_index >= len(self.pack.classes):
                continue
            label = self.pack.classes[class_index].lower()
            detections.append((label, confidence, x, y, w, h))
        return detections

    def confirm(self, video_path: str, event: Event, work_dir: str) -> dict[str, Any]:
        """Inspect frames inside one candidate and report ball/rim evidence."""
        if not self._load():
            return {
                "available": False,
                "reason": self._load_error or "no local model pack",
            }
        import cv2

        capture = cv2.VideoCapture(video_path)
        if not capture.isOpened():
            return {"available": False, "reason": "video could not be opened"}
        try:
            fps = capture.get(cv2.CAP_PROP_FPS) or 30.0
            count = 6
            span = max(1, event.end_ms - event.start_ms)
            ball_frames = 0
            rim_frames = 0
            for index in range(count):
                t_ms = event.start_ms + span * index // max(1, count - 1)
                capture.set(cv2.CAP_PROP_POS_MSEC, float(t_ms))
                ok, frame = capture.read()
                if not ok or frame is None:
                    continue
                detections = self._detect(frame)
                labels = {label for label, *_ in detections}
                ball_frames += int(bool(labels & BALL_LABELS))
                rim_frames += int(bool(labels & RIM_LABELS))
            ball_ratio = ball_frames / count
            rim_ratio = rim_frames / count
            return {
                "available": True,
                "ball": round(ball_ratio, 3),
                "rim": round(rim_ratio, 3),
                "frames": count,
            }
        finally:
            capture.release()


def enrich_timeline(
    timeline: SignalTimeline,
    video_path: str,
    work_dir: str,
    model_dir: Optional[str] = None,
    enable_vision: bool = True,
    enable_ocr: bool = False,
) -> dict[str, Any]:
    """Verify Tier-A candidates and upgrade their subtype/confidence.

    Returns diagnostics for `signals.json`. A missing model pack is a normal,
    logged outcome, not an error.
    """
    diagnostics: dict[str, Any] = {
        "sports_vision": "disabled",
        "scoreboard_ocr": "disabled",
    }
    if not enable_vision:
        return diagnostics

    vision = SportsVision(model_dir)
    if not vision.pack.available:
        diagnostics["sports_vision"] = "unavailable: no model pack"
        return diagnostics

    candidates = [event for event in timeline.events if event.type == "action_peak"]
    if not candidates:
        diagnostics["sports_vision"] = "no candidates"
        return diagnostics
    if not vision.available and not vision._load():  # noqa: SLF001 - report reason
        diagnostics["sports_vision"] = f"unavailable: {vision._load_error or 'load failed'}"
        return diagnostics

    confirmed = 0
    for event in candidates:
        result = vision.confirm(video_path, event, work_dir)
        if not result.get("available"):
            diagnostics["sports_vision"] = f"unavailable: {result.get('reason', 'unknown')}"
            continue
        event.evidence["ball"] = result.get("ball", 0.0)
        event.evidence["rim"] = result.get("rim", 0.0)
        if result.get("ball", 0.0) >= 0.5 and result.get("rim", 0.0) >= 0.34:
            event.subtype = "made_basket"
            event.type = "made_basket"
            event.confidence = min(1.0, event.confidence + 0.15)
            event.tags = sorted(set(event.tags) | {"basket"})
            confirmed += 1
    diagnostics["sports_vision"] = "available"
    diagnostics["confirmed_baskets"] = confirmed
    diagnostics["model"] = vision.pack.name or os.path.basename(vision.pack.directory)

    if enable_ocr:
        diagnostics["scoreboard_ocr"] = (
            "unavailable: no OCR model pack"
            if not vision.pack.ocr_path else "available"
        )
    return diagnostics
