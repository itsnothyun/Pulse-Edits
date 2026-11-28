"""Local beat/tempo detection from a source clip's audio stream."""
import math

import numpy as np

from .media_process import MEDIA_INPUT_OPTIONS, media_process

SAMPLE_RATE = 22050
WINDOW = 1024
HOP = 512
MAX_SECONDS = 600
MAX_BEATS = 2000
MAX_ONSETS = 5000
MIN_BPM = 60
MAX_BPM = 180
MIN_ONSET_GAP_MS = 120


def scan_window(start_ms, end_ms):
    """Clamp and validate the requested source-time window."""
    if not all(isinstance(t, (int, float)) and math.isfinite(t) for t in (start_ms, end_ms)):
        raise ValueError('Invalid beat scan window')
    start_ms, end_ms = max(0, round(start_ms, 3)), round(end_ms, 3)
    if end_ms <= start_ms or (end_ms - start_ms) / 1000 > MAX_SECONDS:
        raise ValueError('Beat scan is too long')
    return start_ms, end_ms


def decode_audio(source, start_ms, end_ms, progress=None):
    """Bounded mono PCM16 for [start, end), read straight from FFmpeg's stdout."""
    expected = int((end_ms - start_ms) / 1000 * SAMPLE_RATE) * 2
    cmd = ['ffmpeg', '-nostdin', '-nostats', '-v', 'error', '-ss', f'{start_ms / 1000:.6f}',
           *MEDIA_INPUT_OPTIONS, '-i', str(source), '-t', f'{(end_ms - start_ms) / 1000:.6f}',
           '-map', '0:a:0', '-vn', '-sn', '-dn', '-ac', '1', '-ar', str(SAMPLE_RATE),
           '-f', 's16le', 'pipe:1']
    samples = bytearray()
    reported = 0
    with media_process(cmd, timeout=20 * 60) as (process, _):
        while chunk := process.stdout.read(65536):
            samples.extend(chunk)
            if len(samples) > expected + SAMPLE_RATE * 2:
                raise ValueError('Beat scan is too long')
            if progress:
                percent = min(99, int(len(samples) / max(1, expected) * 100))
                if percent > reported:
                    reported = percent
                    progress(percent)
        if process.wait() != 0:
            raise ValueError('Beat scan has no audio')
    if len(samples) < (WINDOW + HOP) * 2:
        raise ValueError('Beat scan has no audio')
    return np.frombuffer(bytes(samples[:expected if expected else len(samples)]), dtype='<i2').astype(np.float32) / 32768


def onset_envelope(pcm):
    """Spectral flux on a 1024/512 STFT, smoothed and normalized to [0, 1]."""
    count = 1 + (len(pcm) - WINDOW) // HOP
    window = np.hanning(WINDOW).astype(np.float32)
    low, high = int(100 * WINDOW / SAMPLE_RATE), int(5000 * WINDOW / SAMPLE_RATE)
    previous = np.zeros(WINDOW // 2 + 1, dtype=np.float32)
    flux = np.zeros(count, dtype=np.float32)
    for i in range(count):
        frame = pcm[i * HOP:i * HOP + WINDOW] * window
        magnitude = np.abs(np.fft.rfft(frame, WINDOW)).astype(np.float32)
        flux[i] = np.maximum(0, magnitude[low:high + 1] - previous[low:high + 1]).sum()
        previous = magnitude
    if not np.isfinite(flux).all() or flux.max() <= 1e-8:
        raise ValueError('Beat scan has no audio')
    flux = np.convolve(flux, np.ones(5, dtype=np.float32) / 5, mode='same')
    return np.clip(flux / max(1e-8, float(flux.max())), 0, 1), HOP / SAMPLE_RATE * 1000


def tempo_grid(flux, hop_ms):
    """Best 60-180 BPM lattice, phase-aligned by maximizing onset energy."""
    signal = flux - float(flux.mean())
    size = 1 << (2 * len(signal) - 1).bit_length()
    spectrum = np.fft.rfft(signal, size)
    correlation = np.fft.irfft(spectrum * np.conj(spectrum), size)[:len(signal)]
    if correlation[0] <= 0:
        raise ValueError('Beat scan has no audio')
    correlation /= correlation[0]
    hop_seconds = hop_ms / 1000
    lo = max(2, int(60 / MAX_BPM / hop_seconds))
    hi = min(len(correlation) - 1, int(60 / MIN_BPM / hop_seconds))
    if hi <= lo:
        raise ValueError('Beat scan has no audio')
    period = lo + int(np.argmax(correlation[lo:hi + 1]))
    # Parabolic interpolation around the autocorrelation peak: one FFT hop is
    # ~23 ms, which alone would round 120 BPM to 117 or 123.
    delta = 0.0
    if 0 < period < len(correlation) - 1:
        a, b, c = float(correlation[period - 1]), float(correlation[period]), float(correlation[period + 1])
        denominator = a - 2 * b + c
        if denominator != 0:
            delta = max(-0.5, min(0.5, 0.5 * (a - c) / denominator))
    precise_period = max(2.0, period + delta)
    bpm = round(60 / (precise_period * hop_seconds), 2)
    # Scan a bounded set of phases; a full period can be thousands of frames.
    offsets = range(0, period, max(1, period // 256))
    best_offset, best_score = 0, -1.0
    for offset in offsets:
        score = float(flux[offset::period].sum())
        if score > best_score:
            best_offset, best_score = offset, score
    return precise_period, best_offset, bpm


def scan_beats(source, start_ms, end_ms, progress=None):
    """Detect onsets and a beat grid; never edits the user's cuts."""
    start_ms, end_ms = scan_window(start_ms, end_ms)
    if progress:
        progress(0)
    pcm = decode_audio(source, start_ms, end_ms, progress)
    flux, hop_ms = onset_envelope(pcm)
    onsets = []
    minimum_gap = max(1, int(MIN_ONSET_GAP_MS / hop_ms))
    threshold = float(flux.mean() + 1.1 * flux.std())
    last = -minimum_gap
    for i in range(1, len(flux) - 1):
        if flux[i] > flux[i - 1] and flux[i] >= flux[i + 1] and flux[i] >= threshold and i - last >= minimum_gap:
            onsets.append({'at_ms': round(start_ms + i * hop_ms, 3), 'score': round(float(flux[i]), 4)})
            last = i
            if len(onsets) >= MAX_ONSETS:
                break
    period, offset, bpm = tempo_grid(flux, hop_ms)
    beats = []
    index = float(offset)
    while index < len(flux):
        i = int(round(index))
        at = round(start_ms + i * hop_ms)
        if at > end_ms:
            break
        if not beats or at > beats[-1]:
            if at >= start_ms:
                beats.append(at)
        if len(beats) >= MAX_BEATS:
            break
        index += period
    if progress:
        progress(100)
    return {'start_ms': start_ms, 'end_ms': end_ms, 'beats': beats, 'onsets': onsets, 'bpm': bpm}
