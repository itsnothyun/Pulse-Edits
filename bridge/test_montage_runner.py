"""The montage worker validates its request and reports fixed codes only."""

import json
import os
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'engine'))

import montage_runner  # noqa: E402


def run_worker(request):
    env = {**os.environ, 'PYTHONPATH': os.pathsep.join([os.path.join(ROOT, 'engine'), os.path.join(ROOT, 'bridge')]),
           'PYTHONDONTWRITEBYTECODE': '1'}
    return subprocess.run([sys.executable, os.path.join(ROOT, 'bridge', 'montage_runner.py')], input=request,
                          capture_output=True, text=True, env=env, timeout=60)


class MontageRunnerTest(unittest.TestCase):
    def test_validate(self):
        with tempfile.TemporaryDirectory() as tmp:
            video, photo, sound = (os.path.join(tmp, n) for n in ('a.MOV', 'b.jpg', 'c.m4a'))
            for path in (video, photo, sound):
                open(path, 'wb').close()
            ok = {'action': 'analyze', 'work': tmp, 'inputs': [video, photo], 'sound': sound}
            self.assertIs(montage_runner.validate(ok), ok)
            self.assertTrue(montage_runner.validate({'action': 'analyze', 'work': tmp, 'inputs': [photo, photo], 'sound': sound}))
            bad = [
                {'action': 'delete', 'work': tmp},
                {**ok, 'work': 'relative'},
                {**ok, 'inputs': []},
                {**ok, 'inputs': [photo]},  # a single photo is not a montage
                {**ok, 'inputs': [os.path.join(tmp, 'missing.mp4')]},
                {**ok, 'inputs': ['a.mp4']},
                {**ok, 'inputs': [video] * 25},
                {**ok, 'sound': os.path.join(tmp, 'a.txt')},
                {'action': 'render', 'work': tmp, 'output': os.path.join(tmp, 'x.mov')},
                {'action': 'render', 'work': tmp, 'output': os.path.join(tmp, 'x.mp4'), 'codec': 'vp9'},
                {'action': 'plan', 'work': tmp, 'aspect': '3:4'},
                {'action': 'plan', 'work': tmp, 'target_ms': -1},
            ]
            for request in bad:
                with self.assertRaises(ValueError, msg=json.dumps(request)):
                    montage_runner.validate(request)

    def test_bad_request_reports_invalid(self):
        result = run_worker(json.dumps({'action': 'analyze', 'work': '/nope'}))
        self.assertEqual(json.loads(result.stdout.strip().splitlines()[-1]), {'ok': False, 'error': 'invalid'})


if __name__ == '__main__':
    unittest.main()
