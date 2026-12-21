# The Wraeclast Deathwatch

[![Deploy to GitHub Pages](https://github.com/d3nd3/poe-hc-track/actions/workflows/pages.yml/badge.svg)](https://github.com/d3nd3/poe-hc-track/actions/workflows/pages.yml)

**Live site:** <https://d3nd3.github.io/poe-hc-track/>

A static, GitHub Pages–friendly comparison site for two Hardcore SSF accounts in
Path of Exile 2's **Conquerors of Wraeclast** league:

- **4lfalfa#4706** — rival account (Drevakthar's characters). Public poe.ninja profile:
  <https://poe.ninja/poe2/profile/4lfalfa-4706>
- **d3nd3#3053** — the local account, verified and connected on poe.ninja:
  <https://poe.ninja/poe2/profile/d3nd3-3053>. Its local run history, areas, and
  confirmed deaths are recovered from the PoE2 client log.

Each side defaults to the account's **current character** — poe.ninja's
`isCurrent` ★ row, i.e. the character last logged into — ahead of higher-level
bench characters. The site compares current character level, deaths, attempts,
current area, builds, gem groups, and equipment, and keeps a full roster and
casualty ledger in horizontal tabs. The **Race Graphs** tab lets you pick any
d3nd3 league run (from full Client.txt level histories) or any 4lfalfa roster
character (from Pi observations) and compare it against the other account's
current character. The default look is a soft warm-paper “Daylight” theme with
a calm “Dusk” dark toggle in the header. It is a fan project, not affiliated
with Grinding Gear Games.

## Run it locally

No build step. Any static file server works:

```bash
cd poe_alf_fun
python3 -m http.server 8000
# open http://localhost:8000
```

Opening `index.html` directly with `file://` will block the `fetch()` of
`data/snapshot.json`; use a server.

## What's real

| Data | Source | Status |
| --- | --- | --- |
| Current character for both accounts (`isCurrent` ★) | public poe.ninja profiles `4lfalfa-4706` and `d3nd3-3053` | confirmed |
| Both accounts' rosters, classes, stats, gem groups, equipped items, flasks, and PoB codes | public poe.ninja character models (current character fetched in full) | confirmed |
| Local account level-ups (including ascendancy labels), areas, confirmed deaths, and graveyard | local `Client.txt` | confirmed |
| Local account living characters in the current league | verified poe.ninja profile `d3nd3-3053` | confirmed |
| 4lfalfa's dead characters | characters no longer in HC SSF (sitting in SSF Conquerors) — HC characters only move there on death; a stale same-name HC row left by poe.ninja is superseded by the character's newer SSF row | confirmed by league status |
| Level-up history for 4lfalfa | not exposed by poe.ninja | unknown |
| All-time character count before this league | not exposed by poe.ninja | unknown |
| Ladder snapshot | public PoE2 HC SSF ladder snapshot (top 1,000) | snapshot |

The site deliberately does not invent 4lfalfa's level-up timeline, and it
treats an account's current character as poe.ninja's last-logged-in star rather
than simply the highest-level character on the roster. poe.ninja's profile JSON
can also keep a stale pre-death HC row beside the same character's post-death
SSF Conquerors row; the sync collapses those same-name rows when the non-HC
row is at the same/higher level or has a newer timestamp, so the stale HC row
is never shown as alive or double-counted as an extra character.

## Deploy

The live site is deployed from this repository by
`.github/workflows/pages.yml`:

<https://d3nd3.github.io/poe-hc-track/>

Pages is configured with **Settings → Pages → Build and deployment → Source:
GitHub Actions**. Every push to `main` (or a manual workflow run) republishes the
site. No build step; the artifact is the repository root.

If you fork this, enable Pages for your fork and point the badge/live links at
your own repository.

## Auto-sync (every 30 minutes)

The tracker is refreshed by a local cron job:

```cron
*/30 * * * * /home/dinda/poe_alf_fun/scripts/autoupdate.sh
```

What it does on each run:

1. Reads `Client.txt` and updates the local account's level, area, active
   clock, confirmed deaths, and graveyard. Level lines with ascendancy labels
   such as `(Titan)` or `(Disciple of Varashta)` are parsed too.
2. Refreshes the public HC SSF ladder if the existing snapshot is more than two
   hours old.
3. Refreshes both public poe.ninja profiles (`4lfalfa-4706` and `d3nd3-3053`).
   While the game is active it only refreshes the lightweight profile JSON
   lists (roster, classes, levels, and `isCurrent` ★); when the game is closed
   it also fetches the current characters' full sheets, equipped inventories,
   gem groups, and Path of Building codes. The current character is always the
   one poe.ninja marks `isCurrent`, not the highest-level roster entry.
4. Commits and pushes `data/snapshot.json` if anything meaningful changed.
   That push triggers the GitHub Pages workflow.

Safety rails:

- The poe.ninja browser is **headless-only**. It does not open a window. This
  matters when the player is in a hardcore fight.
- While a `PathOfExile*.exe` process is running, the tracker only refreshes the
  poe.ninja **profile list** for both accounts — a headless check with no
  window and no GPU — to keep rosters, classes, levels, and the current
  (`isCurrent` ★) character fresh. The full character-sheet and model scrape
  waits until the game is closed.
- As a second safety net, if `Client.txt` was written in the last 10 minutes,
  it also stays in list-only mode. The log is the game's heartbeat.
- The refresh runs at `nice 10`, and the headless browser also runs with
  `--disable-gpu`. Use `--no-list-while-playing` to disable even the list check
  while PoE2 is active.
- A `flock` lock prevents overlapping runs.

The log lives outside the repo:

```
~/.local/state/poe-hc-track/autoupdate.log
```

To stop the automation:

```bash
crontab -e   # remove the autoupdate.sh line
```

To run it by hand:

```bash
/home/dinda/poe_alf_fun/scripts/autoupdate.sh
# or, without committing/pushing:
python3 scripts/refresh_snapshot.py --verbose
```

### Active clock

`Client.txt` has no `/played` counter, so the site reports an **active clock**
estimated from level-up and area-change events. Gaps longer than 30 minutes are
treated as breaks and capped. The wall-clock time is still shown separately in
the chart callout; it includes the long nap.

## Refreshing the data manually

### Ladder snapshot

```bash
python3 scripts/refresh_ladder.py
```

This fetches the public PoE2 ladder for the league named in
`data/snapshot.json`, recomputes the top-1,000 stats, and writes the `ladder`
object back. It updates `ladder.generatedAt` only; the character snapshot time
is left alone.

Useful flags:

```bash
python3 scripts/refresh_ladder.py --dry-run
python3 scripts/refresh_ladder.py --league "HC SSF Conquerors of Wraeclast"
```

### Local character log

```bash
python3 scripts/parse_client_log.py --character a_question_of_taste
```

Prints a JSON extract of level-ups, deaths, areas, and a pace summary. The
default log path is the Steam/Proton path used on this machine:

```
~/.steam/steam/steamapps/common/Path of Exile 2/logs/Client.txt
```

Override it with `--log /path/to/Client.txt`. The timestamps in the log are
local time; on this machine they match UTC, which is what the site uses.

### poe.ninja profiles

Both profiles are scraped with the same headless script. It first captures the
profile's character API JSON, which carries poe.ninja's `className`, roster,
`updated` timestamp, and `isCurrent` ★ flag. The default shown character is the
one marked current (the account's last logged-in character); highest level is
only a fallback for old payloads. It then opens that current character in a
**fresh headless browser** — a same-page jump from the profile table triggers
Cloudflare's challenge. While the character page loads, it also captures the
poe.ninja `/model/` response, which contains the exact items, flasks, mods, gem
groups, and Path of Building export.

The local `d3nd3-3053` profile is merged with `Client.txt`; the local log still
supplies level history, areas, confirmed deaths, and the graveyard. If a sheet
goes stale, refresh it on poe.ninja; the auto-sync picks it up when PoE2 is
closed. When the current character changes, old sheet/gear details are cleared
so another character's items are never shown.

The updater writes `class`, `sheet`, `sheetFetchedAt`, `gear`, `gearFetchedAt`,
`skillGroups`, `profileUpdatedAt`, `build`, `characters` (the full roster with
`current`, `status`, and `confirmed` flags), and `notes`. To import saved
scrapes without launching a browser:

```bash
# 4lfalfa scrape (4lfalfa-4706) and verified d3nd3 scrape (d3nd3-3053)
node scripts/scrape_ninja.mjs https://poe.ninja/poe2/profile/4lfalfa-4706 > /tmp/ninja-rival.json
node scripts/scrape_ninja.mjs https://poe.ninja/poe2/profile/d3nd3-3053 > /tmp/ninja-taste.json
python3 scripts/refresh_snapshot.py \
  --ninja-json /tmp/ninja-rival.json \
  --taste-ninja-json /tmp/ninja-taste.json
```

Use `--taste-ninja-url` / `--ninja-url` to point either side at another profile,
and `--list-only` on the scraper for the lightweight roster/current-character
JSON without the character sheet and model.

The rendering code picks up any of those fields automatically. If a field is
missing, the UI shows a deliberate blank rather than a fake number.

## 24/7 Raspberry Pi progress tracker

The lightweight 24/7 poller runs on `pi4` (Raspberry Pi 4, Debian aarch64) in
`/home/pi/poe-hc-track`, driven by cron every five minutes through
`scripts/pi_track.sh`. It uses only Python's standard library and the public
poe.ninja profile JSON; the heavier full-sheet/model scrape stays on the
desktop PC when the game is closed.

Each poll puts a fresh Unix-seconds value in the poe.ninja path
(`/poe2/api/profile/characters/<slug>/<version>`) and sends `Cache-Control:
no-cache`. poe.ninja serves this JSON with `Cache-Control: public,
max-age=86400`, so the old fixed `/3` path was answered from Cloudflare's
cache for hours and several level-ups were collapsed into one later snapshot.
Cache-busted requests miss that edge cache and pick up the current poe.ninja
profile state as soon as poe.ninja publishes it. (poe.ninja only exposes the
current level, not an event stream, so polling still samples its published
roster; d3nd3's exact per-level history comes from Client.txt.)

How it stores history without exploding in size:

1. **Every poll:** fetch both profiles, diff the normalized rosters, and keep
   only the latest state per account in SQLite
   (`/home/pi/poe-tracker/progress.sqlite3`). Unchanged polls write nothing to
   the website and make no git commit.
2. **Only on a meaningful change:** append one event row and one compact
   roster snapshot (character name, level, class, league, current flag — about
   1–2 KB). Event types are `level_up`, `ascended`, `current_changed`,
   `character_seen`, `character_removed`, `character_died`,
   `level_correction`, and `tracker_started`.
3. **Never per poll:** Path of Building exports, item mods, icons, or full
   gear snapshots. The compact snapshots make level-up-triggered history cheap
   while still letting Race Graphs plot future 4lfalfa level-ups observed
   over time. Rival pace on Race Graphs is shown as **Observed pace** over the
   wall-clock span between Pi observations — not capped-gap active time, which
   would turn sparse observations into an inflated levels/hour figure.
4. When new events exist, the Pi exports `data/progress.json` and commits/pushes
   just that file. The website reads it for the Pi tracker chip, the events
   feed in the Data tab, and future tracked points on Race Graphs.

Manual run on the Pi:

```bash
ssh pi4
/home/pi/poe-hc-track/scripts/pi_track.sh
tail -40 /home/pi/poe-tracker/tracker.log
```

Cron line installed for `pi`:

```cron
*/5 * * * * /home/pi/poe-hc-track/scripts/pi_track.sh
```

On a fresh Pi:

```bash
ssh pi4
git clone git@github.com:d3nd3/poe-hc-track.git ~/poe-hc-track
crontab -e   # add the */5 line above
```

The DB stays outside the repo and is bootstrapped automatically from an
existing `data/progress.json` on first run, so no initial observation is
duplicated. An event roughly every level-up or roster change means well under
a megabyte of site JSON per league; the SQLite file stays similarly tiny.

## The poe.ninja connection

**Connected.** The local account is verified and has access to poe.ninja at
<https://poe.ninja/poe2/profile/d3nd3-3053>. Read-only OAuth lasts 90 days and
can be revoked at any time; no password is shared.

Both accounts now supply their current character (`isCurrent` ★), roster,
class, stats, gem groups, equipped items, flasks, and Path of Building code.
The local `Client.txt` remains the source for d3nd3's level-up history, areas,
confirmed league deaths, and graveyard, and the two sources are merged by the
auto-sync. When the current character changes, stale sheet/gear details from
the previous character are cleared until the next full (game-closed) model
fetch fills the new current character.

## Files

```
index.html                    the page
assets/css/style.css          the whole look
assets/js/app.js              data loading, tabs, charts, clocks
assets/img/*.webp             class portraits from the official PoE2 site
data/snapshot.json            the single source of truth
data/progress.json            event-sourced 24/7 Pi tracker export
scripts/parse_client_log.py   local log extractor
scripts/refresh_ladder.py     ladder snapshot refresher
scripts/refresh_snapshot.py   combined local + ninja + ladder updater
scripts/scrape_ninja.mjs      headless poe.ninja character-list scraper
scripts/track_progress.py     lightweight 24/7 progress poller + SQLite event log
scripts/pi_track.sh           Pi cron wrapper (flock, log, git push on change)
scripts/autoupdate.sh         cron wrapper (lock, log, push)
package.json                  Playwright dependency for the scraper
.github/workflows/pages.yml   GitHub Pages deployment
```

The scraper needs Node and Playwright:

```bash
npm install
```

The browser binary is already in `~/.cache/ms-playwright` on the tracker PC. On
a fresh machine, `npx playwright install chromium` will fetch it.

## Privacy

No analytics, no cookies, no third-party scripts except Google Fonts. The site
is static and reads one JSON file. The only external links are to poe.ninja,
pathofexile.com, and the official class art CDN.
