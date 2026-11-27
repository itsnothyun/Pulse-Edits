"""Photo-editor analysis: skin model, texture gating, subject matte and outputs.

Real portraits are not committed, so face detection is replaced by a stub
detector returning fixed YuNet rows over a synthetic portrait.
"""

import os

import cv2
import numpy as np
import pytest

from clip_engine.services import photo_analysis as pa

W, H = 400, 520
FACE = (150, 110, 100, 130)  # x, y, w, h
SKIN_BGR = (120, 150, 205)      # a warm mid skin tone
WOOD_BGR = (60, 110, 170)       # warm, skin-like background (the case colour-only masks fail)
SHIRT_BGR = (150, 70, 40)


def portrait(background=WOOD_BGR, seed=0):
    rng = np.random.default_rng(seed)
    img = np.zeros((H, W, 3), np.uint8)
    img[:] = background
    # Torso and neck, then the face oval with gentle side shading.
    cv2.fillPoly(img, [np.array([(110, 330), (290, 330), (390, H), (10, H)], np.int32)], SHIRT_BGR)
    cv2.rectangle(img, (180, 220), (220, 340), SKIN_BGR, -1)
    cv2.ellipse(img, (200, 175), (50, 66), 0, 0, 360, SKIN_BGR, -1)
    shade = np.linspace(0.85, 1.05, W, dtype=np.float32)[None, :, None]
    img = np.clip(img.astype(np.float32) * shade, 0, 255)
    # Hair: dark, high-frequency strands on top of the head.
    hair = np.zeros((H, W), np.uint8)
    cv2.ellipse(hair, (200, 130), (58, 40), 0, 180, 360, 255, -1)
    strands = (rng.random((H, W)) > 0.5).astype(np.float32) * 60 + 30
    img[hair > 0] = np.stack([strands * 0.6, strands * 0.75, strands], -1)[hair > 0]
    # Eyes and mouth so the skin sampler has something to avoid.
    for x in (180, 220):
        cv2.circle(img, (x, 160), 6, (40, 30, 30), -1)
    cv2.ellipse(img, (200, 212), (16, 5), 0, 0, 360, (90, 70, 170), -1)
    img += rng.normal(0, 2.0, img.shape)  # sensor noise, below the texture threshold
    return np.clip(img, 0, 255).astype(np.uint8)


class StubDetector:
    def __init__(self, rows):
        self.rows = rows

    def setInputSize(self, size):  # noqa: N802 - mirrors cv2.FaceDetectorYN
        self.size = size

    def detect(self, image):
        return 1, None if self.rows is None else np.asarray(self.rows, np.float32)


def yunet_row(x, y, w, h, score=0.95):
    cx = x + w / 2
    return [x, y, w, h, cx - 20, y + 0.38 * h, cx + 20, y + 0.38 * h, cx, y + 0.6 * h,
            cx - 16, y + 0.78 * h, cx + 16, y + 0.78 * h, score]


def analyze(img, rows):
    return pa.analyze_image(img, StubDetector(rows))


def test_competition_rule_and_tiny_faces_match_smart_framing():
    img = portrait()
    rows = [yunet_row(*FACE, score=0.93), yunet_row(20, 20, 60, 70, score=0.80), yunet_row(300, 20, 5, 6, score=0.99)]
    faces = pa.detect_faces(img, StubDetector(rows))
    assert [round(f.score, 2) for f in faces] == [0.93]


def test_skin_follows_the_face_and_rejects_skin_coloured_background():
    a = analyze(portrait(), [yunet_row(*FACE)])
    assert a.skin_model == 'faces'
    cheek = a.skin[185:200, 170:185].mean()
    wood = a.skin[40:80, 20:80].mean()
    shirt = a.skin[450:500, 150:250].mean()
    assert cheek > 0.7
    assert wood < 0.05, 'the subject matte must veto warm backgrounds'
    assert shirt < 0.05


def test_hair_texture_is_not_skin():
    a = analyze(portrait(), [yunet_row(*FACE)])
    assert a.skin[100:120, 170:230].mean() < 0.25


def test_skin_model_adapts_to_the_detected_face():
    # A pale, cool skin tone outside the generic YCrCb range still reads as skin.
    pale = (215, 210, 225)
    img = portrait(background=(40, 40, 40))
    face_mask = np.zeros(img.shape[:2], np.uint8)
    cv2.ellipse(face_mask, (200, 175), (50, 66), 0, 0, 360, 255, -1)
    img[face_mask > 0] = pale
    for x in (180, 220):
        cv2.circle(img, (x, 160), 6, (40, 30, 30), -1)
    fitted = analyze(img, [yunet_row(*FACE)])
    generic = pa.skin_probability(cv2.cvtColor(img, cv2.COLOR_BGR2YCrCb), [])
    assert fitted.skin[185:200, 170:185].mean() > 0.6
    assert generic[185:200, 170:185].mean() < 0.2


def test_subject_matte_covers_the_person_and_is_soft_at_the_edge():
    a = analyze(portrait(), [yunet_row(*FACE)])
    s = a.subject
    assert s is not None and s.shape == (H, W) and s.dtype == np.float32
    assert s[170:190, 190:210].min() > 0.95          # face
    assert s[440:500, 120:280].mean() > 0.9          # shirt
    assert s[20:60, 10:60].max() < 0.1               # background corner
    edge = s[400, :]
    assert ((edge > 0.05) & (edge < 0.95)).any(), 'edge should be feathered, not a hard cut'
    assert 0.15 < s.mean() < 0.6


def test_enclosed_pockets_are_filled():
    mask = np.zeros((50, 50), np.float32)
    mask[10:40, 10:40] = 1
    mask[20:25, 20:25] = 0       # a tie or a dark button
    mask[0:10, 25:28] = 0        # opening to the border stays background
    filled = pa._fill_holes(mask)
    assert filled[22, 22] == 1
    assert filled[0, 0] == 0


def test_no_faces_gives_generic_skin_and_no_subject():
    a = analyze(portrait(), None)
    assert a.faces == [] and a.subject is None and a.skin_model == 'generic'
    assert a.summary()['has_subject'] is False


def test_summary_is_normalized_and_bounded():
    a = analyze(portrait(), [yunet_row(*FACE)])
    summary = a.summary()
    face = summary['faces'][0]
    assert summary['width'] == W and summary['height'] == H
    assert all(0 <= v <= 1 for v in face['box'])
    assert set(face['landmarks']) == set(pa.LANDMARK_NAMES)
    assert all(0 <= c <= 1 for p in face['landmarks'].values() for c in p)
    assert abs(face['roll']) < 1


def test_roll_follows_the_eye_line():
    row = yunet_row(*FACE)
    row[7] += 20  # left eye lower than right: head tilted clockwise on screen
    face = pa.detect_faces(portrait(), StubDetector([row]))[0]
    assert 20 < face.roll_degrees < 35


def test_large_images_are_downscaled_and_bad_files_rejected(tmp_path):
    big = np.full((3000, 2000, 3), 128, np.uint8)
    path = tmp_path / 'big.jpg'
    cv2.imwrite(str(path), big)
    h, w = pa.load_image(str(path)).shape[:2]
    assert abs(h * w - pa.ANALYSIS_PIXELS) < 0.01 * pa.ANALYSIS_PIXELS and abs(h / w - 1.5) < 0.01
    junk = tmp_path / 'junk.png'
    junk.write_bytes(b'not an image')
    with pytest.raises(pa.PhotoAnalysisError) as error:
        pa.load_image(str(junk))
    assert error.value.photo_code == 'unsupported_image'


def test_run_writes_masks_without_overwriting(tmp_path, monkeypatch):
    img = portrait()
    source = tmp_path / 'source.png'
    cv2.imwrite(str(source), img)
    monkeypatch.setattr(pa.cv2, 'FaceDetectorYN', type('Y', (), {'create': staticmethod(lambda *a: StubDetector([yunet_row(*FACE)]))}))
    result = pa.run_photo_analysis(str(source), str(tmp_path))
    assert result['has_subject'] and len(result['faces']) == 1
    for name in ('skin.png', 'subject.png'):
        mask = cv2.imread(str(tmp_path / name), cv2.IMREAD_UNCHANGED)
        assert mask.shape == (H, W) and mask.dtype == np.uint8
    with pytest.raises(FileExistsError):
        pa.run_photo_analysis(str(source), str(tmp_path))


def test_real_detector_loads_and_handles_a_faceless_image():
    if not os.path.isfile(pa._model_path()):
        pytest.skip('YuNet model not present')
    a = pa.analyze_image(np.full((240, 320, 3), 90, np.uint8))
    assert a.faces == [] and a.subject is None


def _px(box):
    x, y, w, h = box
    return x * W, y * H, w * W, h * H


def test_smart_crops_keep_the_face_whole_and_eyes_high():
    a = analyze(portrait(), [yunet_row(*FACE)])
    result = a.summary()['smart_crops']
    assert result['basis'] == 'faces'
    assert set(result['crops']) == {'9:16', '4:5', '1:1', '16:9'}
    fx, fy, fw, fh = FACE
    for name, crop in result['crops'].items():
        x, y, w, h = _px(crop['box'])
        ratio = {'9:16': 9 / 16, '4:5': 4 / 5, '1:1': 1, '16:9': 16 / 9}[name]
        assert abs(w / h - ratio) < 0.01, name
        assert x >= -0.5 and y >= -0.5 and x + w <= W + 0.5 and y + h <= H + 0.5, name
        assert crop['all_faces_inside'], name
        assert x <= fx and x + w >= fx + fw and y <= fy and y + h >= fy + fh, name
    # Tall crops are full width here, so composition shows in y: eyes near the upper third.
    x, y, w, h = _px(result['crops']['4:5']['box'])
    eyes = FACE[1] + 0.38 * FACE[3]
    assert abs((eyes - y) / h - 1 / 3) < 0.08


def test_smart_crops_without_faces_are_centred():
    result = analyze(portrait(), None).summary()['smart_crops']
    assert result['basis'] == 'center'
    x, y, w, h = _px(result['crops']['1:1']['box'])
    assert abs((x + w / 2) - W / 2) < 1


def test_smart_crops_report_when_a_group_cannot_fit():
    rows = [yunet_row(10, 200, 60, 80), yunet_row(330, 200, 60, 80)]
    crop = analyze(portrait(), rows).summary()['smart_crops']['crops']['9:16']
    assert crop['all_faces_inside'] is False


def test_yaw_from_landmarks_and_profile_torso_sits_behind_the_face():
    frontal = pa.detect_faces(portrait(), StubDetector([yunet_row(*FACE)]))[0]
    assert abs(frontal.yaw) < 0.1
    row = yunet_row(*FACE)
    row[8] -= 30  # nose well left of the eyes: facing screen-left, profile
    profile = pa.detect_faces(portrait(), StubDetector([row]))[0]
    assert profile.yaw < -0.9
    seeds = pa._seed_mask((H, W), [profile])
    frontal_seeds = pa._seed_mask((H, W), [frontal])

    def body_left(s):
        rows = s[FACE[1] + int(1.4 * FACE[3]):H]
        return np.nonzero(np.isin(rows, (cv2.GC_FGD, cv2.GC_PR_FGD)).any(axis=0))[0].min()
    # The body template shifts towards the back of the head (screen-right here).
    assert body_left(seeds) >= body_left(frontal_seeds) + 0.5 * FACE[2]
    # No certain chest is claimed for a profile; a frontal face gets one.
    assert not (seeds[FACE[1] + int(1.6 * FACE[3]):, :] == cv2.GC_FGD).any()
    assert (frontal_seeds[FACE[1] + int(1.6 * FACE[3]):, :] == cv2.GC_FGD).any()


def test_panoramas_are_scaled_by_pixel_count_so_faces_stay_detectable():
    assert pa.analysis_scale(12000, 800) > 0.3          # not 1024/12000
    w, h = round(12000 * pa.analysis_scale(12000, 800)), round(800 * pa.analysis_scale(12000, 800))
    assert w <= pa.MAX_SIDE and h >= 250
    assert pa.analysis_scale(640, 480) == 1.0           # small photos untouched
    assert pa.analysis_scale(100000, 10) == pa.MAX_SIDE / 100000


# ---------------------------------------------------------------- auto-correct

def _grey_scene(level=0.5, cast=(1.0, 1.0, 1.0), size=(240, 320)):
    """A grey wall with a white card and a dark object, under a coloured light (BGR cast)."""
    img = np.full(size + (3,), level, np.float32)
    img[40:120, 40:140] = min(0.92, level * 1.8)
    img[150:220, 180:300] = 0.03
    img = np.clip(img * np.array(cast, np.float32), 0, 1)
    return (img * 255).astype(np.uint8)


def test_tone_mirror_matches_the_shader_formulas():
    c = np.array([[[0.2, 0.4, 0.6]]], np.float32)
    assert np.allclose(pa.apply_tone(c, exposure=0.5), np.clip(c * 2, 0, 1))
    wb = pa.apply_tone(c, temperature=0.5)
    assert np.allclose(wb, c * np.array([1.08, 1.0, 0.91]))
    assert np.allclose(pa.apply_tone(c), c)


def test_a_neutral_well_exposed_scene_is_left_alone():
    auto = pa.auto_adjust(_grey_scene(), [], np.zeros((240, 320), np.float32))
    assert auto['basis'] == 'scene'
    assert all(abs(auto[k]) <= 3 for k in ('exposure', 'temperature', 'tint', 'shadows', 'blacks', 'whites'))
    assert auto['notes'] == []


def test_a_warm_cast_is_mostly_removed():
    warm = _grey_scene(cast=(0.78, 0.95, 1.12))  # BGR: tungsten
    auto = pa.auto_adjust(warm, [], np.zeros((240, 320), np.float32))
    assert auto['temperature'] < -15 and 'cooler' in auto['notes']
    rgb = cv2.cvtColor(warm, cv2.COLOR_BGR2RGB).astype(np.float32) / 255
    fixed = pa.apply_tone(rgb, auto['exposure'] / 100, auto['temperature'] / 100, auto['tint'] / 100)
    card_before, card_after = rgb[60:100, 60:120].mean((0, 1)), fixed[60:100, 60:120].mean((0, 1))
    assert np.ptp(card_after) < 0.7 * np.ptp(card_before)  # the white card is closer to neutral


def test_auto_never_adds_clipping_and_dark_scenes_get_brighter():
    dark = _grey_scene(level=0.12)
    auto = pa.auto_adjust(dark, [], np.zeros((240, 320), np.float32))
    assert auto['exposure'] > 10
    rgb = cv2.cvtColor(dark, cv2.COLOR_BGR2RGB).astype(np.float32) / 255
    out = pa.apply_tone(rgb, auto['exposure'] / 100)
    assert (out >= 0.995).any(axis=-1).mean() <= (rgb >= 0.995).any(axis=-1).mean() + 0.006


def test_face_exposure_does_not_normalise_skin_tone():
    # A well-lit portrait with deep skin: the face is darker than a light-skinned
    # face would be, but the photo is fine; auto must not brighten it.
    img = portrait(background=(170, 170, 170))
    face = np.zeros(img.shape[:2], np.uint8)
    cv2.ellipse(face, (200, 175), (50, 66), 0, 0, 360, 255, -1)
    img[face > 0] = (45, 62, 92)  # deep skin, BGR
    a = analyze(img, [yunet_row(*FACE)])
    assert abs(a.auto['exposure']) <= 3 and a.auto['shadows'] == 0
