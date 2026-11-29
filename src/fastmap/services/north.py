"""Total correction ("kokonaiskorjaus", KOK): the angle from the map's grid
north (TM35FIN) to magnetic north, for compass use and magnetic north lines.

total = declination (true -> magnetic north, FMI's Finnish grid) - grid
convergence (true -> grid north), in degrees, positive east (clockwise).
"""

from __future__ import annotations

from datetime import date
from math import floor

from fastmap.services.declination import declination_at
from fastmap.services.tm35 import convergence


def decimal_year(d: date) -> float:
    """``date`` as a decimal year: 1 January is ``year.0``."""
    start = date(d.year, 1, 1)
    days = (date(d.year + 1, 1, 1) - start).days
    return d.year + (d - start).days / days


def total_correction(x: float, y: float, when: date) -> float | None:
    """Grid north -> magnetic north at EPSG:3067 (x, y) on ``when``, degrees,
    east positive; None outside Finland's declination grid."""
    d = declination_at(x, y, decimal_year(when))
    return None if d is None else d - convergence(x, y)


def format_correction(deg: float) -> str:
    """'KOK +12°': whole degrees, half away from zero, sign unless zero."""
    whole = int(floor(abs(deg) + 0.5))
    if whole == 0:
        return "KOK 0°"
    return f"KOK {'+' if deg > 0 else '−'}{whole}°"
