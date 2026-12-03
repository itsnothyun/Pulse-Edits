"""Private soundtrack worker: waveform outline and beat grid for one audio file.

Main passes an audio file inside the library's Soundtracks folder. Nothing here
uses the network.
Request:  {"action": "analyze", "audio": <abs path>}
Result:   {"ok": true, "result": {duration_ms, beats, bpm, period_ms, peaks}}
          {"ok": false, "error": <code>}
"""
import json
import logging
import os
import sys

from bridge_runner import reserve_stdout_for_protocol, emit

logger = logging.getLogger('audio_runner')
AUDIO_EXTENSIONS = ('.m4a', '.wav', '.mp3', '.aac', '.flac', '.ogg', '.opus')


def validate(config):
    if not isinstance(config, dict) or config.get('action') != 'analyze':
        raise ValueError('Invalid audio action')
    audio = config.get('audio')
    if not isinstance(audio, str) or not os.path.isabs(audio) or not audio.lower().endswith(AUDIO_EXTENSIONS):
        raise ValueError('Invalid audio path')
    if not os.path.isfile(audio) or os.path.islink(audio):
        raise ValueError('Invalid audio path')
    return audio


def main():
    reserve_stdout_for_protocol()
    try:
        from clip_engine.logging_safety import install_safe_logging
        install_safe_logging()
        raw = sys.stdin.read(4097)
        try:
            if len(raw) > 4096:
                raise ValueError('Request too large')
            audio = validate(json.loads(raw))
        except ValueError:
            emit({'ok': False, 'error': 'invalid'})
            return 1
        os.environ['LOCAL_MODE'] = 'true'
        from network_guard import install
        install()
        from clip_engine.services.beat_detection import track_beats, PEAK_BUCKETS
        emit({'ok': True, 'result': track_beats(audio, peaks=PEAK_BUCKETS)})
        return 0
    except Exception as error:
        try:
            logger.error('Audio analysis failed: %s', type(error).__name__)
        except Exception:
            pass
        code = 'no_audio' if isinstance(error, ValueError) else 'engine_unavailable' if isinstance(error, ImportError) else 'failed'
        emit({'ok': False, 'error': code})
        return 1


if __name__ == '__main__':
    sys.exit(main())
