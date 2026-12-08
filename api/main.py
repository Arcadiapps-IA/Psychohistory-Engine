"""
HTTP API for the Psychohistory Engine (deployed on Cloud Run behind Firebase Hosting).

    uvicorn api.main:app --reload

Endpoints
---------
GET  /api/health
GET  /api/datasets                 built-in datasets
GET  /api/me                       signed-in user; records the visit       (auth)
POST /api/analyze                  run backtest + forecast, store it       (auth, quota)
GET  /api/analyses                 your analyses (admins: everyone's)      (auth)
GET  /api/analyses/{analysis_id}   one analysis you own (admins: any)      (auth)
GET  /api/admin/users              who has signed in                       (admin)

Everyone but ``ADMIN_EMAILS`` gets ``FREE_ANALYSES`` analyses (default 1).
"""

from __future__ import annotations

import uuid
from pathlib import Path
from dataclasses import asdict
from datetime import datetime, timezone

from fastapi import Depends, FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

import threading
import time

from psychohistory.datasets import synthetic_events
from psychohistory.sources import wikidata
from psychohistory.engine import PsychohistoryEngine
from psychohistory.forecasting import MODEL_NAMES

from api.auth import User, current_user, free_analyses
from api.store import get_store
from api.messages import lang, msg

app = FastAPI(title="Psychohistory Engine API", version="0.2.0")

WIKIDATA_TTL_SECONDS = 24 * 3600
_wikidata_cache: dict[str, tuple[float, wikidata.WikidataDownload]] = {}
_wikidata_lock = threading.Lock()


def _load_synthetic(lang_code: str = "es") -> tuple[list[dict], dict]:
    return synthetic_events(), {"source": "synthetic"}


def _load_wikidata(lang_code: str = "es") -> tuple[list[dict], dict]:
    """Real events from Wikidata, 1500-2020, cached for a day per instance."""
    with _wikidata_lock:  # one download at a time; others wait for the cache
        hit = _wikidata_cache.get("default")
        if hit is None or time.time() - hit[0] > WIKIDATA_TTL_SECONDS:
            dl = wikidata.fetch_events(1500, 2020)
            if not dl.events:
                raise HTTPException(502, msg("wikidata_empty", lang_code))
            hit = (time.time(), dl)
            _wikidata_cache["default"] = hit
    fetched_at, dl = hit
    meta = {
        "source": "wikidata",
        "fetched_at": datetime.fromtimestamp(fetched_at, timezone.utc).isoformat(),
        "rows_by_class": {
            f"{cls} ({wikidata.CLASSES[cls]})": n for cls, n in dl.rows_by_class.items()
        },
        "failed_classes": list(dl.failed_classes),
    }
    return dl.events, meta


DATASETS = {
    "synthetic": {
        "name": "Sintético con ciclos conocidos",
        "description": "Militar cada 50 años, económico cada 11, político con tendencia; "
                       "social, cultural y natural son ruido. Sirve para comprobar el motor.",
        "name_en": "Synthetic with known cycles",
        "description_en": "Military every 50 years, economic every 11, political with a trend; "
                          "social, cultural and natural are noise. Used to check the engine.",
        "loader": _load_synthetic,
    },
    "wikidata": {
        "name": "Wikidata: eventos reales 1500–2020",
        "description": "Guerras, batallas, revoluciones, golpes de Estado, tratados, revueltas, "
                       "huelgas, crisis económicas, hambrunas, terremotos y epidemias de Wikidata. "
                       "La primera carga tarda uno o dos minutos. Mejor con intervalos de 5 años.",
        "name_en": "Wikidata: real events 1500–2020",
        "description_en": "Wars, battles, revolutions, coups, treaties, rebellions, strikes, "
                          "economic crises, famines, earthquakes and epidemics from Wikidata. "
                          "The first load takes one or two minutes. Best with 5-year bins.",
        "loader": _load_wikidata,
    },
}

MAX_EVENTS = 200_000


class AnalyzeRequest(BaseModel):
    dataset: str | None = Field(None, description="Built-in dataset id")
    events: list[dict] | None = Field(None, description="Raw events, if no dataset")
    horizon_years: int = Field(20, ge=1, le=200)
    bin_years: int = Field(1, ge=1, le=50)
    train_until_year: int | None = None
    model: str = "cycles"
    title: str | None = None


def _run(req: AnalyzeRequest, lang_code: str = "es") -> dict:
    if req.model not in MODEL_NAMES:
        raise HTTPException(422, msg("unknown_model", lang_code, models=", ".join(MODEL_NAMES)))
    if req.dataset:
        if req.dataset not in DATASETS:
            raise HTTPException(404, msg("unknown_dataset", lang_code, name=req.dataset))
        events, source = DATASETS[req.dataset]["loader"](lang_code)
    elif req.events:
        events, source = req.events, {"source": "upload"}
    else:
        raise HTTPException(422, msg("no_input", lang_code))
    if len(events) > MAX_EVENTS:
        raise HTTPException(413, msg("too_many", lang_code, n=MAX_EVENTS))

    engine = PsychohistoryEngine(db_url="sqlite:///:memory:")
    ingest = engine.ingest_events(events)
    if ingest.accepted == 0:
        raise HTTPException(422, msg("no_valid_events", lang_code))

    result: dict = {
        "ingested": ingest.accepted,
        "rejected": ingest.rejected,
        "source": source,
    }
    try:
        bt = engine.backtest(horizon_years=req.horizon_years, bin_years=req.bin_years)
        result["backtest"] = {
            "cutoff_years": bt.cutoff_years,
            "horizon_years": bt.horizon_bins * bt.bin_years,
            "mae": bt.mae,
            "skill": bt.skill,
            "skill_by_category": bt.skill_by_category("cycles"),
            "mae_by_category": bt.mae_by_category["cycles"],
            "leakage": bt.leakage,
            "verdict": bt.verdict(),
        }
    except ValueError as exc:
        result["backtest"] = {"error": str(exc)}

    fc = engine.forecast(
        horizon_years=req.horizon_years,
        bin_years=req.bin_years,
        model=req.model,
        train_until_year=req.train_until_year,
    )
    result["forecast"] = {
        "model": fc.model,
        "bin_years": fc.bin_years,
        "history_start_year": fc.history_start_year,
        "forecast_start_year": fc.forecast_start_year,
        "categories": fc.categories,
        "history": fc.history,
        "forecast": fc.forecast,
        "cycles": [
            {**asdict(c), "category": c.category.value} for c in fc.cycles
        ],
    }
    # When the forecast hides the future, include what really happened.
    if req.train_until_year is not None:
        actual = engine.forecast(horizon_years=1, bin_years=req.bin_years)
        offset = (fc.forecast_start_year - actual.history_start_year) // req.bin_years
        result["forecast"]["actual"] = actual.history[offset:offset + len(fc.forecast)]
    return result


@app.get("/api/health")
def health() -> dict:
    return {"status": "ok", "store": get_store().kind}


@app.get("/api/datasets")
def datasets(lang_code: str = Depends(lang)) -> list[dict]:
    sfx = "_en" if lang_code == "en" else ""
    return [
        {"id": k, "name": v["name" + sfx], "description": v["description" + sfx]}
        for k, v in DATASETS.items()
    ]


def _quota(user: User, doc: dict | None) -> dict:
    used = (doc or {}).get("analyses", 0)
    limit = None if user.is_admin else free_analyses()
    return {"used": used, "limit": limit,
            "remaining": None if limit is None else max(0, limit - used)}


@app.get("/api/me")
def me(user: User = Depends(current_user)) -> dict:
    doc = get_store().touch_user(user)
    return {"email": user.email, "name": user.name, "picture": user.picture,
            "is_admin": user.is_admin, "quota": _quota(user, doc)}


@app.post("/api/analyze")
def analyze(req: AnalyzeRequest, user: User = Depends(current_user),
            lang_code: str = Depends(lang)) -> dict:
    store = get_store()
    doc = store.get_user(user.uid) or store.touch_user(user)
    quota = _quota(user, doc)
    if quota["remaining"] == 0:
        raise HTTPException(
            403, msg("quota_used", lang_code, used=quota["used"], limit=quota["limit"]))
    result = _run(req, lang_code)
    analysis = {
        "id": uuid.uuid4().hex,
        "owner_uid": user.uid,
        "owner_email": user.email,
        "title": req.title or (DATASETS[req.dataset]["name"] if req.dataset else "Eventos subidos"),
        "created_at": datetime.now(timezone.utc).isoformat(),
        "params": req.model_dump(exclude={"events"}),
        "result": result,
    }
    store.save(analysis)
    store.count_analysis(user.uid)
    return analysis


@app.get("/api/analyses")
def list_analyses(limit: int = 20, user: User = Depends(current_user)) -> list[dict]:
    owner = None if user.is_admin else user.uid
    return get_store().recent(min(max(limit, 1), 100), owner_uid=owner)


@app.get("/api/analyses/{analysis_id}")
def get_analysis(analysis_id: str, user: User = Depends(current_user),
                 lang_code: str = Depends(lang)) -> dict:
    analysis = get_store().get(analysis_id)
    if analysis is None or (not user.is_admin and analysis.get("owner_uid") != user.uid):
        raise HTTPException(404, msg("not_found", lang_code))
    return analysis


@app.get("/api/admin/users")
def admin_users(user: User = Depends(current_user),
                lang_code: str = Depends(lang)) -> list[dict]:
    if not user.is_admin:
        raise HTTPException(403, msg("admin_only", lang_code))
    return get_store().list_users()


# Local development: serve the web app from the same process (Firebase Hosting
# does this in production; the Cloud Run image does not include web/).
_WEB_DIR = Path(__file__).resolve().parent.parent / "web"
if _WEB_DIR.is_dir():
    app.mount("/", StaticFiles(directory=_WEB_DIR, html=True), name="web")
