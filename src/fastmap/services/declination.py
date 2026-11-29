"""Magnetic declination in Finland from the Finnish Meteorological Institute.

``fmi_declination_2026.csv`` is FMI's "Suomen erantohila" (CC BY 4.0), with
its contents unchanged: https://www.ilmatieteenlaitos.fi/eranto-suomessa.
FMI's national model is built from ground and aircraft measurements, so it
includes the bedrock magnetism global models leave out. Points are the centres of 12 km map cells
in ETRS-TM35FIN, each with its declination at the epoch and its yearly change.

The file's ``#Epoch`` line gives the year its values are for; they are pushed
forward with each point's yearly change. Replace the file with a newer one
about every five years (a warning is logged after that).
"""

from __future__ import annotations

import logging
from functools import cache
from importlib.resources import files
from math import floor, hypot

log = logging.getLogger(__name__)

_FILE = "fmi_declination_2026.csv"
_STEP = 12000  # metres between grid points
_E0, _N0 = 62000, 6600000  # south-west corner of the grid's lattice
_NEAREST_MAX_M = 25000
_REACH = _NEAREST_MAX_M // _STEP  # grid steps a 25 km radius can span
_FRESH_YEARS = 5


def _parse(text: str) -> tuple[float, dict[tuple[int, int], tuple[float, float]]]:
    """FMI's file -> (epoch, {(east, north): (declination at the epoch,
    yearly change)}), degrees. A file without its ``#Epoch`` line is refused:
    guessing the year would shift every value by years of change."""
    year = None
    grid = {}
    for line in text.splitlines():
        if line.startswith("#Epoch"):
            year = float(line.split()[1])
        if not line.strip() or line.startswith("#"):
            continue
        cols = line.split("\t")
        east, north = round(float(cols[0])), round(float(cols[1]))
        grid[(east, north)] = (float(cols[5]), float(cols[6]))
    if year is None:
        raise ValueError(f"no #Epoch line in {_FILE}")
    return year, grid


@cache
def _load() -> tuple[float, dict[tuple[int, int], tuple[float, float]]]:
    return _parse((files("fastmap.services") / _FILE).read_text(encoding="utf-8"))


def epoch() -> float:
    """The year the file's values are for (its ``#Epoch`` line)."""
    return _load()[0]


def _grid() -> dict[tuple[int, int], tuple[float, float]]:
    """(east, north) -> (declination at the epoch, yearly change), degrees."""
    return _load()[1]


@cache
def _filled() -> dict[tuple[int, int], tuple[float, float]]:
    """The grid plus every missing lattice point within 25 km of data, filled
    with the inverse-distance-squared mean of the data points within 25 km.
    Interpolating over these keeps values continuous past the coast and
    borders instead of jumping to whichever data point is nearest."""
    grid = _grid()
    filled = dict(grid)
    candidates = {
        (e + di * _STEP, n + dj * _STEP)
        for e, n in grid
        for di in range(-_REACH, _REACH + 1)
        for dj in range(-_REACH, _REACH + 1)
    }
    for e, n in candidates - grid.keys():
        total = d_sum = c_sum = 0.0
        for di in range(-_REACH, _REACH + 1):
            for dj in range(-_REACH, _REACH + 1):
                key = (e + di * _STEP, n + dj * _STEP)
                dist = hypot(di * _STEP, dj * _STEP)
                if key in grid and dist <= _NEAREST_MAX_M:
                    w = 1 / dist**2
                    d, change = grid[key]
                    total, d_sum, c_sum = total + w, d_sum + w * d, c_sum + w * change
        if total:
            filled[(e, n)] = (d_sum / total, c_sum / total)
    return filled


def _near_data(x: float, y: float, i: int, j: int) -> bool:
    """Is any data point within 25 km of (x, y), in lattice cell (i, j)?"""
    grid = _grid()
    # a point in cell i lies between lattice columns i and i + 1
    for di in range(-_REACH, _REACH + 2):
        for dj in range(-_REACH, _REACH + 2):
            key = (_E0 + (i + di) * _STEP, _N0 + (j + dj) * _STEP)
            if key in grid and hypot(key[0] - x, key[1] - y) <= _NEAREST_MAX_M:
                return True
    return False


@cache
def _warn_old(year: int) -> None:
    log.warning(
        "FMI declination file (epoch %.1f) is over %d years old in %d: replace %s",
        epoch(),
        _FRESH_YEARS,
        year,
        _FILE,
    )


def declination_at(x: float, y: float, year: float) -> float | None:
    """Declination (true -> magnetic north, degrees, east positive) at EPSG:3067
    (x, y) in ``year``: bilinear between the four surrounding grid points, or
    None when no data point is within 25 km (outside Finland's grid).

    Past the coast and borders, missing grid points are filled from the data
    points around them (see ``_filled``), so values stay continuous."""
    if year > epoch() + _FRESH_YEARS:
        _warn_old(int(year))
    grid = _grid()
    dt = year - epoch()

    i = floor((x - _E0) / _STEP)
    j = floor((y - _N0) / _STEP)
    e0, n0 = _E0 + i * _STEP, _N0 + j * _STEP
    corners = [(e0, n0), (e0 + _STEP, n0), (e0, n0 + _STEP), (e0 + _STEP, n0 + _STEP)]
    if not all(k in grid for k in corners):
        if not _near_data(x, y, i, j):
            return None
        grid = _filled()

    fx, fy = (x - e0) / _STEP, (y - n0) / _STEP
    weights = [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy]
    # a corner can still be missing at the outer edge of the filled points
    present = [(grid[k], w) for k, w in zip(corners, weights, strict=True) if k in grid and w > 0]
    total = sum(w for _, w in present)
    if not total:
        return None
    return sum((d + change * dt) * w for (d, change), w in present) / total
