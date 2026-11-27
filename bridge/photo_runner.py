"""Private photo-analysis worker: faces, skin and subject masks for one image.

Main writes the image into a private temporary directory it created, passes
that directory, and reads the masks back from it. Nothing here uses the network.
Request:  {"action": "analyze", "image": <abs path>, "output_dir": <abs dir>}
Result:   {"ok": true, "result": {width, height, faces, skin_model, has_subject}}
          {"ok": false, "error": <code>}
"""
import json
import logging
import os
import sys

from bridge_runner import reserve_stdout_for_protocol, emit

logger = logging.getLogger('photo_runner')
ACTIONS = ('analyze',)
# Keep in sync with photoAnalysisErrorCodes in src/shared/photo-analysis.ts.
ERROR_CODES = frozenset({'invalid', 'unsupported_image', 'image_too_large', 'write_failed', 'engine_unavailable'})


def failure_code(error):
    code = getattr(error, 'photo_code', None)
    if code in ERROR_CODES:
        return code
    if isinstance(error, ImportError):
        return 'engine_unavailable'
    return None


def validate(config):
    if not isinstance(config, dict) or config.get('action') not in ACTIONS:
        raise ValueError('Invalid photo action')
    image, output_dir = config.get('image'), config.get('output_dir')
    if not (isinstance(image, str) and isinstance(output_dir, str) and os.path.isabs(image) and os.path.isabs(output_dir)):
        raise ValueError('Invalid photo paths')
    # The image must be the file main placed inside the output directory.
    if os.path.dirname(os.path.realpath(image)) != os.path.realpath(output_dir):
        raise ValueError('Invalid photo paths')
    if not os.path.isfile(image) or os.path.islink(image):
        raise ValueError('Invalid photo paths')
    return image, output_dir


def main():
    reserve_stdout_for_protocol()
    try:
        from clip_engine.logging_safety import install_safe_logging
        install_safe_logging()
        raw = sys.stdin.read(4097)
        if len(raw) > 4096:
            raise ValueError('Request too large')
        try:
            image, output_dir = validate(json.loads(raw))
        except ValueError as error:
            error.photo_code = 'invalid'
            raise
        os.environ['LOCAL_MODE'] = 'true'
        from network_guard import install
        install()
        from clip_engine.services.photo_analysis import run_photo_analysis
        emit({'ok': True, 'result': run_photo_analysis(image, output_dir)})
        return 0
    except Exception as error:
        code = failure_code(error)
        try:
            logger.error('Photo analysis failed (%s): %s', code or 'unknown', type(error).__name__)
        except Exception:
            pass  # Logging must never hide the protocol result.
        emit({'ok': False, 'error': code})
        return 1


if __name__ == '__main__':
    sys.exit(main())
