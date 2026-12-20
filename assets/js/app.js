(() => {
  "use strict";

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const SVG_NS = "http://www.w3.org/2000/svg";

  const state = {
    data: null,
    progress: null,
    now: Date.now(),
    oracleTarget: "taste",
    oracleRoll: 0
  };

  const POLL_MS = 60 * 1000;

  const esc = (value) =>
    String(value).replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    }[ch]));

  const parse = (iso) => new Date(iso).getTime();

  const fmtUTC = (iso, opts = {}) => {
    if (!iso) return "—";
    const date = new Date(iso);
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: "UTC",
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      ...opts
    }).format(date).replace(",", "");
  };

  const fmtDuration = (hours) => {
    if (hours == null || Number.isNaN(hours)) return "—";
    let totalMinutes = Math.max(0, Math.round(hours * 60));
    const days = Math.floor(totalMinutes / 1440);
    totalMinutes -= days * 1440;
    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;
    if (days > 0) return `${days}d ${h}h`;
    if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
    return `${m}m`;
  };

  const fmtDurationLong = (hours) => {
    if (hours == null || Number.isNaN(hours)) return "—";
    let totalSeconds = Math.max(0, Math.floor(hours * 3600));
    const days = Math.floor(totalSeconds / 86400);
    totalSeconds -= days * 86400;
    const h = Math.floor(totalSeconds / 3600);
    totalSeconds -= h * 3600;
    const m = Math.floor(totalSeconds / 60);
    if (days > 0) return `${days}d ${h}h ${String(m).padStart(2, "0")}m`;
    if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
    return `${m}m`;
  };

  const fmtMinutes = (minutes) => {
    if (minutes == null) return "—";
    if (minutes < 60) return `${minutes}m`;
    return fmtDuration(minutes / 60);
  };

  const fmtPct = (fraction) => `${Math.round(fraction * 100)}%`;

  const fmtNum = (n) => new Intl.NumberFormat("en-GB").format(n);

  const getPlayer = (id) => state.data.players.find((p) => p.id === id);

  const players = () => ({
    rival: getPlayer("drevakthar"),
    taste: getPlayer("taste")
  });

  const statusLabel = (status) =>
    status === "alive" ? "Alive" : status === "dead" ? "Deceased" : "Unscouted";

  const statusClass = (status) =>
    status === "alive" ? "is-alive" : status === "dead" ? "is-dead" : "is-unknown";

  const winClass = (condition) => (condition ? "win" : "");

  /* ---------------------------------------------------------------
     Boot
  --------------------------------------------------------------- */

  async function fetchData() {
    // The timestamp query bypasses the GitHub Pages CDN cache, which can
    // otherwise serve yesterday's snapshot to an open tab.
    const res = await fetch(`data/snapshot.json?t=${Date.now()}`, {
      cache: "no-store"
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function fetchProgress() {
    try {
      const res = await fetch(`data/progress.json?t=${Date.now()}`, { cache: "no-store" });
      if (!res.ok) return null;
      return await res.json();
    } catch (err) {
      return null;
    }
  }

  async function boot() {
    try {
      const [snapshot, progress] = await Promise.all([fetchData(), fetchProgress()]);
      state.data = snapshot;
      state.progress = progress;
    } catch (err) {
      showDataError(err);
      return;
    }

    state.now = Date.now();
    renderHeader();
    renderHero();
    renderRoster();
    renderTape();
    renderBuilds();
    renderSkillGroups();
    renderGear();
    renderChart(true);
    renderGraveyard();
    renderLadder();
    renderOracle();
    renderDataSourceCopy();
    renderProgressTracker();
    setupOracleControls();
    setupGearControls();
    setupTabs();

    tick();
    window.setInterval(tick, 1000);
    window.setInterval(pollData, POLL_MS);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) pollData();
    });
  }

  async function pollData() {
    if (!state.data || document.hidden) return;
    try {
      const [next, nextProgress] = await Promise.all([fetchData(), fetchProgress()]);
      if (!next?.meta?.generatedAt) return;
      const snapshotChanged = next.meta.generatedAt !== state.data.meta.generatedAt;
      const progressChanged = (nextProgress?.generatedAt || null) !== (state.progress?.generatedAt || null);
      if (!snapshotChanged && !progressChanged) return;

      state.data = next;
      state.progress = nextProgress || state.progress;
      state.now = Date.now();
      renderHeader();
      renderHero();
      renderRoster();
      renderTape();
      renderBuilds();
      renderSkillGroups();
      renderGear();
      renderChart(false);
      renderGraveyard();
      renderLadder();
      renderOracle();
      renderDataSourceCopy();
      renderProgressTracker();
      tick();
      flashUpdate();
    } catch (err) {
      console.warn("Update poll failed", err);
    }
  }

  function flashUpdate() {
    const chip = $(".snapshot-chip");
    if (!chip) return;
    chip.classList.remove("is-fresh");
    void chip.offsetWidth;
    chip.classList.add("is-fresh");
    window.setTimeout(() => chip.classList.remove("is-fresh"), 2600);
  }

  function showDataError(err) {
    console.error("Could not load snapshot.json", err);
    const fallback = `<div class="panel" style="padding:24px;color:var(--muted);font-family:var(--mono);font-size:.72rem;line-height:1.6">
      Could not load <code>data/snapshot.json</code>.<br>
      If this file was opened directly, serve the folder over HTTP instead (Python: <code>python3 -m http.server</code>).
    </div>`;
    const hero = $("#hero-stats");
    if (hero) hero.innerHTML = `<div class="hero-stat" style="grid-column:1/-1"><span class="hero-stat-value">?</span><span class="hero-stat-label">data unavailable</span></div>`;
    const rivalCard = $("#score-rival");
    const tasteCard = $("#score-taste");
    if (rivalCard) rivalCard.innerHTML = fallback;
    if (tasteCard) tasteCard.innerHTML = fallback;
    const tape = $("#tape-body");
    if (tape) tape.innerHTML = `<tr><td colspan="3" class="loading-cell">Data unavailable.</td></tr>`;
  }

  /* ---------------------------------------------------------------
     Header / hero
  --------------------------------------------------------------- */

  function renderHeader() {
    const { meta } = state.data;
    const start = parse(meta.leagueStart);
    const day = Math.floor((state.now - start) / 86400000) + 1;
    $("#league-day").textContent = `League day ${day}`;
    $("#last-updated").textContent = fmtUTC(meta.generatedAt);
    const footer = $("#footer-updated");
    if (footer) footer.textContent = fmtUTC(meta.generatedAt);
    const chip = $(".snapshot-chip");
    if (chip) {
      chip.title = meta.autoSync?.enabled
        ? `Rolling snapshot, auto-synced every ${meta.autoSync.intervalMinutes} minutes while the tracker PC is on.`
        : "Static snapshot. The site updates when new data is pushed.";
    }
    const sub = $("#hero-subtitle");
    if (sub) sub.textContent = meta.subtitle;
    document.title = `${meta.siteName} — ${meta.league}`;
  }

  function renderDataSourceCopy() {
    const { rival, taste } = players();
    const set = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };
    set("join-rival-account", rival.account || "4lfalfa#4706");
    set("join-taste-account", taste.account || "d3nd3#3053");
    set("join-rival-char", `${rival.name} · ${rival.class || "Unknown"} · Level ${rival.level ?? "?"}`);
    set("join-taste-char", `${taste.name} · ${taste.class || "Unknown"} · Level ${taste.level ?? "?"}`);
    set("join-rival-source", rival.account || "4lfalfa#4706");
    set("join-taste-source", taste.account || "d3nd3#3053");
  }

  function progressSeriesForCurrent(accountKey, player) {
    const progress = state.progress;
    if (!progress || !player) return [];
    const snapshots = (progress.snapshots || [])
      .filter((snap) => snap.account === accountKey)
      .slice()
      .sort((a, b) => parse(a.at) - parse(b.at));
    const points = [];
    let lastLevel = null;
    snapshots.forEach((snap) => {
      const cur = snap.current;
      if (!cur || cur.name !== player.name || cur.level == null) return;
      if (lastLevel == null || cur.level !== lastLevel) {
        points.push({ t: parse(snap.at), iso: snap.at, level: cur.level });
        lastLevel = cur.level;
      }
    });
    const current = progress.current?.[accountKey];
    if (current && current.name === player.name && current.level != null) {
      const fallbackAt = progress.tracker?.lastEventAt || progress.tracker?.lastCheckedAt || progress.generatedAt;
      if (!points.length) {
        points.push({ t: parse(fallbackAt), iso: fallbackAt, level: current.level });
      } else if (current.level > lastLevel) {
        points.push({ t: parse(fallbackAt), iso: fallbackAt, level: current.level });
      }
    }
    return points;
  }

  function renderRaceTrackerChip() {
    const chip = $("#race-tracker-chip");
    if (!chip) return;
    const progress = state.progress;
    if (!progress?.tracker) {
      chip.innerHTML = `<span class="online-dot is-off"></span> 24/7 Pi tracker · waiting for first export`;
      return;
    }
    const changes = (progress.events || []).filter((event) => event.type !== "tracker_started").length;
    chip.innerHTML = `<span class="online-dot"></span> Raspberry Pi tracker · started ${fmtUTC(progress.tracker.startedAt)} UTC · ${fmtNum(changes)} change event${changes === 1 ? "" : "s"}`;
  }

  function renderProgressTracker() {
    renderRaceTrackerChip();
    const panel = $("#tracker-panel");
    if (!panel) return;
    const progress = state.progress;
    if (!progress?.tracker) {
      panel.innerHTML = `<div class="skill-side-empty"><p>No progress log found yet. The Raspberry Pi 4 tracker publishes its first observation to <code>data/progress.json</code> automatically.</p></div>`;
      return;
    }
    const tracker = progress.tracker;
    const events = (progress.events || []).slice().reverse();
    const changes = events.filter((event) => event.type !== "tracker_started");
    const currentTaste = progress.current?.taste;
    const currentRival = progress.current?.rival;
    const eventTypeLabel = (type) => String(type || "event").replaceAll("_", " ");

    panel.innerHTML = `
      <div class="tracker-head">
        <div class="tracker-live">
          <span class="online-dot"></span>
          <div>
            <p class="kicker">Raspberry Pi 4 · always on</p>
            <h3>${esc(currentTaste?.name || "d3nd3")} &amp; ${esc(currentRival?.name || "4lfalfa")} under watch</h3>
          </div>
        </div>
        <span class="build-badge is-public">${fmtNum(changes.length)} change event${changes.length === 1 ? "" : "s"} recorded</span>
      </div>
      <div class="tracker-stats">
        <div><strong>${fmtUTC(tracker.startedAt)} UTC</strong><span>tracking since</span></div>
        <div><strong>${tracker.pollIntervalMinutes || 5}m</strong><span>poll interval</span></div>
        <div><strong>${Object.keys(tracker.accounts || {}).length}</strong><span>profiles watched</span></div>
        <div><strong>${fmtNum(tracker.eventCount ?? events.length)}</strong><span>events total</span></div>
        <div><strong>${fmtNum(tracker.snapshotCount || 0)}</strong><span>compact snapshots</span></div>
      </div>
      <div class="tracker-grid">
        <div class="tracker-feed">
          <h4>Latest events</h4>
          <div class="tracker-event-list">
            ${events.slice(0, 10).map((event) => `
              <article class="tracker-event type-${esc(event.type)}">
                <div class="tracker-event-top">
                  <span class="tracker-event-type">${esc(eventTypeLabel(event.type))}</span>
                  <time>${fmtUTC(event.at)} UTC</time>
                </div>
                <p>${esc(event.summary)}</p>
              </article>`).join("") || '<p class="skill-none">No events recorded yet.</p>'}
          </div>
        </div>
        <div class="tracker-notes">
          <h4>What gets saved</h4>
          <ul>
            <li><b>Every poll:</b> only the latest roster state per account in SQLite. No site write, no git commit, no growing history.</li>
            <li><b>On a change:</b> one event plus one compact roster snapshot — triggered by a level-up, ascension, current-character switch, new roster character, or a character leaving HC SSF.</li>
            <li><b>Never per poll:</b> Path of Building codes, item text, or icons. The desktop PC still handles the heavy full-sheet sync when the game is closed.</li>
          </ul>
          <p class="tracker-fine">Tracked profiles: ${Object.entries(tracker.accounts || {}).map(([key, slug]) => `${esc(key === "rival" ? "4lfalfa" : "d3nd3")} (${esc(slug)})`).join(" · ")}. Future 4lfalfa level-ups observed by the Pi appear on the Level Race graph automatically.</p>
        </div>
      </div>`;
  }

  function renderHero() {
    const { ladder, graveyard } = state.data;
    const { rival, taste } = players();
    const scouted = state.data.players.filter((p) => p.level != null).length;
    const totalDeaths = state.data.players.reduce((sum, p) => sum + (p.deaths || 0), 0);
    const rivalLabel = rival.account || "4lfalfa#4706";
    const tasteLabel = taste.account || "d3nd3#3053";
    const deathsEl = $("#stat-deaths");
    deathsEl.textContent = totalDeaths;
    deathsEl.title = `${graveyard.leagueDeaths} confirmed on ${tasteLabel}; ${rival.deaths} dead on ${rivalLabel} (no longer in HC SSF)`;
    $("#stat-survivors").textContent = state.data.players.filter((p) => p.status === "alive").length;
    $("#stat-gap").textContent = taste.level != null ? ladder.topLevel - taste.level : "—";
    $("#stat-scouted").textContent = `${scouted} / ${state.data.players.length}`;
    const footnote = $("#hero-footnote");
    if (footnote) footnote.textContent = `${graveyard.leagueDeaths} confirmed deaths on ${tasteLabel} · ${rival.deaths} dead on ${rivalLabel} (out of HC SSF) · current characters shown`;

    const rivalCard = $("#score-rival");
    const tasteCard = $("#score-taste");
    if (rivalCard) rivalCard.innerHTML = scoreCardMarkup(rival);
    if (tasteCard) tasteCard.innerHTML = scoreCardMarkup(taste);

    const gap = $("#score-gap");
    if (gap) {
      if (rival.level != null && taste.level != null) {
        const diff = rival.level - taste.level;
        gap.textContent = diff === 0
          ? "Level"
          : diff > 0
            ? `4lfalfa +${diff}`
            : `d3nd3 +${Math.abs(diff)}`;
      } else {
        gap.textContent = "—";
      }
    }
  }

  function scoreCardMarkup(p) {
    const sheet = p.sheet || {};
    const metrics = [];
    if (p.deaths != null || p.attempts != null) {
      metrics.push(`${p.deaths ?? "—"} deaths · ${p.attempts ?? "—"} attempts`);
    }
    if (p.levelsPerHour != null) metrics.push(`${p.levelsPerHour.toFixed(2)} levels/h`);
    if (sheet.life != null) metrics.push(`${sheet.life} life`);
    if (sheet.armour != null) metrics.push(`${sheet.armour} armour`);
    if (p.currentArea) metrics.push(p.currentArea);

    return `
      <div class="score-person-head">
        <span class="score-role">${esc(p.account || (p.id === "drevakthar" ? "4lfalfa#4706" : "d3nd3#3053"))}</span>
        <span class="score-person-tags">
          ${p.current ? '<span class="current-pill" title="Last logged-in character on poe.ninja">★ Current</span>' : ""}
          <span class="status-pill ${statusClass(p.status)}">${statusLabel(p.status)}</span>
        </span>
      </div>
      <div class="score-person-main">
        <div class="score-portrait"><img src="${esc(p.portrait)}" alt="" width="48" height="48" loading="lazy"></div>
        <div>
          <h2>${esc(p.name)}</h2>
          <p>${esc(p.class)} · Level ${p.level ?? "?"} · current character</p>
        </div>
      </div>
      <div class="score-person-metrics">
        ${metrics.map((metric) => `<span>${esc(metric)}</span>`).join("")}
      </div>`;
  }

  /* ---------------------------------------------------------------
     Legacy fighter cards (kept for reference; the score strip is used)
  --------------------------------------------------------------- */

  function renderFighters() {
    const { rival, taste } = players();
    const rivalEl = $('.fighter[data-player="drevakthar"]');
    const tasteEl = $('.fighter[data-player="taste"]');
    if (rivalEl) {
      rivalEl.className = `fighter${rival.status === "unknown" && rival.level == null ? " is-unknown" : ""}`;
      rivalEl.innerHTML = fighterMarkup(rival);
    }
    if (tasteEl) {
      tasteEl.className = "fighter";
      tasteEl.innerHTML = fighterMarkup(taste);
    }
  }

  function fighterMarkup(p) {
    const isUnknown = p.status === "unknown" && p.level == null;
    const classNote = p.class === "Unknown"
      ? "Class not fetched"
      : p.ascendancy || "No ascension yet";
    const levelCap = p.level != null
      ? `<strong>Level ${p.level}</strong>${esc(classNote)}${p.act ? ` · Act ${p.act}` : ""}`
      : `<strong>Level unknown</strong>No public profile`;

    const ageLine = p.createdAt
      ? `<span data-age-since="${p.createdAt}">—</span> old`
      : p.lastSeen
        ? `Last seen ${fmtUTC(p.lastSeen)} UTC`
        : p.profileUrl
          ? "Profile linked · no activity timestamp"
          : "Last seen: the mists";

    const statusTitle = p.id === "drevakthar"
      ? "Still in HC SSF. A dead hardcore character would move to SSF Conquerors."
      : "The latest local log has no death for this character.";

    const stats = [
      {
        label: p.level != null ? `Active time to L${p.level}` : "Active clock",
        value: p.timeToLevelHours != null ? fmtDuration(p.timeToLevelHours) : "—",
        muted: p.timeToLevelHours == null
      },
      {
        label: "Levels / hour",
        value: p.levelsPerHour != null ? p.levelsPerHour.toFixed(2) : "—",
        muted: p.levelsPerHour == null
      },
      {
        label: "Deaths (league)",
        value: p.deaths != null ? p.deaths : "—",
        muted: p.deaths == null
      },
      {
        label: "Attempts (league)",
        value: p.attempts != null ? p.attempts : "—",
        muted: p.attempts == null
      }
    ];

    const statMarkup = stats.map((s) => `
      <div class="fighter-stat">
        <span class="fs-label">${esc(s.label)}</span>
        <span class="fs-value ${s.muted ? "is-muted" : ""}">${esc(s.value)}</span>
      </div>`).join("");

    const campaignMeta = p.campaign
      ? (p.campaign.furthestArea === p.campaign.currentArea
          ? `Now in ${p.campaign.currentArea}`
          : `${p.campaign.furthestArea} · now in ${p.campaign.currentArea}`)
      : "";
    const campaign = p.campaign
      ? campaignMarkup(
          p.campaign.checkpoints,
          "Campaign progress",
          campaignMeta
        )
      : campaignMarkup(
          ["?", "?", "?", "?", "?", "?", "?"].map((label) => ({ label, unknown: true })),
          "Campaign checkpoint",
          "Unrecorded"
        );

    const dangerValue = p.danger != null ? `${p.danger} / 100` : "Unmeasured";
    const dangerWidth = p.danger != null ? p.danger : 0;

    const profile = p.profileUrl
      ? `<a class="profile-link" href="${esc(p.profileUrl)}" target="_blank" rel="noopener noreferrer">
           <svg><use href="#i-link"></use></svg> View public profile
         </a>`
      : `<span class="profile-link" style="color:var(--faint);cursor:default">
           <svg><use href="#i-eye"></use></svg> No public profile linked
         </span>`;

    return `
      ${isUnknown ? '<div class="unknown-fog" aria-hidden="true"></div>' : ""}
        <div class="fighter-head">
          <span class="owner-tag">${esc(p.owner)}</span>
          <span class="status-pill ${statusClass(p.status)}" title="${esc(statusTitle)}">${statusLabel(p.status)}</span>
        </div>
        <div class="fighter-identity">
          <div class="portrait-frame">
            <img src="${esc(p.portrait)}" alt="" width="108" height="108" loading="lazy">
            ${p.class === "Unknown" ? '<span class="portrait-q" aria-hidden="true">?</span>' : ""}
          </div>
          <div class="fighter-names">
            <h3 class="fighter-name">${esc(p.name)}</h3>
            <p class="fighter-class">${esc(p.class)}${p.ascendancy ? ` · ${esc(p.ascendancy)}` : ""}</p>
            <div class="fighter-tags">${(p.build || []).map((tag) => `<span>${esc(tag)}</span>`).join("")}</div>
          </div>
        </div>
        <div class="fighter-level">
          <span class="level-num ${p.level == null ? "is-unknown" : ""}">${p.level != null ? p.level : "?"}</span>
          <span class="level-cap">${levelCap}</span>
        </div>
        <p class="fighter-age">${ageLine}</p>
        <p class="fighter-quip">${esc(p.quip)}</p>
        <div class="fighter-stats">${statMarkup}</div>
        ${campaign}
        <div class="danger">
          <div class="danger-head"><span>Doom index</span><strong>${esc(dangerValue)}</strong></div>
          <div class="danger-track"><span class="danger-fill" style="width:${dangerWidth}%"></span></div>
        </div>
        <p class="fighter-note">${esc(p.notes)}</p>
        ${profile}`;
  }

  function campaignMarkup(checkpoints, label, meta) {
    const nodes = checkpoints.map((c) => {
      const classes = ["campaign-node"];
      if (c.done) classes.push("is-done");
      if (c.current) classes.push("is-current");
      if (c.unknown) classes.push("is-unknown");
      return `<span class="${classes.join(" ")}">${esc(c.label)}</span>`;
    }).join("");
    return `
      <div class="campaign">
        <div class="campaign-head"><span>${esc(label)}</span><span>${esc(meta)}</span></div>
        <div class="campaign-track">${nodes}</div>
      </div>`;
  }

  /* ---------------------------------------------------------------
     Account rosters (current = last logged-in character)
  --------------------------------------------------------------- */

  function renderRoster() {
    const grid = $("#roster-grid");
    if (!grid) return;
    const { rival, taste } = players();
    grid.innerHTML = rosterPanelMarkup(rival, "4lfalfa") + rosterPanelMarkup(taste, "d3nd3");
    const note = $("#roster-note");
    if (note) {
      note.textContent = "Current = the character each account last logged into on poe.ninja (the ★ row). It is the default everywhere on this page; dead characters stay in the ledger.";
    }
  }

  function rosterPanelMarkup(p, role) {
    const chars = (p.characters || []).slice();
    const alive = chars.filter((c) => c.status === "alive").length;
    const dead = chars.filter((c) => c.status !== "alive").length;
    const account = p.account || p.owner || role;
    const deathLabel = p.id === "drevakthar" ? "dead characters" : "confirmed deaths";
    const cards = chars.length
      ? chars.map(rosterCardMarkup).join("")
      : `<div class="skill-side-empty"><p>No roster indexed yet.</p></div>`;
    const profileLink = p.profileUrl
      ? `<a href="${esc(p.profileUrl)}" target="_blank" rel="noopener noreferrer">poe.ninja</a>`
      : "no profile link";

    return `
      <article class="panel roster-panel">
        <div class="roster-head">
          <div class="roster-title">
            <p class="kicker">${esc(role)} · ${profileLink}</p>
            <h3>${esc(account)}</h3>
            <p class="roster-current-line">Current: <b>${esc(p.name)}</b> · ${esc(p.class || "Unknown")} · Level ${p.level ?? "?"}</p>
          </div>
          <div class="roster-counts">
            <span><b>${chars.length}</b><small>tracked</small></span>
            <span><b>${alive}</b><small>alive</small></span>
            <span class="${dead ? "is-dead" : ""}"><b>${dead}</b><small>${esc(deathLabel)}</small></span>
          </div>
        </div>
        <div class="roster-cards">${cards}</div>
      </article>`;
  }

  function rosterCardMarkup(c) {
    const isCurrent = Boolean(c.current);
    const isDead = c.status !== "alive";
    const classes = ["roster-card", isCurrent ? "is-current" : "", isDead ? "is-dead" : ""]
      .filter(Boolean)
      .join(" ");
    let badge;
    if (isCurrent) {
      badge = `<span class="roster-badge is-current">★ Current · last login</span>`;
    } else if (isDead) {
      badge = `<span class="roster-badge is-dead">${c.confirmed ? "Deceased" : "Out of HC SSF"}</span>`;
    } else {
      badge = `<span class="roster-badge is-alive">HC SSF · alive</span>`;
    }
    const meta = isDead
      ? (c.diedAt
          ? `Died in ${esc(c.area)} · confirmed in Client.txt`
          : "No longer in HC SSF · SSF Conquerors")
      : isCurrent
        ? "Last logged-in · shown across the site"
        : "Indexed in HC SSF · not current";

    return `
      <article class="${classes}"${isCurrent ? ' aria-current="true"' : ""}>
        <div class="roster-card-top">
          <span class="roster-card-level">Lv ${c.level ?? "?"}</span>
          ${badge}
        </div>
        <h4 class="roster-card-name">${esc(c.name)}</h4>
        <p class="roster-card-class">${esc(c.class || "Class not fetched")}</p>
        <p class="roster-card-meta">${meta}</p>
      </article>`;
  }

  /* ---------------------------------------------------------------
     Tape
  --------------------------------------------------------------- */

  function mainSkillLabel(p) {
    const grouped = (p.skillGroups || []).find((group) => group && group.main);
    if (grouped) return grouped.main;
    const sheetSkill = (p.sheet?.skills || []).find((skill) => skill && skill.level);
    return sheetSkill ? sheetSkill.name : "";
  }

  function buildLabel(p) {
    return [p.class, mainSkillLabel(p)].filter(Boolean).join(" · ") || "—";
  }

  function renderTape() {
    const { rival, taste } = players();
    const { ladder, graveyard } = state.data;

    const survival = (p) => (p.deaths != null && p.attempts) ? `${Math.round((1 - p.deaths / p.attempts) * 100)}%` : "—";
    const rivalAhead = rival.level != null && taste.level != null && rival.level > taste.level;
    const tasteAhead = rival.level != null && taste.level != null && taste.level > rival.level;
    const rivalDiesLess = rival.deaths != null && taste.deaths != null && rival.deaths < taste.deaths;
    const tasteDiesLess = rival.deaths != null && taste.deaths != null && taste.deaths < rival.deaths;

    const rivalHead = $("#tape-rival-head");
    const tasteHead = $("#tape-you-head");
    if (rivalHead) rivalHead.textContent = `4lfalfa · ${rival.name}`;
    if (tasteHead) tasteHead.textContent = `d3nd3 · ${taste.name}`;

    const gearLabel = (p) => p.gear
      ? `${p.gear.items?.length || 0} items · ${p.gear.flasks?.length || 0} flasks`
      : "Not public";
    const profileUpdated = (p) => {
      const stamp = p.profileUpdatedAt || p.sheetFetchedAt;
      return stamp ? `${fmtUTC(stamp)} UTC` : "—";
    };

    const rows = [
      ["Account", rival.account || "—", taste.account || "—", false, false],
      ["Current character", rival.current ? "★ Last logged in" : rival.name || "—", taste.current ? "★ Last logged in" : taste.name || "—", false, false],
      ["Class", rival.class || "—", taste.class || "—", false, false],
      ["Build", buildLabel(rival), buildLabel(taste), false, false],
      ["Inventory", gearLabel(rival), gearLabel(taste), false, false],
      ["Level", rival.level != null ? `${rival.level}` : "—", taste.level != null ? `${taste.level}` : "—", rivalAhead, tasteAhead],
      ["League deaths", rival.deaths != null ? `${rival.deaths}` : "—", taste.deaths != null ? `${taste.deaths}` : "—", rivalDiesLess, tasteDiesLess],
      ["Survival rate", survival(rival), survival(taste), rivalDiesLess, tasteDiesLess],
      ["League attempts", rival.attempts != null ? `${rival.attempts}` : "—", taste.attempts != null ? `${taste.attempts}` : "—", false, false],
      ["Active clock", rival.timeToLevelHours != null ? fmtDuration(rival.timeToLevelHours) : "—", taste.timeToLevelHours != null ? fmtDuration(taste.timeToLevelHours) : "—", false, false],
      ["Levels / hour", rival.levelsPerHour != null ? rival.levelsPerHour.toFixed(2) : "—", taste.levelsPerHour != null ? taste.levelsPerHour.toFixed(2) : "—", false, false],
      ["Furthest area", "—", taste.campaign ? taste.campaign.furthestArea : "—", false, false],
      ["Ladder rank", "—", taste.rank != null ? `#${fmtNum(taste.rank)}` : "Not in top 1,000", false, false],
      ["Profile updated", profileUpdated(rival), profileUpdated(taste), false, false],
      ["Public profile", rival.profileUrl ? "Linked · poe.ninja" : "Not linked", taste.profileUrl ? "Linked · poe.ninja" : "Not linked", false, false]
    ];

    const body = $("#tape-body");
    if (!body) return;

    body.innerHTML = rows.map(([label, a, b, aWin, bWin]) => `
      <tr>
        <th scope="row">${esc(label)}</th>
        <td class="col-rival ${a === "—" ? "is-empty" : ""} ${winClass(aWin)}">${esc(a)}</td>
        <td class="col-you ${b === "—" ? "is-empty" : ""} ${winClass(bWin)}">${esc(b)}</td>
      </tr>`).join("");

    const footnote = $("#tape-footnote");
    if (footnote) {
      footnote.innerHTML = `<b>*</b> ${esc(rival.account || "4lfalfa#4706")} has ${rival.deaths ?? "—"} dead characters: they are no longer in HC SSF and now sit in SSF Conquerors, where dead hardcore characters go. ${esc(taste.account || "d3nd3#3053")} has ${graveyard.leagueDeaths} confirmed deaths across ${graveyard.leagueAttempts} league attempts in Client.txt.`;
    }

    const note = $("#tape-note");
    if (note) note.textContent = `Snapshot ${fmtUTC(state.data.meta.generatedAt)} UTC · ladder top ${ladder.topLevel}`;
  }

  /* ---------------------------------------------------------------
     Build sheets
  --------------------------------------------------------------- */

  function renderBuilds() {
    const grid = $("#build-grid");
    if (!grid) return;
    const { rival, taste } = players();
    grid.innerHTML = buildCardMarkup(rival) + buildCardMarkup(taste);
  }

  function classAccent(p) {
    const text = `${p.class || ""} ${p.portrait || ""}`.toLowerCase();
    if (/sorc|varashta|stormweaver|chronomancer/.test(text)) return "#7a8fd0";
    if (/warrior|titan|warbringer/.test(text)) return "#c86b4a";
    if (/monk|invoker|martial|chayula/.test(text)) return "#7fbf9a";
    return "var(--gold)";
  }

  function buildCardMarkup(p) {
    const sheet = p.sheet || null;
    const isRival = p.id === "drevakthar";
    const accent = classAccent(p);

    const stats = sheet
      ? [
          ["Life", sheet.life],
          ["Energy shield", sheet.energyShield],
          ["Mana", sheet.mana],
          ["Armour", sheet.armour],
          ["Evasion", sheet.evasion],
          ["Block", sheet.block],
          ["EHP", sheet.ehp],
          ["Movement", sheet.movementSpeed]
        ]
      : [
          ["Life", "—"],
          ["Energy shield", "—"],
          ["Mana", "—"],
          ["Armour", "—"],
          ["Evasion", "—"],
          ["Block", "—"],
          ["EHP", "—"],
          ["Movement", "—"]
        ];

    const statMarkup = stats.map(([label, value]) => `
      <div class="build-stat">
        <span>${esc(label)}</span>
        <strong>${value == null ? "—" : esc(value)}</strong>
      </div>`).join("");

    const resistLine = sheet?.resistances
      ? `<div class="build-resists"><span>Resistances</span><strong>${esc(sheet.resistances)}</strong></div>`
      : "";

    const foot = sheet
      ? `<div class="build-foot">
           <span>Sheet fetched <span data-age-since="${esc(p.sheetFetchedAt)}">—</span> ago</span>
           ${p.profileUrl ? `<a href="${esc(p.profileUrl)}" target="_blank" rel="noopener noreferrer"><svg><use href="#i-link"></use></svg> poe.ninja</a>` : ""}
         </div>`
      : `<div class="build-foot">
           <span>No public sheet fetched for this character yet.</span>
           ${p.profileUrl ? `<a href="${esc(p.profileUrl)}" target="_blank" rel="noopener noreferrer"><svg><use href="#i-link"></use></svg> poe.ninja</a>` : ""}
         </div>`;

    return `
      <article class="build-card" style="--class-accent:${accent}">
        <div class="build-head">
          <div class="build-portrait">
            <img src="${esc(p.portrait)}" alt="" width="64" height="64" loading="lazy">
          </div>
          <div class="build-id">
            <p class="build-eyebrow">${isRival ? "4lfalfa" : "d3nd3"} · current${p.current ? " · ★" : ""}</p>
            <h3>${esc(p.name)}</h3>
            <p class="build-class">${esc(p.class)} · Level ${p.level ?? "?"}</p>
          </div>
          <span class="build-badge ${sheet ? "is-public" : "is-local"}">${sheet ? "★ Current · public sheet" : "No sheet fetched"}</span>
        </div>
        <div class="build-stat-grid">${statMarkup}</div>
        ${resistLine}
        <div class="build-extra">
          <span>Skill groups: <b>${p.skillGroups?.length ?? "—"}</b></span>
          <span>Passive tree: <b>${sheet?.passiveTree ?? "—"}</b></span>
          <span>Attributes: <b>${sheet?.attributes ?? "—"}</b></span>
        </div>
        ${foot}
      </article>`;
  }

  /* ---------------------------------------------------------------
     Skill gems
  --------------------------------------------------------------- */

  function renderSkillGroups() {
    const grid = $("#skill-groups");
    if (!grid) return;
    const { rival, taste } = players();

    const groupCards = (player) => {
      const groups = player.skillGroups || [];
      if (!groups.length) {
        return `<div class="skill-side-empty">
          <p>No public gem data fetched for this character yet. This is updated from the current character's poe.ninja model.</p>
        </div>`;
      }
      return `<div class="skill-group-grid">
        ${groups.map((group) => `
          <article class="skill-group">
            <div class="skill-group-head">
              <span class="skill-level">${group.level != null ? `Lv ${group.level}` : "—"}</span>
              <h4>${esc(group.main)}</h4>
            </div>
            <div class="skill-group-supports">
              ${(group.supports || []).length
                ? group.supports.map((support) => `<span>${esc(support)}</span>`).join("")
                : '<span class="is-none">No supports</span>'}
            </div>
          </article>`).join("")}
      </div>`;
    };

    grid.innerHTML = `
      <div class="skill-side">
        <h4 class="skill-side-title">4lfalfa · ${esc(rival.name)} <span>Level ${rival.level ?? "?"} ${esc(rival.class || "")} · ★ current</span></h4>
        ${groupCards(rival)}
      </div>
      <div class="skill-side">
        <h4 class="skill-side-title">d3nd3 · ${esc(taste.name)} <span>Level ${taste.level ?? "?"} ${esc(taste.class || "")} · ★ current</span></h4>
        ${groupCards(taste)}
      </div>`;
  }

  /* ---------------------------------------------------------------
     Equipped inventory
  --------------------------------------------------------------- */

  function renderGear() {
    const grid = $("#gear-grid");
    if (!grid) return;
    const { rival, taste } = players();
    grid.innerHTML = gearPanelMarkup(rival) + gearPanelMarkup(taste);
  }

  function gearPanelMarkup(p) {
    const gear = p.gear;
    if (!gear || !gear.items?.length) {
      return `
        <article class="gear-panel gear-empty-panel">
          <div class="gear-empty-head">
            <div>
              <p class="kicker">${p.id === "drevakthar" ? "4lfalfa · current" : "d3nd3 · current"}</p>
              <h3>${esc(p.name)}</h3>
              <p class="build-class">${esc(p.class)} · Level ${p.level ?? "?"}</p>
            </div>
            <span class="build-badge is-local">No inventory fetched</span>
          </div>
          <p class="gear-empty-copy">No public character model has been fetched for this current character yet. It fills automatically on the next full (game-closed) poe.ninja sync.</p>
        </article>`;
    }

    const items = gear.items || [];
    const flasks = gear.flasks || [];

    return `
      <article class="gear-panel">
        <div class="gear-panel-head">
          <div>
            <p class="kicker">${p.id === "drevakthar" ? "4lfalfa's current kit" : "d3nd3's current kit"} · ★</p>
            <h3>${esc(p.name)}</h3>
            <p class="build-class">${esc(p.class)} · Level ${p.level ?? "?"}${p.account ? ` · ${esc(p.account)}` : ""}</p>
          </div>
          <span class="build-badge is-public">${items.length} items · ${flasks.length} flasks</span>
        </div>
        <div class="gear-items">
          ${items.map((item) => gearItemMarkup(item, false)).join("")}
        </div>
        <div class="gear-flask-row">
          ${flasks.map((item) => gearItemMarkup(item, true)).join("")}
        </div>
        <div class="gear-footer">
          <span>Model updated ${fmtUTC(gear.updatedAt)} UTC</span>
          <div class="gear-actions">
            ${gear.pob ? `<button type="button" class="btn btn-ghost is-small js-copy-pob" data-copy-pob="${esc(p.id)}">Copy PoB code</button>` : ""}
            ${p.profileUrl ? `<a class="gear-link" href="${esc(p.profileUrl)}" target="_blank" rel="noopener noreferrer"><svg><use href="#i-link"></use></svg> poe.ninja</a>` : ""}
          </div>
        </div>
      </article>`;
  }

  function gearItemMarkup(item, isFlask) {
    const rarity = (item.rarity || "normal").toLowerCase().replace(/[^a-z]/g, "");
    const slot = item.slot === "Weapon2" ? "Weapon Swap" : item.slot;
    const mods = [
      ...(item.implicit || []).map((mod) => ({ mod, kind: "is-implicit" })),
      ...(item.mods || []).map((mod) => ({ mod, kind: "" })),
      ...(item.runes || []).map((mod) => ({ mod, kind: "is-rune" }))
    ];

    return `
      <article class="gear-item rarity-${rarity} ${isFlask ? "is-flask" : ""}">
        <div class="gear-item-icon">
          <img src="${esc(item.icon || "")}" alt="" loading="lazy" referrerpolicy="no-referrer">
        </div>
        <div class="gear-item-body">
          <div class="gear-item-top">
            <span class="gear-slot">${esc(slot)}</span>
            ${item.ilvl != null ? `<span class="gear-ilvl">ilvl ${item.ilvl}</span>` : ""}
          </div>
          <h4>${esc(item.name)}</h4>
          <p class="gear-base">${esc(item.base)}</p>
          ${(item.properties || []).length ? `<p class="gear-props">${item.properties.map((prop) => `<span>${esc(prop)}</span>`).join("")}</p>` : ""}
          ${mods.length ? `<ul class="gear-mods">${mods.map(({ mod, kind }) => `<li class="${kind}">${esc(mod)}</li>`).join("")}</ul>` : ""}
        </div>
      </article>`;
  }

  function gearPlaceholderMarkup(p) {
    const slots = ["Helmet", "Amulet", "Body Armour", "Weapon", "Offhand", "Gloves", "Belt", "Ring 1", "Ring 2", "Boots", "Life Flask", "Mana Flask", "Charm"];
    return `
      <article class="gear-panel gear-empty-panel">
        <div class="gear-empty-head">
          <div class="build-portrait">
            <img src="${esc(p.portrait)}" alt="" width="56" height="56" loading="lazy">
          </div>
          <div>
            <p class="kicker">Current character</p>
            <h3>${esc(p.name)}</h3>
            <p class="build-class">${esc(p.class)} · Level ${p.level ?? "?"}</p>
          </div>
          <span class="build-badge is-local">No public sheet fetched</span>
        </div>
        <p class="gear-empty-copy">No public character model has been fetched for this current character yet. The client log records levels, areas, and deaths, not gear; the next full poe.ninja sync fills this panel.</p>
        <div class="gear-empty-slots">
          ${slots.map((slot) => `<span><b>${esc(slot)}</b><i>?</i></span>`).join("")}
        </div>
        ${p.profileUrl ? `<a class="btn btn-ghost is-small" href="${esc(p.profileUrl)}" target="_blank" rel="noopener noreferrer">Open poe.ninja profile</a>` : ""}
      </article>`;
  }

  function setupGearControls() {
    document.addEventListener("click", async (event) => {
      const button = event.target.closest("[data-copy-pob]");
      if (!button) return;
      const player = getPlayer(button.dataset.copyPob);
      const code = player?.gear?.pob;
      if (!code) return;

      const original = button.textContent;
      try {
        await navigator.clipboard.writeText(code);
        button.textContent = "Copied to clipboard";
      } catch (err) {
        const textarea = document.createElement("textarea");
        textarea.value = code;
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand("copy");
        textarea.remove();
        button.textContent = "Copied to clipboard";
      }
      window.setTimeout(() => {
        button.textContent = original;
      }, 2400);
    });
  }

  /* ---------------------------------------------------------------
     Chart
  --------------------------------------------------------------- */

  function racePoints(taste, meta) {
    const raw = (taste.history || [])
      .map((h) => ({ t: parse(h.t), iso: h.t, level: h.level }))
      .filter((p) => Number.isFinite(p.t) && p.level != null)
      .sort((a, b) => a.t - b.t);
    const points = [];
    raw.forEach((p) => {
      if (points.length && points[points.length - 1].t === p.t) {
        points[points.length - 1].level = p.level;
      } else {
        points.push(p);
      }
    });
    const currentLevel = taste.level ?? (points.length ? points[points.length - 1].level : null);
    const last = points[points.length - 1] || null;
    if (currentLevel != null && (!last || last.level < currentLevel)) {
      const fallback = taste.profileUpdatedAt || meta.generatedAt;
      const t = Math.max(parse(fallback), last ? last.t : 0);
      points.push({ t, iso: fallback, level: currentLevel, synthetic: true });
    }
    return { points, currentLevel };
  }

  function renderRaceSummary(taste, rival, graveyard, points, gaps, currentLevel) {
    const summary = $("#race-summary");
    if (!summary) return;
    const lead = taste.level != null && rival.level != null ? taste.level - rival.level : null;
    const leadLabel = lead == null ? "—" : lead === 0 ? "Tied" : lead > 0 ? `+${lead}` : `${lead}`;
    const leadSub = lead == null
      ? "4lfalfa level unknown"
      : lead === 0
        ? `tied with ${rival.name} (L${rival.level})`
        : lead > 0
          ? `levels ahead of ${rival.name} (L${rival.level})`
          : `levels behind ${rival.name} (L${rival.level})`;
    const activeClock = taste.timeToLevelHours != null ? fmtDuration(taste.timeToLevelHours) : "—";
    const longestGap = gaps.slice().sort((a, b) => b.hours - a.hours)[0] || null;

    summary.innerHTML = `
      <article class="race-stat is-you">
        <span class="race-stat-label">Current character</span>
        <strong>L${currentLevel ?? "?"}</strong>
        <small>${esc(taste.name)} · ${esc(taste.class || "Unknown")}</small>
      </article>
      <article class="race-stat is-lead">
        <span class="race-stat-label">Head-to-head</span>
        <strong>${esc(leadLabel)}</strong>
        <small>${esc(leadSub)}</small>
      </article>
      <article class="race-stat">
        <span class="race-stat-label">Active pace</span>
        <strong>${taste.levelsPerHour != null ? taste.levelsPerHour.toFixed(2) : "—"}</strong>
        <small>levels/h · ${activeClock} active</small>
      </article>
      <article class="race-stat">
        <span class="race-stat-label">Longest break</span>
        <strong>${longestGap ? `${Math.round(longestGap.hours)}h` : "—"}</strong>
        <small>${longestGap ? `L${longestGap.from.level} → L${longestGap.to.level} pause` : "no recorded breaks"}</small>
      </article>
      <article class="race-stat">
        <span class="race-stat-label">Fallen attempts</span>
        <strong class="is-blood">${graveyard.leagueDeaths}</strong>
        <small>${graveyard.leagueAttempts} attempts · ${fmtPct(graveyard.survivalRate)} survival</small>
      </article>`;
  }

  function renderChart(scrollMobile = false) {
    const svg = $("#race-chart");
    if (!svg) return;
    const { meta, graveyard } = state.data;
    const { rival, taste } = players();
    const t0 = parse(meta.leagueStart);
    const generatedMs = parse(meta.generatedAt);
    const { points, currentLevel } = racePoints(taste, meta);
    const rivalTracked = progressSeriesForCurrent("rival", rival);
    const createdAt = taste.createdAt ? parse(taste.createdAt) : null;
    const lateHours = createdAt ? Math.round((createdAt - t0) / 3600000) : null;

    const gaps = [];
    points.forEach((point, index) => {
      if (!index) return;
      const previous = points[index - 1];
      const hours = (point.t - previous.t) / 3600000;
      if (hours > 0.0001) gaps.push({ hours, from: previous, to: point });
    });
    const levelClock = taste.timeToLevelHours != null ? fmtDuration(taste.timeToLevelHours) : "—";
    const wallClock = taste.wallClockHours != null ? fmtDuration(taste.wallClockHours) : null;

    renderRaceSummary(taste, rival, graveyard, points, gaps, currentLevel);
    renderRaceTrackerChip();

    const lastPoint = points[points.length - 1] || null;
    const trackedLatest = rivalTracked.length ? rivalTracked[rivalTracked.length - 1].t : 0;
    const t1 = Math.max(
      generatedMs,
      lastPoint ? lastPoint.t : generatedMs,
      taste.profileUpdatedAt ? parse(taste.profileUpdatedAt) : generatedMs,
      trackedLatest
    );
    const t1Safe = Math.max(t1, t0 + 3600000);
    const maxH = (t1Safe - t0) / 3600000;

    const graves = (graveyard.characters || [])
      .slice()
      .sort((a, b) => parse(a.createdAt) - parse(b.createdAt));
    const attemptsRows = graves.map((g) => ({ ...g, current: false }));
    if (createdAt) {
      attemptsRows.push({
        name: taste.name,
        class: taste.class,
        level: taste.level,
        area: taste.currentArea || "unknown",
        createdAt: taste.createdAt,
        current: true
      });
    }
    attemptsRows.sort((a, b) => parse(a.createdAt) - parse(b.createdAt));

    const W = 1000;
    const rowH = 14;
    const H = Math.max(575, 575 + Math.max(0, attemptsRows.length - 10) * rowH);
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const m = { left: 62, right: 152 };
    const plotLeft = m.left;
    const plotRight = W - m.right;
    const levelTop = 44;
    const levelBottom = 332;
    const plotH = levelBottom - levelTop;
    const laneTitleY = 372;
    const laneTop = 386;
    const laneBottom = laneTop + attemptsRows.length * rowH + 4;
    const axisY = H - 24;

    const maxSeen = Math.max(currentLevel || 1, rival.level || 0, ...points.map((p) => p.level));
    const yMax = Math.max(30, Math.ceil((maxSeen + 3) / 5) * 5);
    const x = (ms) => plotLeft + ((ms - t0) / (t1Safe - t0)) * (plotRight - plotLeft);
    const y = (level) => levelBottom - ((level - 1) / (yMax - 1)) * plotH;

    const el = (tag, attrs = {}, text = null) => {
      const node = document.createElementNS(SVG_NS, tag);
      Object.entries(attrs).forEach(([key, value]) => {
        if (value !== undefined && value !== null) node.setAttribute(key, value);
      });
      if (text != null) node.textContent = text;
      return node;
    };

    svg.innerHTML = "";
    const title = el("title", { id: "race-chart-title" }, "Level progression and fallen attempts over league time");
    const desc = el("desc", { id: "race-chart-desc" },
      `${taste.name} climbed from level 1 to level ${currentLevel ?? "?"} over league time. ${graveyard.leagueDeaths} earlier league characters died. ${rival.name} is currently level ${rival.level ?? "?"} according to poe.ninja; 4lfalfa's level-up history is not public, so the level is a horizontal reference line, not a timeline.`);
    svg.append(title, desc);

    const defs = el("defs");
    const gradient = el("linearGradient", { id: "runAreaGradient", x1: "0", y1: "0", x2: "0", y2: "1" });
    gradient.append(el("stop", { offset: "0%", "stop-color": "#5fc8ff", "stop-opacity": "0.26" }));
    gradient.append(el("stop", { offset: "100%", "stop-color": "#5fc8ff", "stop-opacity": "0" }));
    defs.append(gradient);
    svg.append(defs);

    const plot = el("g");
    svg.append(plot);

    // Plot background bands: earlier attempts vs the current run.
    if (createdAt) {
      const createdX = Math.max(plotLeft, Math.min(plotRight, x(createdAt)));
      if (createdX > plotLeft + 2) {
        plot.append(el("rect", {
          x: plotLeft, y: levelTop, width: createdX - plotLeft, height: plotH, class: "phase-band is-past"
        }));
        if (createdX - plotLeft > 130) {
          const mid = plotLeft + (createdX - plotLeft) / 2;
          plot.append(el("text", { x: mid, y: levelTop + 19, "text-anchor": "middle", class: "phase-label is-past" }, "EARLIER ATTEMPTS"));
          plot.append(el("text", { x: mid, y: levelTop + 31, "text-anchor": "middle", class: "phase-sub" }, `${graves.length} deaths before this run`));
        }
      }
      if (plotRight - createdX > 2) {
        plot.append(el("rect", {
          x: createdX, y: levelTop, width: plotRight - createdX, height: plotH, class: "phase-band is-current"
        }));
        plot.append(el("text", {
          x: createdX + 10, y: levelTop + 19, class: "phase-label is-current"
        }, `CURRENT RUN · created +${lateHours}h`));
      }
    }

    // Y grid and ticks.
    const yTicks = [1];
    for (let lvl = 5; lvl <= yMax; lvl += 5) yTicks.push(lvl);
    yTicks.forEach((lvl) => {
      const yy = y(lvl);
      plot.append(el("line", { x1: plotLeft, y1: yy, x2: plotRight, y2: yy, class: "race-grid" }));
      plot.append(el("text", { x: plotLeft - 12, y: yy + 3.5, "text-anchor": "end", class: "race-tick" }, lvl));
    });
    plot.append(el("text", {
      x: 17, y: levelTop + plotH / 2, "text-anchor": "middle", class: "race-axis-title",
      transform: `rotate(-90 17 ${levelTop + plotH / 2})`
    }, "CHARACTER LEVEL"));

    // Day grid and ticks.
    const dayStep = maxH > 15 * 24 ? 48 : 24;
    for (let h = 0; h <= maxH + 0.01; h += dayStep) {
      const xx = x(t0 + h * 3600000);
      if (xx > plotRight + 1) break;
      plot.append(el("line", { x1: xx, y1: levelTop, x2: xx, y2: laneBottom + 5, class: "race-grid is-day" }));
      plot.append(el("text", {
        x: xx, y: axisY, "text-anchor": h === 0 ? "start" : "middle", class: "race-tick is-day"
      }, `Day ${Math.floor(h / 24) + 1}`));
    }
    plot.append(el("text", {
      x: plotRight, y: levelTop - 13, "text-anchor": "end", class: "now-label"
    }, "SNAPSHOT"));
    plot.append(el("line", { x1: plotRight, y1: levelTop, x2: plotRight, y2: laneBottom + 5, class: "now-line" }));

    // 4lfalfa current-level reference line (not a timeline).
    if (rival.level != null) {
      const ry = y(rival.level);
      plot.append(el("line", { x1: plotLeft, y1: ry, x2: plotRight, y2: ry, class: "rival-ref-line" }));
    }
    // 4lfalfa levels observed over time by the Pi progress tracker.
    if (rivalTracked.length >= 2) {
      const rpts = rivalTracked.map((p) => ({ ...p, x: x(p.t), y: y(p.level) }));
      const d = rpts.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
      plot.append(el("path", { d, class: "rival-tracked-line" }));
      rpts.forEach((p) => {
        plot.append(el("circle", { cx: p.x, cy: p.y, r: 3.7, class: "rival-tracked-dot" }));
        plot.append(el("circle", {
          cx: p.x, cy: p.y, r: 9, class: "chart-hit",
          "data-tip-title": `Pi tracker · ${rival.name} · L${p.level}`,
          "data-tip-body": `Observed ${fmtUTC(new Date(p.t).toISOString())} UTC by the 24/7 progress tracker`
        }));
      });
    }

    // Current run area, line, break markers, dots, and hover targets.
    const pts = points.map((p) => ({ ...p, x: x(p.t), y: y(p.level) }));
    if (pts.length) {
      const createdX = createdAt ? Math.max(plotLeft, Math.min(plotRight, x(createdAt))) : pts[0].x;
      plot.append(el("line", { x1: createdX, y1: levelTop, x2: createdX, y2: levelBottom, class: "created-line" }));
      const lineD = pts.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
      const areaD = `${lineD} L${pts[pts.length - 1].x.toFixed(1)} ${levelBottom} L${pts[0].x.toFixed(1)} ${levelBottom} Z`;
      plot.append(el("path", { d: areaD, class: "run-area", fill: "url(#runAreaGradient)" }));
      plot.append(el("path", { d: lineD, class: "run-line-glow" }));
      plot.append(el("path", { d: lineD, class: "run-line" }));

      gaps.filter((g) => g.hours >= 6).forEach((gap) => {
        const gx = x((gap.from.t + gap.to.t) / 2);
        plot.append(el("line", { x1: gx, y1: levelTop, x2: gx, y2: levelBottom, class: "break-line" }));
        plot.append(el("text", {
          x: gx, y: levelTop + 46, "text-anchor": "middle", class: "break-label"
        }, `${Math.round(gap.hours)}h break`));
      });

      pts.forEach((point, index) => {
        const previous = index ? pts[index - 1] : null;
        const gapHours = previous ? (point.t - previous.t) / 3600000 : null;
        const isFirst = index === 0;
        const isLast = index === pts.length - 1;
        plot.append(el("circle", {
          cx: point.x, cy: point.y, r: isFirst || isLast ? 4 : 2.4,
          class: `run-dot${isLast ? " is-last" : ""}${point.synthetic ? " is-synthetic" : ""}`
        }));
        const tipTitle = `Level ${point.level} · ${fmtUTC(new Date(point.t).toISOString())} UTC`;
        const tipBody = previous
          ? `+1 level in ${fmtDuration(gapHours)}${point.synthetic ? " (latest poe.ninja level)" : ""}`
          : `${taste.name} created · +${lateHours ?? "?"}h into league`;
        plot.append(el("circle", {
          cx: point.x, cy: point.y, r: 9, class: "chart-hit",
          "data-tip-title": tipTitle, "data-tip-body": tipBody
        }));
      });

      const last = pts[pts.length - 1];
      if (levelBottom > last.y) {
        // dotted tail to the snapshot edge
        plot.append(el("line", {
          x1: last.x, y1: last.y, x2: plotRight, y2: y(last.level), class: "run-tail"
        }));
      }
    }

    // Right-margin current-level labels with collision avoidance.
    const nowX = plotRight;
    const yYou = currentLevel != null ? y(currentLevel) : null;
    const yRival = rival.level != null ? y(rival.level) : null;
    if (yYou != null) {
      plot.append(el("circle", { cx: nowX, cy: yYou, r: 5, class: "run-now-dot" }));
    }
    let youLabelY = yYou;
    let rivalLabelY = yRival;
    if (youLabelY != null && rivalLabelY != null && Math.abs(youLabelY - rivalLabelY) < 34) {
      const mid = (youLabelY + rivalLabelY) / 2;
      if (youLabelY <= rivalLabelY) {
        youLabelY = mid - 17;
        rivalLabelY = mid + 17;
      } else {
        youLabelY = mid + 17;
        rivalLabelY = mid - 17;
      }
    }
    const clampLabel = (value) => Math.max(levelTop + 8, Math.min(levelBottom - 4, value));
    if (yYou != null) {
      const labelY = clampLabel(youLabelY);
      plot.append(el("line", { x1: nowX + 4, y1: yYou, x2: nowX + 11, y2: labelY, class: "right-leader is-you" }));
      plot.append(el("text", { x: nowX + 16, y: labelY + 1, class: "right-label is-you" }, `d3nd3 · L${currentLevel}`));
      plot.append(el("text", { x: nowX + 16, y: labelY + 11, class: "right-sub" }, taste.name));
    }
    if (yRival != null) {
      const labelY = clampLabel(rivalLabelY);
      plot.append(el("path", {
        d: `M${nowX} ${yRival - 6} L${nowX + 6} ${yRival} L${nowX} ${yRival + 6} L${nowX - 6} ${yRival} Z`,
        class: "rival-diamond"
      }));
      plot.append(el("line", { x1: nowX + 7, y1: yRival, x2: nowX + 11, y2: labelY, class: "right-leader is-rival" }));
      plot.append(el("text", { x: nowX + 16, y: labelY + 1, class: "right-label is-rival" }, `4lfalfa · L${rival.level}`));
      plot.append(el("text", { x: nowX + 16, y: labelY + 11, class: "right-sub" }, `${rival.name} · ${rival.class || "?"}`));
    }

    // Fallen-attempts lane: each row is one league character's lifespan.
    const laneDividerY = laneTitleY - 12;
    plot.append(el("line", { x1: plotLeft, y1: laneDividerY, x2: plotRight, y2: laneDividerY, class: "lane-divider" }));
    plot.append(el("text", { x: plotLeft, y: laneTitleY, class: "lane-title" }, `FALLEN ATTEMPTS · ${graves.length} DEAD`));
    plot.append(el("text", { x: plotRight, y: laneTitleY, "text-anchor": "end", class: "lane-sub" }, "bar = lifespan · ✕ = death · blue = current run"));
    attemptsRows.forEach((row, index) => {
      const yy = laneTop + index * rowH + rowH / 2;
      if (index % 2 === 1) {
        plot.append(el("rect", {
          x: plotLeft, y: yy - rowH / 2, width: plotRight - plotLeft, height: rowH, class: "lane-row-band"
        }));
      }
      const startMs = parse(row.createdAt);
      const endMs = row.current ? t1Safe : parse(row.diedAt || row.createdAt);
      const x1 = x(startMs);
      const x2 = Math.max(x1 + 3, x(endMs));
      plot.append(el("line", {
        x1, y1: yy, x2, y2: yy, class: `attempt-bar ${row.current ? "is-current" : "is-dead"}`
      }));
      if (row.current) {
        plot.append(el("circle", { cx: x2, cy: yy, r: 2.8, class: "attempt-current-dot" }));
      } else {
        plot.append(el("line", { x1: x2 - 3.2, y1: yy - 3.2, x2: x2 + 3.2, y2: yy + 3.2, class: "attempt-x" }));
        plot.append(el("line", { x1: x2 - 3.2, y1: yy + 3.2, x2: x2 + 3.2, y2: yy - 3.2, class: "attempt-x" }));
      }
      const tipTitle = row.current
        ? `${row.name} · ${row.class || "?"} · Lv ${row.level} · current run`
        : `${row.name} · ${row.class || "?"} · Lv ${row.level} · fallen`;
      const tipBody = row.current
        ? `Still alive · created ${fmtUTC(row.createdAt)} UTC · currently ${row.area}`
        : `Lived ${fmtMinutes(row.lifespanMinutes)} · died in ${row.area} · ${fmtUTC(row.diedAt)} UTC`;
      plot.append(el("rect", {
        x: Math.max(plotLeft, x1 - 4),
        y: yy - 7,
        width: Math.max(14, Math.min(plotRight, x2 + 6) - Math.max(plotLeft, x1 - 4)),
        height: 14,
        class: "chart-hit",
        "data-tip-title": tipTitle,
        "data-tip-body": tipBody
      }));
    });

    plot.append(el("text", {
      x: plotLeft + (plotRight - plotLeft) / 2, y: H - 6, "text-anchor": "middle", class: "race-axis-title"
    }, "LEAGUE DAY · UTC · STARTED 11 DEC 19:00 UTC"));

    // Legend.
    const legend = $("#chart-legend");
    if (legend) {
      legend.innerHTML = `
        <span class="legend-item"><i class="legend-swatch is-taste"></i> ${esc(taste.name)} · level line</span>
        <span class="legend-item"><i class="legend-swatch is-rival"></i> ${esc(rival.name)} · current level reference</span>
        ${rivalTracked.length >= 2 ? `<span class="legend-item"><i class="legend-swatch is-rival-track"></i> ${esc(rival.name)} · Pi-observed levels</span>` : ""}
        <span class="legend-item"><i class="legend-swatch is-deaths"></i> fallen attempts (${graves.length})</span>
        <span class="legend-item"><i class="legend-swatch is-current-run"></i> current run</span>`;
    }

    // Tooltip wiring.
    const tooltip = $("#chart-tooltip");
    const stage = $("#chart-stage");
    if (tooltip) {
      const show = (event) => {
        const hit = event.target?.closest?.("[data-tip-title]");
        if (!hit) {
          tooltip.hidden = true;
          return;
        }
        tooltip.innerHTML = `<strong>${esc(hit.dataset.tipTitle)}</strong><span>${esc(hit.dataset.tipBody)}</span>`;
        tooltip.hidden = false;
        const rect = (stage || svg).getBoundingClientRect();
        const width = tooltip.offsetWidth || 220;
        const height = tooltip.offsetHeight || 48;
        tooltip.style.left = `${Math.min(rect.width - width - 8, Math.max(8, event.clientX - rect.left + 14))}px`;
        tooltip.style.top = `${Math.max(8, event.clientY - rect.top - height - 10)}px`;
      };
      svg.onpointermove = show;
      svg.onpointerdown = show;
      svg.onpointerleave = () => { tooltip.hidden = true; };
    }

    // Callout and highlight tiles.
    const callout = $("#chart-callout");
    if (callout) {
      callout.innerHTML = `<strong>How to read:</strong> the blue line is <b>${esc(taste.name)}</b>'s logged level climb (L1 → L${currentLevel ?? "?"}). The gold dotted line is <b>${esc(rival.name)}</b>'s current level (L${rival.level ?? "?"}) from poe.ninja — a reference line, since 4lfalfa's level-up history is not public. Below the plot, red bars are d3nd3's fallen league attempts and the blue bar is the current run.`;
    }
    const highlights = $("#race-highlights");
    if (highlights) {
      const fastest = gaps.slice().sort((a, b) => a.hours - b.hours)[0] || null;
      const cutoff = Math.max(t1Safe, state.now) - 24 * 3600000;
      let refLevel = 1;
      points.forEach((p) => { if (p.t <= cutoff) refLevel = p.level; });
      const last24 = currentLevel != null ? Math.max(0, currentLevel - refLevel) : null;
      const tiles = [
        ["Run created", createdAt ? `${fmtUTC(taste.createdAt)} UTC` : "—", createdAt ? `+${lateHours}h into league` : ""],
        ["Fastest level", fastest ? `L${fastest.from.level} → L${fastest.to.level}` : "—", fastest ? `in ${fmtDuration(fastest.hours)}` : ""],
        ["Last 24 hours", last24 != null ? `+${last24} level${last24 === 1 ? "" : "s"}` : "—", "from logged level-ups"],
        ["Active vs wall clock", levelClock, wallClock ? `${wallClock} wall clock · gaps capped at 30m` : ""]
      ];
      highlights.innerHTML = tiles.map(([label, value, sub]) => `
        <div class="race-highlight">
          <span>${esc(label)}</span>
          <strong>${esc(value)}</strong>
          <small>${esc(sub)}</small>
        </div>`).join("");
    }

    // Start mobile readers at the live end of the timeline.
    const scroller = $("#chart-scroll");
    if (scrollMobile && scroller && window.innerWidth < 780) {
      requestAnimationFrame(() => {
        scroller.scrollLeft = scroller.scrollWidth - scroller.clientWidth;
      });
    }
  }

  /* ---------------------------------------------------------------
     Graveyard
  --------------------------------------------------------------- */

  function fmtAgo(iso) {
    const hours = (state.now - parse(iso)) / 3600000;
    if (!Number.isFinite(hours)) return "—";
    if (hours < 1) return `${Math.max(1, Math.round(hours * 60))}m ago`;
    return `${fmtDuration(hours)} ago`;
  }

  function renderGraveyard() {
    const { graveyard } = state.data;
    const { rival, taste } = players();
    const meDeaths = graveyard.leagueDeaths ?? 0;
    const meAttempts = graveyard.leagueAttempts ?? 0;
    const meSurvival = graveyard.survivalRate ?? 0;
    const rivalDeaths = rival.deaths ?? 0;
    const rivalTracked = rival.attempts ?? (rival.characters || []).length;
    const rivalSurvival = rivalTracked ? Math.max(0, 1 - rivalDeaths / rivalTracked) : 0;
    const lead = taste.level != null && rival.level != null ? taste.level - rival.level : null;
    const leadLine = lead == null
      ? "the level race is still being counted"
      : lead > 0
        ? `d3nd3 leads the level race by ${lead} level${lead === 1 ? "" : "s"}`
        : lead < 0
          ? `4lfalfa leads the level race by ${-lead} level${-lead === 1 ? "" : "s"}`
          : "the level race is dead even";

    // Rivalry banter banner.
    const verdict = $("#casualty-verdict");
    if (verdict) {
      const rivalBetterSurvival = rivalSurvival > meSurvival;
      const banter = `4lfalfa#4706 has ${rivalDeaths} dead character${rivalDeaths === 1 ? "" : "s"} and a ${fmtPct(rivalSurvival)} survival rate across ${rivalTracked} tracked characters; d3nd3#3053 has donated ${meDeaths} confirmed corpse${meDeaths === 1 ? "" : "s"} across ${meAttempts} attempts (${fmtPct(meSurvival)} survival). ${rivalBetterSurvival ? "4lfalfa is winning the staying-alive contest" : "d3nd3 is winning the staying-alive contest"} — but ${leadLine}.`;
      verdict.innerHTML = `
        <span class="verdict-icon"><svg><use href="#i-skull"></use></svg></span>
        <div>
          <p class="kicker">The rivalry ledger</p>
          <p class="verdict-copy">${esc(banter)}</p>
        </div>`;
    }

    // Side-by-side ledger comparison.
    const summary = $("#grave-summary");
    if (summary) {
      const lastDead = (graveyard.characters || [])
        .slice()
        .sort((a, b) => parse(b.diedAt) - parse(a.diedAt))[0];
      const rivalAlive = (rival.characters || []).filter((c) => c.status === "alive").length;
      const meter = (fraction, label) => `
        <div class="casualty-meter" title="${fmtPct(fraction)} survival rate">
          <span style="width:${Math.max(4, Math.round(fraction * 100))}%"></span>
          <small>${esc(label)}</small>
        </div>`;
      summary.innerHTML = `
        <article class="casualty-player is-you">
          <div class="casualty-player-head">
            <span class="score-role">${esc(taste.account || "d3nd3#3053")}</span>
            <span class="current-pill">★ ${esc(taste.name)} · L${taste.level ?? "?"}</span>
          </div>
          <h3><span class="casualty-big is-blood">${meDeaths}</span> confirmed deaths</h3>
          <p class="casualty-player-sub">${esc(taste.class || "Unknown")} is d3nd3's current character · last seen ${fmtAgo(taste.lastSeen || graveyard.current?.createdAt)}</p>
          <div class="casualty-stats">
            <div><strong>${meAttempts}</strong><span>attempts</span></div>
            <div><strong>${fmtPct(meSurvival)}</strong><span>survival</span></div>
            <div><strong>${fmtMinutes(graveyard.averageLifeMinutes)}</strong><span>avg fallen life</span></div>
            <div><strong>${fmtMinutes(graveyard.longestLifeMinutes)}</strong><span>longest fallen run</span></div>
          </div>
          ${meter(meSurvival, `${fmtPct(meSurvival)} survival · average life ${fmtMinutes(graveyard.averageLifeMinutes)}`)}
          <p class="casualty-quip">${lastDead ? `Latest donation: <b>${esc(lastDead.name)}</b> (L${lastDead.level} ${esc(lastDead.class)}) in ${esc(lastDead.area)}, ${esc(fmtAgo(lastDead.diedAt))}.` : "No confirmed deaths yet. Suspiciously tidy."}</p>
        </article>
        <article class="casualty-player is-rival">
          <div class="casualty-player-head">
            <span class="score-role">${esc(rival.account || "4lfalfa#4706")}</span>
            <span class="current-pill">★ ${esc(rival.name)} · L${rival.level ?? "?"}</span>
          </div>
          <h3><span class="casualty-big is-gold">${rivalDeaths}</span> dead characters</h3>
          <p class="casualty-player-sub">${esc(rival.class || "Unknown")} is 4lfalfa's current character · ${rivalAlive} still in HC SSF</p>
          <div class="casualty-stats">
            <div><strong>${rivalTracked}</strong><span>characters tracked</span></div>
            <div><strong>${fmtPct(rivalSurvival)}</strong><span>survival</span></div>
            <div><strong>${rivalDeaths}</strong><span>no longer in HC SSF</span></div>
            <div><strong>L${rival.level ?? "?"}</strong><span>current level</span></div>
          </div>
          ${meter(rivalSurvival, `${fmtPct(rivalSurvival)} survival · ${rivalTracked - rivalDeaths} still in HC SSF`)}
          <p class="casualty-quip">4lfalfa's dead characters are no longer in <b>HC SSF</b>; they now sit in SSF Conquerors, which only happens when a hardcore character dies. Cause of death: not exposed by poe.ninja.</p>
        </article>`;
    }

    // Local confirmed deaths, newest first.
    const list = $("#grave-list");
    if (list) {
      const longest = Math.max(1, graveyard.longestLifeMinutes || 1);
      const dead = (graveyard.characters || [])
        .slice()
        .sort((a, b) => parse(b.diedAt) - parse(a.diedAt));
      list.innerHTML = dead.map((g) => {
        const accent = classAccent({ class: g.class });
        const share = Math.max(5, Math.min(100, Math.round((g.lifespanMinutes / longest) * 100)));
        const cause = g.cause && !/not recorded/i.test(g.cause)
          ? g.cause
          : "Cause not recorded by Client.txt";
        return `
          <article class="grave-card" style="--class-accent:${accent}">
            <div class="grave-top">
              <span class="grave-icon"><svg><use href="#i-skull"></use></svg></span>
              <span class="grave-tag">Confirmed</span>
              <span class="grave-level">Lv ${g.level}</span>
            </div>
            <h3 class="grave-name">${esc(g.name)}</h3>
            <p class="grave-meta">${esc(g.class)} · Level ${g.level}</p>
            <div class="grave-life-row">
              <div class="grave-life"><strong>${fmtMinutes(g.lifespanMinutes)}</strong><span>lifespan</span></div>
              <div class="grave-when"><strong>${fmtUTC(g.diedAt)} UTC</strong><span>${esc(fmtAgo(g.diedAt))}</span></div>
            </div>
            <div class="grave-life-bar" title="${share}% of d3nd3's longest fallen run"><span style="width:${share}%"></span></div>
            <p class="grave-area">Fell in <b>${esc(g.area)}</b></p>
            <p class="grave-cause">${esc(cause)}</p>
          </article>`;
      }).join("");
      const note = $("#grave-list-note");
      if (note) {
        note.textContent = `Newest first · ${dead.length} confirmed · bar = lifespan vs longest fallen run (${fmtMinutes(graveyard.longestLifeMinutes)})`;
      }
    }

    const allTime = $("#graveyard-alltime");
    if (allTime) allTime.textContent = graveyard.allTimeNote;

    // 4lfalfa's dead characters (confirmed by no longer being in HC SSF).
    const rivalEl = $("#rival-grave");
    if (rivalEl) {
      const characters = rival.characters || [];
      const hc = characters.filter((c) => c.hc);
      const ssf = characters.filter((c) => !c.hc);
      const dead = ssf.slice().sort((a, b) => (b.level || 0) - (a.level || 0));
      const label = (c) => `<b>${esc(c.name)}</b>${c.current ? " ★" : ""} (L${c.level ?? "?"}${c.class ? ` ${esc(c.class)}` : ""})`;
      const hcLine = hc.length
        ? `${hc.map(label).join(", ")} are still in HC SSF; ★ ${esc(rival.name)} (${esc(rival.class || "current")}) is the current (last logged-in) character.`
        : "No hardcore character is currently visible.";
      const profileLink = rival.profileUrl
        ? `<a class="rival-grave-link" href="${esc(rival.profileUrl)}" target="_blank" rel="noopener noreferrer"><svg><use href="#i-link"></use></svg> poe.ninja</a>`
        : "";
      const deadCards = dead.map((c) => {
        const accent = classAccent({ class: c.class });
        return `
          <article class="grave-card rival-card" style="--class-accent:${accent}">
            <div class="grave-top">
              <span class="grave-icon"><svg><use href="#i-skull"></use></svg></span>
              <span class="grave-tag">Deceased</span>
              <span class="grave-level">Lv ${c.level ?? "?"}</span>
            </div>
            <h3 class="grave-name">${esc(c.name)}</h3>
            <p class="grave-meta">${esc(c.class || "Class not fetched")} · Level ${c.level ?? "?"}</p>
            <div class="grave-rival-fact"><span>League</span><strong>SSF Conquerors</strong></div>
            <p class="grave-area">No longer in HC SSF — now sitting in <b>SSF Conquerors</b>.</p>
            <p class="grave-cause">Death confirmed by league status: hardcore characters move to SSF Conquerors only when they die.</p>
          </article>`;
      }).join("");

      rivalEl.innerHTML = `
        <div class="rival-grave-head">
          <span class="grave-icon"><svg><use href="#i-skull"></use></svg></span>
          <div>
            <p class="kicker">4lfalfa's fallen ledger</p>
            <h3 id="rival-grave-title">${esc(rival.account || "4lfalfa#4706")} · dead characters</h3>
          </div>
          ${profileLink}
        </div>
        <div class="rival-grave-layout">
          <div class="rival-grave-summary">
            <div class="rival-grave-grid">
              <div><strong>${rivalTracked}</strong><span>characters tracked</span></div>
              <div><strong>${rivalDeaths}</strong><span>dead characters</span></div>
              <div><strong>${fmtPct(rivalSurvival)}</strong><span>survival rate</span></div>
              <div><strong>L${rival.level ?? "?"}</strong><span>current level</span></div>
            </div>
            <p class="rival-grave-note">${hcLine}</p>
            <p class="rival-grave-fine">League-cycle view only. 4lfalfa's characters outside HC SSF are confirmed dead: hardcore characters migrate to SSF Conquerors on death. The all-time character count before this league is not exposed by poe.ninja.</p>
          </div>
          <div class="rival-dead-grid">
            ${deadCards || `<div class="skill-side-empty"><p>No dead characters — suspiciously tidy.</p></div>`}
          </div>
        </div>`;
    }

    // Everybody still breathing.
    const standingEl = $("#still-standing");
    if (standingEl) {
      const standingSide = (p, role) => {
        const alive = (p.characters || []).filter((c) => c.status === "alive");
        return `
          <div class="standing-side">
            <div class="standing-head">
              <div><p class="kicker">${esc(role)}</p><h3>${esc(p.account || "")}</h3></div>
              <span class="standing-count">${alive.length} alive</span>
            </div>
            <div class="standing-chips">
              ${alive.map((c) => `
                <article class="standing-chip${c.current ? " is-current" : ""}">
                  <div class="standing-chip-top">
                    <span class="standing-level">Lv ${c.level ?? "?"}</span>
                    ${c.current ? '<span class="roster-badge is-current">★ Current</span>' : '<span class="roster-badge is-alive">HC SSF</span>'}
                  </div>
                  <h4>${esc(c.name)}</h4>
                  <p>${esc(c.class || "Class not fetched")}</p>
                </article>`).join("") || '<p class="skill-none">Nobody alive.</p>'}
            </div>
          </div>`;
      };
      standingEl.innerHTML = `
        <div class="standing-title">
          <span class="grave-icon"><svg><use href="#i-eye"></use></svg></span>
          <div><p class="kicker">Still breathing</p><h3>Still standing</h3></div>
          <p class="standing-note">The last-logged-in character on each account is highlighted in gold; everyone else is waiting on the bench.</p>
        </div>
        <div class="standing-grid">${standingSide(rival, "4lfalfa")}${standingSide(taste, "d3nd3")}</div>`;
    }
  }

  /* ---------------------------------------------------------------
     Ladder
  --------------------------------------------------------------- */

  function renderLadder() {
    const { ladder } = state.data;
    const { taste } = players();
    const you = taste.level;

    $("#ladder-top").textContent = `Lv ${ladder.topLevel}`;
    $("#ladder-top-sub").textContent = `${ladder.topName} · ${ladder.topClass}`;
    $("#ladder-cutoff").textContent = `Lv ${ladder.cutoffLevel}`;
    $("#ladder-cutoff-sub").textContent = you != null ? `${ladder.cutoffLevel - you} levels above d3nd3` : "—";
    $("#ladder-median").textContent = `Lv ${ladder.medianLevel}`;
    $("#ladder-median-sub").textContent = "half the visible ladder is here or higher";
    $("#ladder-you").textContent = you != null ? `Lv ${you}` : "—";
    $("#ladder-you-sub").textContent = you != null ? `${ladder.topLevel - you} below the leader` : "—";
    $("#ladder-generated").textContent = `Snapshot ${fmtUTC(ladder.generatedAt || state.data.meta.generatedAt)} UTC · ${fmtNum(ladder.sampled)} characters`;

    const histogram = $("#histogram");
    if (histogram) {
      const max = Math.max(...ladder.bins.map((b) => b.count));
      histogram.innerHTML = ladder.bins.map((b) => {
        const pct = Math.max(2, (b.count / max) * 100);
        const classes = ["histogram-col"];
        if (b.level <= ladder.cutoffLevel && ladder.cutoffLevel < b.level + 5) classes.push("is-cutoff");
        if (b.count === max) classes.push("is-peak");
        return `
          <div class="${classes.join(" ")}" title="${b.count} characters at levels ${b.level}–${b.level + 4}">
            <span class="histogram-count">${b.count}</span>
            <span class="histogram-bar" style="height:${pct}%"></span>
            <span class="histogram-label">${b.level}–${b.level + 4}</span>
          </div>`;
      }).join("");
    }

    const copy = $("#ladder-copy");
    if (copy) {
      const youClass = esc(taste.class || "Unknown");
      const youLevel = you != null ? `, level ${you}` : "";
      const belowCutoff = you != null ? ladder.cutoffLevel - you : "—";
      const belowLeader = you != null ? ladder.topLevel - you : "—";
      copy.innerHTML = `The visible ladder starts at <strong>level ${ladder.cutoffLevel}</strong>. d3nd3's current character <strong>${esc(taste.name)}</strong> (${youClass}${youLevel}) is <strong>${belowCutoff} levels below the cutoff</strong> and <strong>${belowLeader} below the leader</strong> (level ${ladder.topLevel}).`;
    }

    const classBars = $("#class-bars");
    if (classBars) {
      const maxClass = Math.max(...ladder.classCounts.map((c) => c.count));
      classBars.innerHTML = ladder.classCounts.map((c) => `
        <div class="class-bar-row">
          <span class="class-bar-label">${esc(c.class)}</span>
          <span class="class-bar-track"><span class="class-bar-fill" style="width:${(c.count / maxClass) * 100}%"></span></span>
          <span class="class-bar-count">${c.count}</span>
        </div>`).join("");
    }
  }

  /* ---------------------------------------------------------------
     Oracle
  --------------------------------------------------------------- */

  function seededRandom(seed) {
    let t = seed + 0x6d2b79f5;
    return function () {
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function renderOracle() {
    const { oracle } = state.data;
    const { rival, taste } = players();
    const target = state.oracleTarget === "drevakthar" ? rival : taste;
    const isKnown = target.level != null;

    $$("[data-oracle-target]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.oracleTarget === state.oracleTarget);
    });

    const subject = $("#oracle-subject");
    if (subject) subject.textContent = target.name;

    if (!isKnown) {
      setOracle(
        "No public profile",
        "Unknown",
        "When poe.ninja data exists",
        0
      );
      return;
    }

    const rng = seededRandom(state.oracleRoll + 7);
    const pick = (arr) => arr[Math.floor(rng() * arr.length)];
    const location = pick(oracle.locations);
    const cause = pick(oracle.causes);
    const eta = pick(oracle.etas);
    const confidence = pick(oracle.confidence);

    setOracle(location, cause, eta, confidence);
  }

  function setOracle(location, cause, eta, confidence) {
    const loc = $("#oracle-location");
    if (loc) loc.textContent = location;
    const c = $("#oracle-cause");
    if (c) c.textContent = cause;
    const e = $("#oracle-eta");
    if (e) e.textContent = eta;
    const conf = $("#oracle-confidence");
    if (conf) conf.textContent = confidence ? `${confidence}%` : "—";
    const bar = $("#oracle-confidence-bar");
    if (bar) bar.style.width = `${confidence || 0}%`;
  }

  function setupOracleControls() {
    $$("[data-oracle-target]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.oracleTarget = btn.dataset.oracleTarget;
        state.oracleRoll += 1;
        renderOracle();
      });
    });

    const reroll = $("#oracle-reroll");
    if (reroll) {
      reroll.addEventListener("click", () => {
        state.oracleRoll += 1;
        renderOracle();
        const card = $(".oracle-card");
        if (card && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
          card.animate(
            [
              { transform: "translateY(0)" },
              { transform: "translateY(-3px)" },
              { transform: "translateY(0)" }
            ],
            { duration: 240, easing: "ease-out" }
          );
        }
      });
    }
  }

  function renderDoom() {
    const { graveyard } = state.data;
    const deaths = (graveyard.characters || []).map((g) => parse(g.diedAt));
    const lastDeath = deaths.length ? Math.max(...deaths) : null;
    const sinceHours = lastDeath ? (state.now - lastDeath) / 3600000 : null;

    const number = $("#doom-number");
    if (number) {
      if (sinceHours == null) {
        number.textContent = "—";
      } else if (sinceHours >= 48) {
        const d = Math.floor(sinceHours / 24);
        const h = Math.floor(sinceHours % 24);
        number.innerHTML = `${d}<small>d</small> ${h}<small>h</small>`;
      } else {
        number.innerHTML = `${Math.floor(sinceHours)}<small>h</small>`;
      }
    }

    const label = $("#doom-label");
    if (label) label.textContent = "since the last confirmed death on this account";

    const small = $("#doom-small");
    if (small) {
      small.textContent = `The current survivor, ${graveyard.current.name}, is ${fmtDuration((state.now - parse(graveyard.current.createdAt)) / 3600000)} old and has not yet donated a corpse to the league.`;
    }

    const meter = $(".doom-meter span");
    if (meter) {
      const pct = sinceHours == null ? 0 : Math.min(100, (sinceHours / 48) * 100);
      meter.style.width = `${pct}%`;
    }
  }

  /* ---------------------------------------------------------------
     Ticking clocks
  --------------------------------------------------------------- */

  function tick() {
    state.now = Date.now();

    $$("[data-age-since]").forEach((el) => {
      const since = parse(el.dataset.ageSince);
      if (!Number.isNaN(since)) el.textContent = fmtDurationLong((state.now - since) / 3600000);
    });

    const headerDay = $("#league-day");
    if (headerDay && state.data) {
      const start = parse(state.data.meta.leagueStart);
      headerDay.textContent = `League day ${Math.floor((state.now - start) / 86400000) + 1}`;
    }

  }

  /* ---------------------------------------------------------------
     Horizontal tabs
  --------------------------------------------------------------- */

  const TAB_ALIASES = {
    overview: "overview",
    tape: "overview",
    duel: "overview",
    builds: "builds",
    skills: "builds",
    gear: "gear",
    inventory: "gear",
    race: "race",
    chart: "race",
    history: "history",
    graveyard: "history",
    casualties: "history",
    oracle: "history",
    ladder: "ladder",
    data: "data",
    join: "data",
    methodology: "data"
  };

  function tabFromHash(hash) {
    const key = String(hash || "").replace(/^#/, "").trim().toLowerCase();
    return TAB_ALIASES[key] || null;
  }

  function activateTab(name, updateHash = true, scroll = true) {
    const target = TAB_ALIASES[name] || "overview";
    $$(".tab-button").forEach((button) => {
      const active = button.dataset.tab === target;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
      button.tabIndex = active ? 0 : -1;
    });
    $$(".tab-panel").forEach((panel) => {
      const active = panel.dataset.panel === target;
      panel.hidden = !active;
      panel.classList.toggle("is-active", active);
    });

    const activeButton = $(".tab-button.is-active");
    const bar = activeButton?.closest(".tabbar");
    if (bar && activeButton) {
      const barRect = bar.getBoundingClientRect();
      const btnRect = activeButton.getBoundingClientRect();
      if (btnRect.left < barRect.left || btnRect.right > barRect.right) {
        bar.scrollLeft += btnRect.left - barRect.left - (barRect.width - btnRect.width) / 2;
      }
    }

    if (target === "race") renderChart(true);
    if (target === "builds") renderSkillGroups();
    if (target === "gear") renderGear();

    if (updateHash) {
      history.replaceState(null, "", `#${target}`);
    }
    if (scroll && window.scrollY > 0) {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
    tick();
  }

  function setupTabs() {
    const buttons = $$(".tab-button");
    buttons.forEach((button) => {
      button.addEventListener("click", () => activateTab(button.dataset.tab));
      button.addEventListener("keydown", (event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const index = buttons.indexOf(button);
        let next = index;
        if (event.key === "ArrowRight") next = (index + 1) % buttons.length;
        if (event.key === "ArrowLeft") next = (index - 1 + buttons.length) % buttons.length;
        if (event.key === "Home") next = 0;
        if (event.key === "End") next = buttons.length - 1;
        buttons[next].focus();
        activateTab(buttons[next].dataset.tab);
      });
    });

    window.addEventListener("hashchange", () => {
      const tab = tabFromHash(location.hash);
      if (tab) activateTab(tab, false, false);
    });

    activateTab(tabFromHash(location.hash) || "overview", false, false);
  }

  /* ---------------------------------------------------------------
     Reveal (legacy, unused after the tab layout)
  --------------------------------------------------------------- */

  function setupReveal() {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (!("IntersectionObserver" in window)) return;

    const targets = $$(".section, .duel, .join-card");
    const io = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          io.unobserve(entry.target);
        }
      });
    }, { rootMargin: "0px 0px -8% 0px", threshold: 0.05 });

    targets.forEach((el) => {
      el.classList.add("reveal");
      io.observe(el);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
