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
    oracleRoll: 0,
    raceSelectedKey: null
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

  function currentTheme() {
    return document.documentElement.dataset.theme === "dusk" ? "dusk" : "light";
  }

  function applyTheme(theme) {
    const next = theme === "dusk" ? "dusk" : "light";
    document.documentElement.dataset.theme = next;
    const btn = $("#theme-toggle");
    if (btn) {
      const isDusk = next === "dusk";
      const label = btn.querySelector(".theme-toggle-label");
      if (label) label.textContent = isDusk ? "Light" : "Dusk";
      btn.setAttribute("aria-label", isDusk ? "Switch to light theme" : "Switch to dark theme");
      btn.title = isDusk ? "Switch to light theme" : "Switch to dark theme";
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", next === "dusk" ? "#161a1c" : "#f3efe6");
  }

  function setupTheme() {
    applyTheme(currentTheme());
    const btn = $("#theme-toggle");
    if (!btn) return;
    btn.addEventListener("click", () => {
      const next = currentTheme() === "dusk" ? "light" : "dusk";
      try {
        localStorage.setItem("wd-theme", next);
      } catch (_) {
        /* private mode: theme still switches for this page view */
      }
      applyTheme(next);
    });
  }

  async function boot() {
    setupTheme();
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
    setupRaceControls();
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

  function progressSeriesForCharacter(accountKey, match) {
    const progress = state.progress;
    if (!progress || !match) return [];
    const snapshots = (progress.snapshots || [])
      .filter((snap) => snap.account === accountKey)
      .slice()
      .sort((a, b) => parse(a.at) - parse(b.at));
    const matches = (entry) =>
      entry &&
      entry.name === match.name &&
      (!match.leagueSlug || !entry.leagueSlug || entry.leagueSlug === match.leagueSlug);
    const points = [];
    let lastLevel = null;
    snapshots.forEach((snap) => {
      const entry = matches(snap.current)
        ? snap.current
        : (snap.characters || []).find(matches);
      if (!entry || entry.level == null) return;
      if (lastLevel == null || entry.level !== lastLevel) {
        points.push({ t: parse(snap.at), iso: snap.at, level: entry.level });
        lastLevel = entry.level;
      }
    });
    const current = progress.current?.[accountKey];
    if (match.current !== false && current && matches(current) && current.level != null) {
      const fallbackAt = progress.tracker?.lastEventAt || progress.tracker?.lastCheckedAt || progress.generatedAt;
      if (!points.length) {
        points.push({ t: parse(fallbackAt), iso: fallbackAt, level: current.level });
      } else if (current.level > lastLevel) {
        points.push({ t: parse(fallbackAt), iso: fallbackAt, level: current.level });
      }
    }
    return points;
  }

  function progressSeriesForCurrent(accountKey, player) {
    if (!player) return [];
    return progressSeriesForCharacter(accountKey, {
      name: player.name,
      leagueSlug: null,
      current: true
    });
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
          <p class="tracker-fine">Tracked profiles: ${Object.entries(tracker.accounts || {}).map(([key, slug]) => `${esc(key === "rival" ? "4lfalfa" : "d3nd3")} (${esc(slug)})`).join(" · ")}. Pi-observed level changes for both accounts appear on the Race Graphs chart automatically.</p>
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
    deathsEl.title = `${graveyard.leagueDeaths} dead on ${tasteLabel}; ${rival.deaths} dead on ${rivalLabel} (inferred from poe.ninja leagues)`;
    $("#stat-survivors").textContent = state.data.players.filter((p) => p.status === "alive").length;
    $("#stat-gap").textContent = taste.level != null ? ladder.topLevel - taste.level : "—";
    $("#stat-scouted").textContent = `${scouted} / ${state.data.players.length}`;
    const footnote = $("#hero-footnote");
    if (footnote) footnote.textContent = `${graveyard.leagueDeaths} dead on ${tasteLabel} · ${rival.deaths} dead on ${rivalLabel} (inferred from poe.ninja leagues) · current characters shown`;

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
      ? "Alive in HC SSF. Dead HC characters move to SSF Conquerors or are flagged deletable by poe.ninja."
      : "Status inferred from the public poe.ninja profile.";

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
      note.textContent = "Current = the character each account last logged into on poe.ninja (the ★ row). It is the default everywhere on this page; deceased and deleted characters stay in the ledger, never the active roster.";
    }
  }

  function rosterPanelMarkup(p, role) {
    const chars = (p.characters || []).slice();
    const alive = chars.filter((c) => c.status === "alive").length;
    const dead = chars.filter((c) => c.status !== "alive").length;
    const account = p.account || p.owner || role;
    const deathLabel = "dead / deleted";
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
      ? (c.removed
          ? "Removed from poe.ninja roster · deceased"
          : c.deletable
            ? "Deceased · poe.ninja marks this character deletable"
            : c.diedAt
              ? `Died in ${esc(c.area)}`
              : "Outside HC SSF · SSF Conquerors")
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
      ["Roster tracked", rival.attempts != null ? `${rival.attempts}` : "—", taste.attempts != null ? `${taste.attempts}` : "—", false, false],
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
      footnote.innerHTML = `<b>*</b> ${esc(rival.account || "4lfalfa#4706")} has ${rival.deaths ?? "—"} dead characters across ${rival.attempts ?? "—"} tracked poe.ninja characters; ${esc(taste.account || "d3nd3#3053")} has ${graveyard.leagueDeaths ?? 0} dead or deleted across ${graveyard.leagueAttempts ?? 0}. Dead or deleted characters are inferred from non-HC SSF Conquerors rows, poe.ninja's deletable flag, or removal from the roster.`;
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
    if (/sorc|varashta|stormweaver|chronomancer/.test(text)) return "var(--class-sorc)";
    if (/warrior|titan|warbringer/.test(text)) return "var(--class-warrior)";
    if (/monk|invoker|martial|chayula/.test(text)) return "var(--class-monk)";
    return "var(--accent)";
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

  let gearPinnedTrigger = null;
  let gearActiveTrigger = null;

  const normalizeRarity = (rarity) =>
    String(rarity || "normal").toLowerCase().replace(/[^a-z]/g, "") || "normal";

  function buildInventoryLayout(items, flasks) {
    const slotMap = {
      Helm: "helmet",
      Amulet: "amulet",
      BodyArmour: "body",
      Weapon: "weapon1",
      Weapon2: "weapon2",
      Gloves: "gloves",
      Belt: "belt",
      Ring: "ring1",
      Ring2: "ring2",
      Boots: "boots"
    };
    const slots = {};
    const extras = [];
    (items || []).forEach((item, index) => {
      const entry = { item, kind: "item", index };
      let key = slotMap[item.slotKey] || null;
      if (item.slotKey === "Offhand") {
        key = !slots.weapon2 ? "weapon2" : !slots.weapon1 ? "weapon1" : null;
      }
      if (key && !slots[key]) slots[key] = entry;
      else extras.push(entry);
    });

    const flaskSlots = { life: null, mana: null, charms: [] };
    (flasks || []).forEach((item, index) => {
      const entry = { item, kind: "flask", index };
      const haystack = `${item.slot || ""} ${item.base || ""} ${item.name || ""}`;
      if (/life flask/i.test(haystack) && !flaskSlots.life) flaskSlots.life = entry;
      else if (/mana flask/i.test(haystack) && !flaskSlots.mana) flaskSlots.mana = entry;
      else if (/charm/i.test(haystack)) flaskSlots.charms.push(entry);
      else extras.push(entry);
    });

    return { slots, flaskSlots, extras };
  }

  function invSlotMarkup(entry, playerId, label, extraClass = "") {
    if (!entry) {
      return `
        <div class="inv-slot is-empty ${esc(extraClass)}" aria-label="${esc(label)} slot: empty">
          <span class="inv-slot-label">${esc(label)}</span>
          <span class="inv-empty-mark" aria-hidden="true">Empty</span>
        </div>`;
    }
    const { item, kind, index } = entry;
    const rarity = normalizeRarity(item.rarity);
    return `
      <button type="button"
        class="inv-item inv-slot rarity-${rarity} ${esc(extraClass)}"
        data-gear-player="${esc(playerId)}"
        data-gear-kind="${kind}"
        data-gear-index="${index}"
        data-gear-slot="${esc(label)}"
        aria-label="${esc(label)}: ${esc(item.name)} — ${esc(item.rarity || "Normal")}. Click for item details.">
        <span class="inv-slot-label">${esc(label)}</span>
        ${item.ilvl != null ? `<span class="inv-slot-ilvl">${esc(item.ilvl)}</span>` : ""}
        <span class="inv-slot-art">
          <img src="${esc(item.icon || "")}" alt="" loading="lazy" referrerpolicy="no-referrer">
        </span>
        <span class="inv-slot-name">${esc(item.name)}</span>
      </button>`;
  }

  function invCharmsMarkup(charms, playerId) {
    const items = charms.length
      ? charms.map((entry) => {
          const rarity = normalizeRarity(entry.item.rarity);
          return `
            <button type="button"
              class="inv-item inv-charm rarity-${rarity}"
              data-gear-player="${esc(playerId)}"
              data-gear-kind="flask"
              data-gear-index="${entry.index}"
              data-gear-slot="Charm"
              aria-label="Charm: ${esc(entry.item.name)} — ${esc(entry.item.rarity || "Normal")}. Click for item details.">
              <img src="${esc(entry.item.icon || "")}" alt="" loading="lazy" referrerpolicy="no-referrer">
            </button>`;
        }).join("")
      : `<span class="inv-empty-mark" aria-hidden="true">Empty</span>`;
    return `
      <div class="inv-slot inv-charms ${charms.length ? "" : "is-empty"}">
        <span class="inv-slot-label">Charms</span>
        <div class="inv-charm-row">${items}</div>
      </div>`;
  }

  function gearTooltipMarkup(item, isFlask, slotLabel) {
    const rarity = normalizeRarity(item.rarity);
    const mods = [
      ...(item.implicit || []).map((mod) => ({ mod, kind: "is-implicit" })),
      ...(item.mods || []).map((mod) => ({ mod, kind: "" })),
      ...(item.runes || []).map((mod) => ({ mod, kind: "is-rune" }))
    ];
    const properties = item.properties || [];
    return `
      <div class="inv-tip-card rarity-${rarity}">
        <div class="inv-tip-head">
          <span class="inv-tip-kind">${esc(item.rarity || "Normal")} · ${esc(slotLabel || item.slot || (isFlask ? "Flask" : "Item"))}</span>
          <h4>${esc(item.name)}</h4>
          <p class="inv-tip-base">${esc(item.base || "")}</p>
        </div>
        ${properties.length || item.ilvl != null ? `
          <div class="inv-tip-props">
            ${properties.map((prop) => `<span>${esc(prop)}</span>`).join("")}
            ${item.ilvl != null ? `<span>Item level ${esc(item.ilvl)}</span>` : ""}
          </div>` : ""}
        ${mods.length ? `<div class="inv-tip-sep"></div><ul class="inv-tip-mods">${mods.map(({ mod, kind }) => `<li class="${kind}">${esc(mod)}</li>`).join("")}</ul>` : ""}
        ${!mods.length && !properties.length ? `<p class="inv-tip-none">No modifiers recorded.</p>` : ""}
      </div>`;
  }

  function renderGear() {
    const grid = $("#gear-grid");
    if (!grid) return;
    const { rival, taste } = players();
    gearPinnedTrigger = null;
    gearActiveTrigger = null;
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
    const { slots, flaskSlots, extras } = buildInventoryLayout(items, flasks);
    const slot = (key, label, extraClass = "") =>
      invSlotMarkup(slots[key] || null, p.id, label, extraClass);
    const extrasMarkup = extras.length
      ? `<div class="inv-extras">
          <span class="inv-slot-label">Other equipped</span>
          <div class="inv-extra-row">
            ${extras.map((entry) => invSlotMarkup(entry, p.id, entry.item.slot || "Item", "inv-slot-extra")).join("")}
          </div>
        </div>`
      : "";

    return `
      <article class="gear-panel inv-panel">
        <div class="gear-panel-head">
          <div>
            <p class="kicker">${p.id === "drevakthar" ? "4lfalfa's current kit" : "d3nd3's current kit"} · ★</p>
            <h3>${esc(p.name)}</h3>
            <p class="build-class">${esc(p.class)} · Level ${p.level ?? "?"}${p.account ? ` · ${esc(p.account)}` : ""}</p>
          </div>
          <span class="build-badge is-public">${items.length} items · ${flasks.length} flasks</span>
        </div>
        <div class="inv-stage">
          <div class="inv-body" aria-hidden="true">
            <svg viewBox="0 0 180 360" class="inv-body-silhouette">
              <circle cx="90" cy="48" r="27" />
              <path d="M90 78c-27 0-47 16-54 43l-14 53c-2 9 3 17 12 18 8 1 15-4 17-12l8-27 3 39-8 68c-2 11 4 17 12 17 8 0 12-5 13-14l7-57h8l7 57c1 9 5 14 13 14 8 0 14-6 12-17l-8-68 3-39 8 27c2 8 9 13 17 12 9-1 14-9 12-18l-14-53c-7-27-27-43-54-43Z" />
            </svg>
            <img class="inv-body-portrait" src="${esc(p.portrait)}" alt="">
          </div>
          <div class="inv-board" role="group" aria-label="${esc(p.name)} equipped inventory">
            ${slot("weapon1", "Weapon 1", "inv-slot-weapon1")}
            ${slot("helmet", "Helmet", "inv-slot-helmet")}
            ${slot("weapon2", "Weapon 2", "inv-slot-weapon2")}
            ${slot("ring1", "Ring 1", "inv-slot-ring1")}
            ${slot("body", "Body Armour", "inv-slot-body")}
            ${slot("amulet", "Amulet", "inv-slot-amulet")}
            ${slot("gloves", "Gloves", "inv-slot-gloves")}
            ${slot("belt", "Belt", "inv-slot-belt")}
            ${slot("ring2", "Ring 2", "inv-slot-ring2")}
            ${slot("boots", "Boots", "inv-slot-boots")}
            ${invSlotMarkup(flaskSlots.life, p.id, "Life Flask", "inv-slot-life")}
            ${invCharmsMarkup(flaskSlots.charms, p.id)}
            ${invSlotMarkup(flaskSlots.mana, p.id, "Mana Flask", "inv-slot-mana")}
          </div>
          ${extrasMarkup}
        </div>
        <p class="inv-hint">Hover, focus, or tap an equipped slot to inspect it — layout mirrors the Path of Exile 2 character screen, with the helmet, body armour, belt, and flasks down the centre.</p>
        <div class="inv-tooltip" role="tooltip" hidden></div>
        <div class="gear-footer">
          <span>Model updated ${fmtUTC(gear.updatedAt)} UTC</span>
          <div class="gear-actions">
            ${gear.pob ? `<button type="button" class="btn btn-ghost is-small js-copy-pob" data-copy-pob="${esc(p.id)}">Copy PoB code</button>` : ""}
            ${p.profileUrl ? `<a class="gear-link" href="${esc(p.profileUrl)}" target="_blank" rel="noopener noreferrer"><svg><use href="#i-link"></use></svg> poe.ninja</a>` : ""}
          </div>
        </div>
      </article>`;
  }

  function gearLookupItem(trigger) {
    const player = getPlayer(trigger.dataset.gearPlayer);
    const kind = trigger.dataset.gearKind;
    const index = Number(trigger.dataset.gearIndex);
    const list = kind === "flask" ? player?.gear?.flasks : player?.gear?.items;
    const item = Array.isArray(list) ? list[index] : null;
    return item ? { item, kind, slotLabel: trigger.dataset.gearSlot || item.slot || "Item" } : null;
  }

  function hideGearTooltip() {
    $$(".gear-panel .inv-tooltip").forEach((tip) => {
      tip.hidden = true;
      tip.classList.remove("is-pinned");
    });
    $$(".inv-item.is-active").forEach((el) => el.classList.remove("is-active"));
    gearActiveTrigger = null;
  }

  function showGearTooltip(trigger, pinned = false) {
    const found = gearLookupItem(trigger);
    const panel = trigger.closest(".gear-panel");
    const tooltip = panel?.querySelector(".inv-tooltip");
    if (!found || !panel || !tooltip) return;

    $$(".gear-panel .inv-tooltip").forEach((tip) => {
      if (tip !== tooltip) {
        tip.hidden = true;
        tip.classList.remove("is-pinned");
      }
    });
    $$(".inv-item.is-active").forEach((el) => {
      if (el !== trigger) el.classList.remove("is-active");
    });
    trigger.classList.add("is-active");
    tooltip.innerHTML = gearTooltipMarkup(found.item, found.kind === "flask", found.slotLabel);
    tooltip.hidden = false;
    tooltip.classList.toggle("is-pinned", pinned);
    gearActiveTrigger = trigger;

    if (window.matchMedia("(min-width: 901px)").matches) {
      const stage = panel.querySelector(".inv-stage");
      if (stage) {
        const panelRect = panel.getBoundingClientRect();
        const stageRect = stage.getBoundingClientRect();
        const slotRect = trigger.getBoundingClientRect();
        const tipW = tooltip.offsetWidth || 264;
        const tipH = tooltip.offsetHeight || 220;
        const stageLeft = stageRect.left - panelRect.left;
        const stageTop = stageRect.top - panelRect.top;
        const onLeftHalf = slotRect.left + slotRect.width / 2 < stageRect.left + stageRect.width / 2;
        let left = onLeftHalf
          ? slotRect.right - panelRect.left + 12
          : slotRect.left - panelRect.left - tipW - 12;
        left = Math.max(stageLeft + 4, Math.min(stageLeft + stageRect.width - tipW - 4, left));
        let top = slotRect.top - panelRect.top - 4;
        top = Math.max(stageTop + 4, Math.min(stageTop + Math.max(0, stageRect.height - tipH) + 4, top));
        tooltip.style.left = `${left}px`;
        tooltip.style.top = `${top}px`;
      }
    } else {
      tooltip.style.left = "";
      tooltip.style.top = "";
    }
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

    const triggerFrom = (target) => target?.closest?.("[data-gear-kind]");

    document.addEventListener("mouseover", (event) => {
      const trigger = triggerFrom(event.target);
      if (!trigger || trigger.contains(event.relatedTarget)) return;
      showGearTooltip(trigger, gearPinnedTrigger === trigger);
    });

    document.addEventListener("mouseout", (event) => {
      const trigger = triggerFrom(event.target);
      if (!trigger || trigger.contains(event.relatedTarget)) return;
      if (gearPinnedTrigger === trigger) return;
      if (gearPinnedTrigger) {
        showGearTooltip(gearPinnedTrigger, true);
        return;
      }
      if (gearActiveTrigger === trigger) hideGearTooltip();
    });

    document.addEventListener("focusin", (event) => {
      const trigger = triggerFrom(event.target);
      if (trigger) showGearTooltip(trigger, gearPinnedTrigger === trigger);
    });

    document.addEventListener("focusout", (event) => {
      const trigger = triggerFrom(event.target);
      if (!trigger || gearPinnedTrigger === trigger) return;
      if (gearActiveTrigger === trigger) {
        if (gearPinnedTrigger) showGearTooltip(gearPinnedTrigger, true);
        else hideGearTooltip();
      }
    });

    document.addEventListener("click", (event) => {
      const trigger = triggerFrom(event.target);
      if (!trigger) {
        if (event.target.closest?.(".inv-tooltip")) return;
        if (gearPinnedTrigger) {
          gearPinnedTrigger = null;
          hideGearTooltip();
        }
        return;
      }
      if (gearPinnedTrigger === trigger) {
        gearPinnedTrigger = null;
        hideGearTooltip();
        return;
      }
      gearPinnedTrigger = trigger;
      showGearTooltip(trigger, true);
    });

    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      if (!gearPinnedTrigger && !gearActiveTrigger) return;
      gearPinnedTrigger = null;
      hideGearTooltip();
    });
  }

  /* ---------------------------------------------------------------
     Chart
  --------------------------------------------------------------- */

  function normalizeLevelPoints(raw) {
    const sorted = (raw || [])
      .map((h) => {
        const iso = typeof h.iso === "string" ? h.iso : new Date(h.t).toISOString();
        return { t: parse(h.t), iso, level: h.level, synthetic: Boolean(h.synthetic) };
      })
      .filter((p) => Number.isFinite(p.t) && p.level != null)
      .sort((a, b) => a.t - b.t);
    const points = [];
    sorted.forEach((p) => {
      if (points.length && points[points.length - 1].t === p.t) {
        const previous = points[points.length - 1];
        previous.level = p.level;
        previous.synthetic = previous.synthetic || p.synthetic;
      } else {
        points.push(p);
      }
    });
    return points;
  }

  // Pi observations are sparse snapshots, not continuous play sessions.
  // Pace is the average level change over the wall-clock span between the
  // first and last observation, never a capped-gap "active time" guess.
  function observedPace(points) {
    if (!Array.isArray(points) || points.length < 2) {
      return { levelsPerHour: null, spanHours: null };
    }
    const first = points[0];
    const last = points[points.length - 1];
    const spanHours = (last.t - first.t) / 3600000;
    const levels = last.level - first.level;
    return {
      spanHours,
      levelsPerHour: spanHours > 0.01 && levels > 0 ? levels / spanHours : null
    };
  }

  function buildRaceCatalog() {
    const { rival, taste } = players();
    const catalog = [];
    const accounts = [
      { key: "taste", label: "d3nd3", player: taste },
      { key: "rival", label: "4lfalfa", player: rival }
    ];
    accounts.forEach(({ key, label, player }) => {
      (player.characters || []).forEach((c) => {
        if (!c.name || c.level == null) return;
        let points = normalizeLevelPoints(
          progressSeriesForCharacter(key, {
            name: c.name,
            leagueSlug: c.leagueSlug || null,
            current: Boolean(c.current)
          })
        );
        const fallbackAt = c.updated || player.profileUpdatedAt || state.data.meta.generatedAt;
        if (!points.length) {
          points = [{ t: parse(fallbackAt), iso: fallbackAt, level: c.level, synthetic: true }];
        } else if (c.current && c.level > points[points.length - 1].level) {
          const t = Math.max(parse(fallbackAt), points[points.length - 1].t + 1);
          points.push({ t, iso: fallbackAt, level: c.level, synthetic: true });
        }
        const catalogKey = `${key}:${c.name}:${c.leagueSlug || (c.hc ? "hc" : "ssf")}:${c.status || "alive"}`;
        if (catalog.some((item) => item.key === catalogKey)) return;
        catalog.push({
          key: catalogKey,
          accountKey: key,
          accountLabel: label,
          name: c.name,
          className: c.class || "Class not fetched",
          level: c.level,
          current: Boolean(c.current),
          status: c.status || (c.hc && !c.deletable && !c.removed ? "alive" : "dead"),
          deletable: Boolean(c.deletable),
          removed: Boolean(c.removed),
          points,
          lastPoint: points[points.length - 1],
          league: c.league || null,
          updated: c.updated || null
        });
      });
    });
    return catalog;
  }

  function raceDeadDetail(c) {
    if (c.removed) return "deceased · removed";
    if (c.deletable) return "deceased · deletable";
    return "dead · SSF Conquerors";
  }

  function raceOptionLabel(c) {
    const suffix = c.current
      ? "current"
      : c.status === "dead"
        ? raceDeadDetail(c)
        : "HC SSF";
    return `${c.current ? "★ " : ""}${c.name} · L${c.level ?? "?"} ${c.className || "Unknown"} · ${suffix}`;
  }

  function populateRacePicker(catalog, selected) {
    const select = $("#race-character-select");
    if (!select) return;
    const groups = [];
    [
      { key: "taste", label: "d3nd3" },
      { key: "rival", label: "4lfalfa" }
    ].forEach(({ key, label }) => {
      const items = catalog.filter((c) => c.accountKey === key);
      const current = items.filter((c) => c.current);
      const alive = items.filter((c) => !c.current && c.status !== "dead");
      const dead = items.filter((c) => c.status === "dead");
      if (current.length) groups.push({ label: `${label} · current character`, items: current });
      if (alive.length) groups.push({ label: `${label} · HC SSF roster`, items: alive });
      if (dead.length) groups.push({ label: `${label} · deceased`, items: dead });
    });

    const signature = groups.map((g) => `${g.label}:${g.items.map((c) => `${c.key}=${raceOptionLabel(c)}`).join("|")}`).join(";");
    if (select.dataset.signature !== signature) {
      select.innerHTML = groups.map((group) => `
        <optgroup label="${esc(group.label)}">
          ${group.items.map((c) => `<option value="${esc(c.key)}">${esc(raceOptionLabel(c))}</option>`).join("")}
        </optgroup>`).join("");
      select.dataset.signature = signature;
    }
    select.value = selected.key;
    const meta = $("#race-picker-meta");
    if (meta) {
      const statusBit = selected.current
        ? "current poe.ninja character"
        : selected.status === "dead"
          ? raceDeadDetail(selected)
          : "alive in HC SSF";
      meta.textContent = `${selected.name} · ${statusBit} · ${selected.points.length} Pi observation${selected.points.length === 1 ? "" : "s"} — poe.ninja does not expose level-up history`;
    }
  }

  function renderRaceSummary(selected, other, otherLabel, playersObj, points, currentLevel, pace) {
    const summary = $("#race-summary");
    if (!summary) return;
    const lead = currentLevel != null && other.level != null ? currentLevel - other.level : null;
    const leadLabel = lead == null ? "—" : lead === 0 ? "Tied" : lead > 0 ? `+${lead}` : `${lead}`;
    const leadTitle = selected.status === "dead" ? `Peak vs ${otherLabel} current` : "Head-to-head";
    const leadSub = lead == null
      ? `${otherLabel} level unknown`
      : lead === 0
        ? `tied with ${other.name} (L${other.level})`
        : lead > 0
          ? `levels ahead of ${other.name} (L${other.level})`
          : `levels behind ${other.name} (L${other.level})`;
    const paceValue = pace?.levelsPerHour != null ? pace.levelsPerHour.toFixed(2) : "—";
    const paceSub = pace?.levelsPerHour != null
      ? `levels/h · ${fmtDuration(pace.spanHours)} between Pi observations`
      : "levels/h · needs at least two observations";
    const spanValue = points.length >= 2 && pace?.spanHours != null ? fmtDuration(pace.spanHours) : "—";
    const spanSub = points.length >= 2
      ? `${points.length} Pi observations · L${points[0].level} → L${points[points.length - 1].level}`
      : "needs at least two observations";
    const accountPlayer = selected.accountKey === "rival" ? playersObj.rival : playersObj.taste;
    const tracked = accountPlayer?.attempts ?? accountPlayer?.characters?.length ?? 0;
    const deadCount = accountPlayer?.deaths ?? 0;
    const aliveCount = Math.max(0, tracked - deadCount);

    summary.innerHTML = `
      <article class="race-stat is-you${selected.accountKey === "rival" ? " is-rival-selected" : ""}">
        <span class="race-stat-label">Selected character</span>
        <strong>L${currentLevel ?? "?"}</strong>
        <small>${esc(selected.name)} · ${esc(selected.className || "Unknown")} · ${esc(selected.current ? "current" : selected.status === "dead" ? "deceased" : "HC SSF roster")}</small>
      </article>
      <article class="race-stat is-lead">
        <span class="race-stat-label">${esc(leadTitle)}</span>
        <strong>${esc(leadLabel)}</strong>
        <small>${esc(leadSub)}</small>
      </article>
      <article class="race-stat">
        <span class="race-stat-label">Observed pace</span>
        <strong>${paceValue}</strong>
        <small>${esc(paceSub)}</small>
      </article>
      <article class="race-stat">
        <span class="race-stat-label">Observation span</span>
        <strong>${esc(spanValue)}</strong>
        <small>${esc(spanSub)}</small>
      </article>
      <article class="race-stat">
        <span class="race-stat-label">${esc(selected.accountLabel)} roster</span>
        <strong>${tracked}</strong>
        <small>${aliveCount} alive · ${deadCount} dead</small>
      </article>`;
  }

  function renderChart(scrollMobile = false) {
    const svg = $("#race-chart");
    if (!svg) return;
    const { meta } = state.data;
    const playersObj = players();
    const { rival, taste } = playersObj;
    const t0 = parse(meta.leagueStart);
    const generatedMs = parse(meta.generatedAt);

    const catalog = buildRaceCatalog();
    if (!catalog.length) return;
    const defaultItem = catalog.find((c) => c.accountKey === "taste" && c.current) || catalog[0];
    if (!state.raceSelectedKey || !catalog.some((c) => c.key === state.raceSelectedKey)) {
      state.raceSelectedKey = defaultItem.key;
    }
    const selected = catalog.find((c) => c.key === state.raceSelectedKey) || defaultItem;
    state.raceSelectedKey = selected.key;
    populateRacePicker(catalog, selected);

    const isRivalSelected = selected.accountKey === "rival";
    const otherKey = isRivalSelected ? "taste" : "rival";
    const other = isRivalSelected ? taste : rival;
    const otherLabel = isRivalSelected ? "d3nd3" : "4lfalfa";
    const points = selected.points;
    const currentLevel = selected.level ?? (points.length ? points[points.length - 1].level : null);
    const pace = observedPace(points);

    renderRaceSummary(selected, other, otherLabel, playersObj, points, currentLevel, pace);
    renderRaceTrackerChip();

    // Other account's current character, plus any Pi observations of it.
    const otherCurrent = (other.characters || []).find((c) => c.current) || null;
    let otherSeries = normalizeLevelPoints(
      progressSeriesForCharacter(otherKey, {
        name: other.name,
        leagueSlug: otherCurrent?.leagueSlug || null,
        current: true
      })
    );
    if (!otherSeries.length && other.level != null) {
      const fallback = other.profileUpdatedAt || meta.generatedAt;
      otherSeries = [{ t: parse(fallback), iso: fallback, level: other.level, synthetic: true }];
    }

    const lastPoint = points[points.length - 1] || null;
    const otherLatest = otherSeries.length ? otherSeries[otherSeries.length - 1].t : 0;
    const t1 = Math.max(
      generatedMs,
      lastPoint ? lastPoint.t : generatedMs,
      other.profileUpdatedAt ? parse(other.profileUpdatedAt) : generatedMs,
      otherLatest
    );
    const t1Safe = Math.max(t1, t0 + 3600000);
    const maxH = (t1Safe - t0) / 3600000;

    const W = 1000;
    const H = 470;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.style.setProperty("--race-primary", isRivalSelected ? "var(--chart-rival)" : "var(--chart-taste)");
    svg.style.setProperty("--race-other", isRivalSelected ? "var(--chart-taste)" : "var(--chart-rival)");
    const m = { left: 62, right: 152 };
    const plotLeft = m.left;
    const plotRight = W - m.right;
    const levelTop = 46;
    const levelBottom = 376;
    const plotH = levelBottom - levelTop;
    const axisY = H - 22;

    const maxSeen = Math.max(
      currentLevel || 1,
      other.level || 0,
      ...points.map((p) => p.level),
      ...otherSeries.map((p) => p.level)
    );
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
    const title = el("title", { id: "race-chart-title" }, `Level observations · ${selected.name}`);
    const desc = el("desc", { id: "race-chart-desc" },
      `${selected.name} (${selected.accountLabel}) plotted from ${points.length} Raspberry Pi poe.ninja observation${points.length === 1 ? "" : "s"}. ${other.name} is the current character on the other account at level ${other.level ?? "?"}. poe.ninja does not expose full level-up history, so points appear when the tracker observes level changes.`);
    svg.append(title, desc);

    const defs = el("defs");
    const gradient = el("linearGradient", { id: "runAreaGradient", x1: "0", y1: "0", x2: "0", y2: "1" });
    gradient.append(el("stop", { offset: "0%", class: "run-area-start" }));
    gradient.append(el("stop", { offset: "100%", class: "run-area-end" }));
    defs.append(gradient);
    svg.append(defs);

    const plot = el("g");
    svg.append(plot);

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

    // League-day grid and ticks.
    const dayStep = maxH > 15 * 24 ? 48 : 24;
    for (let h = 0; h <= maxH + 0.01; h += dayStep) {
      const xx = x(t0 + h * 3600000);
      if (xx > plotRight + 1) break;
      plot.append(el("line", { x1: xx, y1: levelTop, x2: xx, y2: levelBottom, class: "race-grid is-day" }));
      plot.append(el("text", {
        x: xx, y: axisY, "text-anchor": h === 0 ? "start" : "middle", class: "race-tick is-day"
      }, `Day ${Math.floor(h / 24) + 1}`));
    }
    plot.append(el("text", {
      x: plotRight, y: levelTop - 13, "text-anchor": "end", class: "now-label"
    }, "SNAPSHOT"));
    plot.append(el("line", { x1: plotRight, y1: levelTop, x2: plotRight, y2: levelBottom, class: "now-line" }));
    plot.append(el("text", {
      x: plotLeft + (plotRight - plotLeft) / 2, y: H - 5, "text-anchor": "middle", class: "race-axis-title"
    }, "LEAGUE DAY · UTC · STARTED 11 DEC 19:00 UTC"));

    // Other account's current level reference line and Pi-observed levels.
    if (other.level != null) {
      const oy = y(other.level);
      plot.append(el("line", { x1: plotLeft, y1: oy, x2: plotRight, y2: oy, class: "other-ref-line" }));
    }
    if (otherSeries.length >= 2) {
      const opts = otherSeries.map((p) => ({ ...p, x: x(p.t), y: y(p.level) }));
      const d = opts.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
      plot.append(el("path", { d, class: "other-tracked-line" }));
      opts.forEach((p) => {
        plot.append(el("circle", { cx: p.x, cy: p.y, r: 3.6, class: "other-tracked-dot" }));
        plot.append(el("circle", {
          cx: p.x, cy: p.y, r: 9, class: "chart-hit",
          "data-tip-title": `Pi tracker · ${other.name} · L${p.level}`,
          "data-tip-body": `Observed ${fmtUTC(p.iso)} UTC by the 24/7 progress tracker`
        }));
      });
    } else if (otherSeries.length === 1) {
      const p = otherSeries[0];
      plot.append(el("circle", {
        cx: x(p.t), cy: y(p.level), r: 3.6, class: "other-tracked-dot"
      }));
    }

    // Selected character observations.
    const drawPoints = points.map((p) => ({ ...p, x: x(p.t), y: y(p.level) }));
    if (drawPoints.length >= 2) {
      const lineD = drawPoints.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
      const areaD = `${lineD} L${drawPoints[drawPoints.length - 1].x.toFixed(1)} ${levelBottom} L${drawPoints[0].x.toFixed(1)} ${levelBottom} Z`;
      plot.append(el("path", { d: areaD, class: "run-area", fill: "url(#runAreaGradient)" }));
      plot.append(el("path", { d: lineD, class: "run-line-glow" }));
      plot.append(el("path", { d: lineD, class: "run-line" }));
    }

    drawPoints.forEach((point, index) => {
      const previous = index ? drawPoints[index - 1] : null;
      const isFirst = index === 0;
      const isLast = index === drawPoints.length - 1;
      if (drawPoints.length === 1) {
        plot.append(el("circle", { cx: point.x, cy: point.y, r: 11, class: "run-single-halo" }));
      }
      plot.append(el("circle", {
        cx: point.x, cy: point.y,
        r: drawPoints.length === 1 ? 5 : (isFirst || isLast ? 4 : 2.5),
        class: `run-dot${isLast ? " is-last" : ""}${point.synthetic ? " is-synthetic" : ""}`
      }));
      const tipTitle = `Level ${point.level} · ${fmtUTC(point.iso)} UTC`;
      let tipBody;
      if (isFirst) {
        tipBody = `${selected.name} · first Pi observation`;
      } else {
        const gapHours = (point.t - previous.t) / 3600000;
        const gained = point.level - previous.level;
        tipBody = `+${gained} level${gained === 1 ? "" : "s"} in ${fmtDuration(gapHours)}${point.synthetic ? " (latest poe.ninja level)" : ""}`;
      }
      plot.append(el("circle", {
        cx: point.x, cy: point.y, r: 9, class: "chart-hit",
        "data-tip-title": tipTitle, "data-tip-body": tipBody
      }));
    });

    if (drawPoints.length) {
      const last = drawPoints[drawPoints.length - 1];
      if (selected.status !== "dead" && levelBottom > last.y) {
        plot.append(el("line", {
          x1: last.x, y1: last.y, x2: plotRight, y2: y(last.level), class: "run-tail"
        }));
      }
    }

    // Right-margin endpoint labels with collision avoidance.
    const nowX = plotRight;
    const yPrimary = currentLevel != null ? y(currentLevel) : null;
    const yOther = other.level != null ? y(other.level) : null;
    let primaryLabelY = yPrimary;
    let otherLabelY = yOther;
    if (primaryLabelY != null && otherLabelY != null && Math.abs(primaryLabelY - otherLabelY) < 34) {
      const mid = (primaryLabelY + otherLabelY) / 2;
      if (primaryLabelY <= otherLabelY) {
        primaryLabelY = mid - 17;
        otherLabelY = mid + 17;
      } else {
        primaryLabelY = mid + 17;
        otherLabelY = mid - 17;
      }
    }
    const clampLabel = (value) => Math.max(levelTop + 8, Math.min(levelBottom - 4, value));
    const primaryClass = isRivalSelected ? "is-rival" : "is-you";
    const otherClass = isRivalSelected ? "is-you" : "is-rival";
    if (yPrimary != null) {
      if (isRivalSelected) {
        plot.append(el("path", {
          d: `M${nowX} ${yPrimary - 6} L${nowX + 6} ${yPrimary} L${nowX} ${yPrimary + 6} L${nowX - 6} ${yPrimary} Z`,
          class: `rival-diamond${selected.current ? "" : " is-past"}${selected.status === "dead" ? " is-dead" : ""}`
        }));
      } else {
        plot.append(el("circle", {
          cx: nowX, cy: yPrimary, r: 5,
          class: `run-now-dot${selected.current ? "" : " is-past"}${selected.status === "dead" ? " is-dead" : ""}`
        }));
      }
      const labelY = clampLabel(primaryLabelY);
      const sub = `${selected.name}${selected.status === "dead" ? " · deceased" : selected.current ? "" : " · HC SSF roster"}`;
      plot.append(el("line", { x1: nowX + 4, y1: yPrimary, x2: nowX + 11, y2: labelY, class: `right-leader ${primaryClass}` }));
      plot.append(el("text", { x: nowX + 16, y: labelY + 1, class: `right-label ${primaryClass}` }, `${selected.accountLabel} · L${currentLevel}`));
      plot.append(el("text", { x: nowX + 16, y: labelY + 11, class: "right-sub" }, sub));
    }
    if (yOther != null) {
      if (isRivalSelected) {
        plot.append(el("circle", { cx: nowX, cy: yOther, r: 4.5, class: "context-now-dot" }));
      } else {
        plot.append(el("path", {
          d: `M${nowX} ${yOther - 6} L${nowX + 6} ${yOther} L${nowX} ${yOther + 6} L${nowX - 6} ${yOther} Z`,
          class: "rival-diamond"
        }));
      }
      const labelY = clampLabel(otherLabelY);
      const sub = `${other.name}${other.class ? ` · ${other.class}` : ""}`;
      plot.append(el("line", { x1: nowX + 4, y1: yOther, x2: nowX + 11, y2: labelY, class: `right-leader ${otherClass}` }));
      plot.append(el("text", { x: nowX + 16, y: labelY + 1, class: `right-label ${otherClass}` }, `${otherLabel} · L${other.level ?? "?"}`));
      plot.append(el("text", { x: nowX + 16, y: labelY + 11, class: "right-sub" }, sub));
    }

    // Legend.
    const legend = $("#chart-legend");
    if (legend) {
      legend.innerHTML = `
        <span class="legend-item"><i class="legend-swatch ${primaryClass}"></i> ${esc(selected.accountLabel)} · ${esc(selected.name)} · selected</span>
        <span class="legend-item"><i class="legend-swatch ${otherClass}"></i> ${esc(other.name)} · ${esc(otherLabel)} current level</span>
        ${otherSeries.length >= 2 ? `<span class="legend-item"><i class="legend-swatch ${isRivalSelected ? "is-taste-track" : "is-rival-track"}"></i> ${esc(other.name)} · Pi-observed levels</span>` : ""}`;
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
      const primaryColor = isRivalSelected ? "amber" : "blue";
      const otherColor = isRivalSelected ? "blue" : "amber";
      callout.innerHTML = `<strong>How to read:</strong> the ${primaryColor} ${drawPoints.length >= 2 ? "line" : "marker"} is <b>${esc(selected.name)}</b>'s level as observed by the 24/7 Pi tracker (${points.length} observation${points.length === 1 ? "" : "s"}). The ${otherColor} dotted line is <b>${esc(other.name)}</b>'s current level (L${other.level ?? "?"}) from poe.ninja${otherSeries.length >= 2 ? ", with its own Pi-observed changes dashed" : ""}. poe.ninja does not expose full level-up history, so more points appear as the tracker observes changes.`;
    }
    const highlights = $("#race-highlights");
    if (highlights) {
      const firstP = points[0];
      const lastP = points[points.length - 1];
      const diff = currentLevel != null && other.level != null ? currentLevel - other.level : null;
      const leagueBit = selected.league ? selected.league.replace("Conquerors of Wraeclast", "CoW") : "poe.ninja";
      const tiles = [
        ["First observation", firstP ? `${fmtUTC(firstP.iso)} UTC` : "—", "24/7 Pi tracker"],
        ["Latest observation", lastP ? `${fmtUTC(lastP.iso)} UTC` : "—", points.length > 1 ? `${points.length} observations recorded` : "waiting for a change"],
        ["Tracked status", selected.current ? "Current character" : selected.status === "dead" ? "Deceased" : "HC SSF roster", leagueBit],
        [`Level vs ${otherLabel} current`, diff != null ? `${diff >= 0 ? "+" : ""}${diff}` : "—", `L${currentLevel ?? "?"} vs ${other.name} L${other.level ?? "?"}`]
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

  function setupRaceControls() {
    const select = $("#race-character-select");
    if (!select) return;
    select.addEventListener("change", () => {
      state.raceSelectedKey = select.value;
      renderChart(false);
    });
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
    const meAttempts = graveyard.leagueAttempts ?? taste.attempts ?? (taste.characters || []).length;
    const meSurvival = graveyard.survivalRate ?? (meAttempts ? 1 - meDeaths / meAttempts : 0);
    const rivalDeaths = rival.deaths ?? 0;
    const rivalTracked = rival.attempts ?? (rival.characters || []).length;
    const rivalAlive = (rival.characters || []).filter((c) => c.status === "alive").length;
    const rivalSurvival = rivalTracked ? Math.max(0, 1 - rivalDeaths / rivalTracked) : 0;
    const meAlive = Math.max(0, meAttempts - meDeaths);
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
      const banter = `4lfalfa#4706 has ${rivalDeaths} dead or deleted character${rivalDeaths === 1 ? "" : "s"} and a ${fmtPct(rivalSurvival)} survival rate across ${rivalTracked} tracked characters; d3nd3#3053 has ${meDeaths} dead or deleted character${meDeaths === 1 ? "" : "s"} across ${meAttempts} tracked characters (${fmtPct(meSurvival)} survival). ${rivalBetterSurvival ? "4lfalfa is winning the staying-alive contest" : "d3nd3 is winning the staying-alive contest"} — but ${leadLine}.`;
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
        .sort((a, b) => (parse(b.diedAt) || 0) - (parse(a.diedAt) || 0))[0];
      const meter = (fraction, label) => `
        <div class="casualty-meter" title="${fmtPct(fraction)} survival rate">
          <span style="width:${Math.max(4, Math.round(fraction * 100))}%"></span>
          <small>${esc(label)}</small>
        </div>`;
      const playerCard = (opts) => `
        <article class="casualty-player ${opts.cls}">
          <div class="casualty-player-head">
            <span class="score-role">${esc(opts.account)}</span>
            <span class="current-pill">★ ${esc(opts.name)} · L${opts.level ?? "?"}</span>
          </div>
          <h3><span class="casualty-big ${opts.bigCls}">${opts.deaths}</span> dead or deleted</h3>
          <p class="casualty-player-sub">${esc(opts.className || "Unknown")} is ${opts.owner}'s current poe.ninja character${opts.seen ? ` · profile updated ${fmtAgo(opts.seen)}` : ""}</p>
          <div class="casualty-stats">
            <div><strong>${opts.tracked}</strong><span>characters tracked</span></div>
            <div><strong>${fmtPct(opts.survival)}</strong><span>survival</span></div>
            <div><strong>${opts.deaths}</strong><span>dead or deleted</span></div>
            <div><strong>L${opts.level ?? "?"}</strong><span>current level</span></div>
          </div>
          ${meter(opts.survival, `${fmtPct(opts.survival)} survival · ${opts.alive} still in HC SSF`)}
          <p class="casualty-quip">${opts.quip}</p>
        </article>`;
      const tasteQuip = lastDead
        ? `Latest dead or deleted character: <b>${esc(lastDead.name)}</b> (L${lastDead.level} ${esc(lastDead.class || "Unknown")}).`
        : "No dead or deleted characters inferred from poe.ninja.";
      summary.innerHTML =
        playerCard({
          cls: "is-you",
          bigCls: "is-blood",
          account: taste.account || "d3nd3#3053",
          name: taste.name,
          level: taste.level,
          className: taste.class,
          owner: "d3nd3",
          seen: taste.lastSeen || taste.profileUpdatedAt,
          deaths: meDeaths,
          tracked: meAttempts,
          alive: meAlive,
          survival: meSurvival,
          quip: tasteQuip
        }) +
        playerCard({
          cls: "is-rival",
          bigCls: "is-gold",
          account: rival.account || "4lfalfa#4706",
          name: rival.name,
          level: rival.level,
          className: rival.class,
          owner: "4lfalfa",
          seen: rival.lastSeen || rival.profileUpdatedAt,
          deaths: rivalDeaths,
          tracked: rivalTracked,
          alive: rivalAlive,
          survival: rivalSurvival,
          quip: "Dead characters either sit in <b>SSF Conquerors</b>, are flagged <b>deletable</b> by poe.ninja, or drop off the roster after deletion. Timestamps and causes are not exposed by poe.ninja."
        });
    }

    // d3nd3's dead characters inferred from poe.ninja league rows.
    const list = $("#grave-list");
    if (list) {
      const dead = (graveyard.characters || []).slice();
      if (!dead.length) {
        list.innerHTML = `
          <div class="skill-side-empty grave-empty">
            <p>No dead or deleted characters inferred from poe.ninja for d3nd3 right now.</p>
            <p>poe.ninja exposes deaths through non-HC league rows, its deletable flag on dead HC characters, and removal from the profile roster.</p>
          </div>`;
      } else {
        list.innerHTML = dead.map((g) => {
          const accent = classAccent({ class: g.class });
          return `
            <article class="grave-card" style="--class-accent:${accent}">
              <div class="grave-top">
                <span class="grave-icon"><svg><use href="#i-skull"></use></svg></span>
                <span class="grave-tag">Deceased</span>
                <span class="grave-level">Lv ${g.level ?? "?"}</span>
              </div>
              <h3 class="grave-name">${esc(g.name)}</h3>
              <p class="grave-meta">${esc(g.class || "Class not fetched")} · Level ${g.level ?? "?"}</p>
              <div class="grave-rival-fact"><span>League</span><strong>${esc(g.area || "SSF Conquerors of Wraeclast")}</strong></div>
              <p class="grave-cause">${esc(g.cause || "Cause not exposed by poe.ninja")}</p>
            </article>`;
        }).join("");
      }
      const note = $("#grave-list-note");
      if (note) {
        note.textContent = dead.length
          ? `${dead.length} dead or deleted character${dead.length === 1 ? "" : "s"} inferred from poe.ninja · details not exposed`
          : "No dead or deleted characters inferred from poe.ninja right now";
      }
    }

    const allTime = $("#graveyard-alltime");
    if (allTime) allTime.textContent = graveyard.allTimeNote;

    // 4lfalfa's dead characters (inferred from no longer being in HC SSF).
    const rivalEl = $("#rival-grave");
    if (rivalEl) {
      const characters = rival.characters || [];
      const hc = characters.filter((c) => c.status === "alive");
      const dead = characters
        .filter((c) => c.status !== "alive")
        .slice()
        .sort((a, b) => (b.level || 0) - (a.level || 0));
      const label = (c) => `<b>${esc(c.name)}</b>${c.current ? " ★" : ""} (L${c.level ?? "?"}${c.class ? ` ${esc(c.class)}` : ""})`;
      const hcLine = hc.length
        ? `${hc.map(label).join(", ")} are still in HC SSF; ★ ${esc(rival.name)} (${esc(rival.class || "current")}) is the current (last logged-in) character.`
        : "No hardcore character is currently visible.";
      const profileLink = rival.profileUrl
        ? `<a class="rival-grave-link" href="${esc(rival.profileUrl)}" target="_blank" rel="noopener noreferrer"><svg><use href="#i-link"></use></svg> poe.ninja</a>`
        : "";
      const deadCards = dead.map((c) => {
        const accent = classAccent({ class: c.class });
        const leagueFact = c.removed
          ? "Removed from roster"
          : c.deletable
            ? "HC SSF · deletable"
            : "SSF Conquerors";
        const areaLine = c.removed
          ? "Removed from the poe.ninja roster after deletion."
          : c.deletable
            ? "Still listed in <b>HC SSF</b>, but poe.ninja flags the character as dead/deletable."
            : "No longer in HC SSF — now sitting in <b>SSF Conquerors</b>.";
        const causeLine = c.removed
          ? "Deletion inferred from the character leaving the roster; hardcore characters only leave via death or deletion."
          : c.deletable
            ? "Death inferred from poe.ninja's deletable flag on this HC SSF character."
            : "Death inferred by league status: hardcore characters move to SSF Conquerors only when they die.";
        return `
          <article class="grave-card rival-card" style="--class-accent:${accent}">
            <div class="grave-top">
              <span class="grave-icon"><svg><use href="#i-skull"></use></svg></span>
              <span class="grave-tag">Deceased</span>
              <span class="grave-level">Lv ${c.level ?? "?"}</span>
            </div>
            <h3 class="grave-name">${esc(c.name)}</h3>
            <p class="grave-meta">${esc(c.class || "Class not fetched")} · Level ${c.level ?? "?"}</p>
            <div class="grave-rival-fact"><span>League</span><strong>${esc(leagueFact)}</strong></div>
            <p class="grave-area">${areaLine}</p>
            <p class="grave-cause">${esc(causeLine)}</p>
          </article>`;
      }).join("");

      rivalEl.innerHTML = `
        <div class="rival-grave-head">
          <span class="grave-icon"><svg><use href="#i-skull"></use></svg></span>
          <div>
            <p class="kicker">4lfalfa's fallen ledger</p>
            <h3 id="rival-grave-title">${esc(rival.account || "4lfalfa#4706")} · dead / deleted characters</h3>
          </div>
          ${profileLink}
        </div>
        <div class="rival-grave-layout">
          <div class="rival-grave-summary">
            <div class="rival-grave-grid">
              <div><strong>${rivalTracked}</strong><span>characters tracked</span></div>
              <div><strong>${rivalDeaths}</strong><span>dead / deleted</span></div>
              <div><strong>${fmtPct(rivalSurvival)}</strong><span>survival rate</span></div>
              <div><strong>L${rival.level ?? "?"}</strong><span>current level</span></div>
            </div>
            <p class="rival-grave-note">${hcLine}</p>
            <p class="rival-grave-fine">League-cycle view only. Dead characters are inferred from non-HC SSF Conquerors rows, poe.ninja's deletable flag, or removal from the roster. The all-time character count before this league is not exposed by poe.ninja.</p>
          </div>
          <div class="rival-dead-grid">
            ${deadCards || `<div class="skill-side-empty"><p>No dead or deleted characters on this account.</p></div>`}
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
          <div><p class="kicker">Alive roster</p><h3>Still standing</h3></div>
          <p class="standing-note">The current character (poe.ninja <code>isCurrent</code> ★) on each account is highlighted in gold; everyone else is an alive HC SSF character. Deceased and deleted characters are excluded.</p>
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

    const initialTab = tabFromHash(location.hash);
    activateTab(initialTab || "overview", false, false);
    if (initialTab) {
      const jumpTop = () => {
        const root = document.documentElement;
        const previous = root.style.scrollBehavior;
        root.style.scrollBehavior = "auto";
        window.scrollTo(0, 0);
        root.style.scrollBehavior = previous;
      };
      jumpTop();
      requestAnimationFrame(jumpTop);
      window.addEventListener("load", jumpTop, { once: true });
    }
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
