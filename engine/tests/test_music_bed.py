"""Music bed mixing: ducked mix replaces the clip, failures keep the render."""

import os
import shutil
import subprocess
import tempfile
import unittest

from clip_engine.services.rendering_service import RenderRequest, RenderingService


def _ffmpeg(args: list[str], timeout: int = 60) -> bool:
    if not shutil.which("ffmpeg"):
        return False
    try:
        subprocess.run(
            ["ffmpeg", "-nostdin", "-v", "error", "-y", *args],
            check=True, timeout=timeout,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    return True


def _probe(path: str, entries: str) -> str:
    done = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", entries, "-of", "csv=p=0", path],
        capture_output=True, text=True, timeout=30,
    )
    return done.stdout.strip()


class MusicBedTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.work = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.work, ignore_errors=True)

    def _clip(self, name: str = "clip.mp4", seconds: float = 3.0) -> str:
        path = os.path.join(self.work, name)
        made = _ffmpeg([
            "-f", "lavfi", "-i", f"testsrc2=size=320x180:rate=30:duration={seconds}",
            "-f", "lavfi", "-i", f"sine=frequency=300:duration={seconds}",
            "-shortest", "-pix_fmt", "yuv420p", path,
        ])
        self.assertTrue(made, "ffmpeg is unavailable")
        return path

    def _music(self, name: str = "bed.wav", seconds: float = 1.0) -> str:
        path = os.path.join(self.work, name)
        made = _ffmpeg([
            "-f", "lavfi", "-i", f"sine=frequency=640:duration={seconds}",
            path,
        ])
        self.assertTrue(made, "ffmpeg is unavailable")
        return path

    def _request(self, clip: str, music: str | None) -> RenderRequest:
        return RenderRequest(
            video_path=clip, output_path=clip, start_time_ms=0, end_time_ms=3000,
            source_width=320, source_height=180,
            music_path=music, music_gain_db=-18.0, music_duck_db=-9.0,
        )

    async def test_mix_replaces_clip_and_keeps_duration(self):
        clip = self._clip()
        music = self._music()
        before = _probe(clip, "format=duration")
        service = RenderingService()
        await service._mix_music(self._request(clip, music))
        self.assertTrue(os.path.isfile(clip))
        self.assertGreater(os.path.getsize(clip), 0)
        after = float(_probe(clip, "format=duration"))
        self.assertAlmostEqual(after, float(before), delta=0.5)
        self.assertTrue(_probe(clip, "stream=codec_type"))

    async def test_missing_track_leaves_clip_untouched(self):
        clip = self._clip()
        stat = os.stat(clip)
        service = RenderingService()
        await service._mix_music(self._request(clip, os.path.join(self.work, "nope.mp3")))
        current = os.stat(clip)
        self.assertEqual(current.st_size, stat.st_size)
        self.assertEqual(current.st_mtime_ns, stat.st_mtime_ns)


if __name__ == "__main__":
    unittest.main()
