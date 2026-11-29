from itertools import pairwise

import pytest

from fastmap.services import declination
from fastmap.services.declination import EPOCH, declination_at

# Values from FMI's Suomen_erantohila_2026.csv (epoch 2026.0)
HELSINKI_KLUUVI = (386000, 6672000)  # 9.84°, +0.14°/year
NUORGAM = (530000, 7776000)  # 15.54°, +0.26°/year, on the grid's top row


def test_epoch():
    assert EPOCH == 2026.0


def test_value_at_a_grid_point():
    assert declination_at(*HELSINKI_KLUUVI, 2026.0) == pytest.approx(9.84, abs=1e-9)


def test_annual_change_moves_it_forward():
    assert declination_at(*HELSINKI_KLUUVI, 2027.0) == pytest.approx(9.98, abs=1e-9)
    assert declination_at(*NUORGAM, 2031.0) == pytest.approx(15.54 + 5 * 0.26, abs=1e-9)


def test_bilinear_between_four_points():
    # cell corners: 9.84, 9.90 (east), 9.87 (north), 9.94 (north-east)
    assert declination_at(392000, 6678000, 2026.0) == pytest.approx(9.8875, abs=1e-9)
    assert declination_at(392000, 6672000, 2026.0) == pytest.approx(9.87, abs=1e-9)


def test_past_the_edge_follows_the_nearby_points_within_25_km():
    x, y = NUORGAM
    assert declination_at(x, y + 10000, 2026.0) == pytest.approx(15.54, abs=0.05)
    assert declination_at(x + 3000, y + 24000, 2026.0) == pytest.approx(15.54, abs=0.05)


def test_no_jumps_past_the_border():
    # beside the Käsivarsi arm, where no cell corner has data: the nearest
    # point used to switch from 9.84 to 10.81 between these 1 km steps
    values = [declination_at(e, 7700000, 2026.0) for e in range(240000, 256001, 1000)]
    assert max(abs(b - a) for a, b in pairwise(values)) < 0.05


def test_far_outside_the_grid_is_none():
    assert declination_at(1_000_000, 6_700_000, 2026.0) is None
    assert declination_at(530000, 7776000 + 30000, 2026.0) is None


def test_warns_when_the_file_is_over_5_years_old(caplog):
    declination._warn_old.cache_clear()  # warns once per year
    with caplog.at_level("WARNING"):
        declination_at(*HELSINKI_KLUUVI, 2031.5)
    assert "FMI declination" in caplog.text
