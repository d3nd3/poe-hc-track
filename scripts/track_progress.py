#!/usr/bin/env python3
"""24/7 lightweight poe.ninja progress tracker.

Designed to run every few minutes on a Raspberry Pi (or any always-on box).
It polls the public poe.ninja profile JSON for both accounts, diffs the roster,
and records compact event-sourced history in SQLite plus a tiny static JSON
export (`data/progress.json`) for the website.

What is stored:
  * one latest state per account (no growing snapshot every poll)
  * one snapshots row per change event — compact character roster only, no
    Path of Building codes or item text
  * one events row per meaningful change: level_up, ascended, current_changed,
    character_seen, character_removed, character_died, level_correction,
    tracker_started

This makes level-up-triggered snapshots cheap: a few hundred bytes per event
and no writes to the website data at all on unchanged polls.
"""

from __future__ import annotations

import argparse
import json
import os
import sqlite3
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from profile_status import canonicalize_character_rows

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_EXPORT = ROOT / "data" / "progress.json"
DEFAULT_DB = Path.home() / ".local" / "state" / "poe-hc-track" / "progress.sqlite3"
# poe.ninja serves the profile JSON with `Cache-Control: public, max-age=86400`;
# a fixed path version (previously `/3`) stays a Cloudflare cache HIT for hours
# and collapses multiple level-ups into one later snapshot. Put a fresh Unix
# timestamp in the path on every poll so each request misses the CDN cache.
NINJA_API = "https://poe.ninja/poe2/api/profile/characters/{slug}/{version}"
DEFAULT_ACCOUNTS = {
    "rival": {"slug": "4lfalfa-4706", "label": "4lfalfa"},
    "taste": {"slug": "d3nd3-3053", "label": "d3nd3"},
}
BASE_CLASSES = {
    "Sorceress",
    "Monk",
    "Warrior",
    "Ranger",
    "Witch",
    "Mercenary",
    "Huntress",
    "Druid",
    "Duelist",
    "Shadow",
}


def utc_now() -> datetime:
    return datetime.now(timezone.utc).replace(microsecond=0)


def iso_z(value: datetime) -> str:
    return value.astimezone(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def fetch_profile(slug: str, timeout: float = 20.0) -> list[dict]:
    # Cache-busting path version (Unix seconds fits poe.ninja's integer route).
    url = NINJA_API.format(slug=slug, version=int(time.time()))
    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": "poe-hc-track-progress/1.0 (+https://d3nd3.github.io/poe-hc-track/)",
            "Accept": "application/json",
            "Cache-Control": "no-cache",
            "Pragma": "no-cache",
        },
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        payload = json.load(response)
    if not isinstance(payload, list):
        raise ValueError(f"unexpected payload from {url}")
    return normalize_characters(payload)


def normalize_characters(items: list[dict]) -> list[dict]:
    characters = []
    for item in items:
        if not isinstance(item, dict) or not item.get("name"):
            continue
        league_slug = item.get("leagueUrl") or ""
        league = item.get("league") or (
            "HC SSF Conquerors of Wraeclast"
            if "hcssf" in league_slug.lower()
            else "SSF Conquerors of Wraeclast"
        )
        hc = ("HC SSF" in league) or ("hcssf" in league_slug.lower())
        eligibility = item.get("eligibility")
        skills = [
            skill.get("name")
            for skill in (item.get("skills") or [])
            if isinstance(skill, dict) and skill.get("name")
        ]
        characters.append(
            {
                "key": f"{league_slug}:{item['name']}",
                "name": item["name"],
                "level": item.get("level"),
                "class": item.get("className") or None,
                "current": bool(item.get("isCurrent")),
                "hc": hc,
                "league": league,
                "leagueSlug": league_slug,
                "updated": item.get("updated") or None,
                "eligibility": eligibility.get("type") if isinstance(eligibility, dict) else None,
                "deletable": bool(item.get("deletable")),
                "skills": skills,
            }
        )
    # poe.ninja can retain a stale HC row for a character that died and moved
    # to SSF Conquerors. Collapse same-name rows so the dead SSF row supersedes
    # the stale HC tombstone instead of counting the character as alive.
    characters = canonicalize_character_rows(characters)
    characters.sort(key=lambda c: (c.get("leagueSlug") or "", c.get("name") or "", c.get("level") or 0))
    return characters


def current_of(characters: list[dict]) -> dict | None:
    current = next((c for c in characters if c.get("current")), None)
    if current:
        return current
    pool = [c for c in characters if c.get("hc")] or characters
    if not pool:
        return None
    return sorted(pool, key=lambda c: c.get("level") or 0, reverse=True)[0]


def public_character(character: dict | None) -> dict | None:
    if not character:
        return None
    return {
        "key": character.get("key"),
        "name": character.get("name"),
        "level": character.get("level"),
        "class": character.get("class"),
        "current": bool(character.get("current")),
        "hc": bool(character.get("hc")),
        "league": character.get("league"),
        "leagueSlug": character.get("leagueSlug"),
        "updated": character.get("updated"),
        "deletable": bool(character.get("deletable")),
    }


def compact_snapshot(characters: list[dict], at: str) -> dict:
    current = current_of(characters)
    return {
        "at": at,
        "current": public_character(current),
        "characters": [
            {
                "name": c.get("name"),
                "level": c.get("level"),
                "class": c.get("class"),
                "league": c.get("league"),
                "leagueSlug": c.get("leagueSlug"),
                "hc": bool(c.get("hc")),
                "current": bool(c.get("current")),
                "deletable": bool(c.get("deletable")),
                "status": "dead" if (not c.get("hc") or c.get("deletable")) else "alive",
            }
            for c in characters
        ],
    }


class ProgressStore:
    def __init__(self, db_path: Path, accounts: dict, poll_interval: int):
        self.db_path = db_path
        self.accounts = accounts
        self.poll_interval = poll_interval
        db_path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(str(db_path))
        self.conn.row_factory = sqlite3.Row
        self._init_schema()

    def close(self) -> None:
        self.conn.close()

    def _init_schema(self) -> None:
        self.conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS account_state (
                account TEXT PRIMARY KEY,
                state_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS snapshots (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                at TEXT NOT NULL,
                account TEXT NOT NULL,
                trigger TEXT NOT NULL,
                current_json TEXT,
                characters_json TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                at TEXT NOT NULL,
                account TEXT NOT NULL,
                type TEXT NOT NULL,
                character TEXT,
                league TEXT,
                level INTEGER,
                previous_level INTEGER,
                class TEXT,
                summary TEXT NOT NULL,
                snapshot_id INTEGER
            );
            CREATE TABLE IF NOT EXISTS characters (
                account TEXT NOT NULL,
                char_key TEXT NOT NULL,
                name TEXT NOT NULL,
                league TEXT,
                league_slug TEXT,
                first_seen TEXT NOT NULL,
                last_seen TEXT NOT NULL,
                first_level INTEGER,
                last_level INTEGER,
                last_class TEXT,
                status TEXT,
                current_seen INTEGER NOT NULL DEFAULT 0,
                updated TEXT,
                PRIMARY KEY (account, char_key)
            );
            """
        )
        self.conn.commit()

    def meta_get(self, key: str, default: str | None = None) -> str | None:
        row = self.conn.execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()
        return row["value"] if row else default

    def meta_set(self, key: str, value: str) -> None:
        self.conn.execute(
            "INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, value),
        )

    def is_empty(self) -> bool:
        return self.meta_get("started_at") is None and self.conn.execute("SELECT COUNT(*) AS n FROM account_state").fetchone()["n"] == 0

    def get_state(self, account: str) -> list[dict] | None:
        row = self.conn.execute(
            "SELECT state_json FROM account_state WHERE account = ?", (account,)
        ).fetchone()
        if not row:
            return None
        try:
            state = json.loads(row["state_json"])
            return state if isinstance(state, list) else None
        except ValueError:
            return None

    def set_state(self, account: str, characters: list[dict], at: str) -> None:
        self.conn.execute(
            """
            INSERT INTO account_state(account, state_json, updated_at)
            VALUES(?, ?, ?)
            ON CONFLICT(account) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at
            """,
            (account, json.dumps(characters, separators=(",", ":")), at),
        )

    def insert_snapshot(self, at: str, account: str, trigger: str, snapshot: dict, snapshot_id: int | None = None) -> int:
        current_json = json.dumps(snapshot.get("current"), separators=(",", ":"))
        characters_json = json.dumps(snapshot.get("characters") or [], separators=(",", ":"))
        if snapshot_id is not None:
            self.conn.execute(
                "INSERT OR REPLACE INTO snapshots(id, at, account, trigger, current_json, characters_json) VALUES(?,?,?,?,?,?)",
                (snapshot_id, at, account, trigger, current_json, characters_json),
            )
            return snapshot_id
        cursor = self.conn.execute(
            "INSERT INTO snapshots(at, account, trigger, current_json, characters_json) VALUES(?,?,?,?,?)",
            (at, account, trigger, current_json, characters_json),
        )
        return int(cursor.lastrowid)

    def insert_event(self, event: dict, event_id: int | None = None) -> int:
        columns = (
            "id", "at", "account", "type", "character", "league", "level",
            "previous_level", "class", "summary", "snapshot_id",
        )
        values = [event_id] + [event.get(col) for col in columns[1:]]
        if event_id is not None:
            self.conn.execute(
                f"INSERT OR REPLACE INTO events({', '.join(columns)}) VALUES({', '.join(['?'] * len(columns))})",
                values,
            )
            return event_id
        cursor = self.conn.execute(
            f"INSERT INTO events({', '.join(columns[1:])}) VALUES({', '.join(['?'] * len(columns[1:]))})",
            values[1:],
        )
        return int(cursor.lastrowid)

    def upsert_character(self, account: str, character: dict, at: str, status_override: str | None = None) -> None:
        key = character.get("key") or f"{character.get('leagueSlug') or ''}:{character.get('name')}"
        hc = bool(character.get("hc"))
        dead = (not hc) or bool(character.get("deletable"))
        status = status_override or ("dead" if dead else "alive")
        existing = self.conn.execute(
            "SELECT first_seen, first_level, current_seen FROM characters WHERE account = ? AND char_key = ?",
            (account, key),
        ).fetchone()
        if existing:
            self.conn.execute(
                """
                UPDATE characters
                SET name = ?, league = ?, league_slug = ?, last_seen = ?, last_level = ?,
                    last_class = ?, status = ?, current_seen = MAX(current_seen, ?), updated = ?
                WHERE account = ? AND char_key = ?
                """,
                (
                    character.get("name"), character.get("league"), character.get("leagueSlug"), at,
                    character.get("level"), character.get("class"), status,
                    1 if character.get("current") else 0, character.get("updated"), account, key,
                ),
            )
        else:
            self.conn.execute(
                """
                INSERT INTO characters(account, char_key, name, league, league_slug, first_seen, last_seen,
                    first_level, last_level, last_class, status, current_seen, updated)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
                """,
                (
                    account, key, character.get("name") or "", character.get("league"), character.get("leagueSlug"),
                    at, at, character.get("level"), character.get("level"), character.get("class"), status,
                    1 if character.get("current") else 0, character.get("updated"),
                ),
            )

    def mark_missing(self, account: str, key: str, at: str, status: str) -> None:
        self.conn.execute(
            "UPDATE characters SET status = ?, last_seen = last_seen, updated = updated WHERE account = ? AND char_key = ?",
            (status, account, key),
        )

    def bootstrap_from_export(self, export_path: Path) -> bool:
        if not export_path.exists():
            return False
        try:
            payload = json.loads(export_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return False
        if payload.get("version") != 1:
            return False
        accounts = payload.get("accounts") or {}
        if not any(isinstance(accounts.get(name), list) for name in self.accounts):
            return False
        tracker = payload.get("tracker") or {}
        self.meta_set("started_at", tracker.get("startedAt") or payload.get("generatedAt") or iso_z(utc_now()))
        self.meta_set("poll_count", str(int(tracker.get("pollCount") or 0)))
        self.meta_set("last_poll_at", tracker.get("lastCheckedAt") or payload.get("generatedAt") or iso_z(utc_now()))
        self.meta_set("last_change_at", payload.get("generatedAt") or iso_z(utc_now()))
        for name in self.accounts:
            characters = accounts.get(name)
            if isinstance(characters, list):
                self.set_state(name, characters, payload.get("generatedAt") or iso_z(utc_now()))
        for snapshot in payload.get("snapshots") or []:
            try:
                snapshot_id = int(snapshot.get("id"))
            except (TypeError, ValueError):
                snapshot_id = None
            self.insert_snapshot(
                snapshot.get("at") or payload.get("generatedAt") or iso_z(utc_now()),
                snapshot.get("account") or "system",
                snapshot.get("trigger") or "imported",
                {"current": snapshot.get("current"), "characters": snapshot.get("characters") or []},
                snapshot_id,
            )
        for event in payload.get("events") or []:
            try:
                event_id = int(event.get("id"))
            except (TypeError, ValueError):
                event_id = None
            self.insert_event(
                {
                    **event,
                    "previous_level": event.get("previous_level", event.get("previousLevel")),
                    "snapshot_id": event.get("snapshotId", event.get("snapshot_id")),
                },
                event_id,
            )
        for row in payload.get("characters") or []:
            account = row.get("account")
            if account not in self.accounts:
                continue
            key = row.get("key") or f"{row.get('leagueSlug') or ''}:{row.get('name')}"
            first_seen = row.get("firstSeen") or payload.get("generatedAt") or iso_z(utc_now())
            last_seen = row.get("lastSeen") or first_seen
            existing = self.conn.execute(
                "SELECT 1 FROM characters WHERE account = ? AND char_key = ?", (account, key)
            ).fetchone()
            if existing:
                continue
            self.conn.execute(
                """
                INSERT INTO characters(account, char_key, name, league, league_slug, first_seen, last_seen,
                    first_level, last_level, last_class, status, current_seen, updated)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
                """,
                (
                    account, key, row.get("name") or "", row.get("league"), row.get("leagueSlug"),
                    first_seen, last_seen, row.get("firstLevel", row.get("level")),
                    row.get("lastLevel", row.get("level")), row.get("lastClass", row.get("class")),
                    row.get("status") or "alive", 1 if row.get("currentSeen") else 0, row.get("updated"),
                ),
            )
        self.conn.commit()
        return True


def detect_events(account: str, label: str, prev: list[dict], now: list[dict], at: str) -> tuple[list[dict], dict[str, str]]:
    """Compare previous and current normalized rosters.

    Returns (events, missing_status_by_key). Each event has keys matching the
    events table; snapshot_id is filled by the caller for save-worthy events.
    """
    events: list[dict] = []
    prev_by_key = {c["key"]: c for c in prev}
    now_by_key = {c["key"]: c for c in now}
    prev_current = next((c for c in prev if c.get("current")), None)
    now_current = next((c for c in now if c.get("current")), None)
    missing_status: dict[str, str] = {}
    migrated_names: set[str] = set()

    # Disappeared characters. If a same-named character now sits in SSF
    # Conquerors (the non-HC parent league), infer a hardcore death.
    for key, old in prev_by_key.items():
        if key in now_by_key:
            continue
        replacement = next(
            (
                c
                for c in now
                if c.get("name") == old.get("name")
                and c.get("leagueSlug") != old.get("leagueSlug")
                and old.get("hc")
                and not c.get("hc")
            ),
            None,
        )
        if replacement:
            migrated_names.add(old.get("name") or "")
            missing_status[key] = "dead"
            events.append(
                {
                    "at": at,
                    "account": account,
                    "type": "character_died",
                    "character": old.get("name"),
                    "league": old.get("league"),
                    "level": old.get("level"),
                    "previous_level": old.get("level"),
                    "class": old.get("class"),
                    "summary": (
                        f"{old.get('name')} is no longer in HC SSF and now sits in {replacement.get('league')} — "
                        f"hardcore death (Lv {old.get('level')} {old.get('class') or 'Class unknown'})"
                    ),
                    "save_snapshot": True,
                }
            )
        elif old.get("hc") and not old.get("deletable"):
            # A hardcore character cannot leave the roster alive. If it dies
            # and is deleted before the next poll, treat the disappearance as
            # a death instead of leaving a stale "alive" entry behind.
            missing_status[key] = "dead"
            events.append(
                {
                    "at": at,
                    "account": account,
                    "type": "character_died",
                    "character": old.get("name"),
                    "league": old.get("league"),
                    "level": old.get("level"),
                    "previous_level": old.get("level"),
                    "class": old.get("class"),
                    "summary": (
                        f"{old.get('name')} left the HC SSF roster "
                        f"(deleted or died at Lv {old.get('level')} {old.get('class') or 'Class unknown'})"
                    ),
                    "save_snapshot": True,
                }
            )
        else:
            missing_status[key] = "dead"
            events.append(
                {
                    "at": at,
                    "account": account,
                    "type": "character_removed",
                    "character": old.get("name"),
                    "league": old.get("league"),
                    "level": old.get("level"),
                    "previous_level": old.get("level"),
                    "class": old.get("class"),
                    "summary": (
                        f"{old.get('name')} is no longer in the {label} profile roster "
                        f"(was Lv {old.get('level')} {old.get('class') or 'Class unknown'} in {old.get('league')})"
                    ),
                    "save_snapshot": True,
                }
            )

    # New or changed characters.
    for key, new in now_by_key.items():
        old = prev_by_key.get(key)
        if old is None:
            if new.get("name") in migrated_names:
                continue
            events.append(
                {
                    "at": at,
                    "account": account,
                    "type": "character_seen",
                    "character": new.get("name"),
                    "league": new.get("league"),
                    "level": new.get("level"),
                    "previous_level": None,
                    "class": new.get("class"),
                    "summary": (
                        f"New character in the {label} roster: {new.get('name')} "
                        f"(Lv {new.get('level')} {new.get('class') or 'Class unknown'}, {new.get('league')})"
                    ),
                    "save_snapshot": True,
                }
            )
            continue

        if new.get("hc") and new.get("deletable") and not old.get("deletable"):
            events.append(
                {
                    "at": at,
                    "account": account,
                    "type": "character_died",
                    "character": new.get("name"),
                    "league": new.get("league"),
                    "level": new.get("level"),
                    "previous_level": old.get("level"),
                    "class": new.get("class"),
                    "summary": (
                        f"{new.get('name')} died in HC SSF (Lv {new.get('level')} "
                        f"{new.get('class') or 'Class unknown'}) — poe.ninja marks the character deletable"
                    ),
                    "save_snapshot": True,
                }
            )

        old_level = old.get("level")
        new_level = new.get("level")
        if new_level is not None and old_level is not None:
            if new_level > old_level:
                events.append(
                    {
                        "at": at,
                        "account": account,
                        "type": "level_up",
                        "character": new.get("name"),
                        "league": new.get("league"),
                        "level": new_level,
                        "previous_level": old_level,
                        "class": new.get("class"),
                        "summary": (
                            f"{new.get('name')} reached level {new_level} "
                            f"({new.get('class') or 'Class unknown'})"
                        ),
                        "save_snapshot": True,
                    }
                )
            elif new_level < old_level:
                events.append(
                    {
                        "at": at,
                        "account": account,
                        "type": "level_correction",
                        "character": new.get("name"),
                        "league": new.get("league"),
                        "level": new_level,
                        "previous_level": old_level,
                        "class": new.get("class"),
                        "summary": (
                            f"{new.get('name')} level changed from {old_level} to {new_level} "
                            f"on poe.ninja"
                        ),
                        "save_snapshot": True,
                    }
                )

        old_class = old.get("class")
        new_class = new.get("class")
        if new_class and old_class and new_class != old_class:
            is_ascension = old_class in BASE_CLASSES and new_class not in BASE_CLASSES
            events.append(
                {
                    "at": at,
                    "account": account,
                    "type": "ascended" if is_ascension else "class_changed",
                    "character": new.get("name"),
                    "league": new.get("league"),
                    "level": new.get("level"),
                    "previous_level": old_level,
                    "class": new_class,
                    "summary": (
                        f"{new.get('name')} ascended as {new_class} (Lv {new.get('level')}, was {old_class})"
                        if is_ascension
                        else f"{new.get('name')} class changed from {old_class} to {new_class}"
                    ),
                    "save_snapshot": True,
                }
            )

    # Current character switch.
    prev_key = prev_current.get("key") if prev_current else None
    now_key = now_current.get("key") if now_current else None
    if now_current and prev_key != now_key:
        events.append(
            {
                "at": at,
                "account": account,
                "type": "current_changed",
                "character": now_current.get("name"),
                "league": now_current.get("league"),
                "level": now_current.get("level"),
                "previous_level": prev_current.get("level") if prev_current else None,
                "class": now_current.get("class"),
                "summary": (
                    f"Current character on {label} switched to {now_current.get('name')} "
                    f"(Lv {now_current.get('level')} {now_current.get('class') or 'Class unknown'})"
                ),
                "save_snapshot": True,
            }
        )
    elif prev_current and not now_current:
        events.append(
            {
                "at": at,
                "account": account,
                "type": "current_missing",
                "character": prev_current.get("name"),
                "league": prev_current.get("league"),
                "level": prev_current.get("level"),
                "previous_level": prev_current.get("level"),
                "class": prev_current.get("class"),
                "summary": f"No current character flag found for {label} (previously {prev_current.get('name')})",
                "save_snapshot": True,
            }
        )

    return events, missing_status


def record_account_poll(store: ProgressStore, account: str, label: str, characters: list[dict], at: str) -> bool:
    """Diff and persist one account poll. Returns True if events/state changed."""
    raw_prev = store.get_state(account)
    prev = canonicalize_character_rows(raw_prev) if raw_prev is not None else None
    state_needs_cleanup = raw_prev is not None and prev != raw_prev
    changed = False
    if prev is None:
        snapshot = compact_snapshot(characters, at)
        current = snapshot["current"]
        snap_id = store.insert_snapshot(at, account, "tracker_started", snapshot)
        summary = (
            f"24/7 tracker started for {label}: {len(characters)} characters in roster"
            + (
                f", current {current.get('name')} (Lv {current.get('level')} {current.get('class') or 'Class unknown'})"
                if current
                else ""
            )
        )
        store.insert_event(
            {
                "at": at,
                "account": account,
                "type": "tracker_started",
                "character": current.get("name") if current else None,
                "league": current.get("league") if current else None,
                "level": current.get("level") if current else None,
                "previous_level": None,
                "class": current.get("class") if current else None,
                "summary": summary,
                "snapshot_id": snap_id,
            }
        )
        store.set_state(account, characters, at)
        changed = True
    else:
        events, missing_status = detect_events(account, label, prev, characters, at)
        snapshot_needed = any(event.get("save_snapshot") for event in events)
        snapshot_id = None
        if snapshot_needed:
            trigger = events[0].get("type") if events else "state_change"
            snapshot_id = store.insert_snapshot(at, account, trigger, compact_snapshot(characters, at))
        for event in events:
            payload = {key: value for key, value in event.items() if key != "save_snapshot"}
            if event.get("save_snapshot"):
                payload["snapshot_id"] = snapshot_id
            store.insert_event(payload)
        for key, status in missing_status.items():
            store.mark_missing(account, key, at, status)
        # Only meaningful change events trigger a site export/push. Keep the
        # latest raw state in SQLite on every poll (skills/updated timestamps
        # can move without a level-up, and we do not want to commit for those).
        if events:
            changed = True
        if characters != prev or state_needs_cleanup:
            store.set_state(account, characters, at)

    for character in characters:
        store.upsert_character(account, character, at)
    return changed


def export_payload(store: ProgressStore, export_path: Path, at: str, changed: bool) -> bool:
    existing_text = export_path.read_text(encoding="utf-8") if export_path.exists() else None
    if existing_text is not None and not changed:
        return False

    events_rows = store.conn.execute(
        "SELECT * FROM events ORDER BY id ASC"
    ).fetchall()
    snapshot_rows = store.conn.execute(
        "SELECT * FROM snapshots ORDER BY id ASC"
    ).fetchall()
    character_rows = store.conn.execute(
        "SELECT * FROM characters ORDER BY account ASC, first_seen ASC, name ASC"
    ).fetchall()

    def parse_snapshot_row(row: sqlite3.Row) -> dict:
        try:
            current = json.loads(row["current_json"]) if row["current_json"] else None
        except ValueError:
            current = None
        try:
            chars = json.loads(row["characters_json"])
        except ValueError:
            chars = []
        return {
            "id": row["id"],
            "at": row["at"],
            "account": row["account"],
            "trigger": row["trigger"],
            "current": current,
            "characters": chars,
        }

    snapshots = [parse_snapshot_row(row) for row in snapshot_rows][-150:]
    events = []
    for row in events_rows[-1000:]:
        events.append(
            {
                "id": row["id"],
                "at": row["at"],
                "account": row["account"],
                "type": row["type"],
                "character": row["character"],
                "league": row["league"],
                "level": row["level"],
                "previousLevel": row["previous_level"],
                "class": row["class"],
                "summary": row["summary"],
                "snapshotId": row["snapshot_id"],
            }
        )

    accounts_state = {}
    current_payload = {}
    for name, cfg in store.accounts.items():
        state = store.get_state(name) or []
        accounts_state[name] = state
        current_payload[name] = public_character(current_of(state))

    character_meta = []
    for row in character_rows:
        character_meta.append(
            {
                "account": row["account"],
                "key": row["char_key"],
                "name": row["name"],
                "level": row["last_level"],
                "class": row["last_class"],
                "league": row["league"],
                "leagueSlug": row["league_slug"],
                "firstSeen": row["first_seen"],
                "lastSeen": row["last_seen"],
                "firstLevel": row["first_level"],
                "lastLevel": row["last_level"],
                "lastClass": row["last_class"],
                "status": row["status"],
                "currentSeen": bool(row["current_seen"]),
                "updated": row["updated"],
            }
        )

    started_at = store.meta_get("started_at") or at
    last_event_row = store.conn.execute("SELECT MAX(at) AS at FROM events").fetchone()
    tracker = {
        "version": 1,
        "startedAt": started_at,
        "lastCheckedAt": at,
        "lastChangeAt": store.meta_get("last_change_at") or at,
        "lastEventAt": last_event_row["at"] if last_event_row else None,
        "pollCount": int(store.meta_get("poll_count") or 0),
        "pollIntervalMinutes": store.poll_interval,
        "accounts": {name: cfg["slug"] for name, cfg in store.accounts.items()},
        "eventCount": store.conn.execute("SELECT COUNT(*) AS n FROM events").fetchone()["n"],
        "snapshotCount": store.conn.execute("SELECT COUNT(*) AS n FROM snapshots").fetchone()["n"],
    }
    payload = {
        "version": 1,
        "generatedAt": at,
        "tracker": tracker,
        "current": current_payload,
        "accounts": accounts_state,
        "characters": character_meta,
        "events": events,
        "snapshots": snapshots,
    }
    text = json.dumps(payload, indent=2, ensure_ascii=False) + "\n"
    if text == existing_text:
        return False
    export_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = export_path.with_suffix(export_path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    tmp.replace(export_path)
    return True


def git_publish(repo: Path, export_path: Path, message: str) -> bool:
    env = {
        **os.environ,
        "GIT_SSH_COMMAND": "ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new",
        "GIT_TERMINAL_PROMPT": "0",
    }
    try:
        rel = export_path.resolve().relative_to(repo.resolve())
        subprocess.run(["git", "-C", str(repo), "add", str(rel)], check=True, env=env)
        diff = subprocess.run(
            ["git", "-C", str(repo), "diff", "--cached", "--quiet"], env=env
        )
        if diff.returncode == 0:
            return False
        subprocess.run(["git", "-C", str(repo), "commit", "-m", message], check=True, env=env)
        subprocess.run(["git", "-C", str(repo), "pull", "--rebase", "--autostash"], check=True, env=env)
        subprocess.run(["git", "-C", str(repo), "push"], check=True, env=env)
        return True
    except subprocess.CalledProcessError as exc:
        print(f"Progress git publish failed: {exc}", file=sys.stderr)
        return False


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, default=DEFAULT_DB)
    parser.add_argument("--export", type=Path, default=DEFAULT_EXPORT)
    parser.add_argument("--rival-slug", default=DEFAULT_ACCOUNTS["rival"]["slug"])
    parser.add_argument("--taste-slug", default=DEFAULT_ACCOUNTS["taste"]["slug"])
    parser.add_argument("--poll-interval-minutes", type=int, default=5)
    parser.add_argument("--git-push", action="store_true", help="commit and push the export when it changes")
    parser.add_argument("--repo", type=Path, default=ROOT)
    parser.add_argument("--verbose", action="store_true")
    parser.add_argument("--now", help="override observation time (ISO UTC, for testing)")
    args = parser.parse_args()

    now = datetime.fromisoformat(args.now.replace("Z", "+00:00")) if args.now else utc_now()
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    at = iso_z(now)

    accounts = {
        "rival": {**DEFAULT_ACCOUNTS["rival"], "slug": args.rival_slug},
        "taste": {**DEFAULT_ACCOUNTS["taste"], "slug": args.taste_slug},
    }
    store = ProgressStore(args.db, accounts, args.poll_interval_minutes)
    try:
        created = not args.export.exists()
        bootstrapped = False
        if store.is_empty():
            bootstrapped = store.bootstrap_from_export(args.export)
            if not bootstrapped:
                store.meta_set("started_at", at)
                store.meta_set("started", "1")
        store.meta_set("started", "1")

        changed = False
        fetched_any = False
        for name, cfg in accounts.items():
            label = cfg["label"]
            try:
                characters = fetch_profile(cfg["slug"])
            except (urllib.error.URLError, urllib.error.HTTPError, ValueError, OSError) as exc:
                print(f"Progress fetch failed for {label} ({cfg['slug']}): {exc}", file=sys.stderr)
                continue
            fetched_any = True
            if record_account_poll(store, name, label, characters, at):
                changed = True
            if args.verbose:
                current = current_of(characters)
                print(
                    f"{label}: {len(characters)} roster characters"
                    + (
                        f" · current {current.get('name')} L{current.get('level')} {current.get('class') or ''}"
                        if current
                        else ""
                    )
                )

        poll_count = int(store.meta_get("poll_count") or 0) + (1 if fetched_any else 0)
        store.meta_set("poll_count", str(poll_count))
        store.meta_set("last_poll_at", at)
        if changed or created:
            store.meta_set("last_change_at", at)
        if changed:
            new_events = store.conn.execute(
                "SELECT summary FROM events ORDER BY id DESC LIMIT 5"
            ).fetchall()
            if args.verbose:
                for row in reversed(new_events):
                    print(f"event: {row['summary']}")
        store.conn.commit()

        wrote = export_payload(store, args.export, at, changed or created)
        if args.verbose:
            print(f"export {'updated' if wrote else 'unchanged'}: {args.export}")
        if wrote and args.git_push:
            latest = store.conn.execute(
                "SELECT summary FROM events ORDER BY id DESC LIMIT 1"
            ).fetchone()
            message = "Track progress: " + (latest["summary"] if latest else "update")
            if len(message) > 72:
                message = message[:69] + "..."
            git_publish(args.repo, args.export, message)
            if args.verbose:
                print("pushed progress export")
        return 0
    finally:
        store.close()


if __name__ == "__main__":
    raise SystemExit(main())
