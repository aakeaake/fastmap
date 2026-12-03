"""The detailed sheets' frames and labels, drawn on an overview page.

Sizes are millimetres on paper, independent of map scale.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence

from reportlab.lib.colors import HexColor, white
from reportlab.lib.units import mm
from reportlab.pdfgen import canvas

from fastmap.services.print_layout import Extent
from fastmap.services.route_draw import halo_text
from fastmap.vector.draw import MapFrame

LINE_MM = 0.35
CASING_MM = 0.8
COLOR = HexColor("#1d2329")
LABEL_FONT = "Helvetica-Bold"
LABEL_PT = 7
INSET_MM = 1.5

Box = tuple[float, float, float, float]


def label_corner(frame_pt: Box, map_pt: Box) -> tuple[float, float] | None:
    """Top-left corner of the part of ``frame_pt`` inside ``map_pt``; None if no overlap.

    Both boxes are ``(x0, y0, x1, y1)`` in points.
    """
    x0, y0 = max(frame_pt[0], map_pt[0]), max(frame_pt[1], map_pt[1])
    x1, y1 = min(frame_pt[2], map_pt[2]), min(frame_pt[3], map_pt[3])
    if x0 >= x1 or y0 >= y1:
        return None
    return (x0, y1)


def draw_sheet_frames(
    c: canvas.Canvas,
    extent: Extent,
    x: float,
    y: float,
    w: float,
    h: float,
    frames: Sequence[Mapping],
) -> None:
    """Draw each ``{"bbox": {...}, "label": str}`` frame, clipped to the map rectangle."""
    if not frames:
        return
    frame = MapFrame(extent, x, y, w, h)
    boxes = []
    for f in frames:
        b = f["bbox"]
        x0, y0 = frame.to_pt(b["minx"], b["miny"])
        x1, y1 = frame.to_pt(b["maxx"], b["maxy"])
        boxes.append(((x0, y0, x1, y1), f.get("label", "")))

    with frame.clipped(c):
        c.setLineJoin(0)
        # every casing under every line, so a neighbour never covers a line
        for width, color in ((CASING_MM, white), (LINE_MM, COLOR)):
            c.setStrokeColor(color)
            c.setLineWidth(width * mm)
            for (x0, y0, x1, y1), _ in boxes:
                c.rect(x0, y0, x1 - x0, y1 - y0, stroke=1, fill=0)

        c.setFont(LABEL_FONT, LABEL_PT)
        c.setFillColor(COLOR)
        for box, label in boxes:
            corner = label_corner(box, (x, y, x + w, y + h))
            if not label or corner is None:
                continue
            cx, cy = corner
            halo_text(
                c, cx + INSET_MM * mm, cy - INSET_MM * mm - LABEL_PT * 0.75, label, centred=False
            )
