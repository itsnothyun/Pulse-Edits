"""Face-aware masks for the photo editor.

The renderer's WebGL pipeline relights, grades and smooths skin in real time,
but it only sees colours. This pass runs once per image, locally (no network),
and gives it what colour alone cannot: where the faces are, a skin model fitted
to those faces, and a soft subject matte. Flash is split the same way: a
one-off analysis here, then an instant intensity slider in the renderer.

- Faces: the bundled YuNet detector with five landmarks per face.
- Skin: a Gaussian in CrCb fitted to each face's own cheeks and forehead, so it
  follows the actual skin tone and lighting instead of one fixed range. Without
  faces it falls back to the usual YCrCb skin range.
- Subject: GrabCut seeded from head and torso templates around each face, then
  a guided filter so hair and shoulders get soft edges instead of a cut-out.

Masks are 8-bit images at the analysis size (about ANALYSIS_PIXELS, longest side
<= MAX_SIDE, so panoramas keep usable face sizes); the
renderer scales them to the image with linear filtering.
"""

from __future__ import annotations

import math
import os
from dataclasses import dataclass

import numpy as np

try:
    import cv2
except ImportError:  # pragma: no cover - the bridge reports engine_unavailable
    cv2 = None

MAX_SIDE = 4096
ANALYSIS_PIXELS = 1_100_000
GRABCUT_SIDE = 420
MAX_PIXELS = 60_000_000
FACE_SCORE_THRESHOLD = 0.6
# Same rule as smart framing: a confident face silences weak competitors.
STRONG_FACE_SCORE = 0.90
COMPETING_FACE_SCORE = 0.85
MIN_FACE_FRACTION = 0.025
MAX_FACES = 16
MIN_SKIN_SAMPLES = 60

LANDMARK_NAMES = ("right_eye", "left_eye", "nose", "mouth_right", "mouth_left")


class PhotoAnalysisError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.photo_code = code


@dataclass
class Face:
    x: float
    y: float
    w: float
    h: float
    score: float
    landmarks: np.ndarray  # (5, 2) pixel coordinates in analysis space

    @property
    def center(self) -> tuple[float, float]:
        return self.x + self.w / 2, self.y + self.h / 2

    @property
    def roll_degrees(self) -> float:
        """Head roll from the eye line; positive turns clockwise on screen."""
        (rx, ry), (lx, ly) = self.landmarks[0], self.landmarks[1]
        return math.degrees(math.atan2(ly - ry, lx - rx))

    @property
    def yaw(self) -> float:
        """-1 (facing screen-left, profile) .. 0 (frontal) .. 1 (facing screen-right)."""
        eyes_x = (self.landmarks[0][0] + self.landmarks[1][0]) / 2
        return float(np.clip((self.landmarks[2][0] - eyes_x) / max(1e-6, self.w * 0.22), -1.0, 1.0))

    @property
    def eye_distance(self) -> float:
        return float(np.linalg.norm(self.landmarks[1] - self.landmarks[0]))


def _model_path() -> str:
    return os.path.abspath(os.path.join(
        os.path.dirname(__file__), "..", "..", "assets", "models", "face_detection_yunet_2023mar.onnx",
    ))


def analysis_scale(width: int, height: int) -> float:
    """Downscale by pixel count, not longest side: a 12000x800 panorama keeps its faces."""
    return min(1.0, math.sqrt(ANALYSIS_PIXELS / max(1, width * height)), MAX_SIDE / max(width, height))


def load_image(path: str) -> np.ndarray:
    """Decode to BGR at the analysis size. Orientation follows EXIF."""
    if cv2 is None:
        raise ImportError("OpenCV is not available")
    data = np.fromfile(path, dtype=np.uint8)
    image = cv2.imdecode(data, cv2.IMREAD_COLOR) if data.size else None
    if image is None:
        raise PhotoAnalysisError("unsupported_image", "The image could not be decoded")
    h, w = image.shape[:2]
    if h * w > MAX_PIXELS:
        raise PhotoAnalysisError("image_too_large", "The image is too large to analyze")
    scale = analysis_scale(w, h)
    if scale < 1.0:
        image = cv2.resize(image, (max(1, round(w * scale)), max(1, round(h * scale))), interpolation=cv2.INTER_AREA)
    return image


def detect_faces(image: np.ndarray, detector=None) -> list[Face]:
    """YuNet faces, strongest first, with the framing pipeline's competition rule."""
    h, w = image.shape[:2]
    if detector is None:
        detector = cv2.FaceDetectorYN.create(_model_path(), "", (w, h), FACE_SCORE_THRESHOLD, 0.3, 50)
    detector.setInputSize((w, h))
    _, rows = detector.detect(image)
    faces = []
    for row in ([] if rows is None else rows):
        x, y, fw, fh = (float(v) for v in row[:4])
        if fw < MIN_FACE_FRACTION * min(w, h) or fh <= 0:
            continue
        faces.append(Face(x, y, fw, fh, float(row[14]), np.asarray(row[4:14], dtype=np.float32).reshape(5, 2)))
    faces.sort(key=lambda f: f.score, reverse=True)
    if faces and faces[0].score >= STRONG_FACE_SCORE:
        faces = [f for f in faces if f.score >= COMPETING_FACE_SCORE]
    return faces[:MAX_FACES]


# ---------------------------------------------------------------- skin model

def _skin_sample_mask(shape: tuple[int, int], face: Face) -> np.ndarray:
    """Cheeks and lower forehead: inside the face, away from eyes, brows and mouth."""
    h, w = shape
    mask = np.zeros((h, w), np.uint8)
    re, le, nose, mr, ml = face.landmarks
    eye_d = max(face.eye_distance, face.w * 0.25)
    angle = face.roll_degrees
    cx, cy = (re + le + mr + ml) / 4
    cv2.ellipse(mask, (round(cx), round(cy)), (max(1, round(eye_d * 0.95)), max(1, round(eye_d * 1.05))),
                angle, 0, 360, 255, -1)
    for eye in (re, le):
        cv2.circle(mask, (round(eye[0]), round(eye[1])), max(1, round(eye_d * 0.32)), 0, -1)
    mouth_c = (mr + ml) / 2
    cv2.ellipse(mask, (round(mouth_c[0]), round(mouth_c[1])),
                (max(1, round(np.linalg.norm(ml - mr) * 0.75)), max(1, round(eye_d * 0.22))), angle, 0, 360, 0, -1)
    # Nostrils and the nose tip catch specular light; skip a small disc.
    cv2.circle(mask, (round(nose[0]), round(nose[1] + eye_d * 0.08)), max(1, round(eye_d * 0.16)), 0, -1)
    return mask


@dataclass
class SkinModel:
    mean: np.ndarray       # (2,) Cr, Cb
    inv_cov: np.ndarray    # (2, 2)
    luma_low: float
    luma_high: float


def fit_skin_models(ycrcb: np.ndarray, faces: list[Face]) -> list[SkinModel]:
    models = []
    for face in faces:
        sample = _skin_sample_mask(ycrcb.shape[:2], face) > 0
        pixels = ycrcb[sample].astype(np.float32)
        if len(pixels) < MIN_SKIN_SAMPLES:
            continue
        y = pixels[:, 0]
        lo, hi = np.percentile(y, [8, 92])
        pixels = pixels[(y >= lo) & (y <= hi)]
        if len(pixels) < MIN_SKIN_SAMPLES:
            continue
        chroma = pixels[:, 1:3]
        # Trim chroma outliers (stubble, lipstick spill, glasses rims) once.
        mean = np.median(chroma, axis=0)
        dist = np.linalg.norm(chroma - mean, axis=1)
        chroma = chroma[dist <= np.percentile(dist, 85)]
        mean = chroma.mean(axis=0)
        # Regularize: shading on real skin spreads chroma more than a cheek sample shows.
        cov = np.cov(chroma, rowvar=False) + np.diag([9.0, 9.0])
        models.append(SkinModel(mean, np.linalg.inv(cov), float(max(0.0, lo * 0.45)), float(min(255.0, hi * 1.25 + 10))))
    return models


def skin_probability(ycrcb: np.ndarray, models: list[SkinModel]) -> np.ndarray:
    """Per-pixel skin probability in [0, 1] (float32)."""
    y = ycrcb[..., 0].astype(np.float32)
    chroma = ycrcb[..., 1:3].astype(np.float32)
    if not models:
        cr, cb = chroma[..., 0], chroma[..., 1]
        def band(v, lo, hi, soft):
            return np.clip(np.minimum(v - (lo - soft), (hi + soft) - v) / (2 * soft), 0, 1)
        prob = band(cr, 136, 170, 6) * band(cb, 80, 124, 6)
        return (prob * np.clip((y - 35) / 25, 0, 1)).astype(np.float32)
    prob = np.zeros(y.shape, np.float32)
    for model in models:
        d = chroma - model.mean
        m2 = (d[..., 0] ** 2 * model.inv_cov[0, 0] + 2 * d[..., 0] * d[..., 1] * model.inv_cov[0, 1]
              + d[..., 1] ** 2 * model.inv_cov[1, 1])
        p = np.exp(-0.5 * m2 / 2.25)  # 1.5 sigma reads as ~0.6
        gate = np.clip((y - model.luma_low) / 12, 0, 1) * np.clip((model.luma_high - y) / 12, 0, 1)
        np.maximum(prob, p * gate, out=prob)
    return prob


# ------------------------------------------------------------ subject matte

def guided_filter(guide: np.ndarray, src: np.ndarray, radius: int, eps: float) -> np.ndarray:
    """He et al. guided filter (grey guide), float32 in, float32 out."""
    k = (2 * radius + 1, 2 * radius + 1)
    mean = lambda a: cv2.boxFilter(a, cv2.CV_32F, k, borderType=cv2.BORDER_REFLECT)  # noqa: E731
    mi, mp = mean(guide), mean(src)
    cov_ip = mean(guide * src) - mi * mp
    var_i = mean(guide * guide) - mi * mi
    a = cov_ip / (var_i + eps)
    b = mp - a * mi
    return mean(a) * guide + mean(b)


def _seed_mask(shape: tuple[int, int], faces: list[Face]) -> np.ndarray:
    """GrabCut seeds from head and torso templates around each face."""
    h, w = shape
    seeds = np.full((h, w), cv2.GC_PR_BGD, np.uint8)
    sure_bg = np.ones((h, w), bool)
    for face in faces:
        cx, cy = face.center
        fw, fh = face.w, face.h
        angle = face.roll_degrees
        # In profile the neck and body sit behind the face, away from where the nose points.
        yaw = face.yaw
        bx = cx - yaw * 0.7 * fw
        probable = np.zeros((h, w), np.uint8)
        sure = np.zeros((h, w), np.uint8)
        # Head with hair room, neck, then shoulders widening to the frame bottom.
        cv2.ellipse(probable, (round(cx), round(cy - 0.12 * fh)), (round(0.85 * fw), round(1.05 * fh)), angle, 0, 360, 1, -1)
        torso = np.array([
            (bx - 0.45 * fw, cy + 0.45 * fh), (bx + 0.45 * fw, cy + 0.45 * fh),
            (bx + 1.75 * fw, cy + 1.45 * fh), (bx + 2.0 * fw, h + fh), (bx - 2.0 * fw, h + fh),
            (bx - 1.75 * fw, cy + 1.45 * fh),
        ], np.int32)
        cv2.fillPoly(probable, [torso], 1)
        cv2.ellipse(sure, (round(cx), round(cy + 0.05 * fh)), (max(1, round(0.3 * fw)), max(1, round(0.38 * fh))), angle, 0, 360, 1, -1)
        core = np.array([
            (bx - 0.5 * fw, cy + 1.25 * fh), (bx + 0.5 * fw, cy + 1.25 * fh),
            (bx + 0.6 * fw, min(h - 1, cy + 2.4 * fh)), (bx - 0.6 * fw, min(h - 1, cy + 2.4 * fh)),
        ], np.int32)
        # Only a near-frontal face says for certain where the chest is.
        if cy + 1.25 * fh < h - 2 and abs(yaw) < 0.5:
            cv2.fillPoly(sure, [core], 1)
        # Anything well beside or above the person is background.
        # In profile the head and hair reach far behind the face box: widen the
        # reach with yaw, towards the back of the head only.
        reach = np.zeros((h, w), np.uint8)
        cv2.ellipse(reach, (round(cx - yaw * 0.55 * fw), round(cy - 0.15 * fh)),
                    (round((1.6 + 0.8 * abs(yaw)) * fw), round(1.85 * fh)), angle, 0, 360, 1, -1)
        wide = np.array([(bx - 3.0 * fw, cy + 0.9 * fh), (bx + 3.0 * fw, cy + 0.9 * fh),
                         (bx + 3.6 * fw, h + fh), (bx - 3.6 * fw, h + fh)], np.int32)
        cv2.fillPoly(reach, [wide], 1)
        sure_bg &= reach == 0
        seeds[probable > 0] = np.where(seeds[probable > 0] == cv2.GC_FGD, cv2.GC_FGD, cv2.GC_PR_FGD)
        seeds[sure > 0] = cv2.GC_FGD
    seeds[sure_bg & (seeds == cv2.GC_PR_BGD)] = cv2.GC_BGD
    return seeds


def subject_matte(image: np.ndarray, faces: list[Face]) -> np.ndarray | None:
    """Soft foreground alpha (float32 0..1) at the analysis size, or None without faces."""
    if not faces:
        return None
    h, w = image.shape[:2]
    scale = min(1.0, GRABCUT_SIDE / max(h, w))
    small = cv2.resize(image, (max(1, round(w * scale)), max(1, round(h * scale))), interpolation=cv2.INTER_AREA) if scale < 1 else image
    scaled = [Face(f.x * scale, f.y * scale, f.w * scale, f.h * scale, f.score, f.landmarks * scale) for f in faces]
    seeds = _seed_mask(small.shape[:2], scaled)
    template = np.isin(seeds, (cv2.GC_FGD, cv2.GC_PR_FGD)).astype(np.float32)
    hard = template
    if (seeds == cv2.GC_BGD).any() or (seeds == cv2.GC_PR_BGD).any():
        bgd, fgd = np.zeros((1, 65), np.float64), np.zeros((1, 65), np.float64)
        try:
            cv2.grabCut(small, seeds, None, bgd, fgd, 5, cv2.GC_INIT_WITH_MASK)
            hard = np.isin(seeds, (cv2.GC_FGD, cv2.GC_PR_FGD)).astype(np.float32)
        except cv2.error:
            hard = template
    hard = _fill_holes(_keep_seeded_components(hard, scaled))
    # Close small holes (patterned clothing) before softening the edge.
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    hard = cv2.morphologyEx(hard, cv2.MORPH_CLOSE, kernel)
    alpha = cv2.resize(hard, (w, h), interpolation=cv2.INTER_LINEAR) if scale < 1 else hard
    guide = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255.0
    radius = max(4, round(max(h, w) / 110))
    alpha = guided_filter(guide, alpha.astype(np.float32), radius, 2e-3)
    return np.clip(alpha, 0.0, 1.0)


def _keep_seeded_components(mask: np.ndarray, faces: list[Face]) -> np.ndarray:
    """Drop foreground islands that do not touch any face (background bystanders' jackets, lamps)."""
    count, labels = cv2.connectedComponents((mask > 0.5).astype(np.uint8), connectivity=8)
    if count <= 2:
        return mask
    keep = set()
    h, w = mask.shape
    for face in faces:
        cx, cy = face.center
        x, y = min(w - 1, max(0, round(cx))), min(h - 1, max(0, round(cy)))
        if labels[y, x]:
            keep.add(int(labels[y, x]))
    if not keep:
        return mask
    return np.isin(labels, list(keep)).astype(np.float32)


def _fill_holes(mask: np.ndarray) -> np.ndarray:
    """Background pockets fully enclosed by the subject (ties, buttons, dark collars) are subject."""
    inside = (mask > 0.5).astype(np.uint8)
    h, w = inside.shape
    flood = inside.copy()
    border = np.zeros((h + 2, w + 2), np.uint8)
    for x, y in ((0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)):
        if flood[y, x] == 0:
            cv2.floodFill(flood, border, (x, y), 2)
    # Also flood from every background pixel on the frame edge.
    edge = np.concatenate([np.stack([np.arange(w), np.zeros(w, int)], 1), np.stack([np.arange(w), np.full(w, h - 1)], 1),
                           np.stack([np.zeros(h, int), np.arange(h)], 1), np.stack([np.full(h, w - 1), np.arange(h)], 1)])
    for x, y in edge:
        if flood[y, x] == 0:
            cv2.floodFill(flood, border, (int(x), int(y)), 2)
    return (flood != 2).astype(np.float32)


def texture_penalty(gray: np.ndarray, face_size: float) -> np.ndarray:
    """1 on smooth skin, falling towards 0 on hair, beards, brows and fabric weave.

    Measures only fine detail (a few pixels per face-width/150), so broad facial
    shading, which is lighting rather than texture, does not count.
    """
    g = gray.astype(np.float32) / 255.0
    sigma = max(0.7, face_size / 150)
    detail = g - cv2.GaussianBlur(g, (0, 0), sigma)
    energy = np.sqrt(cv2.GaussianBlur(detail * detail, (0, 0), sigma * 3))
    # Normalise by local brightness so dark skin and bright skin are judged alike.
    local = cv2.GaussianBlur(g, (0, 0), sigma * 3) + 0.08
    energy = energy / local
    return np.clip(1.0 - (energy - 0.05) / 0.10, 0.0, 1.0)


# --------------------------------------------------------------- smart crops

CROP_ASPECTS = {"9:16": 9 / 16, "4:5": 4 / 5, "1:1": 1.0, "16:9": 16 / 9}
EYE_LINE = 1 / 3          # eyes on the upper third, the usual portrait composition
FACE_MARGIN = 0.18        # keep this much of a face's height clear around it


def smart_crops(width: int, height: int, faces: list[Face], subject: np.ndarray | None) -> dict:
    """Largest crop per social aspect, composed around the faces.

    Each crop keeps every face whole (with margin) when the aspect allows it,
    centres the group horizontally and puts the eye line on the upper third,
    shifting only as far as the frame allows. Without faces it centres on the
    subject, or on the image.
    """
    crops = {}
    if faces:
        left = min(f.x - f.w * FACE_MARGIN for f in faces)
        right = max(f.x + f.w * (1 + FACE_MARGIN) for f in faces)
        top = min(f.y - f.h * FACE_MARGIN * 1.6 for f in faces)  # hair room
        bottom = max(f.y + f.h * (1 + FACE_MARGIN) for f in faces)
        weights = np.array([f.w * f.h for f in faces])
        focus_x = float(np.average([f.center[0] for f in faces], weights=weights))
        eye_y = float(np.average([(f.landmarks[0][1] + f.landmarks[1][1]) / 2 for f in faces], weights=weights))
        basis = "faces"
    elif subject is not None and (subject > 0.5).any():
        ys, xs = np.nonzero(subject > 0.5)
        left, right, top, bottom = xs.min(), xs.max(), ys.min(), ys.max()
        focus_x, eye_y = (left + right) / 2, top + (bottom - top) * 0.25
        basis = "subject"
    else:
        left, right, top, bottom = 0, width, 0, height
        focus_x, eye_y = width / 2, height * EYE_LINE
        basis = "center"
    for name, aspect in CROP_ASPECTS.items():
        cw = min(width, height * aspect)
        ch = cw / aspect
        x = focus_x - cw / 2
        y = eye_y - ch * EYE_LINE
        # Never cut a face: pull the window over the face group where it fits.
        if right - left <= cw:
            x = min(max(x, right - cw), left)
        if bottom - top <= ch:
            y = min(max(y, bottom - ch), top)
        x = min(max(0.0, x), width - cw)
        y = min(max(0.0, y), height - ch)
        fits = basis != "faces" or (x <= left + 1 and x + cw >= right - 1 and y <= max(0, top) + 1 and y + ch >= min(height, bottom) - 1)
        crops[name] = {"box": [round(x / width, 5), round(y / height, 5), round(cw / width, 5), round(ch / height, 5)],
                       "all_faces_inside": bool(fits)}
    return {"basis": basis, "crops": crops}


# ------------------------------------------------------------ auto-correct

# Mirror of the editor's tone pass (src/renderer/lib/photo/webgl-engine.ts,
# PASS3 steps 2-4), in display RGB 0..1, so suggestions land where intended.
# Keep in sync with that shader.

def _smoothstep(e0: float, e1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def _luma(rgb: np.ndarray) -> np.ndarray:
    return rgb[..., 0] * 0.2126 + rgb[..., 1] * 0.7152 + rgb[..., 2] * 0.0722


def apply_tone(rgb: np.ndarray, exposure=0.0, temperature=0.0, tint=0.0, shadows=0.0, whites=0.0, blacks=0.0) -> np.ndarray:
    """Slider values in -1..1 (UI / 100)."""
    c = rgb
    if abs(exposure) > 1e-3:
        c = np.clip(c * 2 ** (exposure * 2), 0, 1)
    if abs(temperature) > 1e-3 or abs(tint) > 1e-3:
        wb = np.array([1 + temperature * 0.16 + tint * 0.07, 1 - tint * 0.12, 1 - temperature * 0.18 + tint * 0.07])
        c = np.clip(c * wb, 0, 1)
    if abs(shadows) > 1e-3 or abs(whites) > 1e-3 or abs(blacks) > 1e-3:
        lum = _luma(c)[..., None]
        delta = ((1 - _smoothstep(0.05, 0.55, lum)) * shadows * 0.32 + _smoothstep(0.72, 1.0, lum) * whites * 0.24
                 + (1 - _smoothstep(0.0, 0.28, lum)) * blacks * 0.22)
        c = np.clip(c + delta * (0.45 + 0.55 * c), 0, 1)
    return c


def _search(fn, lo: float, hi: float, steps: int = 24) -> float:
    """Value in [lo, hi] minimising fn (coarse grid, then refine)."""
    grid = np.linspace(lo, hi, steps)
    best = grid[int(np.argmin([fn(v) for v in grid]))]
    span = (hi - lo) / steps
    fine = np.linspace(max(lo, best - span), min(hi, best + span), 12)
    return float(fine[int(np.argmin([fn(v) for v in fine]))])


# Faces are only corrected when clearly wrong: skin tones differ in brightness,
# so a single face target would lighten dark skin and darken light skin.
# Deep skin in good light sits around 0.25-0.35 luma; underexposed faces sit far lower.
FACE_DARK = 0.22        # a face below this, in a dark photo or against a bright one, is underexposed
FACE_LIFT_TARGET = 0.42
FACE_HOT = 0.82         # a face above this (or clipping) is overexposed
FACE_TARGET = 0.56      # backlit-lift target (face against a much brighter scene)
SCENE_TARGET = 0.40     # geometric-mean luma for scenes without people
WB_STRENGTH = 0.7       # correct most of a cast; keep a little of the ambient mood
MAX_WB = 0.6


def auto_adjust(image: np.ndarray, faces: list[Face], skin: np.ndarray) -> dict:
    """Slider suggestions (-100..100) that correct the photo before any look.

    Neutral white balance from near-grey, non-skin pixels; exposure from the
    faces (or the scene); a shadow lift instead of exposure for backlit faces;
    black/white points from the histogram. Never clips more highlights.
    """
    rgb = cv2.cvtColor(image, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    step = max(1, int(math.sqrt(rgb.shape[0] * rgb.shape[1] / 160_000)))
    rgb, skin_s = rgb[::step, ::step], skin[::step, ::step]

    # White balance: grey world over near-neutral, mid-tone, non-skin pixels.
    lab = cv2.cvtColor((rgb * 255).astype(np.uint8), cv2.COLOR_RGB2LAB).astype(np.float32)
    chroma = np.hypot(lab[..., 1] - 128, lab[..., 2] - 128)
    lum = _luma(rgb)
    # Illuminant from bright near-neutral surfaces (white walls, snow, shirts):
    # they reflect the light colour far more faithfully than a whole-image grey
    # world, which brown hair, foliage or water easily fools.
    unclipped = rgb.max(axis=-1) < 0.985
    usable = unclipped & (lum > 0.15) & (skin_s < 0.2)
    neutral = usable & (chroma < 12)
    temperature = tint = 0.0
    sample, confidence = None, 0.0
    if neutral.mean() > 0.005:
        sample = neutral & (lum >= np.percentile(lum[neutral], 80))
        confidence = min(1.0, float(neutral.mean()) / 0.04)
    elif usable.mean() > 0.02:
        # Strong cast: whites are no longer grey. White-patch on the brightest
        # moderately coloured surfaces, trusted less.
        patch = usable & (chroma < 35)
        if patch.mean() > 0.005:
            sample = patch & (lum >= np.percentile(lum[patch], 90))
            confidence = 0.75
    if sample is not None and sample.sum() >= 20:
        r, g, b = (float(np.median(rgb[..., k][sample])) for k in range(3))
        # Solve r*(1+.16T+.07t) = g*(1-.12t) = b*(1-.18T+.07t) for T, t.
        a = np.array([[0.16 * r, 0.07 * r + 0.12 * g], [-0.18 * b, 0.07 * b + 0.12 * g]])
        try:
            temperature, tint = (float(v) for v in np.linalg.solve(a, np.array([g - r, g - b])))
        except np.linalg.LinAlgError:
            temperature = tint = 0.0
        temperature = float(np.clip(temperature * WB_STRENGTH * confidence, -MAX_WB, MAX_WB))
        tint = float(np.clip(tint * WB_STRENGTH * confidence, -MAX_WB, MAX_WB))
    balanced = apply_tone(rgb, temperature=temperature, tint=tint)
    lum = _luma(balanced)
    p995 = float(np.percentile(lum, 99.5))
    clipped0 = float((balanced >= 0.995).any(axis=-1).mean())

    def clipped(c: np.ndarray) -> float:
        return float((c >= 0.995).any(axis=-1).mean())

    # Exposure, with a cap: never more than +0.5% newly clipped pixels.
    face_px = skin_s > 0.5
    exposure = shadows = 0.0
    basis = 'faces' if faces and face_px.sum() > 50 else 'scene'
    if basis == 'faces':
        face_lum = float(np.median(lum[face_px]))
        scene = float(np.exp(np.mean(np.log(lum + 1e-3))))
        face_clip = float((balanced[face_px] >= 0.985).any(axis=-1).mean())
        backlit = face_lum < FACE_DARK and float(np.percentile(lum, 75)) > face_lum + 0.3
        if backlit:
            shadows = _search(lambda s: abs(float(np.median(_luma(apply_tone(balanced, shadows=s))[face_px])) - FACE_LIFT_TARGET), 0.0, 0.9)
        elif face_lum < FACE_DARK and scene < 0.3 or face_lum > FACE_HOT or face_clip > 0.03:
            target = FACE_LIFT_TARGET if face_lum < FACE_DARK else 0.72

            def miss(e: float) -> float:
                out = apply_tone(balanced, exposure=e)
                penalty = max(0.0, clipped(out) - clipped0 - 0.005) * 40
                return abs(float(np.median(_luma(out)[face_px])) - target) + penalty
            exposure = _search(miss, -0.5, 0.5)
        elif float(np.median(lum)) < 0.16:
            basis = 'scene'  # the whole photo is dark; judge it as a scene, not by skin tone
    # Median, not mean: large black areas (a helmet, a dark table) are not underexposure.
    if basis == 'scene' and exposure == 0.0 and shadows == 0.0 and not 0.2 <= float(np.median(lum)) <= 0.62:
        def miss(e: float) -> float:
            out = apply_tone(balanced, exposure=e)
            gmean = float(np.exp(np.mean(np.log(_luma(out) + 1e-3))))
            penalty = max(0.0, clipped(out) - clipped0 - 0.005) * 40
            return abs(gmean - SCENE_TARGET) + penalty
        exposure = _search(miss, -0.5, 0.5)
    exposed = apply_tone(balanced, exposure=exposure, shadows=shadows)
    lum = _luma(exposed)

    # Black and white points: a washed-out floor comes down, a dull top goes up.
    blacks = whites = 0.0
    p005, p995 = float(np.percentile(lum, 0.5)), float(np.percentile(lum, 99.5))
    if p005 > 0.09 and shadows == 0.0:
        blacks = _search(lambda v: abs(float(np.percentile(_luma(apply_tone(exposed, blacks=v)), 0.5)) - 0.05), -0.6, 0.0)
    if p995 < 0.85:
        whites = _search(lambda v: abs(float(np.percentile(_luma(apply_tone(exposed, whites=v)), 99.5)) - 0.92), 0.0, 0.5)

    def ui(v: float) -> int:
        return int(round(float(np.clip(v, -1, 1)) * 100))
    out = {"basis": basis, "exposure": ui(exposure), "temperature": ui(temperature), "tint": ui(tint),
           "shadows": ui(shadows), "blacks": ui(blacks), "whites": ui(whites)}
    # Plain-language summary of what actually changes (values of 3 or less are imperceptible).
    words = [(out["exposure"], "brighter", "darker"), (out["temperature"], "warmer", "cooler"),
             (out["tint"], "less green", "less magenta"), (out["shadows"], "lift backlit faces", ""),
             (out["blacks"], "", "deeper blacks"), (out["whites"], "brighter whites", "")]
    out["notes"] = [up if v > 0 else down for v, up, down in words if abs(v) > 3 and (up if v > 0 else down)]
    return out


# ------------------------------------------------------------------ analysis

@dataclass
class PhotoAnalysis:
    width: int
    height: int
    faces: list[Face]
    skin: np.ndarray            # float32 0..1
    subject: np.ndarray | None  # float32 0..1
    skin_model: str             # "faces" or "generic"
    auto: dict | None = None    # auto-correct slider suggestions

    def summary(self) -> dict:
        w, h = self.width, self.height
        faces = []
        for f in self.faces:
            faces.append({
                "box": [round(f.x / w, 5), round(f.y / h, 5), round(f.w / w, 5), round(f.h / h, 5)],
                "score": round(f.score, 4),
                "roll": round(f.roll_degrees, 2),
                "landmarks": {name: [round(float(p[0]) / w, 5), round(float(p[1]) / h, 5)]
                              for name, p in zip(LANDMARK_NAMES, f.landmarks)},
            })
        return {"width": w, "height": h, "faces": faces, "skin_model": self.skin_model,
                "has_subject": self.subject is not None,
                "smart_crops": smart_crops(w, h, self.faces, self.subject),
                **({"auto_adjust": self.auto} if self.auto is not None else {})}


def analyze_image(image: np.ndarray, detector=None) -> PhotoAnalysis:
    h, w = image.shape[:2]
    faces = detect_faces(image, detector)
    ycrcb = cv2.cvtColor(image, cv2.COLOR_BGR2YCrCb)
    models = fit_skin_models(ycrcb, faces)
    skin = skin_probability(ycrcb, models)
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    face_size = float(np.median([f.w for f in faces])) if faces else max(h, w) / 6
    skin = skin * texture_penalty(gray, face_size)
    subject = subject_matte(image, faces)
    if subject is not None:
        # Skin outside the person (wood, sand, warm walls) is not skin.
        reach = cv2.dilate(subject, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9)))
        skin = skin * np.clip(reach * 1.5, 0, 1)
    # Median removes speckle (pores, stubble dots) without growing into hair; a small
    # blur then keeps the renderer's skin effects from showing a hard edge.
    skin8 = cv2.medianBlur(np.round(np.clip(skin, 0, 1) * 255).astype(np.uint8), 5)
    skin = cv2.GaussianBlur(skin8.astype(np.float32) / 255.0, (0, 0), max(0.8, face_size / 90))
    analysis = PhotoAnalysis(w, h, faces, skin.astype(np.float32), subject, "faces" if models else "generic")
    analysis.auto = auto_adjust(image, faces, analysis.skin)
    return analysis


def write_mask(path: str, mask: np.ndarray) -> None:
    ok, encoded = cv2.imencode(".png", np.round(np.clip(mask, 0, 1) * 255).astype(np.uint8))
    if not ok:
        raise PhotoAnalysisError("write_failed", "Could not encode a mask")
    with open(path, "xb") as handle:
        handle.write(encoded.tobytes())


def run_photo_analysis(image_path: str, output_dir: str) -> dict:
    image = load_image(image_path)
    analysis = analyze_image(image)
    result = analysis.summary()
    write_mask(os.path.join(output_dir, "skin.png"), analysis.skin)
    if analysis.subject is not None:
        write_mask(os.path.join(output_dir, "subject.png"), analysis.subject)
    return result
