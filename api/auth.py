"""
Google sign-in (Firebase Authentication) for the API.

The browser signs in with Google through Firebase Auth and sends the Firebase
ID token as ``Authorization: Bearer <token>``.  The API verifies it with
Google's public keys.

Configuration (environment variables)
-------------------------------------
FIREBASE_PROJECT_ID   audience of the tokens (default: psychohistory-engine)
ADMIN_EMAILS          comma-separated emails with no analysis limit
FREE_ANALYSES         analyses allowed to everyone else (default: 1)
AUTH_DISABLED=1       local development only: every request is an admin
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from functools import lru_cache

from fastapi import Header, HTTPException

from api.messages import msg, pick_lang


@dataclass
class User:
    uid: str
    email: str
    name: str | None
    picture: str | None
    is_admin: bool


def project_id() -> str:
    return os.environ.get("FIREBASE_PROJECT_ID", "psychohistory-engine")


def admin_emails() -> set[str]:
    raw = os.environ.get("ADMIN_EMAILS", "")
    return {e.strip().lower() for e in raw.split(",") if e.strip()}


def free_analyses() -> int:
    return int(os.environ.get("FREE_ANALYSES", "1"))


@lru_cache(maxsize=1)
def _request():
    import google.auth.transport.requests  # noqa: PLC0415

    return google.auth.transport.requests.Request()


def verify_token(token: str) -> dict:
    from google.oauth2 import id_token  # noqa: PLC0415

    return id_token.verify_firebase_token(token, _request(), audience=project_id())


def current_user(
    authorization: str | None = Header(default=None),
    accept_language: str | None = Header(default=None),
) -> User:
    """FastAPI dependency: the signed-in user, or 401."""
    lang = pick_lang(accept_language if isinstance(accept_language, str) else None)
    if os.environ.get("AUTH_DISABLED") == "1":
        return User(uid="dev", email="dev@localhost", name="Dev", picture=None, is_admin=True)
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(401, msg("login_required", lang))
    try:
        claims = verify_token(authorization.split(" ", 1)[1].strip())
    except Exception as exc:  # noqa: BLE001 - any verification failure is a 401
        raise HTTPException(401, msg("session_invalid", lang)) from exc
    email = (claims.get("email") or "").lower()
    if not email or not claims.get("email_verified", False):
        raise HTTPException(403, msg("email_unverified", lang))
    return User(
        uid=claims["user_id"] if "user_id" in claims else claims["sub"],
        email=email,
        name=claims.get("name"),
        picture=claims.get("picture"),
        is_admin=email in admin_emails(),
    )
