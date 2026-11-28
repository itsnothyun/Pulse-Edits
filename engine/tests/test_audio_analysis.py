"""Local audio analysis: beat grid, crowd surge and silence handling."""

import os
import subprocess
import tempfile
import unittest
import wave

import numpy as np

from clip_engine.services.audio_analysis import (
    HOP_MS,
    SAMPLE_RATE,
    analyze_audio,
    beat_grid_from_flux,
    default_beat_grid,
)


def _write_clicks(path: str, seconds: float = 20.0, bpm: float = 120.0) -> None:
    samples = np.zeros(int(SAMPLE_RATE * seconds), dtype=np.float32)
    rng = np.random.RandomState(7)
    period = 60.0 / bpm
    for beat in np.arange(0, seconds, period):
        start = int(beat * SAMPLE_RATE)
        length = int(0.02 * SAMPLE_RATE)
        samples[start:start + length] += rng.uniform(-0.9, 0.9, length)
    pcm = (np.clip(samples, -1, 1) * 32767).astype("<i2")
    with wave.open(path, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(SAMPLE_RATE)
        handle.writeframes(pcm.tobytes())


class AudioAnalysisTest(unittest.TestCase):
    def test_beat_grid_from_flux_finds_tempo(self):
        period_frames = 25  # 120 BPM at a 20 ms hop
        flux = np.zeros(2000, dtype=np.float32)
        flux[::period_frames] = 1.0
        grid = beat_grid_from_flux(flux, 2000 * HOP_MS)
        self.assertAlmostEqual(grid.tempo_bpm, 120.0, delta=3.0)
        self.assertEqual(grid.source, "audio")
        self.assertGreater(len(grid.beats_ms), 60)
        self.assertTrue(grid.downbeats_ms)

    def test_silent_audio_degrades(self):
        with tempfile.TemporaryDirectory() as work:
            source = os.path.join(work, "silent.wav")
            with wave.open(source, "wb") as handle:
                handle.setnchannels(1)
                handle.setsampwidth(2)
                handle.setframerate(SAMPLE_RATE)
                handle.writeframes(b"\x00\x00" * SAMPLE_RATE)
            result = analyze_audio(source, work, 1000)
            self.assertTrue(result.features.has_audio)
            self.assertEqual(result.beats.source, "none")
            self.assertEqual(result.beats.beats_ms, [])

    def test_missing_audio_is_not_an_error(self):
        with tempfile.TemporaryDirectory() as work:
            result = analyze_audio(os.path.join(work, "missing.mp4"), work, 5000)
            self.assertFalse(result.features.has_audio)
            self.assertEqual(result.beats.source, "none")

    def test_default_grid_is_marked(self):
        grid = default_beat_grid(4000, bpm=120)
        self.assertEqual(grid.source, "default")
        self.assertAlmostEqual(grid.tempo_bpm, 120.0)
        self.assertEqual(len(grid.beats_ms), 9)


if __name__ == "__main__":
    unittest.main()
