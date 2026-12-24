#!/usr/bin/env bash
# 24/7 progress poller for the Raspberry Pi 4 (or any always-on Linux box).
#
# Cron example (every 5 minutes):
#   */5 * * * * /home/pi/poe-hc-track/scripts/pi_track.sh
#
# It polls the lightweight poe.ninja profile JSON, writes event-sourced
# progress history to local SQLite, and pushes data/progress.json only when a
# meaningful change event happens (level-up, ascension, current switch, roster
# change, or suspected death).

set -euo pipefail

export HOME="${HOME:-/home/pi}"
REPO="${POE_TRACK_REPO:-$HOME/poe-hc-track}"
STATE="${POE_TRACK_STATE:-$HOME/poe-tracker}"
LOG="$STATE/tracker.log"

mkdir -p "$STATE"

# Avoid overlapping runs (slow git push / network hiccup).
exec 9>/tmp/poe-progress-tracker.lock
if ! flock -n 9; then
  exit 0
fi

# Keep the Pi log small.
if [ -f "$LOG" ] && [ "$(stat -c%s "$LOG")" -gt 1048576 ]; then
  tail -n 1000 "$LOG" > "$LOG.tmp"
  mv "$LOG.tmp" "$LOG"
fi

{
  echo "=== $(date -u +%FT%TZ) progress poll ==="
  nice -n 10 /usr/bin/python3 "$REPO/scripts/track_progress.py" \
    --db "$STATE/progress.sqlite3" \
    --export "$REPO/data/progress.json" \
    --poll-interval-minutes 5 \
    --git-push \
    --repo "$REPO" \
    --verbose
  "$REPO/scripts/publish_pages.sh"
} >> "$LOG" 2>&1
