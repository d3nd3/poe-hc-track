#!/usr/bin/env python3
"""Canonicalize poe.ninja profile character rows into real league status.

poe.ninja's profile JSON can keep a stale HC SSF row for a character that has
since died and moved to SSF Conquerors (the non-HC parent league), leaving two
rows with the same name: an older HC snapshot and the newer SSF row. The
non-HC row proves the character left HC SSF. When it is at the same/higher
level, or has a newer/equal ``updated`` timestamp, it supersedes the stale HC
row, which is dropped so the character is counted once and marked deceased.

If a name is later reused for a new HC character that is newer than the old SSF
row (e.g. the old dead character was deleted and a fresh HC character started),
the new HC row is kept alongside the old SSF row instead of being mislabeled
dead.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Callable, Iterable


def _updated_ts(value: Any) -> float:
    if not value or not isinstance(value, str):
        return 0.0
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return 0.0
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.timestamp()


def canonicalize_character_rows(
    items: Iterable[dict],
    *,
    name_key: Callable[[dict], Any] = lambda item: item.get("name"),
    is_hc: Callable[[dict], bool] = lambda item: bool(item.get("hc")),
    level_key: Callable[[dict], Any] = lambda item: item.get("level") or 0,
    updated_key: Callable[[dict], Any] = lambda item: item.get("updated"),
    current_key: Callable[[dict], bool] = lambda item: bool(item.get("current")),
) -> list[dict]:
    """Return rows with stale same-name HC rows collapsed into their SSF death.

    Input order of surviving rows is preserved. Input dicts are not mutated.
    """
    rows: list[tuple[int, dict]] = []
    for index, item in enumerate(items or []):
        if isinstance(item, dict) and name_key(item):
            rows.append((index, item))

    groups: dict[str, list[tuple[int, dict]]] = {}
    order: list[str] = []
    for index, item in rows:
        normalized_name = str(name_key(item)).strip().casefold()
        if normalized_name not in groups:
            groups[normalized_name] = []
            order.append(normalized_name)
        groups[normalized_name].append((index, item))

    def best(pairs: list[tuple[int, dict]]) -> tuple[int, dict]:
        return max(
            pairs,
            key=lambda pair: (
                _updated_ts(updated_key(pair[1])),
                level_key(pair[1]) or 0,
            ),
        )

    def merged_row(chosen: tuple[int, dict], group: list[tuple[int, dict]]) -> tuple[int, dict]:
        chosen_index, chosen_item = chosen
        merged = dict(chosen_item)
        originals = [item for _, item in group]
        if any(current_key(item) for item in originals):
            merged["current"] = True
        if not merged.get("class"):
            fallback_class = next(
                (item.get("class") for item in originals if item.get("class")),
                None,
            )
            if fallback_class:
                merged["class"] = fallback_class
        if not merged.get("skills"):
            fallback_skills = next(
                (item.get("skills") for item in originals if item.get("skills")),
                None,
            )
            if fallback_skills:
                merged["skills"] = list(fallback_skills)
        return chosen_index, merged

    def non_hc_supersedes(non_hc_item: dict, hc_item: dict) -> bool:
        # A currently logged-in HC character is not a stale tombstone, even if
        # an old non-HC row with the same name exists from a previous life.
        if current_key(hc_item) and not current_key(non_hc_item):
            return False
        hc_ts = _updated_ts(updated_key(hc_item))
        ssf_ts = _updated_ts(updated_key(non_hc_item))
        hc_level = level_key(hc_item) or 0
        ssf_level = level_key(non_hc_item) or 0
        if hc_ts and ssf_ts:
            return ssf_ts >= hc_ts
        if ssf_ts and not hc_ts:
            return True
        if hc_ts and not ssf_ts:
            return ssf_level >= hc_level
        return ssf_level >= hc_level

    output: list[dict] = []
    for normalized_name in order:
        group = groups[normalized_name]
        hc_rows = [pair for pair in group if is_hc(pair[1])]
        non_hc_rows = [pair for pair in group if not is_hc(pair[1])]

        if hc_rows and non_hc_rows:
            stale_hc_ids = {
                id(hc_item)
                for _, hc_item in hc_rows
                if any(non_hc_supersedes(other, hc_item) for _, other in non_hc_rows)
            }
            if len(stale_hc_ids) == len(hc_rows):
                # Every HC row was a stale tombstone for this dead character;
                # merge missing metadata (e.g. class) from the group as well.
                replacement = merged_row(best(non_hc_rows), group)
                survivors = [replacement]
            else:
                replacement = merged_row(best(non_hc_rows), non_hc_rows)
                remaining_hc = [
                    pair for pair in hc_rows if id(pair[1]) not in stale_hc_ids
                ]
                survivors = []
                if remaining_hc:
                    survivors.append(merged_row(best(remaining_hc), remaining_hc))
                survivors.append(replacement)
            survivors.sort(key=lambda pair: pair[0])
            output.extend(item for _, item in survivors)
        else:
            chosen = merged_row(best(group), group)
            output.append(chosen[1])

    return output
