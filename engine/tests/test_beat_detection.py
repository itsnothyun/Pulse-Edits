"""Local beat detection on a synthetic click track."""
import subprocess

import numpy as np
import pytest

from clip_engine.services.beat_detection import scan_beats, scan_window


def click_track(tmp_path, bpm=120, seconds=6):
    rate = 22050
    samples = np.zeros(int(rate * seconds), dtype=np.float32)
    period = 60 / bpm
    for i in range(int(seconds / period)):
        at = int(i * period * rate)
        width = int(rate * 0.02)
        samples[at:at + width] = np.linspace(1, -1, width)
    import wave
    wav = tmp_path / 'clicks.wav'
    with wave.open(str(wav), 'wb') as writer:
        writer.setnchannels(1)
        writer.setsampwidth(2)
        writer.setframerate(rate)
        writer.writeframes((samples * 30000).astype('<i2').tobytes())
    video = tmp_path / 'silent.mp4'
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=2',
                    '-i', str(wav), '-shortest', '-c:v', 'mpeg4', '-q:v', '5', '-c:a', 'aac', '-b:a', '128k',
                    str(video)], check=True, capture_output=True, timeout=60)
    return video


def test_scan_beats_recovers_click_tempo_and_grid(tmp_path):
    source = click_track(tmp_path)
    progress = []
    scan = scan_beats(source, 0, 6000, progress.append)
    assert abs(scan['bpm'] - 120) < 5
    assert len(scan['beats']) >= 10
    assert len(scan['onsets']) >= 10
    gaps = np.diff(scan['beats'])
    assert np.median(gaps) == pytest.approx(500, abs=50)
    assert all(0 <= row['score'] <= 1 for row in scan['onsets'])
    assert progress[0] == 0 and progress[-1] == 100
    assert progress == sorted(progress)


def test_scan_window_rejects_oversized_and_invalid_windows():
    assert scan_window(100, 2500) == (100, 2500)
    with pytest.raises(ValueError, match='too long'):
        scan_window(0, 601000)
    with pytest.raises(ValueError, match='Invalid'):
        scan_window(0, float('nan'))


def test_scan_beats_reports_no_audio_for_silent_video(tmp_path):
    silent = tmp_path / 'silent.mp4'
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=2',
                    '-t', '2', '-c:v', 'mpeg4', '-q:v', '5', str(silent)], check=True, capture_output=True, timeout=60)
    with pytest.raises(ValueError, match='audio'):
        scan_beats(silent, 0, 2000)


def test_track_beats_reads_a_whole_soundtrack_with_peaks(tmp_path):
    from clip_engine.services.beat_detection import track_beats
    video = click_track(tmp_path, bpm=120, seconds=8)
    audio = tmp_path / 'sound.m4a'
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', str(video), '-vn', '-c:a', 'copy', str(audio)],
                   check=True, capture_output=True, timeout=60)
    result = track_beats(str(audio), peaks=200)
    assert 7800 <= result['duration_ms'] <= 8200
    assert abs(result['bpm'] - 120) < 3
    assert abs(result['period_ms'] - 500) < 15
    gaps = np.diff(result['beats'])
    assert len(result['beats']) >= 14 and np.all(np.abs(gaps - 500) < 40)
    assert len(result['peaks']) == 200 and max(result['peaks']) == 1.0
