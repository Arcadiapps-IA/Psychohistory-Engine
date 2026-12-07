"""Tests for the Wikidata source, with the HTTP session faked."""

from __future__ import annotations

import pytest

from psychohistory.sources import wikidata


def _row(qid, date, label="x", country=None):
    row = {"item": {"value": f"http://www.wikidata.org/entity/{qid}"},
           "date": {"value": date}, "itemLabel": {"value": label}}
    if country:
        row["countryLabel"] = {"value": country}
    return row


class FakeResponse:
    def __init__(self, rows=None, fail=False):
        self._rows, self._fail = rows or [], fail

    def raise_for_status(self):
        if self._fail:
            raise RuntimeError("timeout")

    def json(self):
        return {"results": {"bindings": self._rows}}


class FakeSession:
    def __init__(self, by_class):
        self.by_class = by_class

    def get(self, url, params, headers, timeout):
        for cls, resp in self.by_class.items():
            if f"wd:{cls} " in params["query"]:
                return resp
        return FakeResponse([])


def test_rows_to_events_maps_fields_and_skips_bad_dates():
    seen: set[str] = set()
    events = wikidata.rows_to_events(
        [_row("Q1", "1789-07-14T00:00:00Z", "Toma de la Bastilla", "Francia"),
         _row("Q2", "-0044-03-15T00:00:00Z"),
         _row("Q1", "1789-07-14T00:00:00Z")],
        "POLITICAL", seen,
    )
    assert len(events) == 1
    e = events[0]
    assert e["date"] == "1789-07-14"
    assert e["category"] == "POLITICAL"
    assert e["location"] == "Francia"
    assert e["id"] == "wikidata-Q1"


def test_fetch_events_survives_a_failing_class():
    session = FakeSession({
        "Q198": FakeResponse([_row("Q10", "1914-07-28T00:00:00Z", "WWI")]),
        "Q10931": FakeResponse(fail=True),
    })
    dl = wikidata.fetch_events(session=session, pause=0)
    assert [e["id"] for e in dl.events] == ["wikidata-Q10"]
    assert "Q10931" in dl.failed_classes
    assert dl.rows_by_class["Q198"] == 1


def test_api_wikidata_dataset_uses_cache(monkeypatch):
    pytest.importorskip("fastapi")
    pytest.importorskip("httpx")
    from fastapi.testclient import TestClient

    import api.main as main

    calls = []

    def fake_fetch(start, end):
        calls.append((start, end))
        events = [{"date": f"{1500 + i // 3}-01-01", "description": f"e{i}",
                   "category": ["MILITARY", "POLITICAL", "NATURAL"][i % 3]}
                  for i in range(1500)]
        return wikidata.WikidataDownload(events=events, rows_by_class={"Q198": 500})

    monkeypatch.setattr(main.wikidata, "fetch_events", fake_fetch)
    main._wikidata_cache.clear()
    main.app.dependency_overrides[main.current_user] = lambda: main.User("u", "a@b.c", None, None, True)
    client = TestClient(main.app)
    for _ in range(2):
        r = client.post("/api/analyze", json={"dataset": "wikidata", "horizon_years": 10, "bin_years": 5})
        assert r.status_code == 200, r.text
        assert r.json()["result"]["source"]["source"] == "wikidata"
    assert len(calls) == 1
    main.app.dependency_overrides.clear()
