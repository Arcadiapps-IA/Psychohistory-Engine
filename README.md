# Psychohistory Engine

[![tests](https://github.com/Arcadiapps-IA/Psychohistory-Engine/actions/workflows/tests.yml/badge.svg)](https://github.com/Arcadiapps-IA/Psychohistory-Engine/actions/workflows/tests.yml)
![python](https://img.shields.io/badge/python-3.11%20%7C%203.12%20%7C%203.13-blue)
![license](https://img.shields.io/badge/license-MIT-green)

> *"Psychohistory was the branch of mathematics that dealt with the reactions of human conglomerates to fixed social and economic stimuli."*
> — Isaac Asimov, *Foundation*

**Live app: [psychohistory-engine.web.app](https://psychohistory-engine.web.app)** (sign in with Google)

*[Leer en español](#en-español)*

An experiment inspired by Hari Seldon's psychohistory: load historical events,
look for cycles and trends in how often wars, crises, revolutions or epidemics
happen, project them forward, and **measure honestly whether any of it beats
simple guesses**. Classical models and a simulated quantum model compete in the
same backtest; real IBM Quantum hardware is the next step.

This is an exploration and visualization tool, not an oracle. Every forecast
comes with a backtest against naive references and a control that should never
win, so you can see when there is a signal and when there isn't.

![Results screen](docs/img/s2-resultados.png)

---

## What it does

1. **Load events** from Wikidata (wars, revolutions, financial crises,
   epidemics, earthquakes... from 1500 to today), a synthetic corpus with known
   cycles, or your own JSON.
2. **Count events per category** (political, economic, social, military,
   cultural, natural) in yearly or multi-year bins.
3. **Detect cycles** with a periodogram, keeping only those that improve a
   held-out validation window.
4. **Backtest**: hide everything after a cutoff year, predict what came next,
   and compare six models over several rolling cutoffs:

   | Model      | Role |
   | ---------- | ---- |
   | `mean`     | Reference: historical average |
   | `recent`   | Reference: average of the last bins |
   | `trend`    | Linear trend |
   | `cycles`   | Trend plus detected cycles (main classical model) |
   | `quantum`  | Trend plus a quantum-kernel regression of the periodic part |
   | `shuffled` | Control on shuffled history: if it wins, the result is not trustworthy |

5. **Report** the skill of each model against the best reference, per category,
   with a plain-language verdict: *signal*, *weak signal*, *no signal* or *warning*.

### Current results (synthetic corpus with planted 11 and 50 year cycles)

| Horizon | `cycles` | `quantum` | `shuffled` |
| ------- | -------- | --------- | ---------- |
| 30 years | **+12.0%** | +9.4% | −1.3% |

The classical cycles model finds the planted cycles and wins; the quantum model
finds them too but is still behind; the shuffled control gets nothing, as it
should. Results on real Wikidata events vary by period and category and are
shown in the app.

---

## The web app

| New analysis | Category detail | Quantum lab |
| --- | --- | --- |
| ![](docs/img/s1-nuevo.png) | ![](docs/img/s3-categoria.png) | ![](docs/img/s5-cuantico.png) |

* **New analysis**: pick a dataset, period, bin size, horizon and cutoff year.
* **Results**: verdict, skill per category, detected cycles, history versus
  forecast with error bands, CSV export and a shareable link.
* **Category detail**: one category in depth, with every model's forecast.
* **Library**: your past analyses (the admin sees everyone's).
* **Quantum lab**: the circuit used by the quantum model and how it compares.
* **Users** (admin only): who has signed in, visits and analyses.

The interface is in Spanish and English (switch in the sidebar or on the sign-in
screen; it starts in the browser language). Sign-in is with Google. Each account gets one free analysis; admins
(configured with the `ADMIN_EMAILS` environment variable) have no limit.

### Architecture

```
Browser ──► Firebase Hosting (web/: HTML + JS, Firebase Auth with Google)
                │  /api/** rewrite
                ▼
            Cloud Run: FastAPI (api/) ──► psychohistory engine (Python)
                │                             │
                ▼                             ▼
            Firestore                    Wikidata SPARQL
            (analyses, users)
```

Firestore is only reachable from the backend (`firestore.rules` denies all
client access). Deployment steps are in [DEPLOY.md](DEPLOY.md).

---

## The quantum model

`psychohistory/quantum_forecast.py` implements a quantum-kernel ridge
regression: one qubit per detected cycle (up to 4), the phase of each cycle
encoded with RY rotations in re-uploading layers joined by a CNOT ring, and a
fidelity kernel between time points. It is simulated exactly with a NumPy
statevector (it matches PennyLane), so results are reproducible.

The quantum model has to beat the classical ones in the same backtest to earn
its place; today it does not. Running the same circuits on IBM Quantum hardware
is planned (the `ibm` backend currently raises `NotImplementedError`).

---

## Quick start

```bash
git clone https://github.com/Arcadiapps-IA/Psychohistory-Engine.git
cd Psychohistory-Engine
python -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"
```

Command line:

```bash
psychohistory demo                          # synthetic corpus, backtest and forecast
psychohistory synthetic events.json         # write the synthetic corpus
psychohistory backtest events.json -y 20    # 20-year horizon backtest
psychohistory forecast events.json -y 30
```

Real events from Wikidata:

```bash
pip install -e ".[connectors]"
python scripts/fetch_wikidata_events.py events.json --from 1500 --to 2020
psychohistory backtest events.json --bin 5 -y 25
```

From Python:

```python
from psychohistory.engine import PsychohistoryEngine

engine = PsychohistoryEngine(db_url="sqlite:///:memory:")
engine.ingest_events(events)                     # list of dicts: date, description, category...
result = engine.backtest(horizon_years=20)
print(result.skill, result.verdict())
forecast = engine.forecast(horizon_years=30, train_until_year=1990)
```

Web app locally (no login, you are admin, data in memory):

```bash
pip install -e ".[web]"
AUTH_DISABLED=1 uvicorn api.main:app --reload --port 8000   # http://localhost:8000
```

Tests:

```bash
pytest -m "not integration and not quantum_hardware"
```

### Optional extras

| Extra        | Installs |
| ------------ | -------- |
| `web`        | FastAPI, Uvicorn, Firestore client |
| `connectors` | requests, Wikipedia and Internet Archive clients |
| `quantum`    | PennyLane, Qiskit, Qiskit Aer |
| `dev`        | pytest, Hypothesis, httpx |

---

## Project structure

```
psychohistory/
  forecasting.py        series, cycle detection, models, backtest, verdicts
  quantum_forecast.py   quantum-kernel regression (statevector simulation)
  datasets.py           synthetic corpus with known cycles
  sources/wikidata.py   Wikidata SPARQL source
  engine.py             PsychohistoryEngine: ingest, forecast, backtest
  cli.py                `psychohistory` command
  ...                   original modules (ingestion, persistence, QAOA, Seldon crises)
api/                    FastAPI backend: auth, quotas, analyses, users
web/                    single-page app served by Firebase Hosting
scripts/                data download scripts
tests/                  unit and integration tests
```

### Experimental: trajectories and Seldon crises

The original design also includes QAOA/Grover trajectory search, Seldon crisis
detection with a sensitivity index based on Von Neumann entropy, and a "social
uncertainty principle" (`engine.predict()`). These modules run, but their
trajectories are not derived from the data yet, so they are kept out of the app
until they can be backtested like the rest.

---

## Roadmap

- [x] Installable package, green tests in CI
- [x] Data-driven forecasting with honest backtesting
- [x] Real events from Wikidata
- [x] Web app on Firebase with Google sign-in
- [x] Simulated quantum contender
- [ ] Run the quantum model on IBM Quantum hardware
- [ ] More sources (GDELT, specialized historical datasets)
- [ ] Data-driven trajectories and Seldon crises

---

## En español

**App: [psychohistory-engine.web.app](https://psychohistory-engine.web.app)** (entra con Google)

Un experimento inspirado en la psicohistoria de Hari Seldon: carga eventos
históricos, busca ciclos y tendencias en la frecuencia de guerras, crisis,
revoluciones o epidemias, los proyecta hacia el futuro y **mide con honestidad
si eso supera a las predicciones ingenuas**. Modelos clásicos y un modelo
cuántico simulado compiten en el mismo backtest; el siguiente paso es el
hardware real de IBM Quantum.

Es una herramienta de exploración, no un oráculo. Cada pronóstico se compara
con referencias simples (media histórica, media reciente) y con un control
desordenado que nunca debería ganar, para ver cuándo hay señal y cuándo no.

* **Datos**: Wikidata (1500 a hoy), un corpus sintético con ciclos conocidos o tu propio JSON.
* **Modelos**: media, reciente, tendencia, ciclos, cuántico y control desordenado.
* **Resultado actual** (corpus sintético, horizonte de 30 años): ciclos **+12,0 %**,
  cuántico +9,4 %, control −1,3 %.
* **Web**: nuevo análisis, resultados, detalle por categoría, biblioteca,
  laboratorio cuántico y usuarios (solo administrador), en español o inglés. Login con Google y un
  análisis gratuito por cuenta.
* **Despliegue**: Firebase Hosting + Cloud Run + Firestore, ver [DEPLOY.md](DEPLOY.md).

---

## Inspiration

Isaac Asimov's *Foundation*: you cannot predict what one person will do, but
perhaps you can say something about what large numbers of people do over long
periods. This project tests how much of that holds up against real data.

## License

MIT, see [LICENSE](LICENSE).
