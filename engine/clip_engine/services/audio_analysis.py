"""Local audio analysis: energy, crowd surges and a beat grid.

Pure NumPy over a mono PCM stream decoded by FFmpeg. No librosa/Numba in the
shipped bundle, no provider calls, bounded memory: frames are analysed in
chunks and only decimated envelopes are persisted.

Used by the highlight intelligence layer (see docs/HIGHLIGHT_INTELLIGENCE.md).
"""

from __future__ import annotations

import logging
import os
import subprocess
import wave
from dataclasses import dataclass
from typing import Iterable, Optional

import numpy as np

from clip_engine.services.event_model import (
    AudioFeatures,
    BeatGrid,
    CrowdSurge,
)
from clip_engine.services.media_process import media_child_env

logger = logging.getLogger(__name__)

SAMPLE_RATE = 16000
WINDOW_MS = 40
HOP_MS = 20
WINDOW = SAMPLE_RATE * WINDOW_MS // 1000
HOP = SAMPLE_RATE * HOP_MS // 1000

# Crowd noise lives in the low-mid band; commentary sits higher and more
# narrowly. A surge must beat the rolling baseline by this factor.
CROWD_BAND_HZ = (200, 2000)
CROWD_RATIO = 2.4
CROWD_MIN_MS = 350

# Beat tracking
MIN_BPM = 55
MAX_BPM = 205
BEAT_CONFIDENCE_FLOOR = 0.18


@dataclass
class AudioAnalysisResult:
    features: AudioFeatures
    beats: BeatGrid


def extract_mono_wav(video_path: str, output_path: str, timeout: float = 600.0) -> Optional[str]:
    """Decode the first audio stream to a 16 kHz mono WAV. None when silent."""
    command = [
        "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
        "-i", video_path, "-map", "0:a:0?", "-vn", "-ac", "1",
        "-ar", str(SAMPLE_RATE), "-acodec", "pcm_s16le", output_path,
    ]
    try:
        result = subprocess.run(
            command,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=timeout,
            env=media_child_env(),
            check=False,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        logger.warning("Audio extraction failed: %s", exc)
        return None
    if result.returncode != 0 or not os.path.isfile(output_path):
        return None
    try:
        with wave.open(output_path, "rb") as handle:
            if handle.getnframes() <= 0:
                return None
    except (OSError, wave.Error):
        return None
    return output_path


def _read_pcm(path: str) -> np.ndarray:
    with wave.open(path, "rb") as handle:
        frames = handle.readframes(handle.getnframes())
        channels = handle.getnchannels()
        width = handle.getsampwidth()
    if width != 2:
        raise ValueError("Expected 16-bit PCM")
    samples = np.frombuffer(frames, dtype="<i2").astype(np.float32) / 32768.0
    if channels > 1:
        samples = samples.reshape(-1, channels).mean(axis=1)
    return samples


def _frame_spectra(samples: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Return (rms, band_energy, spectral_flux) at HOP cadence.

    Chunked so a multi-hour source never materializes every frame at once.
    """
    if samples.size < WINDOW:
        return np.zeros(0), np.zeros(0), np.zeros(0)
    count = 1 + (samples.size - WINDOW) // HOP
    window = np.hanning(WINDOW).astype(np.float32)
    band_lo = max(1, int(CROWD_BAND_HZ[0] * WINDOW / SAMPLE_RATE))
    band_hi = min(WINDOW // 2, int(CROWD_BAND_HZ[1] * WINDOW / SAMPLE_RATE))

    rms = np.empty(count, dtype=np.float32)
    band = np.empty(count, dtype=np.float32)
    flux = np.empty(count, dtype=np.float32)

    previous: Optional[np.ndarray] = None
    chunk = 4096
    for start in range(0, count, chunk):
        stop = min(count, start + chunk)
        offsets = np.arange(start, stop) * HOP
        frames = np.lib.stride_tricks.sliding_window_view(samples, WINDOW)[offsets]
        frames = frames * window
        rms[start:stop] = np.sqrt(np.mean(frames * frames, axis=1) + 1e-12)
        magnitude = np.abs(np.fft.rfft(frames, axis=1))
        band[start:stop] = np.sum(magnitude[:, band_lo:band_hi + 1] ** 2, axis=1)
        if previous is not None:
            magnitude = np.vstack([previous, magnitude])
            diff = np.diff(magnitude, axis=0)
        else:
            diff = np.diff(magnitude, axis=0)
            flux_start = start + 1
        difference = np.maximum(diff, 0.0)
        values = np.sum(difference, axis=1)
        if previous is None:
            flux[start] = 0.0
            flux[flux_start:stop] = values[: stop - flux_start]
        else:
            flux[start:stop] = values
        previous = magnitude[-1]
    return rms, band, flux


def _rolling_baseline(values: np.ndarray, window_frames: int) -> np.ndarray:
    """Blockwise median baseline, interpolated to frame cadence.

    Cheaper than a sliding percentile and robust to sustained noise (a whole
    arena is loud, not just the highlight).
    """
    if values.size == 0:
        return values
    block = max(1, 5 * SAMPLE_RATE // HOP)  # 5 s blocks
    centers = []
    medians = []
    for start in range(0, values.size, block):
        chunk = values[start:start + block]
        centers.append(start + chunk.size / 2)
        medians.append(float(np.median(chunk)))
    centers_arr = np.array(centers)
    medians_arr = np.array(medians)
    grid = np.arange(values.size)
    baseline = np.interp(grid, centers_arr, medians_arr)
    return np.maximum(baseline, np.percentile(values, 10) + 1e-6)


def _crowd_surges(band: np.ndarray) -> list[CrowdSurge]:
    if band.size == 0:
        return []
    baseline = _rolling_baseline(band, 0)
    ratio = band / baseline
    active = ratio >= CROWD_RATIO
    if not active.any():
        return []
    surges: list[CrowdSurge] = []
    index = 0
    min_frames = max(1, CROWD_MIN_MS // HOP)
    while index < active.size:
        if not active[index]:
            index += 1
            continue
        start = index
        peak = float(ratio[index])
        while index < active.size and active[index]:
            peak = max(peak, float(ratio[index]))
            index += 1
        if index - start >= min_frames:
            surges.append(CrowdSurge(start * HOP_MS, index * HOP_MS, peak))
    return surges


def _normalize(values: np.ndarray) -> np.ndarray:
    if values.size == 0:
        return values
    low = float(np.percentile(values, 20))
    high = float(np.percentile(values, 95))
    if high - low < 1e-6:
        # Sparse impulses (a click track) leave the 95th percentile at zero;
        # fall back to the peak so the grid can still be found.
        high = float(np.max(values))
    if not np.isfinite(low) or not np.isfinite(high) or high - low < 1e-6:
        return np.zeros_like(values)
    return np.clip((values - low) / (high - low), 0.0, 1.0)


def beat_grid_from_flux(flux: np.ndarray, duration_ms: int) -> BeatGrid:
    """Autocorrelation tempo + locally-snapped beat placement.

    Deterministic and O(n), which matters on an hour-long VOD. It is not a
    full DP beat tracker; confidence is reported so the director can fall back
    to its default grid when the source has no usable rhythm.
    """
    if flux.size < 16:
        return BeatGrid()
    onset = _normalize(flux.astype(np.float64))
    if float(onset.std()) < 1e-4:
        return BeatGrid()

    frame_ms = HOP_MS
    # lag_frames = 60000 / (bpm * hop_ms): shorter lag is a faster tempo.
    min_lag = max(2, int(round(60000 / (MAX_BPM * frame_ms))))
    max_lag = min(onset.size - 1, int(round(60000 / (MIN_BPM * frame_ms))) + 1)
    if max_lag <= min_lag:
        return BeatGrid()

    centred = onset - onset.mean()
    autocorr = np.correlate(centred, centred, mode="full")[centred.size - 1:]
    if autocorr[0] <= 0:
        return BeatGrid()
    lags = np.arange(min_lag, max_lag)
    scores = autocorr[lags] / autocorr[0]
    # A rhythm shows a sharp autocorrelation peak at the beat period. Broadly
    # self-similar noise (crowd, wind, applause) does not, so rank lags by how
    # far each peak stands above its neighbours instead of raw correlation.
    normalised = autocorr / autocorr[0]
    prominence = np.empty_like(scores)
    for index, lag in enumerate(lags):
        neighbours = np.concatenate([normalised[max(0, lag - 4):lag], normalised[lag + 1:lag + 5]])
        prominence[index] = normalised[lag] - (float(neighbours.mean()) if neighbours.size else 0.0)
    best_index = int(np.argmax(prominence))
    lag = int(lags[best_index])
    confidence = float(np.clip(prominence[best_index], 0.0, 1.0))
    if confidence < BEAT_CONFIDENCE_FLOOR:
        return BeatGrid(tempo_bpm=60000.0 / (lag * frame_ms), confidence=confidence)

    period_frames = float(lag)
    # Seeds: the strongest onset, then walk forward and backward at the tempo.
    seed = int(np.argmax(onset))
    beats = [seed]
    step = period_frames
    tolerance = max(2, int(round(step * 0.12)))

    def place(index: int, direction: int) -> Optional[int]:
        target = int(round(index + direction * step))
        if target < 0 or target >= onset.size:
            return None
        low = max(0, target - tolerance)
        high = min(onset.size, target + tolerance + 1)
        window = onset[low:high]
        if window.size == 0:
            return None
        return low + int(np.argmax(window))

    cursor = seed
    while True:
        nxt = place(cursor, 1)
        if nxt is None or nxt <= cursor:
            break
        beats.append(nxt)
        cursor = nxt
    cursor = seed
    while True:
        prev = place(cursor, -1)
        if prev is None or prev >= cursor:
            break
        beats.insert(0, prev)
        cursor = prev

    beats_ms = [int(round(frame * frame_ms)) for frame in beats]
    downbeats = _downbeats(onset, beats, frame_ms)
    tempo = 60000.0 / (period_frames * frame_ms)
    return BeatGrid(
        tempo_bpm=tempo,
        beats_ms=beats_ms,
        downbeats_ms=downbeats,
        source="audio",
        confidence=confidence,
    )


def _downbeats(onset: np.ndarray, beats: list[int], frame_ms: int) -> list[int]:
    if len(beats) < 8:
        return [int(round(beat * frame_ms)) for beat in beats]
    best_phase, best_score = 0, -1.0
    for phase in range(4):
        positions = beats[phase::4]
        score = float(np.mean([onset[min(max(p, 0), onset.size - 1)] for p in positions])) if positions else 0.0
        if score > best_score:
            best_phase, best_score = phase, score
    return [int(round(beat * frame_ms)) for beat in beats[best_phase::4]]


def default_beat_grid(duration_ms: int, bpm: float = 120.0) -> BeatGrid:
    """Fallback grid used only when the user asks for beat sync without music."""
    if duration_ms <= 0:
        return BeatGrid()
    step = 60000.0 / bpm
    count = int(duration_ms // step) + 1
    beats = [int(round(index * step)) for index in range(count)]
    return BeatGrid(
        tempo_bpm=bpm,
        beats_ms=beats,
        downbeats_ms=beats[::4],
        source="default",
        confidence=0.0,
    )


def analyze_audio(video_path: str, work_dir: str, duration_ms: int = 0) -> AudioAnalysisResult:
    """Decode and analyse one source. Never raises for silent/corrupt audio."""
    wav_path = os.path.join(work_dir, "signal_audio.wav")
    extracted = extract_mono_wav(video_path, wav_path)
    if extracted is None:
        logger.info("No analysable audio track; signals will be visual-only")
        return AudioAnalysisResult(
            features=AudioFeatures(hop_ms=HOP_MS, sample_rate=SAMPLE_RATE, duration_ms=duration_ms, has_audio=False),
            beats=BeatGrid(),
        )
    try:
        samples = _read_pcm(extracted)
    except (OSError, ValueError, wave.Error) as exc:
        logger.warning("Audio decode failed: %s", exc)
        return AudioAnalysisResult(
            features=AudioFeatures(hop_ms=HOP_MS, sample_rate=SAMPLE_RATE, duration_ms=duration_ms, has_audio=False),
            beats=BeatGrid(),
        )
    if samples.size == 0:
        return AudioAnalysisResult(
            features=AudioFeatures(hop_ms=HOP_MS, sample_rate=SAMPLE_RATE, duration_ms=duration_ms, has_audio=False),
            beats=BeatGrid(),
        )

    rms, band, flux = _frame_spectra(samples)
    audio_ms = int(samples.size / SAMPLE_RATE * 1000)
    features = AudioFeatures(
        hop_ms=HOP_MS,
        sample_rate=SAMPLE_RATE,
        duration_ms=audio_ms or duration_ms,
        rms=[float(v) for v in rms],
        flux=[float(v) for v in flux],
        crowd_surges=_crowd_surges(band),
        has_audio=True,
    )
    beats = beat_grid_from_flux(flux, audio_ms)
    return AudioAnalysisResult(features=features, beats=beats)


def onsets_in(flux: Iterable[float], start_ms: int, end_ms: int, hop_ms: int = HOP_MS) -> list[int]:
    """Onset times (source ms) inside a range, strongest first."""
    values = np.asarray(list(flux), dtype=np.float32)
    if values.size == 0:
        return []
    lo = max(0, start_ms // hop_ms)
    hi = min(values.size, end_ms // hop_ms + 1)
    if hi <= lo:
        return []
    window = values[lo:hi]
    threshold = float(np.percentile(values, 75))
    indices = np.nonzero(window >= threshold)[0]
    return [int((lo + index) * hop_ms) for index in indices]
