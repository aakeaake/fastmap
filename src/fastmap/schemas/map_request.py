from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from fastmap.services.print_layout import (
    TM35FIN_BOUNDS,
    Extent,
    extent_for_center,
    snap_extent_to_scale,
    with_aspect,
)
from fastmap.vector import VECTOR_SCALES

PaperSize = Literal["A4", "A3"]
Orientation = Literal["portrait", "landscape"]
MMLLayer = Literal[
    "maastokartta", "taustakartta", "selkokartta", "ortokuva", "maastokartta_vektori"
]
GridMode = Literal["off", "vertical", "vertical_coords", "full", "full_coords"]
GridSpacing = Literal[500, 1000, 2000, 5000]
MagneticSpacing = Literal[250, 500, 1000, 2000]
RouteLook = Literal["line", "course"]

COURSE_MAX_POINTS = 100


# JSON bodies may hold NaN and Infinity (Python's reader accepts them); no
# coordinate or setting can use either
_FINITE = ConfigDict(allow_inf_nan=False)


class BBox(BaseModel):
    """Bounding box in EPSG:3067 (ETRS-TM35FIN) metres."""

    model_config = _FINITE

    minx: float
    miny: float
    maxx: float
    maxy: float


class Waypoint(BaseModel):
    """A named GPX waypoint in EPSG:3067 metres."""

    model_config = _FINITE

    x: float
    y: float
    name: str = Field(default="", max_length=40)


class SheetFrame(BaseModel):
    """A detailed sheet's frame drawn on an overview page, with its label."""

    model_config = _FINITE

    bbox: BBox
    label: str = Field(default="", max_length=12)


class MapRequest(BaseModel):
    """Map generation request.

    Either ``bbox`` (EPSG:3067 corners) or ``center_x``/``center_y`` +
    ``scale`` must be given. With a bbox and a nominal ``scale``, the box
    is snapped to exact scale/paper aspect around its centre; without a
    scale the width is kept and only the aspect is enforced. The true
    printed scale is always derived from the final extent.
    """

    model_config = _FINITE

    # Option A: explicit extent (preferred - UI sends this)
    bbox: BBox | None = None

    # Option B: centre point + nominal scale
    center_x: float | None = Field(default=None, ge=TM35FIN_BOUNDS[0], le=TM35FIN_BOUNDS[2])
    center_y: float | None = Field(default=None, ge=TM35FIN_BOUNDS[1], le=TM35FIN_BOUNDS[3])
    scale: int | None = Field(default=None, ge=100, le=2_000_000)

    paper_size: PaperSize = "A4"
    orientation: Orientation = "portrait"
    layer: MMLLayer = "maastokartta"
    dpi: int | None = Field(default=None, ge=72, le=600)
    zoom_level: int | None = Field(default=None, ge=8, le=13)
    margin_mm: float = Field(default=7.0, ge=0.0, le=30.0)
    title: str | None = Field(default=None, max_length=120)
    grid_mode: GridMode = "off"
    grid_spacing_m: GridSpacing = 1000
    magnetic_north: bool = False
    magnetic_spacing_m: MagneticSpacing = 1000
    gpx_routes: list[list[list[float]]] = Field(default_factory=list)
    gpx_color: str = Field(default="#ff00ff", pattern=r"^#[0-9a-fA-F]{6}$")
    gpx_width: float = Field(default=5, ge=1, le=20)
    gpx_opacity: float = Field(default=0.6, ge=0.1, le=1.0)
    gpx_look: RouteLook = "line"
    gpx_waypoints: list[Waypoint] = Field(default_factory=list, max_length=500)
    sheet_frames: list[SheetFrame] = Field(default_factory=list, max_length=30)

    @field_validator("gpx_routes")
    @classmethod
    def _xy_only(cls, routes: list[list[list[float]]]) -> list[list[list[float]]]:
        """Keep x, y of each point; GPS tracks also carry elevation and time."""
        for route in routes:
            for point in route:
                if len(point) < 2:
                    raise ValueError("each GPX point needs at least x and y")
        return [[point[:2] for point in route] for route in routes]

    @model_validator(mode="after")
    def _check_course(self) -> "MapRequest":
        if self.gpx_look == "course" and not (
            len(self.gpx_routes) == 1 and 2 <= len(self.gpx_routes[0]) <= COURSE_MAX_POINTS
        ):
            raise ValueError(f"The course look needs one line of 2 to {COURSE_MAX_POINTS} points")
        return self

    @model_validator(mode="after")
    def _check_location(self) -> "MapRequest":
        if self.bbox is None and not (
            self.center_x is not None and self.center_y is not None and self.scale is not None
        ):
            raise ValueError("Provide either 'bbox' or all of 'center_x', 'center_y' and 'scale'")
        if self.layer == "maastokartta_vektori":
            if self.scale is None:
                raise ValueError("The vector map needs a scale (1:25 000 or 1:50 000)")
            if self.scale not in VECTOR_SCALES:
                raise ValueError("The vector map supports scales 1:25 000 and 1:50 000 only")
        return self

    def resolve_extent(self, content_aspect_wh: float) -> Extent:
        """Resolve the request into an exact EPSG:3067 Extent.

        ``content_aspect_wh`` is the printable content area's
        height/width ratio, used when only a free-form bbox is supplied.
        """
        if self.bbox is not None:
            raw = Extent(self.bbox.minx, self.bbox.miny, self.bbox.maxx, self.bbox.maxy)
            if raw.width_m <= 0 or raw.height_m <= 0:
                raise ValueError("bbox must have positive width and height")
            if raw.width_m > 500_000 or raw.height_m > 500_000:
                raise ValueError("bbox is unreasonably large (> 500 km)")
            if self.scale is not None:
                return snap_extent_to_scale(
                    raw,
                    self.scale,
                    self.paper_size,
                    self.orientation,
                    self.margin_mm,
                )
            return with_aspect(raw, content_aspect_wh)

        return extent_for_center(
            self.center_x,
            self.center_y,
            self.scale,
            self.paper_size,
            self.orientation,
            self.margin_mm,
        )


class BatchMapRequest(BaseModel):
    """Several maps rendered in one request.

    ``output`` selects the delivery format: a single multi-page PDF (pages
    may mix paper sizes/orientations) or a ZIP of individual PDFs.
    """

    maps: list[MapRequest] = Field(min_length=1, max_length=30)
    output: Literal["pdf", "zip"] = "pdf"
