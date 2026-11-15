"""Signal scan smoke tests against generated footage."""

import os
import shutil
import subprocess
import tempfile
import unittest

from clip_engine.services.event_model import SignalTimeline
from clip_engine.services.signal_scan import scan_timeline


def _make_video(path: str, seconds: float = 6.0) -> bool:
    if not shutil.which("ffmpeg"):
        return False
    command = [
        "ffmpeg", "-nostdin", "-v", "error", "-y",
        "-f", "lavfi", "-i", f"testsrc2=size=320x180:rate=30:duration={seconds}",
        "-f", "lavfi", "-i", f"sine=frequency=330:duration={seconds}",
        "-shortest", "-pix_fmt", "yuv420p", path,
    ]
    try:
        subprocess.run(command, check=True, timeout=60,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError):
        return False
    return os.path.isfile(path)


class SignalScanTest(unittest.TestCase):
    def test_scan_produces_timeline(self):
        with tempfile.TemporaryDirectory() as work:
            video = os.path.join(work, "clip.mp4")
            if not _make_video(video):
                self.skipTest("ffmpeg is unavailable")
            timeline = scan_timeline(video, work, 320, 180, 6000, "sports")
            self.assertIsInstance(timeline, SignalTimeline)
            self.assertTrue(timeline.visual)
            self.assertGreaterEqual(len(timeline.shots), 1)
            self.assertTrue(timeline.diagnostics.get("has_audio"))
            restored = SignalTimeline.from_json(timeline.to_json(include_visual=False))
            self.assertEqual(restored.duration_ms, 6000)
            self.assertEqual(restored.content_type, "sports")
            for event in timeline.events:
                self.assertLessEqual(event.start_ms, event.end_ms)
                self.assertGreaterEqual(event.confidence, 0.0)

    def test_vlog_content_does_not_crash(self):
        with tempfile.TemporaryDirectory() as work:
            video = os.path.join(work, "clip.mp4")
            if not _make_video(video, seconds=3.0):
                self.skipTest("ffmpeg is unavailable")
            timeline = scan_timeline(video, work, 320, 180, 3000, "vlog")
            self.assertEqual(timeline.content_type, "vlog")
            self.assertTrue(timeline.visual)


if __name__ == "__main__":
    unittest.main()
