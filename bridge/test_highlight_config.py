"""Bridge validation for highlight intelligence job options."""

import unittest

import bridge_runner as bridge


class HighlightConfigTest(unittest.TestCase):
    def config(self, **overrides):
        return {
            "contract_version": 3,
            "layout_vision_enabled": True,
            "job_id": "job-123",
            "video_url": "https://example.com/video",
            **overrides,
        }

    def test_defaults(self):
        config = bridge.validate_config(self.config())
        self.assertNotIn("highlight_intelligence", config)
        self.assertNotIn("content_type", config)

    def test_valid_options(self):
        config = bridge.validate_config(self.config(
            highlight_intelligence=True,
            content_type="sports",
            edit_style="highlight",
            beat_sync=True,
        ))
        self.assertTrue(config["highlight_intelligence"])
        self.assertEqual(config["content_type"], "sports")
        self.assertEqual(config["edit_style"], "highlight")

    def test_invalid_options(self):
        for overrides in (
            {"highlight_intelligence": "yes"},
            {"beat_sync": 1},
            {"content_type": "gaming"},
            {"edit_style": "cinematic"},
            {"music_path": "relative.mp3"},
        ):
            with self.assertRaises(ValueError):
                bridge.validate_config(self.config(**overrides))


if __name__ == "__main__":
    unittest.main()
