from datetime import date

import pytest

from fastmap.services.declination import declination_at
from fastmap.services.north import decimal_year, format_correction, total_correction
from fastmap.services.tm35 import convergence

DAY = date(2026, 11, 28)


def test_decimal_year():
    assert decimal_year(date(2026, 1, 1)) == 2026.0
    assert decimal_year(date(2026, 7, 2)) == pytest.approx(2026.5, abs=0.003)


def test_total_is_fmi_declination_minus_convergence_at_vaasa():
    x, y = 230000, 7000000
    d = declination_at(x, y, decimal_year(DAY))
    total = total_correction(x, y, DAY)
    assert total == pytest.approx(d - convergence(x, y), abs=1e-9)
    assert total - d == pytest.approx(4.76, abs=0.02)  # the grid offset is added in the west


def test_helsinki_follows_fmi():
    # FMI 9.84° at Kluuvi (2026.0, +0.14/yr) plus about 1.7° grid offset
    assert total_correction(386000, 6672000, date(2026, 1, 1)) == pytest.approx(
        9.84 - convergence(386000, 6672000), abs=1e-9
    )


def test_outside_finland_is_none():
    assert total_correction(1_000_000, 6_700_000, DAY) is None


@pytest.mark.parametrize(
    ("deg", "text"),
    [
        (11.5, "KOK +12°"),
        (-11.5, "KOK −12°"),
        (11.49, "KOK +11°"),
        (3.2, "KOK +3°"),
        (0.4, "KOK 0°"),
        (-0.4, "KOK 0°"),
    ],
)
def test_format(deg, text):
    assert format_correction(deg) == text
