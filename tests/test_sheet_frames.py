import pytest
from pydantic import ValidationError
from test_pdf_generator import _fake_render, _page_content, _text_ops

from fastmap.schemas.map_request import BatchMapRequest, MapRequest
from fastmap.services import pdf_generator
from fastmap.services.print_layout import Extent
from fastmap.services.sheet_frames import label_corner

EXTENT = Extent(428100, 6665230, 431900, 6670770)
_MAP = {"bbox": {"minx": 428100, "miny": 6665230, "maxx": 431900, "maxy": 6670770}}


def _frame(minx, miny, maxx, maxy, label):
    return {"bbox": {"minx": minx, "miny": miny, "maxx": maxx, "maxy": maxy}, "label": label}


def test_label_corner_whole_frame_inside():
    assert label_corner((10, 10, 50, 80), (0, 0, 100, 100)) == (10, 80)


def test_label_moves_into_visible_part():
    # the frame sticks out of the map's top: the label goes to the visible top-left
    assert label_corner((10, 60, 50, 140), (0, 0, 100, 100)) == (10, 100)


def test_label_corner_outside_is_none():
    assert label_corner((200, 200, 250, 250), (0, 0, 100, 100)) is None


def test_pdf_with_frames_draws_only_visible_labels(tmp_path, monkeypatch):
    monkeypatch.setattr(pdf_generator, "fetch_wmts_mosaic", _fake_render)
    out = tmp_path / "frames.pdf"
    pdf_generator.generate_pdf(
        EXTENT,
        paper_size="A4",
        orientation="portrait",
        out_pdf_path=str(out),
        sheet_frames=[
            _frame(428500, 6666000, 430000, 6668000, "B3"),
            _frame(500000, 7000000, 501000, 7001000, "Z9"),
        ],
    )
    texts = [t for _, _, t, _ in _text_ops(_page_content(out.read_bytes()))]
    assert "B3" in texts
    assert "Z9" not in texts


def test_frame_label_sits_inside_the_frame_corner(tmp_path, monkeypatch):
    monkeypatch.setattr(pdf_generator, "fetch_wmts_mosaic", _fake_render)
    out = tmp_path / "frames.pdf"
    pdf_generator.generate_pdf(
        EXTENT,
        paper_size="A4",
        orientation="portrait",
        margin_mm=10,
        out_pdf_path=str(out),
        sheet_frames=[_frame(428100, 6665230, 430000, 6670770, "A1")],  # left half
    )
    ops = [(x, y) for x, y, t, _ in _text_ops(_page_content(out.read_bytes())) if t == "A1"]
    assert len(ops) == 1
    x, y = ops[0]
    mm = 72 / 25.4
    left = 10 * mm
    top = (297 - 10) * mm
    assert left < x < left + 3 * mm
    assert top - 6 * mm < y < top


def test_sheet_frames_default_empty():
    assert MapRequest(**_MAP).sheet_frames == []


def test_sheet_frame_label_too_long_is_rejected():
    with pytest.raises(ValidationError):
        MapRequest(**_MAP, sheet_frames=[_frame(0, 0, 1, 1, "x" * 13)])


def test_30_sheet_frames_are_accepted():
    assert len(MapRequest(**_MAP, sheet_frames=[_frame(0, 0, 1, 1, "A1")] * 30).sheet_frames) == 30


def test_more_than_30_sheet_frames_is_rejected():
    with pytest.raises(ValidationError):
        MapRequest(**_MAP, sheet_frames=[_frame(0, 0, 1, 1, "A1")] * 31)


def test_batch_of_30_is_accepted():
    assert len(BatchMapRequest(maps=[_MAP] * 30).maps) == 30


def test_batch_of_31_is_rejected():
    with pytest.raises(ValidationError):
        BatchMapRequest(maps=[_MAP] * 31)
