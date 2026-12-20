#!/usr/bin/env python3
"""Extract local character events from a Path of Exile 2 Client.txt log.

The PoE2 client writes level-ups, area changes, and local deaths to
`Client.txt`. This script turns them into a small JSON extract that can be
eyeballed or merged into data/snapshot.json.

Usage:
    python3 scripts/parse_client_log.py
    python3 scripts/parse_client_log.py --character a_question_of_taste
    python3 scripts/parse_client_log.py --log /path/to/Client.txt --pretty
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import defaultdict
from datetime import datetime
from pathlib import Path

DEFAULT_LOG = Path.home() / (
    ".steam/steam/steamapps/common/Path of Exile 2/logs/Client.txt"
)

LEVEL_RE = re.compile(
    r"^(?P<ts>\d{4}/\d{2}/\d{2} \d{2}:\d{2}:\d{2}).*?"
    r": (?P<name>[A-Za-z0-9_]+) "
    # After ascending, the client logs the ascendancy name instead of the base
    # class: "(Titan)", "(Disciple of Varashta)", etc. Capture any label.
    r"\((?P<class>[^()\r\n]+)\) "
    r"is now level (?P<level>\d+)\s*$"
)

DEATH_RE = re.compile(
    r"^(?P<ts>\d{4}/\d{2}/\d{2} \d{2}:\d{2}:\d{2}).*?"
    r": (?P<name>[A-Za-z0-9_]+) has been slain\.\s*$"
)

AREA_RE = re.compile(
    r"^(?P<ts>\d{4}/\d{2}/\d{2} \d{2}:\d{2}:\d{2}).*?"
    r'Generating level (?P<level>\d+) area "(?P<area>[^"]+)"'
)

NAME_DIALOG_RE = re.compile(
    r"^(?P<ts>\d{4}/\d{2}/\d{2} \d{2}:\d{2}:\d{2}).*?"
    r"title 'Name' and description 'Type your character name here\.\.\.'"
)


def parse_ts(value: str) -> datetime:
    return datetime.strptime(value, "%Y/%m/%d %H:%M:%S")


def read_events(path: Path) -> dict[str, dict]:
    characters: dict[str, dict] = defaultdict(
        lambda: {
            "class": None,
            "levels": [],
            "deaths": [],
            "areas": [],
        }
    )

    with path.open("r", encoding="utf-8", errors="replace") as handle:
        for line in handle:
            line = line.rstrip("\n")

            match = LEVEL_RE.search(line)
            if match:
                name = match.group("name")
                entry = characters[name]
                entry["class"] = match.group("class")
                entry["levels"].append(
                    {
                        "at": parse_ts(match.group("ts")).isoformat(),
                        "level": int(match.group("level")),
                    }
                )
                continue

            match = DEATH_RE.search(line)
            if match:
                name = match.group("name")
                characters[name]["deaths"].append(
                    {"at": parse_ts(match.group("ts")).isoformat()}
                )
                continue

            match = AREA_RE.search(line)
            if match:
                # Areas are not tagged with a character. Store them globally
                # under a synthetic key so the timeline is still available.
                characters["__areas__"]["areas"].append(
                    {
                        "at": parse_ts(match.group("ts")).isoformat(),
                        "area": match.group("area"),
                        "area_level": int(match.group("level")),
                    }
                )
                continue

            match = NAME_DIALOG_RE.search(line)
            if match:
                characters["__name_dialogs__"]["levels"].append(
                    {"at": parse_ts(match.group("ts")).isoformat()}
                )

    return characters


def summarise(character: dict) -> dict:
    levels = sorted(character["levels"], key=lambda item: item["at"])
    if not levels:
        return {}

    first = levels[0]
    last = levels[-1]
    gained = max(0, last["level"] - first["level"])
    hours = (
        datetime.fromisoformat(last["at"]) - datetime.fromisoformat(first["at"])
    ).total_seconds() / 3600
    return {
        "first_level": first["level"],
        "last_level": last["level"],
        "levels_gained": gained,
        "first_at": first["at"],
        "last_at": last["at"],
        "hours_between_first_and_last": round(hours, 3),
        "levels_per_hour_after_first_level": round(gained / hours, 2) if hours else None,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--log", type=Path, default=DEFAULT_LOG, help="path to Client.txt")
    parser.add_argument("--character", help="only return this character")
    parser.add_argument("--pretty", action="store_true", help="indent the JSON")
    args = parser.parse_args()

    if not args.log.exists():
        print(f"Log not found: {args.log}", file=sys.stderr)
        print("Pass --log /path/to/Client.txt", file=sys.stderr)
        return 1

    raw = read_events(args.log)
    result = {}

    for name, entry in sorted(raw.items()):
        if name.startswith("__"):
            continue
        if args.character and name != args.character:
            continue
        result[name] = {
            "class": entry["class"],
            "levels": sorted(entry["levels"], key=lambda item: item["at"]),
            "deaths": sorted(entry["deaths"], key=lambda item: item["at"]),
            "summary": summarise(entry),
        }

    payload = {
        "source": str(args.log),
        "characters": result,
        "area_timeline": sorted(raw.get("__areas__", {}).get("areas", []), key=lambda item: item["at"]),
        "name_dialog_timeline": sorted(
            raw.get("__name_dialogs__", {}).get("levels", []), key=lambda item: item["at"]
        ),
    }

    print(json.dumps(payload, indent=2 if args.pretty else None, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
