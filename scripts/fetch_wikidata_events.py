"""
Download real historical events from Wikidata into a JSON file the engine can ingest.

    pip install -e ".[connectors]"
    python scripts/fetch_wikidata_events.py events.json --from 1500 --to 2020
    psychohistory backtest events.json --bin 5 -y 25
"""

from __future__ import annotations

import argparse
import json
import sys

from psychohistory.sources.wikidata import CLASSES, fetch_events


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--from", dest="start", type=int, default=1500)
    ap.add_argument("--to", dest="end", type=int, default=2020)
    ap.add_argument("--limit", type=int, default=20000, help="Max results per class")
    args = ap.parse_args()

    dl = fetch_events(args.start, args.end, args.limit)
    for cls, n in dl.rows_by_class.items():
        print(f"{cls} ({CLASSES[cls]}): {n} rows", file=sys.stderr)
    for cls, err in dl.failed_classes.items():
        print(f"{cls} ({CLASSES[cls]}): FAILED {err}", file=sys.stderr)
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(dl.events, fh, ensure_ascii=False)
    print(f"Wrote {len(dl.events)} events to {args.out}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
