"""Magnetic declination in Finland from the Finnish Meteorological Institute.

``eranto_2026.csv`` is FMI's "Suomen erantohila" (CC BY 4.0), unchanged:
https://www.ilmatieteenlaitos.fi/eranto-suomessa. FMI's national model is
built from ground and aircraft measurements, so it includes the bedrock
magnetism global models leave out. Points are the centres of 12 km map cells
in ETRS-TM35FIN, each with its declination at the epoch and its yearly change.

The file is pushed forward with each point's yearly change; replace it with a
newer one about every five years (a warning is logged after that).
"""

from __future__ import annotations

import logging
from functools import cache
from importlib.resources import files
from math import floor, hypot

log = logging.getLogger(__name__)

EPOCH = 2026.0
_FILE = "eranto_2026.csv"
_STEP = 12000  # metres between grid points
_E0, _N0 = 62000, 6600000  # a grid point (the grid's south-west corner)
_NEAREST_MAX_M = 25000
_FRESH_YEARS = 5


@cache
def _grid() -> dict[tuple[int, int], tuple[float, float]]:
    """(east, north) -> (declination at EPOCH, yearly change), degrees."""
    grid = {}
    text = (files("fastmap.services") / _FILE).read_text(encoding="utf-8")
    for line in text.splitlines():
        if not line.strip() or line.startswith("#"):
            continue
        cols = line.split("\t")
        east, north = round(float(cols[0])), round(float(cols[1]))
        grid[(east, north)] = (float(cols[5]), float(cols[6]))
    return grid


@cache
def _warn_old(year: int) -> None:
    log.warning(
        "FMI declination file (epoch %.1f) is over %d years old in %d: replace %s",
        EPOCH,
        _FRESH_YEARS,
        year,
        _FILE,
    )


def declination_at(x: float, y: float, year: float) -> float | None:
    """Declination (true -> magnetic north, degrees, east positive) at EPSG:3067
    (x, y) in ``year``: bilinear between the four surrounding grid points, else
    the nearest point within 25 km, else None (outside Finland's grid)."""
    if year > EPOCH + _FRESH_YEARS:
        _warn_old(int(year))
    grid = _grid()
    dt = year - EPOCH

    def value(key: tuple[int, int]) -> float:
        d, change = grid[key]
        return d + change * dt

    i = floor((x - _E0) / _STEP)
    j = floor((y - _N0) / _STEP)
    e0, n0 = _E0 + i * _STEP, _N0 + j * _STEP
    corners = [(e0, n0), (e0 + _STEP, n0), (e0, n0 + _STEP), (e0 + _STEP, n0 + _STEP)]
    if all(k in grid for k in corners):
        fx, fy = (x - e0) / _STEP, (y - n0) / _STEP
        v00, v10, v01, v11 = (value(k) for k in corners)
        south = v00 + (v10 - v00) * fx
        north = v01 + (v11 - v01) * fx
        return south + (north - south) * fy

    # coast, sea gaps and borders: the nearest point, if close enough
    best = None
    for di in range(-2, 4):
        for dj in range(-2, 4):
            key = (_E0 + (i + di) * _STEP, _N0 + (j + dj) * _STEP)
            if key in grid:
                dist = hypot(key[0] - x, key[1] - y)
                if dist <= _NEAREST_MAX_M and (best is None or dist < best[0]):
                    best = (dist, key)
    return value(best[1]) if best else None
