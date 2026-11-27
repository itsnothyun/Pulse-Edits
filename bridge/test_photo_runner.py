"""The photo worker accepts only main's private directory and reports fixed codes."""

import json
import os
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'engine'))

import photo_runner  # noqa: E402


def run_worker(request):
    env = {**os.environ, 'PYTHONPATH': os.pathsep.join([os.path.join(ROOT, 'engine'), os.path.join(ROOT, 'bridge')]),
           'PYTHONDONTWRITEBYTECODE': '1'}
    return subprocess.run([sys.executable, os.path.join(ROOT, 'bridge', 'photo_runner.py')], input=request,
                          capture_output=True, text=True, env=env, timeout=60)


class PhotoRunnerTests(unittest.TestCase):
    def test_failures_map_to_fixed_codes(self):
        tagged = ValueError('x')
        tagged.photo_code = 'unsupported_image'
        forged = ValueError('x')
        forged.photo_code = '/private/path'
        cases = [(tagged, 'unsupported_image'), (forged, None), (ModuleNotFoundError('cv2'), 'engine_unavailable'),
                 (RuntimeError('boom'), None)]
        for error, code in cases:
            with self.subTest(error=error):
                self.assertEqual(photo_runner.failure_code(error), code)

    def test_image_must_sit_directly_in_the_output_directory(self):
        with tempfile.TemporaryDirectory() as work, tempfile.TemporaryDirectory() as elsewhere:
            inside = os.path.join(work, 'source.png')
            outside = os.path.join(elsewhere, 'source.png')
            for path in (inside, outside):
                with open(path, 'wb') as handle:
                    handle.write(b'\x89PNG')
            link = os.path.join(work, 'link.png')
            os.symlink(outside, link)
            self.assertEqual(photo_runner.validate({'action': 'analyze', 'image': inside, 'output_dir': work}), (inside, work))
            for request in (
                {'action': 'analyze', 'image': outside, 'output_dir': work},
                {'action': 'analyze', 'image': link, 'output_dir': work},
                {'action': 'analyze', 'image': 'source.png', 'output_dir': work},
                {'action': 'analyze', 'image': os.path.join(work, 'missing.png'), 'output_dir': work},
                {'action': 'delete', 'image': inside, 'output_dir': work},
                ['analyze'],
            ):
                with self.subTest(request=request), self.assertRaises(ValueError):
                    photo_runner.validate(request)

    def test_invalid_request_emits_only_a_fixed_result(self):
        result = run_worker(json.dumps({'action': 'analyze', 'image': '/Users/someone/private.png', 'output_dir': '/tmp'}))
        self.assertEqual(result.returncode, 1)
        self.assertEqual(json.loads(result.stdout), {'ok': False, 'error': 'invalid'})
        self.assertNotIn('/Users/someone', result.stdout + result.stderr)

    def test_oversized_request_is_rejected(self):
        result = run_worker('{"action": "analyze", "pad": "' + 'x' * 5000 + '"}')
        self.assertEqual(result.returncode, 1)
        self.assertEqual(json.loads(result.stdout)['ok'], False)


if __name__ == '__main__':
    unittest.main()
