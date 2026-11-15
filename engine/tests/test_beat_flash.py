"""Beat-synced highlight flash markers on the edited timeline."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from clip_engine.services.clip_editor import TimeMap
from clip_engine.services.rendering_service import RenderRequest, RenderingService


def test_no_internal_cuts_leaves_graph_untouched():
    graph = ';[base]null[captioned]'
    assert RenderingService._flash_graph(graph, TimeMap([(0, 2000)])) == graph


def test_flash_enable_uses_output_clock():
    graph = RenderingService._flash_graph(';[base]null[captioned]', TimeMap([(0, 1000), (2000, 3500), (5000, 6000)]))
    assert "drawbox=x=0:y=0:w=iw:h=ih:color=white@0.35" in graph
    assert "between(t,0.980,1.020)" in graph
    assert "between(t,2.480,2.520)" in graph
    assert graph.endswith('[captioned]')


def test_flash_is_opt_in():
    assert RenderRequest(video_path='v', output_path='o', start_time_ms=0, end_time_ms=1, source_width=1, source_height=1).beat_flash is False
