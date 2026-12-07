"""Tests for the forecasting and backtesting core."""

from __future__ import annotations

import numpy as np
import pytest

from psychohistory.datasets import synthetic_events
from psychohistory.engine import PsychohistoryEngine
from psychohistory.enums import EventCategory
from psychohistory.event_ingester import EventIngester
from psychohistory.forecasting import (
    EventSeries,
    backtest,
    build_series,
    detect_cycles,
    forecast_counts,
)


@pytest.fixture(scope="module")
def synthetic_series() -> EventSeries:
    ingester = EventIngester()
    events = [ingester._normalize(raw) for raw in synthetic_events()]
    return build_series(events)


def _noise_series(seed: int) -> EventSeries:
    counts = np.random.default_rng(seed).poisson(2.0, (501, len(EventCategory))).astype(float)
    return EventSeries(start_year=1500, bin_years=1, counts=counts)


def test_build_series_counts_every_event(synthetic_series):
    assert synthetic_series.counts.sum() == len(synthetic_events())
    assert synthetic_series.start_year == 1500
    assert synthetic_series.n_bins == 501


def test_build_series_bins_years():
    ingester = EventIngester()
    events = [ingester._normalize(r) for r in synthetic_events(1500, 1599)]
    series = build_series(events, bin_years=10)
    assert series.n_bins == 10
    assert series.counts.sum() == len(events)


def test_detects_the_planted_cycles_and_nothing_else(synthetic_series):
    cycles = {c.category: c.period_years for c in detect_cycles(synthetic_series)}
    assert set(cycles) == {EventCategory.MILITARY, EventCategory.ECONOMIC}
    assert cycles[EventCategory.MILITARY] == pytest.approx(50, rel=0.1)
    assert cycles[EventCategory.ECONOMIC] == pytest.approx(11, rel=0.1)


@pytest.mark.parametrize("seed", range(3))
def test_no_cycles_in_pure_noise(seed):
    assert detect_cycles(_noise_series(seed)) == []


def test_backtest_finds_signal_where_there_is_one(synthetic_series):
    result = backtest(synthetic_series, horizon_bins=20)
    per_cat = result.skill_by_category("cycles")
    assert result.skill["cycles"] > 0.05
    assert per_cat["MILITARY"] > 0.1
    assert per_cat["ECONOMIC"] > 0.1
    assert result.leakage < 0.05
    assert result.verdict().startswith("signal")


@pytest.mark.parametrize("seed", range(3))
def test_backtest_reports_no_signal_in_noise(seed):
    result = backtest(_noise_series(seed), horizon_bins=20)
    assert result.skill["cycles"] < 0.02
    assert result.verdict().startswith("no signal")


def test_backtest_never_sees_the_future(synthetic_series):
    """Changing data after the last cutoff window must not change earlier folds."""
    a = backtest(synthetic_series.slice(0, 300), horizon_bins=20, n_folds=2, min_train_bins=100)
    tampered = synthetic_series.slice(0, 300)
    tampered.counts = tampered.counts.copy()
    tampered.counts[121:] = 0.0  # everything after the first fold's test window
    b = backtest(tampered, horizon_bins=20, n_folds=2, min_train_bins=100)
    assert a.cutoff_years == b.cutoff_years
    # first fold: train [0,100), test [100,120) -> identical inputs
    first_a = forecast_counts(synthetic_series.slice(0, 100), 20)
    first_b = forecast_counts(tampered.slice(0, 100), 20)
    np.testing.assert_array_equal(first_a, first_b)


def test_forecast_is_non_negative_and_has_right_shape(synthetic_series):
    out = forecast_counts(synthetic_series, 15)
    assert out.shape == (15, len(EventCategory))
    assert (out >= 0).all()


def test_forecast_rejects_unknown_model(synthetic_series):
    with pytest.raises(ValueError):
        forecast_counts(synthetic_series, 5, model="crystal-ball")


def test_backtest_rejects_short_series():
    with pytest.raises(ValueError):
        backtest(_noise_series(0).slice(0, 30), horizon_bins=20, min_train_bins=60)


def test_engine_forecast_and_backtest():
    engine = PsychohistoryEngine(db_url="sqlite:///:memory:")
    engine.ingest_events(synthetic_events())
    f = engine.forecast(horizon_years=10, train_until_year=1950)
    assert f.forecast_start_year == 1951
    assert len(f.forecast) == 10
    assert len(f.history) == 451
    r = engine.backtest(horizon_years=20)
    assert r.skill["cycles"] > 0.05


def test_cli_demo_runs(capsys):
    from psychohistory.cli import main

    assert main(["demo", "-y", "5"]) == 0
    out = capsys.readouterr().out
    assert "Verdict: signal" in out
    assert "MILITARY" in out
