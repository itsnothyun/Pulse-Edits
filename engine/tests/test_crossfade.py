"""Beat-synced crossfades borrow removed time, so the edit clock is unchanged."""
import os
import shutil
import subprocess
import tempfile

import pytest

from clip_engine.services.layout_analyzer import ClipLayoutPlan, LayoutType, ShotLayout
from clip_engine.services.layout_renderer import build_layout_graph


def plan(window_ms=3000):
    return ClipLayoutPlan(shots=[ShotLayout(0, window_ms, LayoutType.SCREEN)], source_width=160, source_height=90)


def test_crossfade_uses_removed_gap_and_acrossfade():
    graph = build_layout_graph(plan(), 160, 90, keeps=[(0, 1000), (1500, 2500)], with_audio=True, crossfade_s=.12)
    assert "xfade=transition=fade:duration=0.200000:offset=0.900000" in graph
    assert "acrossfade=d=0.200000" in graph
    assert "concat=n=2:v=1:a=0" not in graph
    # Both sides borrow 3 frames (0.1 s): 33 + 33 - 6 = 60 frames = 2.0 s.
    assert "trim=start_frame=0:end_frame=33" in graph
    assert "trim=start_frame=42:end_frame=75" in graph


def test_contiguous_or_too_tight_keeps_stay_hard_cuts():
    contiguous = build_layout_graph(plan(), 160, 90, keeps=[(0, 1000), (1000, 2000)], with_audio=True, crossfade_s=.12)
    tight = build_layout_graph(plan(), 160, 90, keeps=[(0, 1000), (1010, 2000)], with_audio=True, crossfade_s=.12)
    for graph in (contiguous, tight):
        assert "xfade" not in graph
        assert "acrossfade" not in graph


@pytest.mark.skipif(shutil.which("ffmpeg") is None or shutil.which("ffprobe") is None, reason="ffmpeg required")
def test_crossfade_render_keeps_duration():
    with tempfile.TemporaryDirectory() as work:
        source, output = os.path.join(work, "s.mp4"), os.path.join(work, "o.mp4")
        subprocess.run([
            "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=30:duration=3",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", source,
        ], check=True)
        graph = build_layout_graph(plan(), 160, 90, keeps=[(0, 1000), (1500, 2500)], with_audio=True, crossfade_s=.12)
        subprocess.run([
            "ffmpeg", "-v", "error", "-i", source, "-filter_complex", graph,
            "-map", "[base]", "-map", "[aout]", "-c:v", "libx264", "-c:a", "aac", "-t", "2", output,
        ], check=True)
        duration = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", output],
            check=True, capture_output=True, text=True,
        ).stdout.strip()
        assert float(duration) == pytest.approx(2.0, abs=.05)
