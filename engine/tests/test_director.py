"""Director rules: beat snapping, roles and edit decisions."""

import unittest
from types import SimpleNamespace

from clip_engine.services.director import (
    apply_beat_sync,
    build_edit_decision,
    snap_segment_bounds,
    snap_to_beat,
)
from clip_engine.services.event_model import BeatGrid, Event, SignalTimeline


def _timeline(content_type: str = "sports") -> SignalTimeline:
    timeline = SignalTimeline(content_type=content_type, duration_ms=30000)
    timeline.beats = BeatGrid(
        tempo_bpm=120,
        beats_ms=list(range(0, 30000, 500)),
        downbeats_ms=list(range(0, 30000, 2000)),
        source="audio",
        confidence=0.9,
    )
    timeline.events = [
        Event(start_ms=7400, end_ms=9800, type="action_peak", subtype="crowd_peak",
              score=0.9, confidence=0.85, evidence={"crowd": 0.9, "motion": 0.8},
              shot_type="broadcast", id="evt_0001")
    ]
    return timeline


class DirectorTest(unittest.TestCase):
    def test_snap_to_beat_respects_tolerance(self):
        beats = [0, 500, 1000, 1500]
        self.assertEqual(snap_to_beat(1040, beats, 80), 1000)
        self.assertEqual(snap_to_beat(1120, beats, 80), 1120)
        self.assertEqual(snap_to_beat(1000, [], 80), 1000)

    def test_build_highlight_decision(self):
        decision = build_edit_decision(7250, 10100, _timeline(), "sports", "highlight", "hype")
        self.assertEqual(decision.content_type, "sports")
        self.assertEqual(decision.edit_style, "highlight")
        self.assertTrue(decision.roles)
        self.assertEqual(decision.roles[0]["role"], "buildup")
        self.assertEqual(len({role["event"] for role in decision.roles}), len(decision.roles))
        self.assertTrue(decision.speed_ramps)
        self.assertEqual(decision.beat_source, "audio")
        self.assertTrue(decision.beats_ms)

    def test_snap_segment_bounds_avoids_overlap(self):
        first = SimpleNamespace(start_time_ms=1260, end_time_ms=4800)
        second = SimpleNamespace(start_time_ms=5100, end_time_ms=9000)
        changes = snap_segment_bounds([first, second], [0, 500, 1000, 1500, 5000, 5500], 10000, 80)
        self.assertGreaterEqual(first.start_time_ms, 0)
        self.assertLess(first.end_time_ms, second.start_time_ms)
        self.assertTrue(all(change["from"] != change["to"] for change in changes))

    def test_apply_beat_sync_no_grid_is_noop(self):
        timeline = SignalTimeline()
        segments = [SimpleNamespace(start_time_ms=1234, end_time_ms=4321)]
        self.assertEqual(apply_beat_sync(segments, timeline, 10000), [])
        self.assertEqual(segments[0].start_time_ms, 1234)


if __name__ == "__main__":
    unittest.main()
