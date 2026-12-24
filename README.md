# The Wraeclast Deathwatch

**Live site:** <https://d3nd3.github.io/poe-hc-track/>

A static, GitHub Pages–friendly comparison site for two Hardcore SSF accounts in
Path of Exile 2's **Conquerors of Wraeclast** league:

- **4lfalfa#4706** — rival account. Public poe.ninja profile:
  <https://poe.ninja/poe2/profile/4lfalfa-4706>
- **d3nd3#3053** — account. Public poe.ninja profile:
  <https://poe.ninja/poe2/profile/d3nd3-3053>

Everything is **poe.ninja-only**. No local game log, screenshots, or private data
is used.

- Each side defaults to poe.ninja's **`isCurrent` ★** row — the character the
  account last logged into — instead of the highest-level bench character.
- Both profiles supply current character, rosters, classes, stats, skill groups,
  equipped items, flasks, and Path of Building exports.
- Dead or deleted characters are inferred from poe.ninja in three ways:
  non-HC **SSF Conquerors of Wraeclast** rows, the `deletable: true` flag on
  dead HC SSF rows, or removal from the profile roster after deletion. Deleted
  characters are kept in the ledger as deceased, never as alive. poe.ninja does
  not expose death timestamps, areas, lifespans, or causes.
- The **Race Graphs** tab plots Pi-observed poe.ninja level changes over time
  for characters on either account against the other account's current level.
  **Observed pace** is the level change over the wall-clock span between the
  first and last observation — not an estimated active clock.
- The default look is a soft warm-paper “Daylight” theme with a calm “Dusk”
  dark toggle in the header.

This is a fan project, not affiliated with Grinding Gear Games.

## Run it locally

No build step. Any static file server works:

```bash
cd poe_alf_fun
python3 -m http.server 8000
# open http://localhost:8000
```

Opening `index.html` directly with `file://` will block the `fetch()` of
`data/snapshot.json`; use a server.

## Data sources and limits

| Data | Source | Status |
| --- | --- | --- |
| Current character for both accounts (`isCurrent` ★) | public poe.ninja profiles `4lfalfa-4706` and `d3nd3-3053` | live snapshot |
| Both accounts' rosters, classes, stats, gem groups, equipped items, flasks, and PoB codes | public poe.ninja character models (current character fetched in full) | live snapshot |
| Dead or deleted characters on either account | non-HC SSF Conquerors rows, poe.ninja's `deletable: true` flag on dead HC rows, or disappearance from the roster | inferred |
| Duplicate stale HC rows beside a same-name SSF row | sync collapses them; the non-HC row supersedes the stale HC row when newer/higher-level | deduplicated |
| Deleted HC characters poe.ninja still lists with `deletable: true` | classified as deceased, not alive, and kept in the dead ledger | handled |
| Level histories | not exposed by poe.ninja; Pi tracker records observed level changes over time | observed only |
| Creation/death timestamps, areas, lifespans, causes | not exposed by poe.ninja | unavailable |
| Ladder snapshot | public PoE2 HC SSF ladder snapshot (top 1,000) | snapshot |

Dead HC characters can remain in poe.ninja's HC SSF list with
`deletable: true`; the sync treats those as deceased. If a character is deleted
quickly and disappears from the roster between polls, the snapshot keeps the
previous entry as a removed/deceased ledger entry, and the Pi tracker records a
`character_died` event instead of leaving it marked alive.

## Deploy

The live site is served from the `gh-pages` branch:

<https://d3nd3.github.io/poe-hc-track/>

Pages is configured with **Settings → Pages → Build and deployment → Source:
Deploy from a branch**, branch `gh-pages`, folder `/ (root)`. No GitHub Actions
workflow or artifact is used.

`scripts/publish_pages.sh` mirrors only the public site files (`index.html`,
`.nojekyll`, `assets/`, and `data/`) from `main` into the `gh-pages` branch.
The cron wrappers call it after each update, so the site reflects new data
without running Actions. It can also be run manually:

```bash
scripts/publish_pages.sh
```

If you fork this, create a `gh-pages` branch, enable Pages from that branch,
and point the live links at your own repository.

## Auto-sync (every 30 minutes)

The desktop tracker refreshes the snapshot from a local cron job:

```cron
*/30 * * * * /home/dinda/poe_alf_fun/scripts/autoupdate.sh
```

What it does on each run:

1. Fetches both public poe.ninja profiles (`4lfalfa-4706` and `d3nd3-3053`),
   collapses stale duplicate HC rows, and reconciles rosters/current characters.
2. While the game is active it only refreshes the lightweight profile lists
   (headless, no character sheet). When the game is closed it also fetches each
   current character's full sheet, equipped items, gem groups, and PoB code.
3. Refreshes the public HC SSF ladder snapshot if the existing ladder is older
   than two hours.
4. Commits and pushes `data/snapshot.json` only when something meaningful
   changed, then mirrors the site files to `gh-pages` via
   `scripts/publish_pages.sh`.

Safety rails:

- The poe.ninja browser is **headless-only** — no visible window.
- While a `PathOfExile*.exe` process is running, only the profile JSON list is
  scraped; the full model scrape waits until the game is closed.
- The refresh runs at `nice 10` with `--disable-gpu`; `--no-list-while-playing`
  disables even the list check while the game is active; a `flock` lock prevents
  overlapping runs.

Logs live outside the repo:

```
~/.local/state/poe-hc-track/autoupdate.log
```

To stop the automation:

```bash
crontab -e   # remove the autoupdate.sh line
```

To run it manually:

```bash
/home/dinda/poe_alf_fun/scripts/autoupdate.sh
# or, without committing/pushing:
python3 scripts/refresh_snapshot.py --verbose
```

## Refreshing data manually

### Ladder snapshot

```bash
python3 scripts/refresh_ladder.py
```

This fetches the public PoE2 ladder for the league named in
`data/snapshot.json`, recomputes the top-1,000 stats, and writes the `ladder`
object back. Useful flags:

```bash
python3 scripts/refresh_ladder.py --dry-run
python3 scripts/refresh_ladder.py --league "HC SSF Conquerors of Wraeclast"
```

### poe.ninja profiles

`scripts/scrape_ninja.mjs` first captures the profile's character API JSON
(`className`, roster, `updated`, and `isCurrent` ★). It then opens the current
character in a fresh headless browser and captures poe.ninja's `/model/`
response for exact items, flasks, mods, gem groups, and PoB export.

To fetch both profiles and update the snapshot:

```bash
node scripts/scrape_ninja.mjs https://poe.ninja/poe2/profile/4lfalfa-4706 > /tmp/ninja-rival.json
node scripts/scrape_ninja.mjs https://poe.ninja/poe2/profile/d3nd3-3053 > /tmp/ninja-taste.json
python3 scripts/refresh_snapshot.py \
  --ninja-json /tmp/ninja-rival.json \
  --taste-ninja-json /tmp/ninja-taste.json
```

Add `--list-only` to the scraper for the lightweight roster/current-character
JSON without sheets or models. Use `--taste-ninja-url` / `--ninja-url` to point
either side at another profile. The rendering code shows a deliberate blank
when a field is unavailable; it never invents timestamps or death details.

## 24/7 Raspberry Pi progress tracker

The lightweight poller runs on `pi4` (Raspberry Pi 4, Debian aarch64) in
`/home/pi/poe-hc-track`, driven by cron every five minutes through
`scripts/pi_track.sh`. It uses only Python's standard library and the public
poe.ninja profile JSON.

Each poll puts a fresh Unix-seconds value in the poe.ninja path
(`/poe2/api/profile/characters/<slug>/<version>`) and sends `Cache-Control:
no-cache`. poe.ninja serves this JSON with `Cache-Control: public,
max-age=86400`, so the old fixed `/3` path was answered from Cloudflare's cache
for hours and collapsed several level-ups into one later snapshot. Cache-busted
requests miss that edge cache and pick up the current poe.ninja profile state.

How it stores history without exploding in size:

1. **Every poll:** fetch both profiles, diff normalized rosters, and keep only
   the latest state per account in SQLite (`/home/pi/poe-tracker/progress.sqlite3`).
   Unchanged polls write nothing to the website and make no git commit.
2. **Only on a meaningful change:** append one event row and one compact roster
   snapshot (name, level, class, league, current flag — about 1–2 KB). Event
   types are `level_up`, `ascended`, `current_changed`, `character_seen`,
   `character_removed`, `character_died`, `level_correction`, and
   `tracker_started`.
3. **Never per poll:** Path of Building exports, item mods, icons, or full gear
   snapshots. poe.ninja only exposes current levels, not an event stream, so
   polling still samples its published roster.
4. When new events exist, the Pi exports `data/progress.json` and commits/pushes
   just that file. The website reads it for the Pi tracker chip, events feed in
   the Data tab, and observed points on Race Graphs.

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

On a fresh machine:

```bash
ssh pi4
git clone git@github.com:d3nd3/poe-hc-track.git ~/poe-hc-track
crontab -e   # add the */5 line above
```

The DB stays outside the repo and is bootstrapped automatically from an
existing `data/progress.json` on first run.

## Files

```
index.html                    the page
assets/css/style.css          the whole look
assets/js/app.js              data loading, tabs, charts, clocks
assets/img/*.webp             class portraits from the official PoE2 site
data/snapshot.json            the single source of truth
data/progress.json            event-sourced 24/7 Pi tracker export
scripts/profile_status.py     stale-HC-row / league-status canonicalization
scripts/refresh_ladder.py     ladder snapshot refresher
scripts/refresh_snapshot.py   poe.ninja + ladder snapshot updater
scripts/scrape_ninja.mjs      headless poe.ninja profile/model scraper
scripts/track_progress.py     lightweight 24/7 progress poller + SQLite event log
scripts/pi_track.sh           Pi cron wrapper (flock, log, git push, publish)
scripts/autoupdate.sh         desktop cron wrapper (lock, log, push, publish)
scripts/publish_pages.sh      mirrors static site files from main to gh-pages
package.json                  Playwright dependency for the scraper
```

The scraper needs Node and Playwright:

```bash
npm install
```

The browser binary is already in `~/.cache/ms-playwright` on the tracker PC. On
a fresh machine, `npx playwright install chromium` will fetch it.

## Privacy

No analytics, no cookies, no third-party scripts except Google Fonts. The site
is static and reads two JSON files. The only external links are to poe.ninja,
pathofexile.com, and the official class art CDN.
