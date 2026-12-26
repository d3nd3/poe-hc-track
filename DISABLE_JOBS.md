# Disabling all background jobs

This project has two scheduled jobs and no daemons or GitHub Actions. To stop
all automation, disable cron on both machines and stop any run that is already
in progress.

## Jobs this project runs

| Where | Schedule | Command |
| --- | --- | --- |
| Desktop tracker PC | every 30 minutes | `/home/dinda/poe_alf_fun/scripts/autoupdate.sh` |
| Raspberry Pi (`pi4`) | every 5 minutes | `/home/pi/poe-hc-track/scripts/pi_track.sh` |

There are no systemd timers for this project and no GitHub Actions workflows.
`gh-pages` is updated by `publish_pages.sh` when one of the cron jobs runs, so
disabling the cron jobs also stops site publishing. There is no web server
daemon to stop.

## Disable on the desktop tracker PC

Remove the `autoupdate.sh` line from the `dinda` crontab while keeping any
unrelated cron entries:

```bash
crontab -l 2>/dev/null | grep -vF '/home/dinda/poe_alf_fun/scripts/autoupdate.sh' | crontab -
crontab -l
```

Alternatively, run `crontab -e` and delete or comment out the line:

```cron
*/30 * * * * /home/dinda/poe_alf_fun/scripts/autoupdate.sh >/dev/null 2>&1
```

Stop any desktop job already running (the lock file prevents overlaps, but a
run may currently be in progress):

```bash
pkill -f '/home/dinda/poe_alf_fun/scripts/[a]utoupdate.sh' || true
pkill -f '/home/dinda/poe_alf_fun/scripts/[r]efresh_snapshot.py' || true
pkill -f '/home/dinda/poe_alf_fun/scripts/[s]crape_ninja.mjs' || true
pkill -f '/home/dinda/poe_alf_fun/scripts/[r]efresh_ladder.py' || true
pkill -f '/home/dinda/poe_alf_fun/scripts/[p]ublish_pages.sh' || true
```

Verify nothing is left running:

```bash
pgrep -af '[p]oe_alf_fun/scripts/' || echo 'no desktop project jobs running'
```

The `/tmp/poe-hc-track-autoupdate.lock` and `/tmp/poe-publish-pages.lock` files
are only `flock` handles, not running jobs. They do not need to be removed.

## Disable on the Raspberry Pi (`pi4`)

Remove the `pi_track.sh` line from the `pi` crontab:

```bash
ssh pi4 'crontab -l 2>/dev/null | grep -vF "/home/pi/poe-hc-track/scripts/pi_track.sh" | crontab -'
ssh pi4 'crontab -l'
```

Alternatively, log in with `ssh pi4`, run `crontab -e`, and delete or comment
out:

```cron
*/5 * * * * /home/pi/poe-hc-track/scripts/pi_track.sh
```

Stop any Pi job already running:

```bash
ssh pi4 'pkill -f "/home/pi/poe-hc-track/scripts/[p]i_track.sh" || true; pkill -f "/home/pi/poe-hc-track/scripts/[t]rack_progress.py" || true; pkill -f "/home/pi/poe-hc-track/scripts/[p]ublish_pages.sh" || true'
```

Verify nothing is left running:

```bash
ssh pi4 'pgrep -af "[p]oe-hc-track/scripts/|[t]rack_progress.py" || echo "no Pi project jobs running"'
```

The `/tmp/poe-progress-tracker.lock` and `/tmp/poe-publish-pages.lock` files
are only `flock` handles and are released automatically when processes exit.

## Disable everything in one pass

Run the desktop commands above, then the `ssh pi4` commands above. After both
crontabs are empty of the lines shown, nothing in this project will run on a
schedule.

Logs are written outside the repository:

- Desktop: `~/.local/state/poe-hc-track/autoupdate.log`
- Pi: `/home/pi/poe-tracker/tracker.log`

## Re-enable later

Desktop:

```bash
(crontab -l 2>/dev/null | grep -vF '/home/dinda/poe_alf_fun/scripts/autoupdate.sh'; echo '*/30 * * * * /home/dinda/poe_alf_fun/scripts/autoupdate.sh >/dev/null 2>&1') | crontab -
```

Pi:

```bash
ssh pi4 '(crontab -l 2>/dev/null | grep -vF "/home/pi/poe-hc-track/scripts/pi_track.sh"; echo "*/5 * * * * /home/pi/poe-hc-track/scripts/pi_track.sh") | crontab -'
```
