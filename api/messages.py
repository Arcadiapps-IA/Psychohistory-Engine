"""User-facing API messages in Spanish and English, picked from Accept-Language."""

from __future__ import annotations

from fastapi import Header

MESSAGES: dict[str, dict[str, str]] = {
    "login_required": {"es": "Inicia sesión con Google.", "en": "Sign in with Google."},
    "session_invalid": {"es": "Sesión no válida; vuelve a iniciar sesión.",
                        "en": "Invalid session; please sign in again."},
    "email_unverified": {"es": "La cuenta de Google no tiene un email verificado.",
                         "en": "The Google account has no verified email."},
    "quota_used": {"es": "Has usado tu análisis gratuito ({used} de {limit}).",
                   "en": "You have used your free analysis ({used} of {limit})."},
    "admin_only": {"es": "Solo para administradores.", "en": "Administrators only."},
    "wikidata_empty": {"es": "Wikidata no devolvió eventos; prueba más tarde.",
                       "en": "Wikidata returned no events; try again later."},
    "unknown_model": {"es": "El modelo debe ser uno de {models}.", "en": "Model must be one of {models}."},
    "unknown_dataset": {"es": "Conjunto de datos desconocido: {name}.", "en": "Unknown dataset: {name}."},
    "no_input": {"es": "Indica un conjunto de datos o una lista de eventos.",
                 "en": "Provide either a dataset or a list of events."},
    "too_many": {"es": "Como máximo {n} eventos por análisis.", "en": "At most {n} events per analysis."},
    "no_valid_events": {"es": "No hay eventos válidos (cada uno necesita 'date' y 'description').",
                        "en": "No valid events (each needs 'date' and 'description')."},
    "not_found": {"es": "Análisis no encontrado.", "en": "Analysis not found."},
}

DEFAULT_LANG = "es"


def pick_lang(accept_language: str | None) -> str:
    """First supported language in an Accept-Language header ("en", "es-ES,es;q=0.9"...)."""
    for part in (accept_language or "").split(","):
        code = part.split(";")[0].strip().lower()[:2]
        if code in ("es", "en"):
            return code
    return DEFAULT_LANG


def lang(accept_language: str | None = Header(None)) -> str:
    """FastAPI dependency: the caller's language."""
    return pick_lang(accept_language)


def msg(key: str, lang_code: str = DEFAULT_LANG, **kwargs) -> str:
    texts = MESSAGES[key]
    return texts.get(lang_code, texts[DEFAULT_LANG]).format(**kwargs)
