"""The soundtrack worker accepts one local audio file and reports fixed codes."""

import json
import os
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'engine'))

import audio_runner  # noqa: E402


def run_worker(request):
    env = {**os.environ, 'PYTHONPATH': os.pathsep.join([os.path.join(ROOT, 'engine'), os.path.join(ROOT, 'bridge')]),
           'PYTHONDONTWRITEBYTECODE': '1'}
    return subprocess.run([sys.executable, os.path.join(ROOT, 'bridge', 'audio_runner.py')], input=request,
                          capture_output=True, text=True, env=env, timeout=60)


class AudioRunnerTest(unittest.TestCase):
    def test_validate_accepts_only_absolute_audio_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            audio = os.path.join(tmp, 'a.m4a')
            open(audio, 'wb').close()
            self.assertEqual(audio_runner.validate({'action': 'analyze', 'audio': audio}), audio)
            for bad in ({'action': 'run', 'audio': audio}, {'action': 'analyze', 'audio': 'a.m4a'},
                        {'action': 'analyze', 'audio': os.path.join(tmp, 'a.txt')},
                        {'action': 'analyze', 'audio': os.path.join(tmp, 'missing.m4a')}, []):
                with self.assertRaises(ValueError):
                    audio_runner.validate(bad)
            link = os.path.join(tmp, 'link.m4a')
            os.symlink(audio, link)
            with self.assertRaises(ValueError):
                audio_runner.validate({'action': 'analyze', 'audio': link})

    def test_invalid_requests_get_a_fixed_code(self):
        for raw in ('not json', json.dumps({'action': 'analyze', 'audio': '/etc/passwd'}), 'x' * 5000):
            result = run_worker(raw)
            self.assertNotEqual(result.returncode, 0)
            lines = [line for line in result.stdout.splitlines() if line.strip()]
            self.assertEqual(len(lines), 1)
            message = json.loads(lines[0])
            self.assertFalse(message['ok'])
            self.assertIn(message['error'], ('invalid', 'failed'))


if __name__ == '__main__':
    unittest.main()
