"""Tests for the HTTP API (skipped when FastAPI is not installed)."""

from __future__ import annotations

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("httpx")

from fastapi.testclient import TestClient  # noqa: E402

from api.main import app  # noqa: E402

client = TestClient(app)


def test_health():
    r = client.get("/api/health")
    assert r.status_code == 200
    assert r.json()["store"] == "memory"


def test_datasets_lists_synthetic():
    ids = [d["id"] for d in client.get("/api/datasets").json()]
    assert "synthetic" in ids


def test_analyze_synthetic_and_fetch_it_back():
    r = client.post("/api/analyze", json={"dataset": "synthetic", "horizon_years": 10})
    assert r.status_code == 200
    a = r.json()
    res = a["result"]
    assert res["ingested"] > 1000
    assert res["backtest"]["verdict"].startswith("signal")
    periods = sorted(round(c["period_years"]) for c in res["forecast"]["cycles"])
    assert periods == [11, 50]
    assert len(res["forecast"]["forecast"]) == 10

    again = client.get(f"/api/analyses/{a['id']}").json()
    assert again["result"]["forecast"]["cycles"] == res["forecast"]["cycles"]
    assert any(x["id"] == a["id"] for x in client.get("/api/analyses").json())


def test_analyze_with_hidden_future_returns_actuals():
    r = client.post("/api/analyze", json={
        "dataset": "synthetic", "horizon_years": 15, "train_until_year": 1950,
    })
    fc = r.json()["result"]["forecast"]
    assert fc["forecast_start_year"] == 1951
    assert len(fc["actual"]) == 15


def test_analyze_uploaded_events():
    events = [
        {"date": f"{1800 + i}-06-01", "description": f"e{i}", "category": "POLITICAL"}
        for i in range(150)
    ]
    r = client.post("/api/analyze", json={"events": events, "horizon_years": 5})
    assert r.status_code == 200
    assert r.json()["result"]["ingested"] == 150


def test_analyze_requires_data():
    assert client.post("/api/analyze", json={}).status_code == 422
    assert client.post("/api/analyze", json={"dataset": "nope"}).status_code == 404


def test_unknown_analysis_is_404():
    assert client.get("/api/analyses/does-not-exist").status_code == 404
