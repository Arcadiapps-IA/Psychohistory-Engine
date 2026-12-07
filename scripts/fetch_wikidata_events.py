"""
Download real historical events from Wikidata into a JSON file the engine can ingest.

    pip install -e ".[connectors]"
    python scripts/fetch_wikidata_events.py events.json --from 1500 --to 2020
    psychohistory backtest events.json

Each Wikidata class below is mapped to one engine category.  Only events with
a start date (P585 point in time, or P580 start time) are kept.
"""

from __future__ import annotations

import argparse
import json
import sys
import time

import requests

ENDPOINT = "https://query.wikidata.org/sparql"
USER_AGENT = "psychohistory-engine/0.1 (https://github.com/Arcadiapps-IA/Psychohistory-Engine)"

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
  SERVICE wikibase:label {{ bd:serviceParam wikibase:language "en,es". }}
}}
LIMIT {limit}
"""


def fetch_class(cls: str, start: int, end: int, limit: int) -> list[dict]:
    query = QUERY.format(cls=cls, start=start, end=end, limit=limit)
    for attempt in range(4):
        resp = requests.get(
            ENDPOINT,
            params={"query": query, "format": "json"},
            headers={"User-Agent": USER_AGENT},
            timeout=120,
        )
        if resp.status_code == 200:
            return resp.json()["results"]["bindings"]
        time.sleep(2 ** attempt * 5)
    resp.raise_for_status()
    return []


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--from", dest="start", type=int, default=1500)
    ap.add_argument("--to", dest="end", type=int, default=2020)
    ap.add_argument("--limit", type=int, default=20000, help="Max results per class")
    args = ap.parse_args()

    events: dict[str, dict] = {}
    for cls, category in CLASSES.items():
        rows = fetch_class(cls, args.start, args.end, args.limit)
        print(f"{cls} ({category}): {len(rows)} rows", file=sys.stderr)
        for row in rows:
            qid = row["item"]["value"].rsplit("/", 1)[-1]
            date = row["date"]["value"]
            if date.startswith("-"):
                continue
            year = int(date[:4])
            if not (1 <= year <= 9999) or qid in events:
                continue
            events[qid] = {
                "id": f"wikidata-{qid}",
                "date": f"{date[:10]}",
                "description": row.get("itemLabel", {}).get("value", qid),
                "category": category,
                "location": row.get("countryLabel", {}).get("value") or None,
                "source_url": row["item"]["value"],
                "connector_name": "wikidata",
            }
        time.sleep(1)

    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(list(events.values()), fh, ensure_ascii=False)
    print(f"Wrote {len(events)} events to {args.out}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
