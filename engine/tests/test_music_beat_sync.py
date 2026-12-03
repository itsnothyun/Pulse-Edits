"""Soundtrack-driven beat sync: the music's grid, placed at each clip start."""
from types import SimpleNamespace

from clip_engine.services.director import (apply_music_beat_sync, music_timeline, music_tolerance_ms,
                                           music_track_grid)
from clip_engine.services.event_model import BeatGrid, SignalTimeline

TRACK = {"duration_ms": 2000, "beats": [0, 500, 1000, 1500], "bpm": 120.0, "period_ms": 500.0}


def seg(start, end):
    return SimpleNamespace(start_time_ms=start, end_time_ms=end)


def test_grid_loops_with_the_track():
    grid = music_track_grid(TRACK, 4600)
    assert grid.source == "music"
    assert grid.beats_ms == [0, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500]


def test_empty_track_gives_no_grid():
    assert not music_track_grid({"beats": [], "duration_ms": 1000}, 5000).available
    assert not music_track_grid({"beats": [100], "duration_ms": 0}, 5000).available


def test_tolerance_is_half_a_beat_with_a_cap():
    assert music_tolerance_ms(TRACK) == 250
    assert music_tolerance_ms({"period_ms": 2000}) == 400
    assert music_tolerance_ms({}) == 80


def test_clip_ends_land_on_music_beats_without_overlap():
    segments = [seg(10_000, 14_180), seg(14_300, 20_000)]
    changes = apply_music_beat_sync(segments, TRACK, 60_000)
    # 4180 ms snaps to 4000 (the clip is 8 beats long); the second clip is
    # already 5700 -> 5500 (ends at 19.8 s).
    assert segments[0].end_time_ms == 14_000
    assert segments[1].end_time_ms == 19_800
    assert [c["source"] for c in changes] == ["music", "music"]


def test_end_never_moves_into_the_next_clip_or_past_the_source():
    segments = [seg(0, 4_400), seg(4_420, 6_000)]
    apply_music_beat_sync(segments, TRACK, 6_100)
    assert segments[0].end_time_ms == 4_400  # 4500 would overlap the next clip
    assert segments[1].end_time_ms == 6_000 or segments[1].end_time_ms <= 6_100


def test_timeline_copy_carries_the_music_grid_on_the_source_clock():
    timeline = SignalTimeline(beats=BeatGrid(beats_ms=[1, 2, 3], source="audio"))
    copy = music_timeline(timeline, TRACK, 10_000, 11_200)
    assert copy.beats.beats_ms == [10_000, 10_500, 11_000]
    assert timeline.beats.source == "audio"
