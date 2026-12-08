"""Tests for the HTTP API (skipped when FastAPI is not installed)."""

from __future__ import annotations

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("httpx")

from fastapi.testclient import TestClient  # noqa: E402

import api.store as store_mod  # noqa: E402
from api.auth import User, current_user  # noqa: E402
from api.main import app  # noqa: E402

ADMIN = User(uid="u-admin", email="admin@example.com", name="Admin", picture=None, is_admin=True)
ANA = User(uid="u-ana", email="ana@example.com", name="Ana", picture=None, is_admin=False)
LUIS = User(uid="u-luis", email="luis@example.com", name="Luis", picture=None, is_admin=False)


@pytest.fixture(autouse=True)
def fresh_store(monkeypatch):
    monkeypatch.delenv("AUTH_DISABLED", raising=False)
    store_mod.get_store.cache_clear()
    yield
    app.dependency_overrides.clear()
    store_mod.get_store.cache_clear()


def as_user(user: User | None) -> TestClient:
    app.dependency_overrides.clear()
    if user is not None:
        app.dependency_overrides[current_user] = lambda: user
    return TestClient(app)


def test_health_and_datasets_are_public():
    client = as_user(None)
    assert client.get("/api/health").json()["store"] == "memory"
    assert "synthetic" in [d["id"] for d in client.get("/api/datasets").json()]


def test_protected_endpoints_need_sign_in():
    client = as_user(None)
    assert client.get("/api/me").status_code == 401
    assert client.post("/api/analyze", json={"dataset": "synthetic"}).status_code == 401
    assert client.get("/api/analyses").status_code == 401
    r = client.get("/api/me", headers={"Authorization": "Bearer not-a-token"})
    assert r.status_code == 401


def test_me_records_visits_and_quota():
    client = as_user(ANA)
    first = client.get("/api/me").json()
    assert first["quota"] == {"used": 0, "limit": 1, "remaining": 1}
    assert first["is_admin"] is False
    client.get("/api/me")
    users = store_mod.get_store().list_users()
    assert users[0]["email"] == "ana@example.com" and users[0]["visits"] == 2


def test_regular_user_gets_one_analysis():
    client = as_user(ANA)
    r = client.post("/api/analyze", json={"dataset": "synthetic", "horizon_years": 10})
    assert r.status_code == 200
    res = r.json()["result"]
    assert res["backtest"]["verdict"].startswith("signal")
    assert sorted(round(c["period_years"]) for c in res["forecast"]["cycles"]) == [11, 50]
    again = client.post("/api/analyze", json={"dataset": "synthetic", "horizon_years": 10})
    assert again.status_code == 403
    assert client.get("/api/me").json()["quota"]["remaining"] == 0


def test_admin_has_no_limit_and_sees_everyone():
    as_user(ANA).post("/api/analyze", json={"dataset": "synthetic", "horizon_years": 5})
    admin = as_user(ADMIN)
    for _ in range(3):
        assert admin.post("/api/analyze", json={"dataset": "synthetic", "horizon_years": 5}).status_code == 200
    assert admin.get("/api/me").json()["quota"]["limit"] is None
    assert len(admin.get("/api/analyses").json()) == 4
    emails = {u["email"] for u in admin.get("/api/admin/users").json()}
    assert emails == {"ana@example.com", "admin@example.com"}


def test_users_only_see_their_own_analyses():
    a = as_user(ANA).post("/api/analyze", json={"dataset": "synthetic", "horizon_years": 5}).json()
    luis = as_user(LUIS)
    assert luis.get(f"/api/analyses/{a['id']}").status_code == 404
    assert luis.get("/api/analyses").json() == []
    assert luis.get("/api/admin/users").status_code == 403
    ana = as_user(ANA)
    assert ana.get(f"/api/analyses/{a['id']}").json()["owner_email"] == "ana@example.com"
    assert [x["id"] for x in ana.get("/api/analyses").json()] == [a["id"]]


def test_hidden_future_returns_actuals():
    r = as_user(ADMIN).post("/api/analyze", json={
        "dataset": "synthetic", "horizon_years": 15, "train_until_year": 1950,
    })
    fc = r.json()["result"]["forecast"]
    assert fc["forecast_start_year"] == 1951
    assert len(fc["actual"]) == 15


def test_uploaded_events_and_validation():
    admin = as_user(ADMIN)
    events = [{"date": f"{1800 + i}-06-01", "description": f"e{i}", "category": "POLITICAL"}
              for i in range(150)]
    assert admin.post("/api/analyze", json={"events": events, "horizon_years": 5}).json()["result"]["ingested"] == 150
    assert admin.post("/api/analyze", json={}).status_code == 422
    assert admin.post("/api/analyze", json={"dataset": "nope"}).status_code == 404
    assert admin.get("/api/analyses/does-not-exist").status_code == 404


def test_failed_analysis_does_not_use_the_quota():
    client = as_user(ANA)
    assert client.post("/api/analyze", json={"dataset": "nope"}).status_code == 404
    assert client.get("/api/me").json()["quota"]["remaining"] == 1


def test_auth_disabled_for_local_dev(monkeypatch):
    monkeypatch.setenv("AUTH_DISABLED", "1")
    me = as_user(None).get("/api/me").json()
    assert me["is_admin"] is True


def test_admin_emails_env(monkeypatch):
    import api.auth as auth

    monkeypatch.setenv("ADMIN_EMAILS", " Boss@Example.com ,x@y.z")
    assert auth.admin_emails() == {"boss@example.com", "x@y.z"}
    monkeypatch.setattr(auth, "verify_token", lambda t: {
        "user_id": "u1", "email": "boss@example.com", "email_verified": True, "name": "B"})
    assert auth.current_user("Bearer abc").is_admin is True
    monkeypatch.setattr(auth, "verify_token", lambda t: {
        "user_id": "u2", "email": "c@d.e", "email_verified": False})
    with pytest.raises(Exception):
        auth.current_user("Bearer abc")


def test_messages_follow_accept_language():
    client = as_user(ANA)
    r = client.post("/api/analyze", json={"dataset": "nope"}, headers={"Accept-Language": "en-GB,en;q=0.9"})
    assert r.status_code == 404
    assert r.json()["detail"] == "Unknown dataset: nope."
    r = client.post("/api/analyze", json={"dataset": "nope"}, headers={"Accept-Language": "es"})
    assert r.json()["detail"] == "Conjunto de datos desconocido: nope."
    names = {d["id"]: d["name"] for d in client.get("/api/datasets", headers={"Accept-Language": "en"}).json()}
    assert names["synthetic"] == "Synthetic with known cycles"


def test_pick_lang_defaults_to_spanish():
    from api.messages import pick_lang
    assert pick_lang(None) == "es"
    assert pick_lang("fr-FR,fr;q=0.9,en;q=0.8") == "en"
    assert pick_lang("es-ES") == "es"


def test_sign_in_message_in_english():
    r = as_user(None).get("/api/me", headers={"Accept-Language": "en"})
    assert r.status_code == 401
    assert r.json()["detail"] == "Sign in with Google."
