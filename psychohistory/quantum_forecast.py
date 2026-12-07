"""
Quantum-kernel forecaster: the quantum contender in the backtest.

Idea
----
Each time bin ``t`` is encoded as rotation angles ``2*pi*t / p`` for the
dominant periods ``p`` found in the training data (one qubit per period).
A small circuit (RY rotations + a ring of CNOTs, repeated ``n_layers`` times
so the data is re-uploaded, each layer rotating by ``angle / n_layers``) maps every bin to a quantum state ``|psi(t)>``.
The kernel between two bins is the fidelity ``|<psi(t)|psi(t')>|^2``, and a
kernel ridge regression on that kernel predicts the detrended counts.

The linear trend is fitted classically, exactly as in the ``cycles`` model, so
the only difference between the two contenders is how the periodic part is
modelled.  Whether the quantum kernel helps is decided by the backtest, not
assumed.

Backends
--------
``statevector``  exact simulation of the circuit in NumPy (default; no extra
                 dependencies).  For a fidelity kernel the states can be
                 computed once per bin, so it is fast.
``ibm``          real IBM Quantum hardware.  Not wired yet: on hardware the
                 kernel must be estimated pair by pair with compute-uncompute
                 circuits and shots, which needs an account and a job queue.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

MAX_QUBITS = 4
RIDGE_GRID = (0.1, 1.0, 10.0, 100.0)


@dataclass
class CircuitSpec:
    n_qubits: int
    n_layers: int

    @property
    def depth(self) -> int:
        # per layer: one RY column + a CNOT ring (n gates in sequence, n-1 if n == 2)
        ring = 0 if self.n_qubits == 1 else (1 if self.n_qubits == 2 else self.n_qubits)
        return self.n_layers * (1 + ring)


# ---------------------------------------------------------------------------
# Statevector simulation (real amplitudes: RY and CNOT keep states real)
# ---------------------------------------------------------------------------


def _apply_ry(states: np.ndarray, qubit: int, theta: np.ndarray, n: int) -> np.ndarray:
    """Apply RY(theta_i) on ``qubit`` to each state i. states: (m, 2**n)."""
    m = states.shape[0]
    s = states.reshape(m, 2 ** qubit, 2, 2 ** (n - qubit - 1))
    c = np.cos(theta / 2)[:, None, None]
    si = np.sin(theta / 2)[:, None, None]
    a0, a1 = s[:, :, 0, :], s[:, :, 1, :]
    out = np.empty_like(s)
    out[:, :, 0, :] = c * a0 - si * a1
    out[:, :, 1, :] = si * a0 + c * a1
    return out.reshape(m, -1)


def _apply_cnot(states: np.ndarray, control: int, target: int, n: int) -> np.ndarray:
    idx = np.arange(2 ** n)
    ctrl_set = (idx >> (n - 1 - control)) & 1
    flipped = idx ^ (1 << (n - 1 - target))
    perm = np.where(ctrl_set == 1, flipped, idx)
    return states[:, perm]


def encode(angles: np.ndarray, n_layers: int = 2) -> np.ndarray:
    """
    Quantum states for each row of ``angles`` (shape (m, n_qubits)).

    Each layer rotates by ``angle / n_layers``, so without entanglement the
    total rotation per qubit is ``angle`` and the kernel keeps the cycle's
    fundamental frequency; the CNOT ring between layers is what makes the
    kernel differ from a product of cosines.
    """
    m, n = angles.shape
    if not 1 <= n <= MAX_QUBITS:
        raise ValueError(f"n_qubits must be in [1, {MAX_QUBITS}]")
    states = np.zeros((m, 2 ** n))
    states[:, 0] = 1.0
    for _ in range(n_layers):
        for q in range(n):
            states = _apply_ry(states, q, angles[:, q] / n_layers, n)
        if n == 2:
            states = _apply_cnot(states, 0, 1, n)
        elif n > 2:
            for q in range(n):
                states = _apply_cnot(states, q, (q + 1) % n, n)
    return states


def fidelity_kernel(states_a: np.ndarray, states_b: np.ndarray) -> np.ndarray:
    return (states_a @ states_b.T) ** 2


# ---------------------------------------------------------------------------
# Forecaster
# ---------------------------------------------------------------------------


def _angles(t: np.ndarray, periods: list[float]) -> np.ndarray:
    return np.column_stack([2 * np.pi * t / p for p in periods])


def _krr_fit_predict(
    t_train: np.ndarray, r: np.ndarray, t_pred: np.ndarray,
    periods: list[float], n_layers: int, ridge: float,
) -> np.ndarray:
    s_train = encode(_angles(t_train, periods), n_layers)
    s_pred = encode(_angles(t_pred, periods), n_layers)
    K = fidelity_kernel(s_train, s_train)
    alpha = np.linalg.solve(K + ridge * np.eye(len(K)), r - r.mean())
    return fidelity_kernel(s_pred, s_train) @ alpha + r.mean()


def quantum_forecast(
    y: np.ndarray,
    horizon: int,
    candidate_periods: list[float],
    n_layers: int = 2,
    backend: str = "statevector",
) -> tuple[np.ndarray, CircuitSpec | None]:
    """
    Forecast one category: classical linear trend + quantum-kernel periodic part.

    The number of periods (qubits) and the ridge strength are chosen on the
    last 25% of the series, like the classical model's cycle selection.
    """
    if backend != "statevector":
        raise NotImplementedError(
            "Only the statevector simulator is available; IBM Quantum hardware is not wired yet."
        )
    n = len(y)
    t = np.arange(n, dtype=float)
    t_future = np.arange(n, n + horizon, dtype=float)

    def trend(tt, yy, tp):
        coef = np.polyfit(tt, yy, 1)
        return np.polyval(coef, tp), yy - np.polyval(coef, tt)

    periods_all = candidate_periods[:MAX_QUBITS]
    n_val = max(3, n // 4)
    best = (None, None)
    if periods_all and n - n_val >= 8:
        tt, yy = t[: n - n_val], y[: n - n_val]
        tv, yv = t[n - n_val:], y[n - n_val:]
        base_val, r = trend(tt, yy, tv)
        best_err = np.mean(np.abs(np.clip(base_val, 0, None) - yv))
        for k in range(1, len(periods_all) + 1):
            for ridge in RIDGE_GRID:
                pred = np.clip(base_val + _krr_fit_predict(tt, r, tv, periods_all[:k], n_layers, ridge) - r.mean(), 0, None)
                err = np.mean(np.abs(pred - yv))
                if err < best_err * 0.95:
                    best_err, best = err, (k, ridge)

    base, resid = trend(t, y, t_future)
    k, ridge = best
    if k is None:
        return np.clip(base, 0, None), None
    periodic = _krr_fit_predict(t, resid, t_future, periods_all[:k], n_layers, ridge) - resid.mean()
    return np.clip(base + periodic, 0, None), CircuitSpec(n_qubits=k, n_layers=n_layers)
