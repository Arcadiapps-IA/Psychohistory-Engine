"""
Command-line interface.

    psychohistory demo                     # synthetic corpus with known cycles
    psychohistory backtest events.json     # measure the engine on your data
    psychohistory forecast events.json -y 30
    psychohistory synthetic out.json       # write the synthetic corpus to disk
"""

from __future__ import annotations

import argparse
import json
import sys

from psychohistory.datasets import synthetic_events
from psychohistory.engine import PsychohistoryEngine
from psychohistory.forecasting import BacktestResult


def _load(path: str) -> list[dict]:
    with open(path, encoding="utf-8") as fh:
        data = json.load(fh)
    return data["events"] if isinstance(data, dict) else data


def _engine_with(events: list[dict], seed: int) -> PsychohistoryEngine:
    engine = PsychohistoryEngine(db_url="sqlite:///:memory:", seed=seed)
    report = engine.ingest_events(events)
    print(f"Ingested {report.accepted} events ({report.rejected} rejected).")
    return engine


def _print_backtest(r: BacktestResult) -> None:
    print(f"\nBacktest: forecasting {r.horizon_bins * r.bin_years} years ahead "
          f"from cutoffs {', '.join(map(str, r.cutoff_years))}")
    print(f"{'model':<10}{'MAE':>8}{'skill':>9}")
    for m, mae in r.mae.items():
        print(f"{m:<10}{mae:>8.3f}{r.skill[m]:>+9.1%}")
    print("\nSkill of 'cycles' per category (vs best reference):")
    for cat, s in r.skill_by_category("cycles").items():
        print(f"  {cat:<10}{s:>+8.1%}")
    print(f"\nVerdict: {r.verdict()}")


def _cmd_backtest(engine: PsychohistoryEngine, args: argparse.Namespace) -> None:
    _print_backtest(engine.backtest(horizon_years=args.years, bin_years=args.bin))


def _cmd_forecast(engine: PsychohistoryEngine, args: argparse.Namespace) -> None:
    f = engine.forecast(horizon_years=args.years, bin_years=args.bin)
    print(f"\nDetected cycles (trained on {f.history_start_year}-{f.forecast_start_year - 1}):")
    for c in f.cycles or []:
        print(f"  {c.category.value:<10} every {c.period_years:6.1f} years "
              f"(explains {c.variance_explained:.0%} of the variation)")
    if not f.cycles:
        print("  none")
    print(f"\nForecast from {f.forecast_start_year}, events per {f.bin_years}-year bin:")
    print("year  " + "".join(f"{c[:9]:>10}" for c in f.categories))
    for i, row in enumerate(f.forecast):
        year = f.forecast_start_year + i * f.bin_years
        print(f"{year:<6}" + "".join(f"{v:>10.2f}" for v in row))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="psychohistory")
    parser.add_argument("--seed", type=int, default=42)
    sub = parser.add_subparsers(dest="command", required=True)

    demo = sub.add_parser("demo", help="Backtest and forecast on the synthetic corpus")
    demo.add_argument("-y", "--years", type=int, default=20)
    demo.add_argument("--bin", type=int, default=1)

    for name in ("backtest", "forecast"):
        p = sub.add_parser(name)
        p.add_argument("path", help="JSON file: a list of events or {'events': [...]}")
        p.add_argument("-y", "--years", type=int, default=20, help="Horizon in years")
        p.add_argument("--bin", type=int, default=1, help="Years per bin")

    syn = sub.add_parser("synthetic", help="Write the synthetic corpus to a JSON file")
    syn.add_argument("path")

    args = parser.parse_args(argv)

    if args.command == "synthetic":
        events = synthetic_events()
        with open(args.path, "w", encoding="utf-8") as fh:
            json.dump(events, fh)
        print(f"Wrote {len(events)} events to {args.path}")
        return 0

    events = synthetic_events() if args.command == "demo" else _load(args.path)
    engine = _engine_with(events, args.seed)
    if args.command in ("demo", "backtest"):
        _cmd_backtest(engine, args)
    if args.command in ("demo", "forecast"):
        _cmd_forecast(engine, args)
    return 0


if __name__ == "__main__":
    sys.exit(main())
