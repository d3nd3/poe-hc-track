#!/usr/bin/env python3
"""One-shot refresh for data/snapshot.json.

What it updates:
  * the local account's level history, areas, confirmed deaths, and graveyard,
    from Client.txt (merged with the verified d3nd3-3053 poe.ninja profile)
  * both public poe.ninja profiles (rival 4lfalfa-4706, local d3nd3-3053),
    defaulting each account to poe.ninja's isCurrent (last logged-in) character
  * the HC SSF ladder snapshot, from the public PoE2 ladder endpoint

It only writes when something meaningful changed. With --push it commits and
pushes data/snapshot.json, which triggers the GitHub Pages deploy.

Safety:
  * the poe.ninja scraper is headless-only
  * while PathOfExile*.exe is running, only the lightweight profile list is
    refreshed (headless, no GPU); the full character-sheet/model scrape waits
    until the game is closed so the tracker does not steal frames during a
    hardcore fight
"""

from __future__ import annotations

import argparse
import copy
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
from profile_status import canonicalize_character_rows

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SNAPSHOT = ROOT / "data" / "snapshot.json"
DEFAULT_LOG = logparse.DEFAULT_LOG
DEFAULT_NINJA_URL = "https://poe.ninja/poe2/profile/4lfalfa-4706"
DEFAULT_TASTE_NINJA_URL = "https://poe.ninja/poe2/profile/d3nd3-3053"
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
    """Best local class portrait for a base class or ascendancy name.

    poe.ninja reports the ascendancy as `className` once a character has
    ascended ("Titan", "Disciple of Varashta", ...). Keep those mapped back
    to the base-class art used by the site.
    """
    name = (class_name or "").strip()
    mapping = {
        "Sorceress": "assets/img/sorceress.webp",
        "Disciple of Varashta": "assets/img/sorceress.webp",
        "Stormweaver": "assets/img/sorceress.webp",
        "Chronomancer": "assets/img/sorceress.webp",
        "Monk": "assets/img/monk.webp",
        "Invoker": "assets/img/monk.webp",
        "Martial Artist": "assets/img/monk.webp",
        "Acolyte of Chayula": "assets/img/monk.webp",
        "Warrior": "assets/img/warrior.webp",
        "Titan": "assets/img/warrior.webp",
        "Warbringer": "assets/img/warrior.webp",
    }
    if name in mapping:
        return mapping[name]
    lower = name.lower()
    if any(token in lower for token in ("sorceress", "varashta", "stormweaver", "chronomancer")):
        return "assets/img/sorceress.webp"
    if any(token in lower for token in ("monk", "invoker", "martial", "chayula")):
        return "assets/img/monk.webp"
    if any(token in lower for token in ("warrior", "titan", "warbringer")):
        return "assets/img/warrior.webp"
    return "assets/img/unknown.webp"


def danger_score(deaths: int | None, attempts: int | None) -> int:
    """A simple, transparent 0-95 doom read from the account's death rate."""
    if deaths is None or not attempts:
        return 0
    ratio = deaths / attempts if attempts else 0
    return max(0, min(95, round(18 + 48 * ratio + 2 * min(deaths, 12))))


def relative_quip(rival: dict, taste_level: int | None) -> str:
    rival_level = rival.get("level")
    class_bit = (
        f" {rival['class']}"
        if rival.get("class") and rival["class"] != "Unknown"
        else ""
    )
    if taste_level is None or rival_level is None:
        return f"Level {rival_level or '?'}{class_bit}. Awaiting data."
    if rival_level > taste_level:
        diff = rival_level - taste_level
        return f"Level {rival_level}{class_bit}. {diff} level{'s' if diff != 1 else ''} ahead."
    if rival_level == taste_level:
        return f"Level {rival_level}{class_bit}. Tied."
    diff = taste_level - rival_level
    return f"Level {rival_level}{class_bit}. {diff} level{'s' if diff != 1 else ''} behind."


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


def update_local(
    snapshot: dict,
    raw: dict,
    now: datetime,
    verbose: bool,
    preferred_name: str | None = None,
) -> bool:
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
    current = None

    # Once poe.ninja is connected its isCurrent flag is authoritative: it is
    # the character the account actually last logged into, even if another
    # character is higher level or shares recent global area events.
    if preferred_name:
        current = next((c for c in characters if c["name"] == preferred_name), None)
    if current is None:
        current = next((c for c in characters if c["name"] == taste["name"]), None)

    # Fallback without a poe.ninja profile: switch to a newer active character.
    if current is None or (
        not preferred_name
        and active["name"] != taste["name"]
        and active["created_at"] >= (current["created_at"] if current else datetime.min)
    ):
        current = active

    if current is None:
        if verbose:
            print("Could not identify a current local character.")
        return False

    # Full Client.txt level histories for every league attempt on the local
    # account. The Race Graphs selector can then replay any past run (including
    # the level 42 Titan bench character) without another browser scrape.
    histories = {}
    for character in characters:
        if not character.get("league_attempt"):
            continue
        levels = [{"t": iso_z(character["created_at"]), "level": 1}]
        levels.extend(
            {"t": iso_z(item["at"]), "level": int(item["level"])}
            for item in character["levels"]
        )
        histories[character["name"]] = {
            "createdAt": iso_z(character["created_at"]),
            "diedAt": iso_z(character["death_at"]) if character["death_at"] else None,
            "classes": character.get("class") or "Unknown",
            "levels": levels,
            "lastLevel": character["last_level"],
            "status": "dead" if character["death_at"] else "alive",
        }
    taste["histories"] = histories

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
        record.setdefault("cause", "Cause not recorded.")
        record.setdefault("note", "Recovered by the auto-sync.")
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
            f"Deceased at level {current['last_level']}."
            if current["death_at"]
            else f"Alive. Level {current['last_level']}."
        ),
    }

    taste["deaths"] = graveyard["leagueDeaths"]
    taste["attempts"] = graveyard["leagueAttempts"]

    rival_level = rival.get("level") if rival else None
    if current["death_at"]:
        taste["quip"] = f"Level {current['last_level']}. Deceased."
        taste["notes"] = (
            f"Deceased in {area_info(current['last_area'])[0] if current['last_area'] else 'unknown territory'} "
            f"at level {current['last_level']}."
        )
    else:
        taste["quip"] = (
            f"Level {current['last_level']}. {graveyard['leagueDeaths']} deaths this league."
        )
        lead = ""
        if rival_level is not None and current["last_level"] is not None:
            if rival_level > current["last_level"]:
                lead = f" The rival is {rival_level - current['last_level']} level(s) ahead."
            elif rival_level < current["last_level"]:
                lead = f" The rival is {current['last_level'] - rival_level} level(s) behind."
            else:
                lead = " The rival is tied."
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


def fetch_ninja_payload(
    url: str,
    ninja_json: Path | None,
    skip_if_playing: bool,
    log_path: Path,
    allow_list_while_playing: bool,
    verbose: bool,
    label: str,
) -> dict | None:
    """Fetch one poe.ninja profile scrape, honouring the in-game safety rails."""
    list_only = False
    if skip_if_playing and ninja_json is None:
        playing = is_game_running() or log_recently_active(log_path)
        if playing:
            if allow_list_while_playing:
                list_only = True
                if verbose:
                    print(
                        f"PoE2 active; refreshing the {label} poe.ninja profile list only "
                        "(headless, no character sheet)."
                    )
            else:
                if verbose:
                    print(f"PoE2 active; skipping the {label} poe.ninja browser entirely.")
                return None

    if ninja_json is not None:
        try:
            payload = json.loads(Path(ninja_json).read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            print(f"Could not read {ninja_json}: {exc}", file=sys.stderr)
            return None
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
            print(f"{label} poe.ninja scrape failed: {exc}", file=sys.stderr)
            return None

        if result.returncode != 0:
            print(
                f"{label} poe.ninja scrape returned {result.returncode}: "
                f"{result.stderr.strip()[:300]}",
                file=sys.stderr,
            )
            return None

        try:
            payload = json.loads(result.stdout)
        except (ValueError, TypeError):
            print(f"{label} poe.ninja scrape returned invalid JSON.", file=sys.stderr)
            return None

    characters = canonicalize_character_rows(payload.get("characters") or [])
    if not characters:
        return None
    payload["characters"] = characters
    return payload


def _resolve_active(payload: dict) -> tuple[dict, dict]:
    """Return (selected roster item, active detail payload).

    Current = poe.ninja's isCurrent star (last logged-in character). Highest
    level is only a fallback for older profile payloads. If an older payload's
    `active` block belongs to a different character, discard its sheet/gear
    rather than showing the wrong character's items.
    """
    characters = [item for item in (payload.get("characters") or []) if item.get("name")]
    raw_active = dict(payload.get("active") or {})
    selected = next((item for item in characters if item.get("current")), None)

    def same_character(item: dict) -> bool:
        return bool(
            item
            and raw_active.get("name")
            and item.get("name") == raw_active.get("name")
            and (
                not raw_active.get("leagueSlug")
                or not item.get("leagueSlug")
                or raw_active.get("leagueSlug") == item.get("leagueSlug")
            )
        )

    if selected is None:
        selected = next((item for item in characters if same_character(item)), None)
    if selected is None:
        hc = [item for item in characters if item.get("hc")]
        pool = hc or characters
        selected = sorted(pool, key=lambda item: item.get("level") or 0, reverse=True)[0] if pool else {}
    if not selected:
        return {}, raw_active

    if same_character(selected):
        merged = {**selected, **raw_active}
    else:
        merged = {
            **selected,
            "sheet": None,
            "sheetFetchedAt": None,
            "gear": None,
            "gearFetchedAt": None,
            "skillGroups": None,
        }
    merged["current"] = bool(selected.get("current", raw_active.get("current")))
    return selected, merged


def _sheet_summary(sheet: dict) -> str:
    bits = []
    if sheet.get("life") is not None:
        bits.append(f"{sheet['life']} life")
    if sheet.get("energyShield") is not None:
        bits.append(f"{sheet['energyShield']} ES")
    if sheet.get("mana") is not None:
        bits.append(f"{sheet['mana']} mana")
    if sheet.get("armour") is not None:
        bits.append(f"{sheet['armour']} armour")
    if sheet.get("block"):
        bits.append(f"{sheet['block']} block")
    if sheet.get("resistances"):
        bits.append(f"{sheet['resistances']} resists")
    return " · ".join(bits)


def _roster_entry(item: dict, status: str | None = None) -> dict:
    hc = bool(item.get("hc"))
    league = item.get("league") or (
        "HC SSF Conquerors of Wraeclast" if hc else "SSF Conquerors of Wraeclast"
    )
    entry = {
        "name": item.get("name"),
        "level": item.get("level"),
        "class": item.get("class") or item.get("className") or None,
        "hc": hc,
        "current": bool(item.get("current")),
        "league": league,
        "leagueSlug": item.get("leagueSlug") or "",
        "updated": item.get("updated"),
        "eligibility": item.get("eligibility"),
        "status": status or ("alive" if hc else "dead"),
        "confirmed": False,
    }
    if item.get("skills"):
        entry["skills"] = list(item.get("skills") or [])
    return entry


def _roster_sort_key(character: dict) -> tuple:
    return (
        0 if character.get("current") else 1,
        0 if character.get("status") == "alive" else 1,
        -(character.get("level") or 0),
        character.get("name") or "",
    )


def _mark_selected_current(entries: list[dict], selected: dict) -> None:
    current_name = selected.get("name")
    current_slug = selected.get("leagueSlug")
    for entry in entries:
        entry["current"] = bool(
            current_name
            and entry.get("name") == current_name
            and (not current_slug or not entry.get("leagueSlug") or entry.get("leagueSlug") == current_slug)
        )


def _apply_profile_details(player: dict, previous_name: str | None, active_payload: dict) -> None:
    """Apply detail fields, clearing stale details when the character changes."""
    if previous_name != active_payload.get("name"):
        for key in ("sheet", "sheetFetchedAt", "gear", "gearFetchedAt", "skillGroups"):
            player[key] = None

    new_sheet = active_payload.get("sheet")
    if new_sheet:
        player["sheet"] = new_sheet
        player["sheetFetchedAt"] = (
            active_payload.get("sheetFetchedAt") or player.get("sheetFetchedAt")
        )

    new_gear = active_payload.get("gear")
    if new_gear:
        player["gear"] = new_gear
        player["gearFetchedAt"] = (
            active_payload.get("gearFetchedAt")
            or (new_gear or {}).get("updatedAt")
            or player.get("gearFetchedAt")
        )

    if active_payload.get("skillGroups") is not None:
        player["skillGroups"] = active_payload["skillGroups"]


def apply_rival_profile(
    snapshot: dict,
    payload: dict,
    url: str,
    verbose: bool,
) -> bool:
    rival = next((p for p in snapshot["players"] if p["id"] == "drevakthar"), None)
    if rival is None:
        raise SystemExit("snapshot is missing the drevakthar player")
    characters = [item for item in (payload.get("characters") or []) if item.get("name")]
    if not characters:
        return False

    old = copy.deepcopy(rival)
    selected, active_payload = _resolve_active(payload)
    if not active_payload:
        return False

    old_name = rival.get("name")
    rival["name"] = active_payload.get("name") or selected.get("name") or rival.get("name")
    level = active_payload.get("level")
    if level is not None:
        rival["level"] = level
    elif selected.get("level") is not None:
        rival["level"] = selected["level"]
    rival["class"] = active_payload.get("class") or selected.get("class") or rival.get("class") or "Unknown"
    rival["ascendancy"] = None
    rival["current"] = True
    rival["status"] = "alive" if (active_payload.get("hc") or selected.get("hc")) else "unknown"
    rival["profileUrl"] = payload.get("url") or url
    rival["account"] = rival.get("account") or "4lfalfa#4706"
    rival["profileUpdatedAt"] = active_payload.get("updated") or rival.get("profileUpdatedAt")
    _apply_profile_details(rival, old_name, active_payload)

    hc = [item for item in characters if item.get("hc")]
    dead = [item for item in characters if not item.get("hc")]
    rival["attempts"] = len(characters)
    rival["deaths"] = len(dead)
    rival["portrait"] = guess_portrait(rival.get("class") or "Unknown")
    rival["danger"] = danger_score(rival["deaths"], rival["attempts"])

    main_skill = next(iter(selected.get("skills") or []), None)
    if not main_skill and rival.get("skillGroups"):
        main_skill = (rival["skillGroups"][0] or {}).get("main")
    build = []
    if rival.get("class") and rival["class"] != "Unknown":
        build.append(rival["class"])
    build.extend(["HC SSF", f"Level {rival['level']}" if rival.get("level") else "Level ?"])
    if main_skill:
        build.append(main_skill)
    rival["build"] = build

    entries = [_roster_entry(item) for item in characters]
    for entry in entries:
        if not entry.get("hc"):
            # Being outside HC SSF is proof of death: hardcore characters move
            # to the parent SSF league only when they die.
            entry["status"] = "dead"
            entry["confirmed"] = True
    _mark_selected_current(entries, selected)
    entries.sort(key=_roster_sort_key)
    rival["characters"] = entries

    alive_names = ", ".join(f"{item['name']} ({item['level']})" for item in hc) or "none"
    dead_names = ", ".join(f"{item['name']} ({item['level']})" for item in dead) or "none"
    sheet_line = _sheet_summary(rival.get("sheet") or {})
    class_line = (
        f"Level {rival['level']} {rival['class']}"
        if rival.get("class") and rival["class"] != "Unknown"
        else f"Level {rival['level']} (class not fetched)"
    )
    notes = f"Current character (last logged in): {class_line}."
    if sheet_line:
        notes += f" {sheet_line}."
    notes += (
        f" Roster of {len(characters)} indexed characters: {len(hc)} in HC SSF ({alive_names}); "
        f"{len(dead)} in SSF Conquerors ({dead_names}) — no longer in HC SSF, so confirmed dead."
    )
    rival["notes"] = notes
    taste_level = next(
        (p.get("level") for p in snapshot["players"] if p["id"] == "taste"),
        None,
    )
    rival["quip"] = relative_quip(rival, taste_level)

    if verbose:
        print(
            f"Rival: {rival['name']} level {rival['level']} {rival.get('class', '')} "
            f"(current) · {rival['deaths']} dead / {rival['attempts']} characters"
        )
    return old != rival


def apply_taste_profile(
    snapshot: dict,
    payload: dict,
    url: str,
    now: datetime,
    verbose: bool,
) -> bool:
    taste = next((p for p in snapshot["players"] if p["id"] == "taste"), None)
    if taste is None:
        raise SystemExit("snapshot is missing the taste player")
    characters = [item for item in (payload.get("characters") or []) if item.get("name")]
    if not characters:
        return False

    old = copy.deepcopy(taste)
    graveyard = snapshot.setdefault("graveyard", {})
    old_graveyard = copy.deepcopy(graveyard)
    selected, active_payload = _resolve_active(payload)
    if not active_payload:
        return False

    old_name = taste.get("name")
    current_name = active_payload.get("name") or selected.get("name") or old_name
    taste["name"] = current_name
    level = active_payload.get("level")
    if level is None:
        level = selected.get("level")
    if level is not None:
        # Client.txt often has a fresher level-up than the last poe.ninja
        # profile snapshot. Never regress the local character's level when
        # both sources describe the same character.
        if old_name == current_name and taste.get("level") is not None:
            taste["level"] = max(taste["level"], level)
        else:
            taste["level"] = level
    if active_payload.get("class"):
        taste["class"] = active_payload["class"]
    taste["ascendancy"] = None
    taste["current"] = True
    taste["profileUrl"] = payload.get("url") or url
    taste["account"] = taste.get("account") or "d3nd3#3053"
    taste["profileUpdatedAt"] = active_payload.get("updated") or taste.get("profileUpdatedAt")

    if active_payload.get("hc"):
        taste["status"] = "alive"
    elif old_name != current_name or taste.get("status") != "alive":
        taste["status"] = "dead"
    _apply_profile_details(taste, old_name, active_payload)
    taste["portrait"] = guess_portrait(taste.get("class") or "")

    # Roster = live/current characters indexed by poe.ninja + confirmed dead
    # league attempts recovered from Client.txt.
    entries = []
    for item in characters:
        entry = _roster_entry(item)
        if not item.get("hc"):
            entry["status"] = "dead"
            entry["confirmed"] = True
        entries.append(entry)
    _mark_selected_current(entries, selected)

    dead_records = list(graveyard.get("characters", []))
    for record in dead_records:
        duplicate = any(
            entry.get("status") == "dead"
            and entry.get("name") == record.get("name")
            and entry.get("level") == record.get("level")
            for entry in entries
        )
        if duplicate:
            continue
        entries.append(
            {
                "name": record.get("name"),
                "level": record.get("level"),
                "class": record.get("class"),
                "hc": False,
                "current": False,
                "league": "SSF Conquerors of Wraeclast",
                "leagueSlug": "",
                "updated": record.get("diedAt"),
                "eligibility": None,
                "status": "dead",
                "confirmed": True,
                "diedAt": record.get("diedAt"),
                "area": record.get("area"),
                "lifespanMinutes": record.get("lifespanMinutes"),
            }
        )
    entries.sort(key=_roster_sort_key)
    taste["characters"] = entries

    deaths = graveyard.get("leagueDeaths")
    attempts = graveyard.get("leagueAttempts")
    if deaths is None:
        deaths = sum(1 for entry in entries if entry.get("status") == "dead")
    if attempts is None:
        attempts = len(entries)
    taste["deaths"] = deaths
    taste["attempts"] = attempts
    taste["danger"] = danger_score(deaths, attempts)

    main_skill = next(iter(selected.get("skills") or []), None)
    if not main_skill and taste.get("skillGroups"):
        main_skill = (taste["skillGroups"][0] or {}).get("main")
    build = []
    if taste.get("class"):
        build.append(taste["class"])
    build.extend(["HC SSF", f"Level {taste['level']}" if taste.get("level") else "Level ?"])
    if main_skill:
        build.append(main_skill)
    taste["build"] = build

    if taste.get("status") == "alive":
        taste["quip"] = f"Level {taste['level']}. {deaths} deaths this league."
    else:
        taste["quip"] = f"Level {taste['level']}. Deceased."

    sheet_line = _sheet_summary(taste.get("sheet") or {})
    notes = f"Current character (last logged in): level {taste['level']} {taste.get('class') or 'Unknown'}."
    if sheet_line:
        notes += f" {sheet_line}."
    alive_count = sum(1 for entry in entries if entry.get("status") == "alive")
    notes += (
        f" Account ledger: {deaths} deaths across {attempts} league attempts confirmed in Client.txt; "
        f"{alive_count} living character(s) indexed by poe.ninja."
    )
    if taste.get("currentArea"):
        notes += f" Last seen in {taste['currentArea']}."
    taste["notes"] = notes

    created = taste.get("createdAt") or (graveyard.get("current") or {}).get("createdAt")
    graveyard["current"] = {
        "name": current_name,
        "class": taste.get("class"),
        "level": taste.get("level"),
        "createdAt": created,
        "status": taste.get("status"),
        "note": (
            f"Deceased at level {taste.get('level')}."
            if taste.get("status") == "dead"
            else f"Alive. Level {taste.get('level')}."
        ),
    }
    graveyard["allTimeNote"] = (
        f"{deaths} league deaths across {attempts} attempts are confirmed in Client.txt. "
        f"poe.ninja currently indexes {len(characters)} living character(s) on this account; "
        "the all-time character count before this league is not public."
    )

    if verbose:
        print(
            f"Local profile: {taste['name']} level {taste['level']} {taste.get('class', '')} "
            f"(current) · {deaths} deaths / {attempts} attempts"
        )
    return old != taste or old_graveyard != graveyard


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
        help="use a saved scrape_ninja.mjs JSON for the rival instead of launching the browser",
    )
    parser.add_argument(
        "--taste-ninja-url",
        default=DEFAULT_TASTE_NINJA_URL,
        help="poe.ninja profile URL for the local account",
    )
    parser.add_argument(
        "--taste-ninja-json",
        type=Path,
        help="use a saved scrape_ninja.mjs JSON for the local account instead of launching the browser",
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

    # Fetch both poe.ninja profiles first. The local profile's isCurrent flag
    # tells the log parser which local character is actually current, and the
    # two profile calls share the same playing/list-only safety decision.
    rival_payload = None
    taste_payload = None
    if not args.skip_ninja:
        allow_list = not args.no_list_while_playing
        rival_payload = fetch_ninja_payload(
            args.ninja_url,
            args.ninja_json,
            skip_if_playing=not args.scrape_while_playing,
            log_path=args.log,
            allow_list_while_playing=allow_list,
            verbose=args.verbose,
            label="rival",
        )
        taste_payload = fetch_ninja_payload(
            args.taste_ninja_url,
            args.taste_ninja_json,
            skip_if_playing=not args.scrape_while_playing,
            log_path=args.log,
            allow_list_while_playing=allow_list,
            verbose=args.verbose,
            label="local",
        )

    if not args.skip_local:
        if not args.log.exists():
            print(f"Log not found: {args.log}", file=sys.stderr)
        else:
            raw = logparse.read_events(args.log)
            preferred_name = None
            if taste_payload:
                _, active_payload = _resolve_active(taste_payload)
                preferred_name = active_payload.get("name")
            changed = (
                update_local(
                    snapshot,
                    raw,
                    now,
                    args.verbose,
                    preferred_name=preferred_name,
                )
                or changed
            )

    if not args.skip_ninja:
        if taste_payload:
            changed = (
                apply_taste_profile(
                    snapshot,
                    taste_payload,
                    args.taste_ninja_url,
                    now,
                    args.verbose,
                )
                or changed
            )
        if rival_payload:
            changed = (
                apply_rival_profile(
                    snapshot,
                    rival_payload,
                    args.ninja_url,
                    args.verbose,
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

    desired_meta = {
        "tagline": "HC SSF tracker for 4lfalfa and d3nd3.",
        "subtitle": "Current characters, deaths, builds, skill groups, and equipment for two Hardcore SSF accounts.",
        "sourceNote": (
            "Current characters for both accounts — including class, stats, skill groups, equipped items, "
            "and the last-logged-in character flag — come from their public poe.ninja profiles "
            "(4lfalfa-4706 and d3nd3-3053). The local Client.txt supplies the d3nd3 account's level history, "
            "areas, confirmed league deaths, and graveyard. Ladder numbers are a snapshot of the public PoE2 "
            "ladder (top 1000)."
        ),
    }
    for key, value in desired_meta.items():
        if meta.get(key) != value:
            meta[key] = value
            changed = True

    if not changed:
        if args.verbose:
            print("No changes.")
        return 0

    meta["generatedAt"] = iso_z(now)
    meta["generatedBy"] = (
        "Local PoE2 Client.txt + poe.ninja profiles + official ladder snapshot (auto-sync)"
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
