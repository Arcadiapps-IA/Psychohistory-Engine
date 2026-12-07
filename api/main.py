"""
HTTP API for the Psychohistory Engine (deployed on Cloud Run behind Firebase Hosting).

    uvicorn api.main:app --reload

Endpoints
---------
GET  /api/health
GET  /api/datasets                 built-in datasets
POST /api/analyze                  run backtest + forecast, store the result
GET  /api/analyses                 recent analyses
GET  /api/analyses/{analysis_id}   one stored analysis
"""

from __future__ import annotations

import uuid
from pathlib import Path
from dataclasses import asdict
from datetime import datetime, timezone

from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

import threading
import time

from psychohistory.datasets import synthetic_events
from psychohistory.sources import wikidata
from psychohistory.engine import PsychohistoryEngine
from psychohistory.forecasting import MODEL_NAMES

from api.store import get_store

app = FastAPI(title="Psychohistory Engine API", version="0.2.0")

WIKIDATA_TTL_SECONDS = 24 * 3600
_wikidata_cache: dict[str, tuple[float, wikidata.WikidataDownload]] = {}
_wikidata_lock = threading.Lock()


def _load_synthetic() -> tuple[list[dict], dict]:
    return synthetic_events(), {"source": "synthetic"}


def _load_wikidata() -> tuple[list[dict], dict]:
    """Real events from Wikidata, 1500-2020, cached for a day per instance."""
    with _wikidata_lock:  # one download at a time; others wait for the cache
        hit = _wikidata_cache.get("default")
        if hit is None or time.time() - hit[0] > WIKIDATA_TTL_SECONDS:
            dl = wikidata.fetch_events(1500, 2020)
            if not dl.events:
                raise HTTPException(502, "Wikidata no devolvió eventos; prueba más tarde.")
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
        "loader": _load_synthetic,
    },
    "wikidata": {
        "name": "Wikidata: eventos reales 1500–2020",
        "description": "Guerras, batallas, revoluciones, golpes de Estado, tratados, revueltas, "
                       "huelgas, crisis económicas, hambrunas, terremotos y epidemias de Wikidata. "
                       "La primera carga tarda uno o dos minutos. Mejor con intervalos de 5 años.",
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


def _run(req: AnalyzeRequest) -> dict:
    if req.model not in MODEL_NAMES:
        raise HTTPException(422, f"model must be one of {MODEL_NAMES}")
    if req.dataset:
        if req.dataset not in DATASETS:
            raise HTTPException(404, f"Unknown dataset {req.dataset!r}")
        events, source = DATASETS[req.dataset]["loader"]()
    elif req.events:
        events, source = req.events, {"source": "upload"}
    else:
        raise HTTPException(422, "Provide either 'dataset' or 'events'.")
    if len(events) > MAX_EVENTS:
        raise HTTPException(413, f"At most {MAX_EVENTS} events per analysis.")

    engine = PsychohistoryEngine(db_url="sqlite:///:memory:")
    ingest = engine.ingest_events(events)
    if ingest.accepted == 0:
        raise HTTPException(422, "No valid events (each needs 'date' and 'description').")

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
def datasets() -> list[dict]:
    return [
        {"id": k, "name": v["name"], "description": v["description"]}
        for k, v in DATASETS.items()
    ]


@app.post("/api/analyze")
def analyze(req: AnalyzeRequest) -> dict:
    result = _run(req)
    analysis = {
        "id": uuid.uuid4().hex,
        "title": req.title or (DATASETS[req.dataset]["name"] if req.dataset else "Eventos subidos"),
        "created_at": datetime.now(timezone.utc).isoformat(),
        "params": req.model_dump(exclude={"events"}),
        "result": result,
    }
    get_store().save(analysis)
    return analysis


@app.get("/api/analyses")
def list_analyses(limit: int = 20) -> list[dict]:
    return get_store().recent(min(max(limit, 1), 100))


@app.get("/api/analyses/{analysis_id}")
def get_analysis(analysis_id: str) -> dict:
    analysis = get_store().get(analysis_id)
    if analysis is None:
        raise HTTPException(404, "Analysis not found")
    return analysis


# Local development: serve the web app from the same process (Firebase Hosting
# does this in production; the Cloud Run image does not include web/).
_WEB_DIR = Path(__file__).resolve().parent.parent / "web"
if _WEB_DIR.is_dir():
    app.mount("/", StaticFiles(directory=_WEB_DIR, html=True), name="web")
