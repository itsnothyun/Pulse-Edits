"""Signal timeline and event model contract."""

import json
import unittest

from clip_engine.services.event_model import (
    BeatGrid,
    Event,
    SignalTimeline,
    assign_event_ids,
    merge_events,
)


class EventModelTest(unittest.TestCase):
    def test_event_round_trip(self):
        event = Event(
            start_ms=1200, end_ms=3800, type="action_peak", subtype="crowd_peak",
            score=0.81, confidence=0.74, evidence={"crowd": 0.9, "motion": 0.6},
            shot_type="broadcast", tags=["crowd_peak"],
        )
        restored = Event.from_dict(event.to_dict())
        self.assertEqual(restored.start_ms, 1200)
        self.assertEqual(restored.end_ms, 3800)
        self.assertEqual(restored.type, "action_peak")
        self.assertEqual(restored.evidence["crowd"], 0.9)
        self.assertEqual(restored.thumbnail_ms, 2500)

    def test_timeline_json_round_trip(self):
        timeline = SignalTimeline(content_type="sports", duration_ms=10000)
        timeline.beats = BeatGrid(tempo_bpm=120, beats_ms=[0, 500, 1000], downbeats_ms=[0], source="audio")
        timeline.events = assign_event_ids([
            Event(start_ms=0, end_ms=900, type="action_peak", score=0.5, confidence=0.6)
        ])
        restored = SignalTimeline.from_json(timeline.to_json())
        self.assertEqual(restored.content_type, "sports")
        self.assertEqual(restored.beats.tempo_bpm, 120)
        self.assertEqual(len(restored.events), 1)
        self.assertEqual(restored.events[0].id, "evt_0000")
        json.loads(restored.to_json())

    def test_summary_text_names_events_and_beats(self):
        timeline = SignalTimeline(content_type="sports", duration_ms=10000)
        timeline.beats = BeatGrid(tempo_bpm=92.5, beats_ms=[0, 650], source="audio")
        timeline.events = assign_event_ids([
            Event(start_ms=1000, end_ms=3000, type="action_peak", confidence=0.8,
                  evidence={"crowd": 0.9}, shot_type="broadcast")
        ])
        summary = timeline.summary_text()
        self.assertIn("SIGNAL TIMELINE", summary)
        self.assertIn("[1.0-3.0s]", summary)
        self.assertIn("92.5 BPM", summary)

    def test_merge_events_combines_adjacent_same_type(self):
        first = Event(start_ms=0, end_ms=1000, type="action_peak", evidence={"crowd": 0.3})
        second = Event(start_ms=1200, end_ms=2200, type="action_peak", evidence={"crowd": 0.9})
        merged = merge_events([first, second], max_gap_ms=400)
        self.assertEqual(len(merged), 1)
        self.assertEqual(merged[0].end_ms, 2200)
        self.assertEqual(merged[0].evidence["crowd"], 0.9)

    def test_crowd_coverage(self):
        from clip_engine.services.event_model import AudioFeatures, CrowdSurge
        timeline = SignalTimeline()
        timeline.audio = AudioFeatures(crowd_surges=[CrowdSurge(1000, 3000, 3.0)])
        self.assertAlmostEqual(timeline.crowd_coverage(1000, 5000), 0.5)
        self.assertEqual(timeline.crowd_coverage(4000, 5000), 0.0)


if __name__ == "__main__":
    unittest.main()
