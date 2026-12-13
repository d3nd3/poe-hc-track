#!/usr/bin/env python3
"""Refresh the ladder block in data/snapshot.json from the public PoE2 ladder.

Usage:
    python3 scripts/refresh_ladder.py
    python3 scripts/refresh_ladder.py --dry-run
    python3 scripts/refresh_ladder.py --league "HC SSF Conquerors of Wraeclast"

The endpoint is the same public content endpoint the PoE2 website uses for its
ladder page. It returns up to the top 1,000 entries. The script updates only
`ladder` (and `ladder.generatedAt`), leaving the character snapshot untouched.
"""

from __future__ import annotations

import argparse
import json
import statistics
import sys
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

DEFAULT_SNAPSHOT = Path(__file__).resolve().parent.parent / "data" / "snapshot.json"
API = "https://pathofexile2.com/internal-api/content/game-ladder/id/{league}"
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)


def base_class(raw: str) -> str:
    return "".join(ch for ch in raw if not ch.isdigit()) or raw


def fetch_ladder(league: str, timeout: int = 30) -> list[dict]:
    url = API.format(league=urllib.parse.quote(league, safe=""))
    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            payload = json.load(response)
    except urllib.error.HTTPError as exc:
        raise SystemExit(f"Ladder request failed: HTTP {exc.code} for {url}") from exc
    except urllib.error.URLError as exc:
        raise SystemExit(f"Ladder request failed: {exc.reason}") from exc

    try:
        return payload["context"]["ladder"]["entries"]
    except (KeyError, TypeError) as exc:
        raise SystemExit("Unexpected ladder response shape.") from exc


def build_ladder(entries: list[dict]) -> dict:
    if not entries:
        raise SystemExit("The ladder returned zero entries.")

    levels = [int(entry["character"]["level"]) for entry in entries]
    counts = Counter((level // 5) * 5 for level in levels)
    classes = Counter(base_class(entry["character"]["class"]) for entry in entries)
    top = entries[0]

    return {
        "generatedAt": datetime.now(timezone.utc)
        .replace(microsecond=0)
        .isoformat()
        .replace("+00:00", "Z"),
        "sampled": len(entries),
        "topLevel": levels[0],
        "topName": top["character"]["name"],
        "topClass": base_class(top["character"]["class"]),
        "cutoffLevel": levels[-1],
        "medianLevel": int(statistics.median(levels)),
        "meanLevel": round(statistics.mean(levels), 1),
        "bins": [
            {"level": level, "count": count}
            for level, count in sorted(counts.items())
        ],
        "classCounts": [
            {"class": name, "count": count}
            for name, count in classes.most_common()
        ],
        "note": (
            "Snapshot of the top 1,000 characters on the HC SSF Conquerors of "
            "Wraeclast ladder. The real ladder is longer; this is the visible portion."
        ),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot", type=Path, default=DEFAULT_SNAPSHOT)
    parser.add_argument("--league", help="league id (defaults to meta.league in the snapshot)")
    parser.add_argument("--timeout", type=int, default=30)
    parser.add_argument("--dry-run", action="store_true", help="print, do not write")
    args = parser.parse_args()

    if not args.snapshot.exists():
        print(f"Snapshot not found: {args.snapshot}", file=sys.stderr)
        return 1

    snapshot = json.loads(args.snapshot.read_text(encoding="utf-8"))
    league = args.league or snapshot.get("meta", {}).get("league")
    if not league:
        print("No league given and meta.league is missing.", file=sys.stderr)
        return 1

    entries = fetch_ladder(league, timeout=args.timeout)
    ladder = build_ladder(entries)

    print(
        f"{league}: {ladder['sampled']} entries | "
        f"top {ladder['topLevel']} ({ladder['topName']}, {ladder['topClass']}) | "
        f"cutoff {ladder['cutoffLevel']} | median {ladder['medianLevel']}"
    )

    if args.dry_run:
        print(json.dumps(ladder, indent=2, ensure_ascii=False))
        return 0

    snapshot["ladder"] = ladder
    args.snapshot.write_text(
        json.dumps(snapshot, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    print(f"Updated {args.snapshot}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
