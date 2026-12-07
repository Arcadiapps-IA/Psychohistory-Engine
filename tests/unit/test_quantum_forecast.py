"""Tests for the quantum-kernel forecaster."""

from __future__ import annotations

import numpy as np
import pytest

from psychohistory.forecasting import EventSeries, backtest, forecast_counts
from psychohistory.quantum_forecast import (
    CircuitSpec,
    encode,
    fidelity_kernel,
    quantum_forecast,
)


def test_single_qubit_ry_matches_closed_form():
    theta = np.array([[0.0], [np.pi / 3], [np.pi]])
    states = encode(theta, n_layers=1)
    expected = np.column_stack([np.cos(theta[:, 0] / 2), np.sin(theta[:, 0] / 2)])
    np.testing.assert_allclose(states, expected, atol=1e-12)


def test_layers_split_the_rotation():
    # one qubit, no entanglement: two layers of RY(theta/2) == one RY(theta)
    theta = np.array([[0.7], [2.1]])
    np.testing.assert_allclose(encode(theta, n_layers=2), encode(theta, n_layers=1), atol=1e-12)


def test_states_are_normalised_and_kernel_is_valid():
    rng = np.random.default_rng(0)
    states = encode(rng.uniform(0, 2 * np.pi, (40, 3)), n_layers=2)
    np.testing.assert_allclose(np.linalg.norm(states, axis=1), 1.0, atol=1e-12)
    K = fidelity_kernel(states, states)
    np.testing.assert_allclose(np.diag(K), 1.0, atol=1e-12)
    assert np.linalg.eigvalsh(K).min() > -1e-9  # positive semi-definite


def test_cnot_entangles():
    # RY(pi/2) on qubit 0 then CNOT(0,1): Bell state (|00> + |11>)/sqrt(2)
    states = encode(np.array([[np.pi / 2, 0.0]]), n_layers=1)
    np.testing.assert_allclose(states[0], [2 ** -0.5, 0, 0, 2 ** -0.5], atol=1e-12)


def test_quantum_forecast_follows_a_clean_cycle():
    t = np.arange(300)
    y = 3 + 2 * np.sin(2 * np.pi * t / 25)
    pred, spec = quantum_forecast(y, 25, [25.0])
    truth = 3 + 2 * np.sin(2 * np.pi * np.arange(300, 325) / 25)
    assert isinstance(spec, CircuitSpec) and spec.n_qubits == 1
    assert np.mean(np.abs(pred - truth)) < 0.3


def test_quantum_forecast_without_periods_is_the_trend():
    y = np.linspace(1, 4, 100)
    pred, spec = quantum_forecast(y, 5, [])
    assert spec is None
    np.testing.assert_allclose(pred, np.linspace(1, 4, 100)[-1] + np.arange(1, 6) * 3 / 99, atol=1e-9)


def test_hardware_backend_is_not_wired_yet():
    with pytest.raises(NotImplementedError):
        quantum_forecast(np.ones(50), 5, [10.0], backend="ibm")


def test_quantum_model_runs_in_backtest_and_finds_no_signal_in_noise():
    counts = np.random.default_rng(1).poisson(2.0, (301, 6)).astype(float)
    result = backtest(EventSeries(1700, 1, counts), horizon_bins=20)
    assert "quantum" in result.skill
    assert result.skill["quantum"] < 0.02
    assert (forecast_counts(EventSeries(1700, 1, counts), 10, model="quantum") >= 0).all()
