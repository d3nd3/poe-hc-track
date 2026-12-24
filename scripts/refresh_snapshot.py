#!/usr/bin/env python3
"""Refresh data/snapshot.json from poe.ninja profiles and the public ladder.

Everything comes from poe.ninja for both accounts:
  * current character = poe.ninja's isCurrent last-logged-in flag
  * rosters, classes, stats, skill groups, gear, and PoB exports
  * dead characters inferred from non-HC SSF Conquerors rows, poe.ninja's
    deletable flag on dead HC characters, or removal from the roster
  * the Pi progress tracker (scripts/track_progress.py) observes poe.ninja over
    time for Race Graphs

Also refreshes the HC SSF ladder snapshot from the public PoE2 ladder endpoint.
Only writes when something meaningful changed. With --push it commits and pushes
data/snapshot.json, which triggers GitHub Pages deploy.

Safety:
  * the poe.ninja scraper is headless-only
  * while PathOfExile*.exe is running, only the lightweight profile list is
    refreshed (headless, no GPU); the full character-sheet/model scrape waits
    until the game is closed
"""

from __future__ import annotations

import argparse
import copy
import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

import refresh_ladder as ladderlib
from profile_status import canonicalize_character_rows

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SNAPSHOT = ROOT / "data" / "snapshot.json"
DEFAULT_NINJA_URL = "https://poe.ninja/poe2/profile/4lfalfa-4706"
DEFAULT_TASTE_NINJA_URL = "https://poe.ninja/poe2/profile/d3nd3-3053"
INTERVAL_MINUTES = 30
HC_LEAGUE = "HC SSF Conquerors of Wraeclast"
SSF_LEAGUE = "SSF Conquerors of Wraeclast"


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


def guess_portrait(class_name: str) -> str:
    """Best local class portrait for a base class or ascendancy name."""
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


def relative_quip(player: dict, other_level: int | None) -> str:
    level = player.get("level")
    class_bit = (
        f" {player['class']}"
        if player.get("class") and player["class"] != "Unknown"
        else ""
    )
    if other_level is None or level is None:
        return f"Level {level or '?'}{class_bit}. Awaiting data."
    if level > other_level:
        diff = level - other_level
        return f"Level {level}{class_bit}. {diff} level{'s' if diff != 1 else ''} ahead."
    if level == other_level:
        return f"Level {level}{class_bit}. Tied."
    diff = other_level - level
    return f"Level {level}{class_bit}. {diff} level{'s' if diff != 1 else ''} behind."


def fetch_ninja_payload(
    url: str,
    ninja_json: Path | None,
    skip_if_playing: bool,
    allow_list_while_playing: bool,
    verbose: bool,
    label: str,
) -> dict | None:
    """Fetch one poe.ninja profile scrape, honouring the in-game safety rails."""
    list_only = False
    if skip_if_playing and ninja_json is None and is_game_running():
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

    if not isinstance(payload, dict):
        return None
    characters = canonicalize_character_rows(payload.get("characters") or [])
    if not characters:
        return None
    payload["characters"] = characters
    return payload


def _character_dead(item: dict) -> bool:
    """True when a poe.ninja row represents a dead or deleted character.

    poe.ninja marks dead HC characters that are still listed in HC SSF with
    ``deletable: true``. Characters removed from the roster are carried
    forward as ``removed`` dead entries. Non-HC SSF Conquerors rows are dead
    because hardcore characters move there on death.
    """
    if not isinstance(item, dict):
        return False
    return bool(
        not item.get("hc")
        or item.get("deletable")
        or item.get("removed")
        or item.get("status") == "dead"
    )


def _resolve_active(payload: dict) -> tuple[dict, dict]:
    """Return (selected roster item, active detail payload).

    Current = poe.ninja's isCurrent star (last logged-in character). Highest
    level is only a fallback for older payloads. If an older payload's `active`
    block belongs to a different character, discard its sheet/gear rather than
    showing the wrong character's items.
    """
    characters = [item for item in (payload.get("characters") or []) if item.get("name")]
    raw_active = dict(payload.get("active") or {})
    selected = next(
        (
            item
            for item in characters
            if item.get("current") and not _character_dead(item)
        ),
        None,
    )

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
        selected = next(
            (
                item
                for item in characters
                if same_character(item) and not _character_dead(item)
            ),
            None,
        )
    if selected is None:
        hc = [item for item in characters if item.get("hc")]
        alive_hc = [item for item in hc if not _character_dead(item)]
        pool = alive_hc or hc or characters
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
    deletable = bool(item.get("deletable"))
    removed = bool(item.get("removed"))
    dead = _character_dead(item) or status == "dead"
    league = item.get("league") or (HC_LEAGUE if hc else SSF_LEAGUE)
    entry = {
        "name": item.get("name"),
        "level": item.get("level"),
        "class": item.get("class") or item.get("className") or None,
        "hc": hc,
        "current": bool(item.get("current")) and not dead,
        "league": league,
        "leagueSlug": item.get("leagueSlug") or "",
        "updated": item.get("updated"),
        "eligibility": item.get("eligibility"),
        "status": status or ("dead" if dead else "alive"),
        "confirmed": dead,
    }
    if deletable:
        entry["deletable"] = True
    if removed:
        entry["removed"] = True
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


def apply_player_profile(
    snapshot: dict,
    payload: dict,
    url: str,
    player_id: str,
    account: str,
    owner: str,
    verbose: bool,
) -> bool:
    """Merge one poe.ninja profile payload into its player block."""
    player = next((p for p in snapshot["players"] if p["id"] == player_id), None)
    if player is None:
        raise SystemExit(f"snapshot is missing the {player_id} player")
    characters = [item for item in (payload.get("characters") or []) if item.get("name")]
    if not characters:
        return False

    old = copy.deepcopy(player)
    selected, active_payload = _resolve_active(payload)
    if not active_payload:
        return False

    old_name = player.get("name")
    active_name = active_payload.get("name") or selected.get("name") or old_name
    player["name"] = active_name
    level = active_payload.get("level")
    if level is not None:
        player["level"] = level
    elif selected.get("level") is not None:
        player["level"] = selected["level"]
    player["class"] = active_payload.get("class") or selected.get("class") or player.get("class") or "Unknown"
    player["ascendancy"] = None
    player["current"] = True
    is_hc = bool(active_payload.get("hc") or selected.get("hc"))
    player["status"] = (
        "alive" if is_hc and not _character_dead(active_payload) else "dead"
    )
    player["profileUrl"] = payload.get("url") or url
    player["account"] = player.get("account") or account
    player["owner"] = owner
    player["profileUpdatedAt"] = active_payload.get("updated") or player.get("profileUpdatedAt")
    player["lastSeen"] = active_payload.get("updated") or None
    _apply_profile_details(player, old_name, active_payload)
    player["portrait"] = guess_portrait(player.get("class") or "")

    # poe.ninja does not expose creation time, active clock, areas or campaign.
    for key in (
        "createdAt",
        "lastSeenNote",
        "currentArea",
        "act",
        "timeToLevelHours",
        "levelsPerHour",
        "wallClockHours",
        "campaign",
        "history",
        "histories",
        "rank",
        "xp",
    ):
        player.pop(key, None)

    # Carry forward characters that poe.ninja has dropped from the roster.
    # When a hardcore character dies and is deleted quickly, it can disappear
    # instead of remaining as a deletable/SSF row. Keep it in the ledger as
    # dead rather than letting it vanish or look alive.
    incoming_names = {
        str(item.get("name") or "").strip().casefold() for item in characters
    }
    retained: list[dict] = []
    for old_entry in old.get("characters") or []:
        name_key = str(old_entry.get("name") or "").strip().casefold()
        if not name_key or name_key in incoming_names:
            continue
        retained.append(
            {
                **old_entry,
                "current": False,
                "status": "dead",
                "confirmed": True,
                "removed": True,
            }
        )
    tracked = list(characters) + retained

    alive = [item for item in tracked if not _character_dead(item)]
    dead = [item for item in tracked if _character_dead(item)]
    player["attempts"] = len(tracked)
    player["deaths"] = len(dead)
    player["survivalRate"] = (
        round(len(alive) / len(tracked), 2) if tracked else 0
    )
    player["danger"] = danger_score(player["deaths"], player["attempts"])

    main_skill = next(iter(selected.get("skills") or []), None)
    if not main_skill and player.get("skillGroups"):
        main_skill = (player["skillGroups"][0] or {}).get("main")
    build = []
    if player.get("class") and player["class"] != "Unknown":
        build.append(player["class"])
    build.append("HC SSF" if is_hc else "SSF")
    build.append(f"Level {player['level']}" if player.get("level") else "Level ?")
    if main_skill:
        build.append(main_skill)
    player["build"] = build

    entries = [_roster_entry(item) for item in tracked]
    for entry in entries:
        dead_entry = _character_dead(entry)
        entry["status"] = "dead" if dead_entry else "alive"
        entry["confirmed"] = dead_entry
        if dead_entry:
            entry["current"] = False
    _mark_selected_current(entries, selected)
    entries.sort(key=_roster_sort_key)
    player["characters"] = entries

    alive_names = ", ".join(f"{item['name']} ({item['level']})" for item in alive) or "none"
    dead_names = ", ".join(f"{item['name']} ({item['level']})" for item in dead) or "none"
    sheet_line = _sheet_summary(player.get("sheet") or {})
    class_line = (
        f"Level {player['level']} {player['class']}"
        if player.get("class") and player["class"] != "Unknown"
        else f"Level {player['level']} (class not fetched)"
    )
    notes = f"Current character (poe.ninja last logged in): {class_line}."
    if sheet_line:
        notes += f" {sheet_line}."
    notes += (
        f" Roster of {len(tracked)} poe.ninja-indexed characters: {len(alive)} alive in HC SSF "
        f"({alive_names}); {len(dead)} dead or deleted ({dead_names}) — inferred from non-HC "
        "SSF Conquerors rows, poe.ninja's deletable flag, or removal from the roster."
    )
    player["notes"] = notes

    if verbose:
        print(
            f"{owner}: {player['name']} level {player['level']} {player.get('class', '')} "
            f"(current) · {player['deaths']} dead / {player['attempts']} characters"
        )
    return old != player


def refresh_derived(snapshot: dict) -> bool:
    """Refresh quips and the d3nd3 ledger derived from poe.ninja rosters."""
    changed = False
    rival = next((p for p in snapshot["players"] if p["id"] == "drevakthar"), None)
    taste = next((p for p in snapshot["players"] if p["id"] == "taste"), None)
    if rival is None or taste is None:
        return False

    rival_quip = relative_quip(rival, taste.get("level"))
    if rival.get("quip") != rival_quip:
        rival["quip"] = rival_quip
        changed = True
    taste_quip = relative_quip(taste, rival.get("level"))
    if taste.get("quip") != taste_quip:
        taste["quip"] = taste_quip
        changed = True

    attempts = taste.get("attempts") or 0
    deaths = taste.get("deaths") or 0
    alive_count = sum(1 for c in (taste.get("characters") or []) if c.get("status") == "alive")
    dead_entries = [c for c in (taste.get("characters") or []) if c.get("status") != "alive"]
    dead_records = []
    for entry in sorted(dead_entries, key=lambda c: (-(c.get("level") or 0), c.get("name") or "")):
        deletable = bool(entry.get("deletable"))
        removed = bool(entry.get("removed"))
        if removed:
            cause = "Deceased · removed from poe.ninja roster"
        elif deletable:
            cause = "Deceased · poe.ninja marks this character deletable"
        elif not entry.get("hc"):
            cause = "Deceased · no longer in HC SSF (SSF Conquerors row)"
        else:
            cause = "Deceased"
        dead_records.append(
            {
                "name": entry.get("name"),
                "class": entry.get("class"),
                "level": entry.get("level"),
                "createdAt": None,
                "diedAt": None,
                "area": entry.get("league") or "SSF Conquerors of Wraeclast",
                "cause": cause,
                "lifespanMinutes": None,
                "note": "Inferred from poe.ninja roster status.",
                "deletable": deletable,
                "removed": removed,
            }
        )
    furthest = max(
        (int(c.get("level") or 0) for c in (taste.get("characters") or [])),
        default=0,
    )
    graveyard = {
        "account": taste.get("account") or "d3nd3#3053",
        "leagueAttempts": attempts,
        "leagueDeaths": deaths,
        "survivalRate": taste.get("survivalRate", 0),
        "averageLifeMinutes": None,
        "longestLifeMinutes": None,
        "furthestLevel": furthest,
        "allTimeNote": (
            f"{deaths} dead or deleted character(s) across {attempts} tracked poe.ninja "
            "character(s) on this account, inferred from non-HC league rows, poe.ninja's "
            "deletable flag, or removal from the roster; timestamps, areas and causes of "
            "death are not exposed by poe.ninja."
        ),
        "characters": dead_records,
        "current": {
            "name": taste.get("name"),
            "class": taste.get("class"),
            "level": taste.get("level"),
            "createdAt": None,
            "status": taste.get("status"),
            "note": (
                f"Current poe.ninja character · Level {taste.get('level')} "
                f"{taste.get('class') or 'Unknown'}."
            ),
        },
    }
    if snapshot.get("graveyard") != graveyard:
        snapshot["graveyard"] = graveyard
        changed = True
    return changed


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
    parser.add_argument("--ninja-url", default=DEFAULT_NINJA_URL)
    parser.add_argument(
        "--ninja-json",
        type=Path,
        help="use a saved scrape_ninja.mjs JSON for 4lfalfa instead of launching the browser",
    )
    parser.add_argument(
        "--taste-ninja-url",
        default=DEFAULT_TASTE_NINJA_URL,
        help="poe.ninja profile URL for d3nd3",
    )
    parser.add_argument(
        "--taste-ninja-json",
        type=Path,
        help="use a saved scrape_ninja.mjs JSON for d3nd3 instead of launching the browser",
    )
    parser.add_argument("--skip-ninja", action="store_true")
    parser.add_argument("--skip-ladder", action="store_true")
    parser.add_argument(
        "--ladder-interval-minutes",
        type=int,
        default=120,
        help="only refresh the ladder if its snapshot is older than this (default: 120)",
    )
    parser.add_argument(
        "--scrape-while-playing",
        action="store_true",
        help="allow the full character-sheet scrape while PoE2 runs (not recommended)",
    )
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

    rival_payload = None
    taste_payload = None
    if not args.skip_ninja:
        allow_list = not args.no_list_while_playing
        rival_payload = fetch_ninja_payload(
            args.ninja_url,
            args.ninja_json,
            skip_if_playing=not args.scrape_while_playing,
            allow_list_while_playing=allow_list,
            verbose=args.verbose,
            label="4lfalfa",
        )
        taste_payload = fetch_ninja_payload(
            args.taste_ninja_url,
            args.taste_ninja_json,
            skip_if_playing=not args.scrape_while_playing,
            allow_list_while_playing=allow_list,
            verbose=args.verbose,
            label="d3nd3",
        )

    if rival_payload:
        changed = (
            apply_player_profile(
                snapshot,
                rival_payload,
                args.ninja_url,
                "drevakthar",
                "4lfalfa#4706",
                "4lfalfa",
                args.verbose,
            )
            or changed
        )
    if taste_payload:
        changed = (
            apply_player_profile(
                snapshot,
                taste_payload,
                args.taste_ninja_url,
                "taste",
                "d3nd3#3053",
                "d3nd3",
                args.verbose,
            )
            or changed
        )
        changed = refresh_derived(snapshot) or changed
    elif not args.skip_ninja:
        refresh_derived(snapshot)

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
        "subtitle": "Current characters, rosters, builds, and equipment for two Hardcore SSF accounts.",
        "sourceNote": (
            "Both accounts come entirely from their public poe.ninja profiles (4lfalfa-4706 and "
            "d3nd3-3053): current (last-logged-in) character, rosters, classes, stats, skill groups, "
            "equipped items, and dead/deleted-character status inferred from non-HC SSF Conquerors rows, poe.ninja's deletable flag, or removal from the roster. "
            "The Pi tracker records poe.ninja observations over time for Race Graphs. Ladder numbers "
            "are a snapshot of the public PoE2 ladder (top 1000)."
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
    meta["generatedBy"] = "poe.ninja profiles + official ladder snapshot (auto-sync)"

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
