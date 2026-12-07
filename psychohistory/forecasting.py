"""
Forecasting and backtesting: the measurable core of the engine.

The engine turns the Corpus into a time series of event counts per category
(one bin per ``bin_years`` years), learns the cycles and trends present in
each series, and projects them forward.  Every model is evaluated with a
rolling-origin backtest against simple reference models, so it is always
possible to tell whether the engine has found real structure or just noise.

Models
------
``mean``      Reference: average of all past bins.
``recent``    Reference: average of the last ``mean_window`` bins.  Skill is
              measured against the better of the two references; a model that
              does not beat them has learned nothing useful.
``trend``     Linear trend per category.
``cycles``    Linear trend + the dominant cycles detected in a periodogram.
              The number of cycles per category is chosen on held-out data,
              so it falls back to the trend when the cycles do not generalise.
``quantum``   Linear trend + a quantum-kernel model of the periodic part
              (see ``quantum_forecast``), simulated exactly.  It competes on
              the same folds as everything else.
``shuffled``  Control: the ``cycles`` model trained on a time-shuffled copy of
              the series.  Shuffling destroys any temporal structure, so it
              should never clearly beat ``mean``; if it does, the evaluation is
              leaking information.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Iterable

import numpy as np

from psychohistory.enums import EventCategory
from psychohistory.models import HistoricalEvent

CATEGORIES: list[EventCategory] = list(EventCategory)
MODEL_NAMES = ("mean", "recent", "trend", "cycles", "quantum", "shuffled")
REFERENCE_MODELS = ("mean", "recent")
MIN_IMPROVEMENT = 0.95  # a cycle must cut validation error by at least 5%
MIN_VARIANCE_EXPLAINED = 0.10  # cycles weaker than this are not reported


# ---------------------------------------------------------------------------
# Time series
# ---------------------------------------------------------------------------


@dataclass
class EventSeries:
    """Event counts per category on a regular time grid."""

    start_year: int
    bin_years: int
    counts: np.ndarray  # shape (n_bins, n_categories)
    categories: list[EventCategory] = field(default_factory=lambda: list(CATEGORIES))

    @property
    def n_bins(self) -> int:
        return int(self.counts.shape[0])

    def bin_start_year(self, index: int) -> int:
        return self.start_year + index * self.bin_years

    def year_to_index(self, year: int) -> int:
        return (year - self.start_year) // self.bin_years

    def slice(self, start: int, stop: int) -> "EventSeries":
        return EventSeries(
            start_year=self.bin_start_year(start),
            bin_years=self.bin_years,
            counts=self.counts[start:stop],
            categories=self.categories,
        )


def build_series(
    events: Iterable[HistoricalEvent],
    bin_years: int = 1,
    start_year: int | None = None,
    end_year: int | None = None,
) -> EventSeries:
    """Bin events into counts per category every ``bin_years`` years."""
    if bin_years < 1:
        raise ValueError("bin_years must be >= 1")
    events = [e for e in events if e.date is not None]
    if not events:
        raise ValueError("No dated events to build a series from.")

    years = [e.date.year for e in events]
    lo = start_year if start_year is not None else min(years)
    hi = end_year if end_year is not None else max(years)
    n_bins = (hi - lo) // bin_years + 1
    cat_index = {c: i for i, c in enumerate(CATEGORIES)}

    counts = np.zeros((n_bins, len(CATEGORIES)), dtype=float)
    for event, year in zip(events, years):
        if lo <= year <= hi:
            counts[(year - lo) // bin_years, cat_index[event.category]] += 1.0
    return EventSeries(start_year=lo, bin_years=bin_years, counts=counts)


# ---------------------------------------------------------------------------
# Cycle detection
# ---------------------------------------------------------------------------


@dataclass
class Cycle:
    """A periodic component detected in one category."""

    category: EventCategory
    period_years: float
    amplitude: float          # events per bin
    variance_explained: float  # fraction of the detrended variance, [0, 1]


def _design(t: np.ndarray, periods: list[float]) -> np.ndarray:
    cols = [np.ones_like(t), t]
    for p in periods:
        w = 2.0 * np.pi / p
        cols += [np.cos(w * t), np.sin(w * t)]
    return np.column_stack(cols)


def _candidate_periods(y: np.ndarray, max_cycles: int) -> list[float]:
    """Dominant periods (in bins) of a detrended series, strongest first."""
    n = len(y)
    if n < 8:
        return []
    t = np.arange(n, dtype=float)
    resid = y - np.polyval(np.polyfit(t, y, 1), t)
    if np.allclose(resid, 0):
        return []
    # Zero-pad for a finer frequency grid.
    n_fft = int(2 ** np.ceil(np.log2(n * 8)))
    power = np.abs(np.fft.rfft(resid * np.hanning(n), n=n_fft)) ** 2
    freqs = np.fft.rfftfreq(n_fft)
    # Periods between 3 bins and half the series (need >= 2 full cycles).
    valid = (freqs > 0) & (freqs <= 1 / 3) & (freqs >= 2.0 / n)
    idx = np.where(valid)[0]
    if idx.size == 0:
        return []
    # Local maxima only, ordered by power.
    peaks = [
        i for i in idx
        if power[i] >= power[max(i - 1, 0)] and power[i] >= power[min(i + 1, len(power) - 1)]
    ]
    peaks.sort(key=lambda i: power[i], reverse=True)
    periods: list[float] = []
    for i in peaks:
        p = 1.0 / freqs[i]
        if all(abs(p - q) / q > 0.15 for q in periods):
            periods.append(float(p))
        if len(periods) == max_cycles:
            break
    return periods


def _fit_predict(y: np.ndarray, periods: list[float], horizon: int) -> np.ndarray:
    n = len(y)
    t = np.arange(n, dtype=float)
    coef, *_ = np.linalg.lstsq(_design(t, periods), y, rcond=None)
    t_future = np.arange(n, n + horizon, dtype=float)
    return np.clip(_design(t_future, periods) @ coef, 0.0, None)


def _select_n_cycles(y: np.ndarray, max_cycles: int) -> list[float]:
    """Pick how many cycles to keep using the last 25% of the series as validation."""
    n = len(y)
    n_val = max(3, n // 4)
    if n - n_val < 8:
        return []
    train, val = y[: n - n_val], y[n - n_val:]
    candidates = _candidate_periods(train, max_cycles)
    best_k, best_err = 0, np.mean(np.abs(_fit_predict(train, [], n_val) - val))
    for k in range(1, len(candidates) + 1):
        err = np.mean(np.abs(_fit_predict(train, candidates[:k], n_val) - val))
        if err < best_err * MIN_IMPROVEMENT:
            best_k, best_err = k, err
    if best_k == 0:
        return []
    # Re-detect on the full series and keep the selected number.
    return _candidate_periods(y, max_cycles)[:best_k]


def detect_cycles(series: EventSeries, max_cycles: int = 3) -> list[Cycle]:
    """Cycles that survive validation, per category, in years."""
    cycles: list[Cycle] = []
    t = np.arange(series.n_bins, dtype=float)
    for j, cat in enumerate(series.categories):
        y = series.counts[:, j]
        periods = _select_n_cycles(y, max_cycles)
        if not periods:
            continue
        resid = y - np.polyval(np.polyfit(t, y, 1), t)
        total_var = float(np.var(resid)) or 1.0
        for p in periods:
            X = _design(t, [p])
            coef, *_ = np.linalg.lstsq(X, y, rcond=None)
            amp = float(np.hypot(coef[2], coef[3]))
            fitted = X[:, 2:] @ coef[2:]
            explained = float(np.clip(np.var(fitted) / total_var, 0, 1))
            if explained < MIN_VARIANCE_EXPLAINED:
                continue
            cycles.append(
                Cycle(
                    category=cat,
                    period_years=p * series.bin_years,
                    amplitude=amp,
                    variance_explained=explained,
                )
            )
    return cycles


# ---------------------------------------------------------------------------
# Models
# ---------------------------------------------------------------------------


def forecast_counts(
    series: EventSeries,
    horizon_bins: int,
    model: str = "cycles",
    max_cycles: int = 3,
    mean_window: int = 30,
    seed: int = 42,
) -> np.ndarray:
    """Forecast counts for the next ``horizon_bins`` bins, shape (horizon, n_categories)."""
    if model not in MODEL_NAMES:
        raise ValueError(f"Unknown model {model!r}; choose one of {MODEL_NAMES}")
    y_all = series.counts
    out = np.zeros((horizon_bins, y_all.shape[1]))
    rng = np.random.default_rng(seed)
    for j in range(y_all.shape[1]):
        y = y_all[:, j]
        if model == "mean":
            out[:, j] = y.mean() if len(y) else 0.0
        elif model == "recent":
            out[:, j] = y[-mean_window:].mean() if len(y) else 0.0
        elif model == "trend":
            out[:, j] = _fit_predict(y, [], horizon_bins)
        elif model == "quantum":
            from psychohistory.quantum_forecast import quantum_forecast  # noqa: PLC0415

            out[:, j], _ = quantum_forecast(y, horizon_bins, _candidate_periods(y, max_cycles))
        else:
            if model == "shuffled":
                y = rng.permutation(y)
            out[:, j] = _fit_predict(y, _select_n_cycles(y, max_cycles), horizon_bins)
    return out


# ---------------------------------------------------------------------------
# Backtesting
# ---------------------------------------------------------------------------


@dataclass
class BacktestResult:
    """Outcome of a rolling-origin backtest."""

    bin_years: int
    horizon_bins: int
    cutoff_years: list[int]
    mae: dict[str, float]                       # model -> mean absolute error
    mae_by_category: dict[str, dict[str, float]]  # model -> category -> MAE
    skill: dict[str, float]                     # model -> 1 - MAE/MAE(best reference)
    leakage: float = 0.0                        # 1 - MAE(shuffled)/MAE(mean)

    def skill_by_category(self, model: str = "cycles") -> dict[str, float]:
        """Per-category skill of ``model`` against the better reference."""
        out: dict[str, float] = {}
        for cat, err in self.mae_by_category[model].items():
            ref = min(self.mae_by_category[r][cat] for r in REFERENCE_MODELS) or 1e-12
            out[cat] = 1.0 - err / ref
        return out

    @property
    def best_model(self) -> str:
        return min(self.mae, key=self.mae.get)

    def verdict(self) -> str:
        s = self.skill.get("cycles", 0.0)
        if self.leakage > 0.05:
            return "warning: the shuffled control beats the reference; the evaluation is unreliable"
        if s > 0.05:
            return f"signal: cycles beat the reference by {s:.0%}"
        if s > 0.01:
            return f"weak signal: cycles beat the reference by {s:.0%}"
        return "no signal: the engine does not beat the reference on this data"


def backtest(
    series: EventSeries,
    horizon_bins: int = 20,
    n_folds: int = 5,
    min_train_bins: int = 60,
    models: Iterable[str] = MODEL_NAMES,
    max_cycles: int = 3,
    seed: int = 42,
) -> BacktestResult:
    """
    Rolling-origin backtest.

    For each cutoff, every model is trained only on bins before the cutoff and
    asked to forecast the following ``horizon_bins`` bins, which it never saw.
    """
    models = list(models)
    for ref in reversed(REFERENCE_MODELS):
        if ref not in models:
            models.insert(0, ref)
    n = series.n_bins
    last_cutoff = n - horizon_bins
    if last_cutoff < min_train_bins:
        raise ValueError(
            f"Series too short for backtesting: {n} bins, need at least "
            f"{min_train_bins + horizon_bins}."
        )
    cutoffs = sorted(set(np.linspace(min_train_bins, last_cutoff, n_folds).astype(int)))

    errs: dict[str, list[np.ndarray]] = {m: [] for m in models}
    for c in cutoffs:
        train = series.slice(0, c)
        actual = series.counts[c:c + horizon_bins]
        for m in models:
            pred = forecast_counts(train, horizon_bins, m, max_cycles=max_cycles, seed=seed + c)
            errs[m].append(np.abs(pred - actual))

    mae = {m: float(np.mean(np.concatenate(errs[m]))) for m in models}
    by_cat = {
        m: {
            cat.value: float(np.mean(np.concatenate(errs[m])[:, j]))
            for j, cat in enumerate(series.categories)
        }
        for m in models
    }
    ref = min(mae[r] for r in REFERENCE_MODELS) or 1e-12
    skill = {m: 1.0 - mae[m] / ref for m in models}
    leakage = 1.0 - mae["shuffled"] / (mae["mean"] or 1e-12) if "shuffled" in mae else 0.0
    return BacktestResult(
        bin_years=series.bin_years,
        horizon_bins=horizon_bins,
        cutoff_years=[series.bin_start_year(int(c)) for c in cutoffs],
        mae=mae,
        mae_by_category=by_cat,
        skill=skill,
        leakage=float(leakage),
    )
