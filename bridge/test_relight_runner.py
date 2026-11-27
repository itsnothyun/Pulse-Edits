"""Unit and protocol tests for bridge/relight_runner.py (runs without torch installed)."""

import base64
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "bridge"))
sys.path.insert(0, os.path.join(ROOT, "engine"))

import relight_runner  # noqa: E402

SAMPLE_PNG = bytes([
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
    0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
    0xDE, 0x00, 0x00, 0x00, 0x0C, 0x49, 0x44, 0x41,
    0x54, 0x08, 0xD7, 0x63, 0xF8, 0xCF, 0xC0, 0x00,
    0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xDD, 0x8D,
    0xB0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E,
    0x44, 0xAE, 0x42, 0x60, 0x82,
])


def run_worker(request_text: str):
    env = {
        **os.environ,
        "PYTHONPATH": os.pathsep.join([os.path.join(ROOT, "bridge"), os.path.join(ROOT, "engine")]),
        "PYTHONDONTWRITEBYTECODE": "1",
    }
    return subprocess.run(
        [sys.executable, os.path.join(ROOT, "bridge", "relight_runner.py")],
        input=request_text,
        capture_output=True,
        text=True,
        env=env,
        timeout=30,
    )


class RelightRunnerProtocolTests(unittest.TestCase):
    def test_probe_returns_strict_single_json_line(self):
        with tempfile.TemporaryDirectory() as tmp:
            proc = run_worker(json.dumps({"action": "probe", "modelsDir": tmp}))
            self.assertEqual(proc.returncode, 0, proc.stderr)
            lines = [line for line in proc.stdout.splitlines() if line.strip()]
            self.assertEqual(len(lines), 1, f"expected strictly one stdout JSON line, got: {proc.stdout!r}")
            payload = json.loads(lines[0])
            self.assertTrue(payload["ok"])
            self.assertIn(payload["device"], ("mps", "cuda", "cpu"))
            self.assertFalse(payload["installed"])
            self.assertGreater(len(payload["missingFiles"]), 0)

    def test_reserve_stdout_prevents_stray_prints_from_corrupting_protocol(self):
        script = (
            "import json, sys\n"
            "import relight_runner as rr\n"
            "def noisy_probe(cfg):\n"
            "    print('STRAY STDOUT NOISE FROM LIBRARY')\n"
            "    return {'ok': True, 'device': 'cpu', 'installed': False, 'missingFiles': []}\n"
            "rr.handle_probe = noisy_probe\n"
            "sys.exit(rr.main())\n"
        )
        env = {
            **os.environ,
            "PYTHONPATH": os.pathsep.join([os.path.join(ROOT, "bridge"), os.path.join(ROOT, "engine")]),
            "PYTHONDONTWRITEBYTECODE": "1",
        }
        proc = subprocess.run(
            [sys.executable, "-c", script],
            input=json.dumps({"action": "probe"}),
            capture_output=True,
            text=True,
            env=env,
            timeout=30,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        lines = [line for line in proc.stdout.splitlines() if line.strip()]
        self.assertEqual(len(lines), 1)
        self.assertEqual(json.loads(lines[0])["ok"], True)
        self.assertNotIn("STRAY STDOUT NOISE", proc.stdout)
        self.assertIn("STRAY STDOUT NOISE", proc.stderr)

    def test_invalid_inputs_return_fixed_invalid_input_code(self):
        bad_payloads = [
            "not json",
            json.dumps({"action": "unknown"}),
            json.dumps({"action": "relight", "modelsDir": "relative/path", "prompt": "warm", "imageBase64": "AAAA"}),
            json.dumps({"action": "relight", "modelsDir": "/tmp", "prompt": "", "imageBase64": "AAAA"}),
            json.dumps({"action": "relight", "modelsDir": "/tmp", "prompt": "warm"}),
            json.dumps({"action": "relight", "modelsDir": "/tmp", "prompt": "warm", "imagePath": "/nonexistent/secret.png"}),
        ]
        for raw in bad_payloads:
            with self.subTest(raw=raw[:60]):
                proc = run_worker(raw)
                self.assertEqual(proc.returncode, 1)
                self.assertEqual(json.loads(proc.stdout), {"ok": False, "error": "INVALID_INPUT"})
                self.assertNotIn("/nonexistent/secret.png", proc.stdout)

    def test_failure_code_mappings(self):
        self.assertEqual(relight_runner.failure_code(relight_runner.RelightError("MODEL_NOT_INSTALLED")), "MODEL_NOT_INSTALLED")
        self.assertEqual(relight_runner.failure_code(relight_runner.RelightError("DEPENDENCY_MISSING")), "DEPENDENCY_MISSING")
        self.assertEqual(relight_runner.failure_code(ModuleNotFoundError("torch")), "DEPENDENCY_MISSING")
        self.assertEqual(relight_runner.failure_code(RuntimeError("MPS backend out of memory")), "OOM")
        self.assertEqual(relight_runner.failure_code(MemoryError("oom")), "OOM")
        self.assertEqual(relight_runner.failure_code(RuntimeError("unexpected")), "INFERENCE_FAILED")

    def test_compute_inference_size_multiples_of_64(self):
        w, h = relight_runner.compute_inference_size(1200, 1600, device="mps")
        self.assertEqual(w % 64, 0)
        self.assertEqual(h % 64, 0)
        self.assertTrue(256 <= w <= 768 and 256 <= h <= 768)
        self.assertGreater(h, w)

        w_cpu, h_cpu = relight_runner.compute_inference_size(1600, 900, device="cpu")
        self.assertEqual(w_cpu, 512)
        self.assertEqual(h_cpu % 64, 0)

    def test_check_manifest_files_verifies_presence_size_and_sha256(self):
        with tempfile.TemporaryDirectory() as tmp:
            weight = os.path.join(tmp, "iclight_sd15_fc.safetensors")
            data = b"verified-weight-bytes"
            with open(weight, "wb") as handle:
                handle.write(data)
            sha = hashlib.sha256(data).hexdigest()
            manifest = [{"path": "iclight_sd15_fc.safetensors", "sizeBytes": len(data), "sha256": sha}]
            self.assertEqual(relight_runner.check_manifest_files(tmp, manifest, verify_hashes=True), [])

            bad_manifest = [{"path": "iclight_sd15_fc.safetensors", "sizeBytes": len(data), "sha256": "0" * 64}]
            self.assertEqual(
                relight_runner.check_manifest_files(tmp, bad_manifest, verify_hashes=True),
                ["iclight_sd15_fc.safetensors"],
            )

            escape_manifest = [{"path": "../outside.safetensors"}]
            self.assertEqual(relight_runner.check_manifest_files(tmp, escape_manifest), ["../outside.safetensors"])

    def test_relight_reports_dependency_missing_and_model_not_installed(self):
        with tempfile.TemporaryDirectory() as tmp:
            img_path = os.path.join(tmp, "src.png")
            with open(img_path, "wb") as handle:
                handle.write(SAMPLE_PNG)
            req = {"action": "relight", "modelsDir": tmp, "imagePath": img_path, "prompt": "golden hour"}

            with patch.object(relight_runner, "check_dependencies", return_value=(False, ["torch"])):
                with self.assertRaises(relight_runner.RelightError) as ctx:
                    relight_runner.handle_relight(req)
                self.assertEqual(ctx.exception.relight_code, "DEPENDENCY_MISSING")

            with patch.object(relight_runner, "check_dependencies", return_value=(True, [])):
                with self.assertRaises(relight_runner.RelightError) as ctx:
                    relight_runner.handle_relight(req)
                self.assertEqual(ctx.exception.relight_code, "MODEL_NOT_INSTALLED")

    def test_mocked_inference_returns_valid_png_bytes(self):
        with tempfile.TemporaryDirectory() as tmp:
            img_path = os.path.join(tmp, "src.png")
            mask_path = os.path.join(tmp, "mask.png")
            with open(img_path, "wb") as handle:
                handle.write(SAMPLE_PNG)
            with open(mask_path, "wb") as handle:
                handle.write(SAMPLE_PNG)

            fake_result = {
                "ok": True,
                "imageBase64": base64.b64encode(SAMPLE_PNG).decode("ascii"),
                "width": 512,
                "height": 512,
                "device": "mps",
                "elapsedMs": 42,
            }

            with patch.object(relight_runner, "check_dependencies", return_value=(True, [])), \
                    patch.object(relight_runner, "check_manifest_files", return_value=[]), \
                    patch.object(relight_runner, "run_ic_light_inference", return_value=fake_result) as mock_run:
                res = relight_runner.handle_request({
                    "action": "relight",
                    "modelsDir": tmp,
                    "imagePath": img_path,
                    "maskPath": mask_path,
                    "prompt": "soft warm golden hour key light",
                    "preset": "golden-hour",
                })
                self.assertTrue(res["ok"])
                decoded = base64.b64decode(res["imageBase64"])
                self.assertTrue(decoded.startswith(b"\x89PNG\r\n\x1a\n"))
                self.assertEqual(res["device"], "mps")
                self.assertEqual(mock_run.call_count, 1)
                self.assertEqual(mock_run.call_args.kwargs["mask_bytes"], SAMPLE_PNG)


if __name__ == "__main__":
    unittest.main()
