"""
Where analyses are kept.

On Cloud Run (``K_SERVICE`` is set there) or with ``STORE=firestore``, they go to
Firestore, collection ``analyses``.  Locally they stay in memory.

Firestore documents are limited to 1 MiB, so the time series are stored as
JSON strings inside the document.
"""

from __future__ import annotations

import json
import os
from functools import lru_cache
from typing import Protocol


class Store(Protocol):
    kind: str

    def save(self, analysis: dict) -> None: ...
    def get(self, analysis_id: str) -> dict | None: ...
    def recent(self, limit: int) -> list[dict]: ...


def _summary(analysis: dict) -> dict:
    bt = analysis["result"].get("backtest", {})
    return {
        "id": analysis["id"],
        "title": analysis["title"],
        "created_at": analysis["created_at"],
        "verdict": bt.get("verdict"),
        "ingested": analysis["result"].get("ingested"),
    }


class MemoryStore:
    kind = "memory"

    def __init__(self) -> None:
        self._items: dict[str, dict] = {}

    def save(self, analysis: dict) -> None:
        self._items[analysis["id"]] = analysis

    def get(self, analysis_id: str) -> dict | None:
        return self._items.get(analysis_id)

    def recent(self, limit: int) -> list[dict]:
        items = sorted(self._items.values(), key=lambda a: a["created_at"], reverse=True)
        return [_summary(a) for a in items[:limit]]


class FirestoreStore:
    kind = "firestore"

    def __init__(self) -> None:
        from google.cloud import firestore  # noqa: PLC0415

        self._col = firestore.Client().collection("analyses")

    def save(self, analysis: dict) -> None:
        doc = {**_summary(analysis), "params": analysis["params"],
               "result_json": json.dumps(analysis["result"])}
        self._col.document(analysis["id"]).set(doc)

    def get(self, analysis_id: str) -> dict | None:
        snap = self._col.document(analysis_id).get()
        if not snap.exists:
            return None
        doc = snap.to_dict()
        return {
            "id": doc["id"],
            "title": doc["title"],
            "created_at": doc["created_at"],
            "params": doc.get("params", {}),
            "result": json.loads(doc["result_json"]),
        }

    def recent(self, limit: int) -> list[dict]:
        q = self._col.order_by("created_at", direction="DESCENDING").limit(limit)
        return [
            {k: d.get(k) for k in ("id", "title", "created_at", "verdict", "ingested")}
            for d in (s.to_dict() for s in q.stream())
        ]


@lru_cache(maxsize=1)
def get_store() -> Store:
    mode = os.environ.get("STORE")
    if mode == "firestore" or (mode is None and os.environ.get("K_SERVICE")):
        return FirestoreStore()
    return MemoryStore()
