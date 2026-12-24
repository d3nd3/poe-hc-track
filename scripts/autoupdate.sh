#!/usr/bin/env bash
# Refresh the tracker every 30 minutes and push data/snapshot.json.
#
# Installed as a cron job:
#   */30 * * * * /home/dinda/poe_alf_fun/scripts/autoupdate.sh
#
# Safety:
#   * poe.ninja scraping is headless-only; while PoE2 runs it only refreshes the
#     profile list (no character sheet), with nice 19 and no GPU
#   * the ladder fetch is tiny and safe during play
#   * nice keeps the refresh below the game's scheduling priority

set -euo pipefail

export HOME="/home/dinda"
export PATH="/usr/local/bin:/usr/bin:/bin"

ROOT="/home/dinda/poe_alf_fun"
cd "$ROOT"

STATE="$HOME/.local/state/poe-hc-track"
mkdir -p "$STATE"
LOG="$STATE/autoupdate.log"

# Keep the log from growing forever.
if [ -f "$LOG" ] && [ "$(stat -c%s "$LOG")" -gt 2097152 ]; then
  tail -n 2000 "$LOG" > "$LOG.tmp"
  mv "$LOG.tmp" "$LOG"
fi

# Never overlap a manual run with the cron run.
exec 9>/tmp/poe-hc-track-autoupdate.lock
if ! flock -n 9; then
  echo "$(date -u +%FT%TZ) another refresh is already running" >> "$LOG"
  exit 0
fi

{
  echo "=== $(date -u +%FT%TZ) auto-refresh ==="
  nice -n 10 python3 scripts/refresh_snapshot.py --push --verbose
  scripts/publish_pages.sh
} >> "$LOG" 2>&1
