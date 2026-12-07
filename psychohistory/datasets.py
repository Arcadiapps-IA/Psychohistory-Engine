"""
Datasets for demos and for validating the engine.

``synthetic_events`` generates a corpus with *known* structure, so we can
check that the engine finds what is really there and nothing else:

- MILITARY:  50-year cycle
- ECONOMIC:  11-year cycle
- POLITICAL: slow upward trend, no cycle
- SOCIAL, CULTURAL, NATURAL: constant rate (pure noise)
"""

from __future__ import annotations

import math
from datetime import datetime

import numpy as np

# category -> (base rate per year, amplitude, period in years or None, trend per year)
SYNTHETIC_SPEC: dict[str, tuple[float, float, float | None, float]] = {
    "MILITARY": (3.0, 2.5, 50.0, 0.0),
    "ECONOMIC": (2.0, 1.5, 11.0, 0.0),
    "POLITICAL": (1.5, 0.0, None, 0.004),
    "SOCIAL": (1.5, 0.0, None, 0.0),
    "CULTURAL": (1.0, 0.0, None, 0.0),
    "NATURAL": (0.8, 0.0, None, 0.0),
}


def synthetic_events(
    start_year: int = 1500,
    end_year: int = 2000,
    seed: int = 7,
) -> list[dict]:
    """Return raw event dicts ready for ``PsychohistoryEngine.ingest_events``."""
    rng = np.random.default_rng(seed)
    events: list[dict] = []
    for year in range(start_year, end_year + 1):
        t = year - start_year
        for category, (base, amp, period, trend) in SYNTHETIC_SPEC.items():
            rate = base + trend * t
            if period:
                rate += amp * math.sin(2 * math.pi * t / period)
            for k in range(int(rng.poisson(max(rate, 0.0)))):
                month = int(rng.integers(1, 13))
                day = int(rng.integers(1, 29))
                events.append(
                    {
                        "id": f"synthetic-{category.lower()}-{year}-{k}",
                        "date": datetime(year, month, day).isoformat(),
                        "description": f"Synthetic {category.lower()} event in {year}",
                        "category": category,
                        "connector_name": "synthetic",
                    }
                )
    return events
