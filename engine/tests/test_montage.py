"""Montage: beat-cut planning, highlight ranking, beat refinement and a tiny real render."""

import json
import os
import shutil
import subprocess

import numpy as np
import pytest

from clip_engine.services import montage_plan as mp
from clip_engine.services.montage_analysis import refine_beats

FIXTURES = os.path.join(os.path.dirname(__file__), "fixtures", "montage")


def load(name):
    with open(os.path.join(FIXTURES, name), encoding="utf-8") as handle:
        return json.load(handle)


def grid_with_structure():
    data = load("music_120bpm_drop.json")
    phase, phrases, drops = mp.music_structure(data["beats"], data["energy"], data["strength"])
    return mp.MusicGrid(downbeat_phase=phase, phrases=phrases, drops=drops, **data)


# ------------------------------------------------------------- beat planning

def test_structure_finds_downbeat_phase_and_drop():
    grid = grid_with_structure()
    assert grid.downbeat_phase == 0
    assert grid.drops == [32]
    assert 0 in grid.phrases and 16 in grid.phrases and 32 in grid.phrases


def test_every_cut_lands_on_a_beat_within_half_a_frame():
    grid = grid_with_structure()
    slots = mp.plan_slots(grid, 30000)
    assert slots[0].start_frame == 0
    for a, b in zip(slots, slots[1:]):
        assert a.end_frame == b.start_frame  # no gaps, no overlaps
    for slot in slots:
        assert slot.end_ms in grid.beats
        assert abs(slot.end_frame - slot.end_ms * mp.FPS / 1000) <= 0.5
    offsets = mp.beat_offsets([s.start_frame for s in slots[1:]], grid.beats)
    assert max(abs(o) for o in offsets) <= 0.5


def test_ends_on_a_downbeat_near_the_target_and_never_past_it():
    grid = grid_with_structure()
    for target in (15000, 30000):
        slots = mp.plan_slots(grid, target)
        assert slots[-1].end_ms <= target
        assert target - slots[-1].end_ms <= 4 * grid.period_ms
        assert grid.is_downbeat(slots[-1].end_beat)


def test_phrases_hold_longer_and_drops_cut_faster():
    grid = grid_with_structure()
    slots = mp.plan_slots(grid, 38000)
    lengths = {}
    for slot in slots:
        lengths.setdefault(slot.kind, []).append(slot.end_ms - slot.start_ms)
    assert "drop" in lengths and ("phrase" in lengths or "opening" in lengths)
    long_holds = lengths.get("phrase", []) + lengths.get("opening", [])
    assert np.mean(long_holds) > np.mean(lengths["drop"])
    # A drop always opens a fresh shot exactly on its beat.
    assert any(s.start_beat == 32 and s.kind == "drop" for s in slots)
    assert all(s.end_ms - s.start_ms >= mp.MIN_SHOT_MS for s in slots)


def test_punch_and_ramp_only_on_strong_hits():
    grid = grid_with_structure()
    slots = mp.plan_slots(grid, 38000, punch=True, ramp=True)
    assert any(s.punch for s in slots)
    for slot in slots:
        if slot.punch or slot.ramp:
            assert slot.hit
    assert not any(s.punch for s in mp.plan_slots(grid, 38000, punch=False))


def test_sound_shorter_than_target_caps_the_length():
    grid = grid_with_structure()
    assert mp.clamp_target(60000, grid.duration_ms) == grid.duration_ms
    assert mp.clamp_target(0, grid.duration_ms) == grid.duration_ms
    slots = mp.plan_slots(grid, mp.clamp_target(60000, grid.duration_ms))
    assert slots[-1].end_ms <= grid.duration_ms


# ------------------------------------------------------------- ranking

def test_black_and_frozen_frames_never_make_moments():
    moments = mp.build_moments(load("sources_three.json")["sources"])
    for m in moments:
        if m.source == 1:
            assert m.peak_ms < 60 * 250  # source 1 is black from frame 60
        if m.source == 2:
            assert m.peak_ms < 30 * 250  # source 2 is frozen from frame 30


def test_moments_respect_scene_cuts():
    moments = [m for m in mp.build_moments(load("sources_three.json")["sources"]) if m.source == 0]
    cut = 60 * 250
    for m in moments:
        assert m.end_ms <= cut or m.start_ms >= cut


def test_busy_footage_outranks_calm_footage():
    moments = mp.build_moments(load("sources_three.json")["sources"])
    best = {s: max(m.score for m in moments if m.source == s) for s in {m.source for m in moments}}
    assert best[0] > best[1]


def test_ranking_skips_near_duplicates_and_spreads_sources():
    moments = mp.build_moments(load("sources_three.json")["sources"])
    picked = mp.rank_moments(moments, 6)
    # Look-alikes only once every distinct moment is used; never the same take twice.
    strict = 0
    while strict < len(picked) and not any(mp.near_duplicate(picked[strict], p) for p in picked[:strict]):
        strict += 1
    assert strict >= 2
    for i, a in enumerate(picked):
        for b in picked[i + 1:]:
            assert a.id != b.id and not (a.source == b.source and abs(a.peak_ms - b.peak_ms) < mp.SAME_SOURCE_GAP_MS)
    assert len({m.source for m in picked}) == 3


def test_fixed_camera_fills_with_distinct_moments_instead_of_repeats():
    signature = [float(i % 7) for i in range(64)] + [1 / 24] * 24
    moments = [mp.Moment(f"m{i}", 0, "video", i * 5000, i * 5000 + 4000, i * 5000 + 2000, 0.9 - i * 0.01, {}, (0.5, 0.5), None, signature)
               for i in range(10)]
    picked = mp.rank_moments(moments, 8)
    assert len(picked) == 8 and len({m.id for m in picked}) == 8


def test_long_single_take_yields_many_moments():
    frames = []
    for k in range(240 * 4):  # a 4-minute take, no cuts
        frames.append({"t": k * 250, "scene": 0.02, "motion": 0.3 + 0.2 * ((k // 20) % 3), "sharpness": 0.7, "aesthetic": 0.5,
                       "brightness": 0.5, "audio": 0.1, "faces": 0.0, "face": None, "focus": [0.5, 0.5], "frozen": False,
                       "signature": [float((k // 40 + i) % 5) for i in range(64)] + [1 / 24] * 24})
    source = {"index": 0, "kind": "video", "duration_ms": 240000, "step_ms": 250, "frames": frames}
    assert len(mp.build_moments([source])) >= 30


def test_seed_zero_is_deterministic_and_other_seeds_vary():
    moments = mp.build_moments(load("sources_three.json")["sources"])
    a = [m.id for m in mp.rank_moments(moments, 5)]
    assert a == [m.id for m in mp.rank_moments(moments, 5)]
    takes = {tuple(m.id for m in mp.rank_moments(moments, 5, seed=s)) for s in range(1, 30)}
    assert len(takes) > 1


def test_locked_moments_stay():
    moments = mp.build_moments(load("sources_three.json")["sources"])
    keep = moments[-1].id
    assert mp.rank_moments(moments, 4, seed=3, keep=[keep])[0].id == keep


def test_similarity_identical_and_different():
    moments = mp.build_moments(load("sources_three.json")["sources"])
    a = moments[0]
    assert mp.similarity(a.signature, a.signature) > 0.99
    other = next(m for m in moments if m.source == 1)
    assert mp.similarity(a.signature, other.signature) < mp.DUPLICATE_SIMILARITY


# ------------------------------------------------------------- full plan

def test_make_plan_fills_slots_with_crops_and_alternatives():
    sources = load("sources_three.json")["sources"]
    moments = mp.build_moments(sources)
    analysis = {"sources": [{k: v for k, v in s.items() if k != "frames"} for s in sources],
                "moments": [m.to_dict() for m in moments]}
    plan = mp.make_plan(analysis, grid_with_structure(), 15000, "9:16")
    assert plan["frames"] == plan["shots"][-1]["end_frame"]
    for a, b in zip(plan["shots"], plan["shots"][1:]):
        assert a["source"] != b["source"] or a["moment"] != b["moment"]
    for shot in plan["shots"]:
        x, y, w, h = shot["crop"]
        src = analysis["sources"][shot["source"]]
        assert x >= 0 and y >= 0 and x + w <= src["width"] and y + h <= src["height"]
        assert abs(w / h - 9 / 16) < 0.01
        assert 0 <= shot["src_start_ms"] and shot["src_start_ms"] + shot["src_ms"] <= src["duration_ms"]
    # Removing a shot merges its time into the previous one; cuts stay on beats.
    edited = dict(plan)
    edited["shots"] = plan["shots"][:2] + plan["shots"][3:]
    retimed = mp.retime_shots(edited, analysis)
    assert retimed["frames"] == plan["frames"]
    assert retimed["shots"][1]["end_frame"] == plan["shots"][2]["end_frame"]


def test_crop_keeps_faces_inside_and_on_the_upper_third():
    m = mp.Moment("x", 0, "video", 0, 4000, 2000, 1.0, {}, (0.8, 0.3), [0.75, 0.2, 0.1, 0.15], [])
    x, y, w, h = mp.crop_box(m, 1920, 1080, "9:16")
    assert x <= 0.75 * 1920 and x + w >= 0.85 * 1920
    assert (w, h) == (606, 1080)


def test_ramp_reads_less_source_than_it_plays():
    m = mp.Moment("x", 0, "video", 0, 9000, 5000, 1.0, {}, (0.5, 0.5), None, [])
    slot = mp.Slot(0, 0, 2000, 0, 60, -1, 3, "drop", 1.0, True, True, True)
    window = mp.source_window(m, slot, 20000)
    assert window["src_ms"] == 1400 and window["ramp_at_ms"] == 800
    assert window["src_start_ms"] == 5000 - 800


# ------------------------------------------------------------- beat refinement

def test_refine_snaps_a_drifting_lattice_onto_onsets():
    hop = 23.22
    period = 500.0
    flux = np.zeros(1800)
    true_beats = [300 + i * 503.0 for i in range(70)]  # the real tempo is a little slower
    for t in true_beats:
        k = int(round(t / hop))
        if k + 1 < flux.size:
            flux[k] = 1.0
            flux[k - 1] = flux[k + 1] = 0.4
    lattice = [int(300 + i * period) for i in range(70)]
    refined = refine_beats(lattice, flux, hop, period, 41000)
    drift_before = max(abs(a - b) for a, b in zip(lattice, true_beats))
    drift_after = max(abs(a - b) for a, b in zip(refined, true_beats))
    assert drift_before > 150
    assert drift_after <= hop / 2 + 1


# ------------------------------------------------------------- render

@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="needs ffmpeg")
def test_render_is_frame_exact(tmp_path):
    from clip_engine.services.montage_render import render_montage
    video = str(tmp_path / "src.mp4")
    music = str(tmp_path / "music.m4a")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=8",
                    "-c:v", "mpeg4", "-q:v", "3", "-pix_fmt", "yuv420p", video], check=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=f=220:d=6", "-c:a", "aac", music], check=True)
    grid = mp.MusicGrid(duration_ms=6000, beats=[500 * i + 250 for i in range(12)], bpm=120.0, period_ms=500.0)
    moments = [mp.Moment(f"m{i}", 0, "video", i * 2000, i * 2000 + 2000, i * 2000 + 1000, 1.0 - i / 10, {}, (0.5, 0.5), None, [])
               for i in range(4)]
    analysis = {"sources": [{"index": 0, "kind": "video", "path": video, "width": 640, "height": 360,
                             "duration_ms": 8000, "has_audio": False}],
                "moments": [m.to_dict() for m in moments]}
    plan = mp.make_plan(analysis, grid, 5000, "1:1", punch=True)
    out = str(tmp_path / "out.mp4")
    result = render_montage(plan, analysis, music, out, str(tmp_path), preview=True)
    probe = subprocess.run(["ffprobe", "-v", "error", "-count_frames", "-select_streams", "v:0",
                            "-show_entries", "stream=nb_read_frames,width,height", "-of", "csv=p=0", out],
                           capture_output=True, text=True, check=True).stdout.strip().split(",")
    assert int(probe[2]) == plan["frames"] == result["frames"]
    assert (int(probe[0]), int(probe[1])) == (540, 540)


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="needs ffmpeg")
def test_cuts_between_video_and_photo_land_on_the_planned_frame(tmp_path):
    """Each output frame shows the shot the plan put there: a red video, a blue still."""
    from clip_engine.services.montage_render import render_montage
    video, photo, music = str(tmp_path / "red.mp4"), str(tmp_path / "blue.jpg"), str(tmp_path / "m.m4a")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=red:s=320x320:r=60000/1001:d=8",
                    "-c:v", "mpeg4", "-q:v", "2", "-pix_fmt", "yuv420p", video], check=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=blue:s=400x400", "-frames:v", "1", photo], check=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=f=220:d=6", "-c:a", "aac", music], check=True)
    sources = [{"index": 0, "kind": "video", "path": video, "width": 320, "height": 320, "duration_ms": 8000, "has_audio": False},
               {"index": 1, "kind": "photo", "path": photo, "render_path": photo, "width": 400, "height": 400, "duration_ms": 0, "has_audio": False}]
    moments = [mp.Moment("v", 0, "video", 0, 8000, 4000, 0.9, {}, (0.5, 0.5), None, []),
               mp.Moment("p", 1, "photo", 0, 8000, 0, 0.8, {}, (0.5, 0.5), None, [])]
    cuts = [0, 17, 29, 46, 61, 77, 90]  # odd lengths on purpose
    shots = []
    for i, (a, b) in enumerate(zip(cuts, cuts[1:])):
        slot = mp.Slot(i, round(a * 1000 / 30), round(b * 1000 / 30), a, b, -1, -1, "low", 0.5, False)
        shots.append(mp.shot_record(slot, moments[i % 2], sources[i % 2], "1:1"))
    plan = {"fps": 30, "size": [320, 320], "aspect": "1:1", "frames": cuts[-1], "shots": shots}
    out = str(tmp_path / "out.mp4")
    render_montage(plan, {"sources": sources, "moments": [m.to_dict() for m in moments]}, music, out, str(tmp_path))
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", out, "-vf", "scale=8:8", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"],
                         capture_output=True, check=True).stdout
    frames = np.frombuffer(raw, dtype=np.uint8).reshape(-1, 8, 8, 3).mean(axis=(1, 2))
    assert len(frames) == cuts[-1]
    # Constant frame rate all the way through: a full-range still once made FFmpeg
    # rebuild the graph mid-stream and the timestamps after it collapsed.
    pts = [int(v) for v in subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts",
                                           "-of", "csv=p=0", out], capture_output=True, text=True, check=True).stdout.split()]
    steps = {b - a for a, b in zip(sorted(pts), sorted(pts)[1:])}
    assert len(steps) == 1, steps
    for i, (a, b) in enumerate(zip(cuts, cuts[1:])):
        red = i % 2 == 0
        for f in (a, b - 1):
            assert (frames[f][0] > frames[f][2]) == red, (i, f, frames[f])
