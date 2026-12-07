"""
Where analyses and users are kept.

On Cloud Run (``K_SERVICE`` is set there) or with ``STORE=firestore``, they go to
Firestore, collections ``analyses`` and ``users``.  Locally they stay in memory.

Firestore documents are limited to 1 MiB, so the time series are stored as
JSON strings inside the document.
"""

from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from functools import lru_cache
from typing import Protocol

SUMMARY_KEYS = ("id", "title", "created_at", "verdict", "ingested", "owner_email", "source")


class Store(Protocol):
    kind: str

    def save(self, analysis: dict) -> None: ...
    def get(self, analysis_id: str) -> dict | None: ...
    def recent(self, limit: int, owner_uid: str | None = None) -> list[dict]: ...
    def touch_user(self, user) -> dict: ...
    def get_user(self, uid: str) -> dict | None: ...
    def count_analysis(self, uid: str) -> None: ...
    def list_users(self) -> list[dict]: ...


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _summary(analysis: dict) -> dict:
    result = analysis["result"]
    return {
        "id": analysis["id"],
        "title": analysis["title"],
        "created_at": analysis["created_at"],
        "verdict": result.get("backtest", {}).get("verdict"),
        "ingested": result.get("ingested"),
        "owner_email": analysis.get("owner_email"),
        "source": result.get("source", {}).get("source"),
    }


def _new_user_doc(user) -> dict:
    now = _now()
    return {"uid": user.uid, "email": user.email, "name": user.name, "picture": user.picture,
            "first_seen": now, "last_seen": now, "visits": 1, "analyses": 0}


class MemoryStore:
    kind = "memory"

    def __init__(self) -> None:
        self._items: dict[str, dict] = {}
        self._users: dict[str, dict] = {}

    def save(self, analysis: dict) -> None:
        self._items[analysis["id"]] = analysis

    def get(self, analysis_id: str) -> dict | None:
        return self._items.get(analysis_id)

    def recent(self, limit: int, owner_uid: str | None = None) -> list[dict]:
        items = [a for a in self._items.values() if owner_uid is None or a.get("owner_uid") == owner_uid]
        items.sort(key=lambda a: a["created_at"], reverse=True)
        return [_summary(a) for a in items[:limit]]

    def touch_user(self, user) -> dict:
        doc = self._users.get(user.uid)
        if doc is None:
            doc = self._users[user.uid] = _new_user_doc(user)
        else:
            doc.update(last_seen=_now(), visits=doc["visits"] + 1, email=user.email,
                       name=user.name, picture=user.picture)
        return dict(doc)

    def get_user(self, uid: str) -> dict | None:
        doc = self._users.get(uid)
        return dict(doc) if doc else None

    def count_analysis(self, uid: str) -> None:
        if uid in self._users:
            self._users[uid]["analyses"] += 1

    def list_users(self) -> list[dict]:
        return sorted((dict(u) for u in self._users.values()), key=lambda u: u["last_seen"], reverse=True)


class FirestoreStore:
    kind = "firestore"

    def __init__(self) -> None:
        from google.cloud import firestore  # noqa: PLC0415

        self._fs = firestore
        self._db = firestore.Client()
        self._col = self._db.collection("analyses")
        self._users = self._db.collection("users")

    def save(self, analysis: dict) -> None:
        doc = {**_summary(analysis), "owner_uid": analysis.get("owner_uid"),
               "params": analysis["params"], "result_json": json.dumps(analysis["result"])}
        self._col.document(analysis["id"]).set(doc)

    def get(self, analysis_id: str) -> dict | None:
        snap = self._col.document(analysis_id).get()
        if not snap.exists:
            return None
        doc = snap.to_dict()
        return {
            "id": doc["id"], "title": doc["title"], "created_at": doc["created_at"],
            "owner_uid": doc.get("owner_uid"), "owner_email": doc.get("owner_email"),
            "params": doc.get("params", {}), "result": json.loads(doc["result_json"]),
        }

    def recent(self, limit: int, owner_uid: str | None = None) -> list[dict]:
        if owner_uid is None:
            q = self._col.order_by("created_at", direction="DESCENDING").limit(limit)
            docs = [s.to_dict() for s in q.stream()]
        else:
            # Filter only (no composite index needed); sort here.
            docs = [s.to_dict() for s in self._col.where("owner_uid", "==", owner_uid).stream()]
            docs.sort(key=lambda d: d["created_at"], reverse=True)
            docs = docs[:limit]
        return [{k: d.get(k) for k in SUMMARY_KEYS} for d in docs]

    def touch_user(self, user) -> dict:
        ref = self._users.document(user.uid)
        snap = ref.get()
        if not snap.exists:
            doc = _new_user_doc(user)
            ref.set(doc)
            return doc
        ref.update({"last_seen": _now(), "visits": self._fs.Increment(1), "email": user.email,
                    "name": user.name, "picture": user.picture})
        return ref.get().to_dict()

    def get_user(self, uid: str) -> dict | None:
        snap = self._users.document(uid).get()
        return snap.to_dict() if snap.exists else None

    def count_analysis(self, uid: str) -> None:
        self._users.document(uid).update({"analyses": self._fs.Increment(1)})

    def list_users(self) -> list[dict]:
        q = self._users.order_by("last_seen", direction="DESCENDING").limit(500)
        return [s.to_dict() for s in q.stream()]


@lru_cache(maxsize=1)
def get_store() -> Store:
    mode = os.environ.get("STORE")
    if mode == "firestore" or (mode is None and os.environ.get("K_SERVICE")):
        return FirestoreStore()
    return MemoryStore()
