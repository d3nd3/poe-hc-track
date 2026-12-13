# The Wraeclast Deathwatch

[![Deploy to GitHub Pages](https://github.com/d3nd3/poe-hc-track/actions/workflows/pages.yml/badge.svg)](https://github.com/d3nd3/poe-hc-track/actions/workflows/pages.yml)

**Live site:** <https://d3nd3.github.io/poe-hc-track/>

A static, GitHub Pages–friendly comparison site for two Hardcore SSF characters in
Path of Exile 2's **Conquerors of Wraeclast** league:

- **Drevakthar** — the rival. Public poe.ninja profile:
  <https://poe.ninja/poe2/profile/4lfalfa-4706>
- **a_question_of_taste** — the local exile. Recovered from the PoE2 client log.

The site compares level, campaign pace, deaths, attempts, survival rate, and
current danger, then makes increasingly unqualified predictions about who dies
first. It is a fan project, not affiliated with Grinding Gear Games.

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
| a_question_of_taste's level-ups, areas, deaths | local `Client.txt` | confirmed |
| The three dead league-start characters | local `Client.txt` | confirmed |
| Drevakthar's level 8 and three league characters | his public poe.ninja profile | confirmed |
| Drevakthar's two suspected deaths | two level 3 characters in SSF Conquerors, the parent league for dead HC characters | **inferred** |
| Drevakthar's class, gear, tree, level-up history | not fetched by poe.ninja yet | unknown |
| All-time character count since PoE2 release | not available from a public profile without a full account index | unknown |
| Ladder weather | public PoE2 HC SSF ladder snapshot (top 1,000) | snapshot |

The footnote under the Tale of the Tape says this too. The site deliberately
does not invent Drevakthar's class or level-up timeline.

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

1. Reads `Client.txt` and updates a_question_of_taste's level, area, active
   clock, and the graveyard.
2. Refreshes the public HC SSF ladder if the existing snapshot is more than two
   hours old.
3. Scrapes Drevakthar's poe.ninja character list **only when PoE2 is not
   running**.
4. Commits and pushes `data/snapshot.json` if anything meaningful changed.
   That push triggers the GitHub Pages workflow.

Safety rails:

- The poe.ninja browser is **headless-only**. It does not open a window. This
  matters when the player is in a hardcore fight.
- While a `PathOfExile*.exe` process is running, the browser scrape is skipped
  entirely. As a second safety net, it is also skipped if `Client.txt` was
  written in the last 10 minutes — the log is the game's heartbeat. The local
  log read and ladder request still run; both are tiny.
- The refresh runs at `nice 10`, below the game's scheduling priority. The
  headless browser also runs with `--disable-gpu`.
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

### Drevakthar

His profile already exposes the character list and level. To fill in class,
gear, tree, and survivability:

1. Drevakthar logs into poe.ninja.
2. Opens <https://poe.ninja/poe2/profile/4lfalfa-4706>.
3. Clicks **Refresh character** on Drevakthar (poe.ninja currently says the
   character is "too low level" and has not fetched the sheet).

Then update `data/snapshot.json`:

```json
{
  "class": "Mercenary",
  "ascendancy": "Tactician",
  "timeToLevelHours": 1.2,
  "levelsPerHour": 6.7,
  "history": [
    { "t": "2026-12-13T02:00:00Z", "level": 2 }
  ],
  "campaign": { "...": "..." }
}
```

The rendering code picks up any of those fields automatically. If a field is
missing, the UI shows a deliberate blank rather than a fake number.

## The poe.ninja question

**Yes, connect it when support fixes the account.** The approval is read-only,
lasts 90 days, and can be revoked at any time. No password is shared. It makes
the account's PoE2 characters indexable at any level, which is the only
practical way to get the all-time character count and the class/gear layer.

For now, the local client log covers a_question_of_taste's side, and Drevakthar's
profile covers his level and visible character list. The site is designed to
look intentional while one side is still foggy.

## Files

```
index.html                    the page
assets/css/style.css          the whole look
assets/js/app.js              data loading, charts, oracle, clocks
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
