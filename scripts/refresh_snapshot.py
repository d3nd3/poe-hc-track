#!/usr/bin/env python3
"""One-shot refresh for data/snapshot.json.

What it updates:
  * the local character (a_question_of_taste) and graveyard, from Client.txt
  * Drevakthar's public character list, from poe.ninja (skipped while PoE2 runs)
  * the HC SSF ladder snapshot, from the public PoE2 ladder endpoint

It only writes when something meaningful changed. With --push it commits and
pushes data/snapshot.json, which triggers the GitHub Pages deploy.

Safety:
  * the poe.ninja scraper is headless-only
  * while PathOfExile*.exe is running, the browser scrape is skipped entirely
    so the tracker does not steal frames during a hardcore fight
"""

from __future__ import annotations

import argparse
import json
import os
import re
import statistics
import subprocess
import sys
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

import parse_client_log as logparse
import refresh_ladder as ladderlib

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SNAPSHOT = ROOT / "data" / "snapshot.json"
DEFAULT_LOG = logparse.DEFAULT_LOG
DEFAULT_NINJA_URL = "https://poe.ninja/poe2/profile/4lfalfa-4706"
INTERVAL_MINUTES = 30

AREA_INFO = {
    "G1_1": ("The Riverbank", 1, 0),
    "G1_2": ("Clearfell", 1, 1),
    "G1_town": ("Clearfell Encampment", 1, 2),
    "G1_3": ("Act 1, area 3", 1, 3),
    "G1_4": ("Act 1, area 4", 1, 4),
    "G1_5": ("Act 1, area 5", 1, 5),
    "Conquerors_ForestCamp": ("Conquerors Forest Camp", 1, 2),
}

CAMPAIGN_LABELS = ["Riverbank", "Clearfell", "Encampment", "Area 3", "Area 4", "Area 5", "Area 6+"]
ACTIVE_GAP_CAP_MINUTES = 30


def parse_dt(value: str) -> datetime:
    if value.endswith("Z"):
        return (
            datetime.fromisoformat(value.replace("Z", "+00:00"))
            .astimezone(timezone.utc)
            .replace(tzinfo=None)
        )
    return datetime.fromisoformat(value)


def iso_z(value: datetime) -> str:
    return value.replace(microsecond=0).isoformat() + "Z"


def area_info(code: str) -> tuple[str, int, int | None]:
    if code in AREA_INFO:
        return AREA_INFO[code]

    match = re.match(r"^G(\d+)_(\d+)$", code)
    if match:
        act = int(match.group(1))
        number = int(match.group(2))
        return (f"Act {act}, area {number}", act, number if act == 1 else None)

    return (code.replace("_", " "), 1, None)


def is_game_running() -> bool:
    """True if a PathOfExile executable is in the process table."""
    try:
        result = subprocess.run(
            ["pgrep", "-af", r"PathOfExile[^ ]*\.exe"],
            capture_output=True,
            text=True,
            timeout=5,
        )
    except (OSError, subprocess.TimeoutExpired):
        return False

    for line in result.stdout.splitlines():
        if "PathOfExile" in line and ".exe" in line:
            return True
    return False


def log_recently_active(log_path: Path, minutes: int = 10) -> bool:
    """True if Client.txt was written recently enough to imply an active game.

    This is a second safety net for the browser scrape: process detection can
    miss a transient Proton/Steam wrapper, but the client log is a reliable
    heartbeat while the game is running.
    """
    try:
        age_seconds = datetime.now().timestamp() - log_path.stat().st_mtime
    except OSError:
        return False
    return age_seconds < minutes * 60


def cluster_dialogs(times: list[datetime], gap: timedelta = timedelta(minutes=5)) -> list[list[datetime]]:
    groups: list[list[datetime]] = []
    for moment in sorted(times):
        if not groups or moment - groups[-1][-1] > gap:
            groups.append([moment])
        else:
            groups[-1].append(moment)
    return groups


def build_characters(raw: dict, league_start: datetime) -> list[dict]:
    areas = sorted(
        (
            {
                "at": parse_dt(item["at"]),
                "code": item["area"],
                "level": item["area_level"],
            }
            for item in raw.get("__areas__", {}).get("areas", [])
        ),
        key=lambda item: item["at"],
    )

    dialogs = [
        parse_dt(item["at"])
        for item in raw.get("__name_dialogs__", {}).get("levels", [])
    ]

    # Each creation produces a short cluster of "Type your character name"
    # prompts followed by the first area of the new character.
    creation_points: list[datetime] = []
    for group in cluster_dialogs(dialogs):
        end = group[-1]
        candidate = next(
            (
                area["at"]
                for area in areas
                if timedelta(0) <= area["at"] - end <= timedelta(minutes=3)
            ),
            None,
        )
        creation_points.append(candidate or (end + timedelta(seconds=30)))
    creation_points.sort()

    characters: list[dict] = []
    for name, entry in raw.items():
        if name.startswith("__"):
            continue

        levels = sorted(
            ({"at": parse_dt(item["at"]), "level": int(item["level"])} for item in entry["levels"]),
            key=lambda item: item["at"],
        )
        deaths = sorted(
            ({"at": parse_dt(item["at"])} for item in entry["deaths"]),
            key=lambda item: item["at"],
        )
        if not levels and not deaths:
            continue

        characters.append(
            {
                "name": name,
                "class": entry.get("class") or "Unknown",
                "levels": levels,
                "deaths": deaths,
                "first_level_at": levels[0]["at"] if levels else None,
                "last_level_at": levels[-1]["at"] if levels else None,
                "last_level": levels[-1]["level"] if levels else None,
                "death_at": deaths[-1]["at"] if deaths else None,
                "created_at": None,
            }
        )

    characters.sort(
        key=lambda c: c["first_level_at"] or c["death_at"] or datetime.max
    )

    used: set[int] = set()
    for character in characters:
        anchor = character["first_level_at"] or character["death_at"]
        candidates = [
            index
            for index, created in enumerate(creation_points)
            if created <= anchor and index not in used
        ]
        if candidates:
            index = max(candidates, key=lambda idx: creation_points[idx])
            character["created_at"] = creation_points[index]
            used.add(index)
        else:
            prior = [area["at"] for area in areas if area["at"] <= anchor]
            character["created_at"] = prior[-1] if prior else anchor - timedelta(minutes=10)

    for character in characters:
        created = character["created_at"]
        end = character["death_at"] or datetime.max
        own_areas = [
            area
            for area in areas
            if created <= area["at"] <= end
        ]
        character["areas"] = own_areas
        character["last_area_at"] = own_areas[-1]["at"] if own_areas else None
        character["last_area"] = own_areas[-1]["code"] if own_areas else None
        character["furthest_index"] = None
        character["furthest_area_code"] = None
        for area in own_areas:
            _, act, index = area_info(area["code"])
            if act == 1 and index is not None:
                if character["furthest_index"] is None or index > character["furthest_index"]:
                    character["furthest_index"] = index
                    character["furthest_area_code"] = area["code"]

        character["last_event_at"] = max(
            [
                moment
                for moment in (
                    character["last_level_at"],
                    character["death_at"],
                    character["last_area_at"],
                )
                if moment is not None
            ],
            default=created,
        )
        character["league_attempt"] = created >= league_start

    return characters


def campaign_for(character: dict) -> dict | None:
    if character["last_area"] is None:
        return None

    label, act, _ = area_info(character["last_area"])
    furthest = character["furthest_index"]

    if act == 1 and furthest is not None:
        checkpoints = []
        for index, name in enumerate(CAMPAIGN_LABELS):
            checkpoints.append(
                {
                    "label": name,
                    "done": index <= furthest,
                    "current": index == furthest,
                }
            )
        furthest_label = (
            area_info(character["furthest_area_code"])[0]
            if character.get("furthest_area_code")
            else CAMPAIGN_LABELS[min(furthest, len(CAMPAIGN_LABELS) - 1)]
        )
        return {
            "act": 1,
            "furthestArea": furthest_label,
            "currentArea": label,
            "checkpoints": checkpoints,
        }

    # Outside the hand-labelled Act 1 track, keep a generic progress strip.
    number = None
    match = re.match(r"^G(\d+)_(\d+)$", character["last_area"])
    if match:
        number = int(match.group(2))
    checkpoints = [
        {"label": f"Act {act}", "done": True, "current": number is None},
        {"label": "Area 1", "done": (number or 0) >= 1, "current": number == 1},
        {"label": "Area 2", "done": (number or 0) >= 2, "current": number == 2},
        {"label": "Area 3", "done": (number or 0) >= 3, "current": number == 3},
        {"label": "Area 4", "done": (number or 0) >= 4, "current": number == 4},
        {"label": "Area 5", "done": (number or 0) >= 5, "current": number == 5},
        {"label": "Beyond", "done": (number or 0) > 5, "current": (number or 0) > 5},
    ]
    return {
        "act": act,
        "furthestArea": label,
        "currentArea": label,
        "checkpoints": checkpoints,
    }


def guess_portrait(class_name: str) -> str:
    mapping = {
        "Sorceress": "assets/img/sorceress.webp",
        "Monk": "assets/img/monk.webp",
        "Warrior": "assets/img/warrior.webp",
    }
    return mapping.get(class_name, "assets/img/unknown.webp")


def relative_quip(rival: dict, taste_level: int | None) -> str:
    rival_level = rival.get("level")
    class_bit = (
        f" {rival['class']}"
        if rival.get("class") and rival["class"] != "Unknown"
        else ""
    )
    if taste_level is None or rival_level is None:
        return f"Level {rival_level or '?'}{class_bit}. The scoreboard is under construction."
    if rival_level > taste_level:
        diff = rival_level - taste_level
        return f"Level {rival_level}{class_bit}. {diff} level{'s' if diff != 1 else ''} ahead and radiating confidence."
    if rival_level == taste_level:
        return f"Level {rival_level}{class_bit}. Dead level with you. Unacceptable."
    diff = taste_level - rival_level
    return f"Level {rival_level}{class_bit}. {diff} level{'s' if diff != 1 else ''} behind. The oracle is surprised."


def active_hours(character: dict, through: datetime) -> float:
    """Approximate playtime from event gaps, capped at 30 minutes per gap.

    Client.txt has no /played and no explicit session boundaries. Area changes
    and level-ups give a dense-enough signal; a long gap is almost always a
    break, not a 10-hour boss fight.
    """
    moments = [character["created_at"]]
    moments.extend(item["at"] for item in character["levels"] if item["at"] <= through)
    moments.extend(area["at"] for area in character["areas"] if area["at"] <= through)
    moments = sorted(set(moment for moment in moments if moment <= through))

    total = 0.0
    previous = character["created_at"]
    for moment in moments:
        if moment < previous:
            continue
        total += min(
            (moment - previous).total_seconds() / 3600,
            ACTIVE_GAP_CAP_MINUTES / 60,
        )
        previous = moment
    return total


def update_local(snapshot: dict, raw: dict, now: datetime, verbose: bool) -> bool:
    meta = snapshot["meta"]
    league_start = parse_dt(meta["leagueStart"])
    characters = build_characters(raw, league_start)
    if not characters:
        if verbose:
            print("No local characters found in the log.")
        return False

    players = snapshot["players"]
    taste = next((p for p in players if p["id"] == "taste"), None)
    rival = next((p for p in players if p["id"] == "drevakthar"), None)
    if taste is None:
        raise SystemExit("snapshot is missing the taste player")

    active = max(characters, key=lambda c: c["last_event_at"])
    current = next((c for c in characters if c["name"] == taste["name"]), None)

    # If the active character is a different, newer character, switch to it.
    if current is None or (active["name"] != taste["name"] and active["created_at"] >= (current["created_at"] if current else datetime.min)):
        current = active

    if current is None:
        if verbose:
            print("Could not identify a current local character.")
        return False

    changed = False
    old_player = {key: taste.get(key) for key in ("name", "level", "status", "createdAt", "lastSeen")}

    taste["name"] = current["name"]
    taste["class"] = current["class"]
    taste["level"] = current["last_level"]
    taste["createdAt"] = iso_z(current["created_at"])
    taste["lastSeen"] = iso_z(current["last_event_at"])
    taste["lastSeenNote"] = area_info(current["last_area"])[0] if current["last_area"] else "unknown"
    taste["currentArea"] = area_info(current["last_area"])[0] if current["last_area"] else None
    taste["act"] = area_info(current["last_area"])[1] if current["last_area"] else None
    taste["status"] = "dead" if current["death_at"] else "alive"
    taste["portrait"] = guess_portrait(current["class"])
    taste["profileUrl"] = taste.get("profileUrl") or None

    if current["last_level_at"] and current["last_level"] is not None:
        hours = active_hours(current, current["last_level_at"])
        wall_hours = (
            current["last_level_at"] - current["created_at"]
        ).total_seconds() / 3600
        taste["timeToLevelHours"] = round(hours, 3)
        taste["wallClockHours"] = round(wall_hours, 3)
        taste["levelsPerHour"] = round((current["last_level"] - 1) / hours, 2) if hours > 0 else None
        history = [{"t": iso_z(current["created_at"]), "level": 1}]
        history.extend({"t": iso_z(item["at"]), "level": item["level"]} for item in current["levels"])
        taste["history"] = history
    else:
        taste["timeToLevelHours"] = None
        taste["wallClockHours"] = None
        taste["levelsPerHour"] = None
        taste["history"] = []

    campaign = campaign_for(current)
    if campaign:
        taste["campaign"] = campaign

    # Dead characters, preserving any hand-written cause/note on existing names.
    graveyard = snapshot["graveyard"]
    existing = {item["name"]: item for item in graveyard.get("characters", [])}
    dead = [character for character in characters if character["death_at"] and character["league_attempt"]]

    new_dead = []
    for character in dead:
        record = dict(existing.get(character["name"], {}))
        lifespan = round(
            (character["death_at"] - character["created_at"]).total_seconds() / 60
        )
        area_label = area_info(character["last_area"])[0] if character["last_area"] else "Unknown"
        record.update(
            {
                "name": character["name"],
                "class": character["class"],
                "level": character["last_level"],
                "createdAt": iso_z(character["created_at"]),
                "diedAt": iso_z(character["death_at"]),
                "area": area_label,
                "lifespanMinutes": lifespan,
            }
        )
        record.setdefault("cause", "Cause not recorded. The mud declined to comment.")
        record.setdefault("note", "Recovered by the auto-sync. Another name for the wall.")
        new_dead.append(record)

    new_dead.sort(key=lambda item: item["diedAt"])
    graveyard["characters"] = new_dead

    attempts = [character for character in characters if character["league_attempt"]]
    deaths = [character for character in attempts if character["death_at"]]
    graveyard["leagueAttempts"] = len(attempts)
    graveyard["leagueDeaths"] = len(deaths)
    graveyard["survivalRate"] = round((len(attempts) - len(deaths)) / len(attempts), 2) if attempts else 0
    lifespans = [
        round((character["death_at"] - character["created_at"]).total_seconds() / 60)
        for character in deaths
    ]
    graveyard["averageLifeMinutes"] = round(statistics.mean(lifespans)) if lifespans else 0
    graveyard["longestLifeMinutes"] = max(lifespans) if lifespans else 0
    graveyard["furthestLevel"] = max(
        (character["last_level"] for character in attempts if character["last_level"] is not None),
        default=0,
    )
    graveyard["current"] = {
        "name": current["name"],
        "class": current["class"],
        "level": current["last_level"],
        "createdAt": iso_z(current["created_at"]),
        "status": "dead" if current["death_at"] else "alive",
        "note": (
            "The latest name on the wall. The next attempt is awaited."
            if current["death_at"]
            else "The sole survivor of the local ledger. Currently breathing."
        ),
    }

    taste["deaths"] = graveyard["leagueDeaths"]
    taste["attempts"] = graveyard["leagueAttempts"]

    rival_level = rival.get("level") if rival else None
    if current["death_at"]:
        taste["quip"] = f"Level {current['last_level']}. The mud finally got a vote."
        taste["notes"] = (
            f"Killed in {area_info(current['last_area'])[0] if current['last_area'] else 'unknown territory'} "
            f"at level {current['last_level']}. The next attempt is awaited."
        )
    else:
        taste["quip"] = (
            f"Level {current['last_level']}. {graveyard['leagueDeaths']} deaths behind. Still breathing."
        )
        lead = ""
        if rival_level is not None and current["last_level"] is not None:
            if rival_level > current["last_level"]:
                lead = f" The rival is {rival_level - current['last_level']} level(s) ahead."
            elif rival_level < current["last_level"]:
                lead = f" The rival is {current['last_level'] - rival_level} level(s) behind."
            else:
                lead = " The rival is dead level with you."
        taste["notes"] = (
            f"Alive and level {current['last_level']}, last seen in "
            f"{area_info(current['last_area'])[0] if current['last_area'] else 'unknown territory'}."
            f"{lead}"
        )

    if rival is not None:
        old_quip = rival.get("quip")
        rival["quip"] = relative_quip(rival, taste.get("level"))
        if rival["quip"] != old_quip:
            changed = True

    new_player = {key: taste.get(key) for key in ("name", "level", "status", "createdAt", "lastSeen")}
    if new_player != old_player:
        changed = True
        if verbose:
            print(f"Local: {taste['name']} level {taste['level']} ({taste['status']})")
    elif verbose:
        print("Local: no character changes")

    return changed


def update_rival(
    snapshot: dict,
    url: str,
    now: datetime,
    skip_if_playing: bool,
    verbose: bool,
    log_path: Path,
    ninja_json: Path | None = None,
    allow_list_while_playing: bool = True,
) -> bool:
    rival = next((p for p in snapshot["players"] if p["id"] == "drevakthar"), None)
    if rival is None:
        raise SystemExit("snapshot is missing the drevakthar player")

    list_only = False
    if skip_if_playing and ninja_json is None:
        playing = is_game_running() or log_recently_active(log_path)
        if playing:
            if allow_list_while_playing:
                list_only = True
                if verbose:
                    print(
                        "PoE2 active; refreshing the poe.ninja profile list only "
                        "(headless, no character sheet)."
                    )
            else:
                if verbose:
                    print("PoE2 active; skipping the poe.ninja browser entirely.")
                return False

    if ninja_json is not None:
        try:
            payload = json.loads(Path(ninja_json).read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            print(f"Could not read --ninja-json: {exc}", file=sys.stderr)
            return False
    else:
        command = ["node", str(ROOT / "scripts/scrape_ninja.mjs"), url]
        if list_only:
            command.append("--list-only")
        try:
            result = subprocess.run(
                command,
                cwd=ROOT,
                capture_output=True,
                text=True,
                timeout=150,
                env={**os.environ, "HOME": str(Path.home())},
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            print(f"poe.ninja scrape failed: {exc}", file=sys.stderr)
            return False

        if result.returncode != 0:
            print(
                f"poe.ninja scrape returned {result.returncode}: "
                f"{result.stderr.strip()[:300]}",
                file=sys.stderr,
            )
            return False

        try:
            payload = json.loads(result.stdout)
        except (ValueError, TypeError):
            print("poe.ninja scrape returned invalid JSON.", file=sys.stderr)
            return False

    characters = payload.get("characters") or []
    if not characters:
        return False

    hc = [item for item in characters if item.get("hc")]
    ssf = [item for item in characters if not item.get("hc")]
    active_list = max(hc or ssf, key=lambda item: item.get("level") or 0)
    active_payload = payload.get("active") or {}

    old = {
        key: rival.get(key)
        for key in (
            "name",
            "level",
            "class",
            "sheet",
            "sheetFetchedAt",
            "gear",
            "gearFetchedAt",
            "deaths",
            "attempts",
            "status",
            "characters",
            "notes",
        )
    }

    rival["name"] = active_payload.get("name") or active_list.get("name") or rival["name"]
    rival["level"] = active_payload.get("level") or active_list.get("level")
    if active_payload.get("class"):
        rival["class"] = active_payload["class"]
    elif not rival.get("class"):
        rival["class"] = "Unknown"
    if active_payload.get("ascendancy") is not None:
        rival["ascendancy"] = active_payload["ascendancy"]

    new_sheet = active_payload.get("sheet")
    if new_sheet:
        if new_sheet != rival.get("sheet"):
            rival["sheet"] = new_sheet
            rival["sheetFetchedAt"] = active_payload.get("sheetFetchedAt")
        elif not rival.get("sheetFetchedAt"):
            rival["sheetFetchedAt"] = active_payload.get("sheetFetchedAt")

    new_gear = active_payload.get("gear")
    if new_gear:
        if new_gear != rival.get("gear"):
            rival["gear"] = new_gear
            rival["gearFetchedAt"] = (
                active_payload.get("gearFetchedAt") or new_gear.get("updatedAt")
            )
        elif not rival.get("gearFetchedAt"):
            rival["gearFetchedAt"] = (
                active_payload.get("gearFetchedAt") or new_gear.get("updatedAt")
            )

    rival["attempts"] = len(characters)
    rival["deaths"] = len(ssf)
    rival["status"] = "alive" if hc else "unknown"
    rival["profileUrl"] = payload.get("url") or url
    rival["portrait"] = guess_portrait(rival.get("class") or "Unknown")
    rival["danger"] = min(70, 25 + rival["deaths"] * 8)

    sheet = rival.get("sheet") or {}
    skills = sheet.get("skills") or []
    level_skills = [item["name"] for item in skills if item.get("level")]

    build = []
    if rival.get("class") and rival["class"] != "Unknown":
        build.append(rival["class"])
    build.extend(["HC SSF", f"Level {rival['level']}" if rival.get("level") else "Level ?"])
    for preferred in ("Boneshatter", "Earthquake", "Rolling Slam", "Mace Strike"):
        if preferred in level_skills:
            build.append(preferred)
            break
    rival["build"] = build

    rival["characters"] = []
    for item in characters:
        character = {
            "name": item["name"],
            "level": item["level"],
            "hc": bool(item.get("hc")),
        }
        if item["name"] == rival["name"] and rival.get("class"):
            character["class"] = rival["class"]
        rival["characters"].append(character)

    taste_level = next((p.get("level") for p in snapshot["players"] if p["id"] == "taste"), None)
    rival["quip"] = relative_quip(rival, taste_level)

    ssf_names = ", ".join(
        f"{item['name']} ({item['level']})" for item in ssf if item.get("name")
    ) or "none"
    hc_names = ", ".join(
        f"{item['name']} ({item['level']})" for item in hc if item.get("name")
    ) or "none"

    sheet_bits = []
    if sheet.get("life") is not None:
        sheet_bits.append(f"{sheet['life']} life")
    if sheet.get("energyShield") is not None:
        sheet_bits.append(f"{sheet['energyShield']} ES")
    if sheet.get("armour") is not None:
        sheet_bits.append(f"{sheet['armour']} armour")
    if sheet.get("block"):
        sheet_bits.append(f"{sheet['block']} block")
    if sheet.get("resistances"):
        sheet_bits.append(f"{sheet['resistances']} resists")
    sheet_line = " · ".join(sheet_bits)

    class_line = (
        f"Level {rival['level']} {rival['class']}"
        if rival.get("class") and rival["class"] != "Unknown"
        else f"Level {rival['level']} (class not fetched)"
    )

    notes = f"poe.ninja sheet: {class_line}."
    if sheet_line:
        notes += f" {sheet_line}."
    notes += (
        f" The profile shows {len(characters)} league characters. HC SSF: {hc_names}. "
        f"SSF Conquerors: {ssf_names}. In Hardcore, dead characters move to the parent "
        f"SSF league, so the SSF characters are suspected deaths."
    )
    rival["notes"] = notes

    new = {
        key: rival.get(key)
        for key in (
            "name",
            "level",
            "class",
            "sheet",
            "sheetFetchedAt",
            "gear",
            "gearFetchedAt",
            "deaths",
            "attempts",
            "status",
            "characters",
            "notes",
        )
    }
    if verbose:
        print(
            f"Rival: {rival['name']} level {rival['level']} {rival.get('class', '')} · "
            f"{rival['deaths']} suspected deaths"
        )
    return new != old


def update_ladder(
    snapshot: dict,
    league: str,
    verbose: bool,
    min_interval_minutes: int = 120,
) -> bool:
    old = snapshot.get("ladder", {})
    if old.get("generatedAt") and min_interval_minutes > 0:
        age_minutes = (
            datetime.now(timezone.utc).replace(tzinfo=None)
            - parse_dt(old["generatedAt"])
        ).total_seconds() / 60
        if age_minutes < min_interval_minutes:
            if verbose:
                print(f"Ladder: fresh ({age_minutes:.0f}m old), skipping")
            return False

    try:
        entries = ladderlib.fetch_ladder(league)
        ladder = ladderlib.build_ladder(entries)
    except SystemExit as exc:
        print(f"Ladder refresh skipped: {exc}", file=sys.stderr)
        return False
    except Exception as exc:  # network / parse surprises should not kill the run
        print(f"Ladder refresh failed: {exc}", file=sys.stderr)
        return False

    old = snapshot.get("ladder", {})
    old_sig = {key: value for key, value in old.items() if key != "generatedAt"}
    new_sig = {key: value for key, value in ladder.items() if key != "generatedAt"}

    if old_sig == new_sig:
        if verbose:
            print("Ladder: unchanged")
        return False

    snapshot["ladder"] = ladder
    if verbose:
        print(
            f"Ladder: top {ladder['topLevel']} ({ladder['topName']}), "
            f"cutoff {ladder['cutoffLevel']}, median {ladder['medianLevel']}"
        )
    return True


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot", type=Path, default=DEFAULT_SNAPSHOT)
    parser.add_argument("--log", type=Path, default=DEFAULT_LOG)
    parser.add_argument("--ninja-url", default=DEFAULT_NINJA_URL)
    parser.add_argument(
        "--ninja-json",
        type=Path,
        help="use a saved scrape_ninja.mjs JSON instead of launching the browser",
    )
    parser.add_argument("--skip-local", action="store_true")
    parser.add_argument("--skip-ninja", action="store_true")
    parser.add_argument("--skip-ladder", action="store_true")
    parser.add_argument(
        "--ladder-interval-minutes",
        type=int,
        default=120,
        help="only refresh the ladder if its snapshot is older than this (default: 120)",
    )
    parser.add_argument("--scrape-while-playing", action="store_true", help="allow the full character-sheet scrape while PoE2 runs (not recommended)")
    parser.add_argument(
        "--no-list-while-playing",
        action="store_true",
        help="do not run the lightweight profile-list check while PoE2 is active",
    )
    parser.add_argument("--push", action="store_true", help="commit and push snapshot changes")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--verbose", action="store_true")
    args = parser.parse_args()

    if not args.snapshot.exists():
        print(f"Snapshot not found: {args.snapshot}", file=sys.stderr)
        return 1

    snapshot = json.loads(args.snapshot.read_text(encoding="utf-8"))
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    changed = False

    if not args.skip_local:
        if not args.log.exists():
            print(f"Log not found: {args.log}", file=sys.stderr)
        else:
            raw = logparse.read_events(args.log)
            changed = update_local(snapshot, raw, now, args.verbose) or changed

    if not args.skip_ninja:
        changed = (
            update_rival(
                snapshot,
                args.ninja_url,
                now,
                skip_if_playing=not args.scrape_while_playing,
                verbose=args.verbose,
                log_path=args.log,
                ninja_json=args.ninja_json,
                allow_list_while_playing=not args.no_list_while_playing,
            )
            or changed
        )

    if not args.skip_ladder:
        league = snapshot.get("meta", {}).get("league")
        if league:
            changed = (
                update_ladder(
                    snapshot,
                    league,
                    args.verbose,
                    min_interval_minutes=args.ladder_interval_minutes,
                )
                or changed
            )

    meta = snapshot.setdefault("meta", {})
    if meta.get("autoSync") != {"enabled": True, "intervalMinutes": INTERVAL_MINUTES}:
        meta["autoSync"] = {"enabled": True, "intervalMinutes": INTERVAL_MINUTES}
        changed = True

    if not changed:
        if args.verbose:
            print("No changes.")
        return 0

    meta["generatedAt"] = iso_z(now)
    meta["generatedBy"] = (
        "Local PoE2 Client.txt + poe.ninja profile + official ladder snapshot (auto-sync)"
    )

    if args.dry_run:
        print("Would update data/snapshot.json")
        return 0

    tmp = args.snapshot.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(snapshot, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    tmp.replace(args.snapshot)
    print(f"Updated {args.snapshot}")

    if args.push:
        env = {
            **os.environ,
            "GIT_SSH_COMMAND": "ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new",
            "GIT_TERMINAL_PROMPT": "0",
        }
        try:
            subprocess.run(["git", "-C", str(ROOT), "add", "data/snapshot.json"], check=True, env=env)
            diff = subprocess.run(
                ["git", "-C", str(ROOT), "diff", "--cached", "--quiet"],
                env=env,
            )
            if diff.returncode == 0:
                return 0
            subprocess.run(
                ["git", "-C", str(ROOT), "commit", "-m", "Auto-refresh the Wraeclast Deathwatch"],
                check=True,
                env=env,
            )
            subprocess.run(
                ["git", "-C", str(ROOT), "pull", "--rebase", "--autostash"],
                check=True,
                env=env,
            )
            subprocess.run(["git", "-C", str(ROOT), "push"], check=True, env=env)
            print("Pushed snapshot.")
        except subprocess.CalledProcessError as exc:
            print(f"Git publish failed: {exc}", file=sys.stderr)
            return 1

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
