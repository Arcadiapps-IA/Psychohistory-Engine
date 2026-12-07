"""
Real historical events from Wikidata (public SPARQL endpoint, CC0 data).

Each Wikidata class below maps to one engine category.  Only events with a
date (P585 point in time, or P580 start time) are kept.  A class whose query
fails or times out is skipped and reported, so one slow class does not sink
the whole download.
"""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass, field

ENDPOINT = "https://query.wikidata.org/sparql"
USER_AGENT = "psychohistory-engine/0.2 (https://github.com/Arcadiapps-IA/Psychohistory-Engine)"

# Wikidata class -> engine category
CLASSES: dict[str, str] = {
    "Q198": "MILITARY",        # war
    "Q178561": "MILITARY",     # battle
    "Q188055": "MILITARY",     # siege
    "Q10931": "POLITICAL",     # revolution
    "Q45382": "POLITICAL",     # coup d'état
    "Q131569": "POLITICAL",    # treaty
    "Q124734": "SOCIAL",       # rebellion
    "Q175331": "SOCIAL",       # demonstration
    "Q49776": "SOCIAL",        # strike
    "Q290178": "ECONOMIC",     # economic crisis
    "Q114380": "ECONOMIC",     # financial crisis
    "Q3002772": "ECONOMIC",    # famine
    "Q7944": "NATURAL",        # earthquake
    "Q8065": "NATURAL",        # natural disaster
    "Q44512": "NATURAL",       # epidemic
}

QUERY = """
SELECT ?item ?itemLabel ?date ?countryLabel WHERE {{
  ?item wdt:P31/wdt:P279* wd:{cls} .
  {{ ?item wdt:P585 ?date }} UNION {{ ?item wdt:P580 ?date }}
  FILTER(YEAR(?date) >= {start} && YEAR(?date) <= {end})
  OPTIONAL {{ ?item wdt:P17 ?country }}
  SERVICE wikibase:label {{ bd:serviceParam wikibase:language "es,en". }}
}}
LIMIT {limit}
"""

_logger = logging.getLogger(__name__)


@dataclass
class WikidataDownload:
    events: list[dict]
    rows_by_class: dict[str, int] = field(default_factory=dict)
    failed_classes: dict[str, str] = field(default_factory=dict)


def rows_to_events(rows: list[dict], category: str, seen: set[str]) -> list[dict]:
    """Convert SPARQL result rows to raw engine events, skipping duplicates and BCE dates."""
    out: list[dict] = []
    for row in rows:
        qid = row["item"]["value"].rsplit("/", 1)[-1]
        date = row["date"]["value"]
        if date.startswith("-") or qid in seen:
            continue
        try:
            year = int(date[:4])
        except ValueError:
            continue
        if not 1 <= year <= 9999:
            continue
        seen.add(qid)
        out.append({
            "id": f"wikidata-{qid}",
            "date": date[:10],
            "description": row.get("itemLabel", {}).get("value", qid),
            "category": category,
            "location": row.get("countryLabel", {}).get("value") or None,
            "source_url": row["item"]["value"],
            "connector_name": "wikidata",
        })
    return out


def fetch_events(
    start: int = 1500,
    end: int = 2020,
    limit_per_class: int = 20000,
    session=None,
    timeout: int = 90,
    pause: float = 1.0,
) -> WikidataDownload:
    """Download events of every class in ``CLASSES``."""
    if session is None:
        import requests  # noqa: PLC0415

        session = requests.Session()
    seen: set[str] = set()
    result = WikidataDownload(events=[])
    for cls, category in CLASSES.items():
        query = QUERY.format(cls=cls, start=start, end=end, limit=limit_per_class)
        try:
            resp = session.get(
                ENDPOINT,
                params={"query": query, "format": "json"},
                headers={"User-Agent": USER_AGENT, "Accept": "application/sparql-results+json"},
                timeout=timeout,
            )
            resp.raise_for_status()
            rows = resp.json()["results"]["bindings"]
        except Exception as exc:  # noqa: BLE001 - one class failing must not stop the rest
            _logger.warning("Wikidata class %s failed: %s", cls, exc)
            result.failed_classes[cls] = str(exc)[:200]
            continue
        result.rows_by_class[cls] = len(rows)
        result.events.extend(rows_to_events(rows, category, seen))
        if pause:
            time.sleep(pause)
    return result
