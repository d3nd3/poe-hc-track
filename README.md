# The Wraeclast Deathwatch

[![Deploy to GitHub Pages](https://github.com/d3nd3/poe-hc-track/actions/workflows/pages.yml/badge.svg)](https://github.com/d3nd3/poe-hc-track/actions/workflows/pages.yml)

**Live site:** <https://d3nd3.github.io/poe-hc-track/>

A static, GitHub Pages–friendly comparison site for two Hardcore SSF accounts in
Path of Exile 2's **Conquerors of Wraeclast** league:

- **Drevakthar / 4lfalfa#4706** — the rival. Public poe.ninja profile:
  <https://poe.ninja/poe2/profile/4lfalfa-4706>
- **d3nd3#3053** — the local account, verified and connected on poe.ninja:
  <https://poe.ninja/poe2/profile/d3nd3-3053>. Its local run history, areas, and
  confirmed deaths are recovered from the PoE2 client log.

Each side defaults to the account's **current character** — poe.ninja's
`isCurrent` ★ row, i.e. the character last logged into — ahead of higher-level
bench characters. The site compares current character level, deaths, attempts,
current area, builds, gem groups, and equipment, and keeps a full roster and
casualty ledger in horizontal tabs. It is a fan project, not affiliated with
Grinding Gear Games.

## Run it locally

No build step. Any static file server works:

```bash
cd poe_alf_fun
python3 -m http.server 8000
# open http://localhost:8000
```

Opening `index.html` directly with `file://` will block the `fetch()` of
`data/snapshot.json`; use a server.

## What's real, what's inferred

| Data | Source | Status |
| --- | --- | --- |
| Current character for both accounts (`isCurrent` ★) | public poe.ninja profiles `4lfalfa-4706` and `d3nd3-3053` | confirmed |
| Both accounts' rosters, classes, stats, gem groups, equipped items, flasks, and PoB codes | public poe.ninja character models (current character fetched in full) | confirmed |
| Local account level-ups (including ascendancy labels), areas, confirmed deaths, and graveyard | local `Client.txt` | confirmed |
| Local account living characters in the current league | verified poe.ninja profile `d3nd3-3053` | confirmed |
| Rival suspected deaths | rival characters sitting in SSF Conquerors, the parent league for dead HC characters | **inferred** |
| Level-up history for the rival | not exposed by poe.ninja | unknown |
| All-time character count before this league | not exposed by poe.ninja | unknown |
| Ladder snapshot | public PoE2 HC SSF ladder snapshot (top 1,000) | snapshot |

The site deliberately does not invent the rival's level-up timeline, and it
treats an account's current character as poe.ninja's last-logged-in star rather
than simply the highest-level character on the roster.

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
# Rival scrape (4lfalfa-4706) and verified local-profile scrape (d3nd3-3053)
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

## The poe.ninja connection

**Connected.** The local account is verified and has access to poe.ninja at
<https://poe.ninja/poe2/profile/d3nd3-3053>. Read-only OAuth lasts 90 days and
can be revoked at any time; no password is shared.

Both accounts now supply their current character (`isCurrent` ★), roster,
class, stats, gem groups, equipped items, flasks, and Path of Building code.
The local `Client.txt` remains the source for your level-up history, areas,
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
scripts/parse_client_log.py   local log extractor
scripts/refresh_ladder.py     ladder snapshot refresher
scripts/refresh_snapshot.py   combined local + ninja + ladder updater
scripts/scrape_ninja.mjs      headless poe.ninja character-list scraper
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
