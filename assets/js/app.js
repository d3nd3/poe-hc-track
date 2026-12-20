(() => {
  "use strict";

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const SVG_NS = "http://www.w3.org/2000/svg";

  const state = {
    data: null,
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

  async function boot() {
    try {
      state.data = await fetchData();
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
      const next = await fetchData();
      if (!next?.meta?.generatedAt) return;
      if (next.meta.generatedAt === state.data.meta.generatedAt) return;

      state.data = next;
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
      If you opened this file directly, serve the folder over HTTP instead (Python: <code>python3 -m http.server</code>).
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

  function renderHero() {
    const { ladder, graveyard } = state.data;
    const { rival, taste } = players();
    const scouted = state.data.players.filter((p) => p.level != null).length;
    const totalDeaths = state.data.players.reduce((sum, p) => sum + (p.deaths || 0), 0);
    const rivalLabel = rival.account || "the rival";
    const tasteLabel = taste.account || "you";
    const deathsEl = $("#stat-deaths");
    deathsEl.textContent = totalDeaths;
    deathsEl.title = `${graveyard.leagueDeaths} confirmed on ${tasteLabel}; ${rival.deaths} suspected on ${rivalLabel}`;
    $("#stat-survivors").textContent = state.data.players.filter((p) => p.status === "alive").length;
    $("#stat-gap").textContent = taste.level != null ? ladder.topLevel - taste.level : "—";
    $("#stat-scouted").textContent = `${scouted} / ${state.data.players.length}`;
    const footnote = $("#hero-footnote");
    if (footnote) footnote.textContent = `${graveyard.leagueDeaths} confirmed deaths on ${tasteLabel} · ${rival.deaths} suspected on ${rivalLabel} · current characters shown`;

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
            ? `Rival +${diff}`
            : `You +${Math.abs(diff)}`;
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
        <span class="score-role">${p.id === "drevakthar" ? "Rival" : "You"}${p.account ? ` · ${esc(p.account)}` : ""}</span>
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
    grid.innerHTML = rosterPanelMarkup(rival, "The rival") + rosterPanelMarkup(taste, "You");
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
    const deathLabel = p.id === "drevakthar" ? "suspected deaths" : "confirmed deaths";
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
      badge = `<span class="roster-badge is-dead">${c.confirmed ? "Deceased" : "SSF · suspected death"}</span>`;
    } else {
      badge = `<span class="roster-badge is-alive">HC SSF · alive</span>`;
    }
    const meta = isDead
      ? `${c.area ? `Died in ${esc(c.area)}` : "SSF Conquerors ledger"} · ${c.confirmed ? "confirmed in Client.txt" : "inferred from HC→SSF"}`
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
    if (rivalHead) rivalHead.textContent = `Rival · ${rival.name}`;
    if (tasteHead) tasteHead.textContent = `You · ${taste.name}`;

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
      footnote.innerHTML = `<b>*</b> ${esc(rival.account || "The rival account")} has ${rival.deaths ?? "—"} suspected deaths: those characters sit in SSF Conquerors, where hardcore characters go when they die. ${esc(taste.account || "Your account")} has ${graveyard.leagueDeaths} confirmed deaths across ${graveyard.leagueAttempts} league attempts in Client.txt.`;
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
            <p class="build-eyebrow">${isRival ? "The rival" : "You"} · current${p.current ? " · ★" : ""}</p>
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
        <h4 class="skill-side-title">Rival · ${esc(rival.name)} <span>Level ${rival.level ?? "?"} ${esc(rival.class || "")} · ★ current</span></h4>
        ${groupCards(rival)}
      </div>
      <div class="skill-side">
        <h4 class="skill-side-title">You · ${esc(taste.name)} <span>Level ${taste.level ?? "?"} ${esc(taste.class || "")} · ★ current</span></h4>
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
              <p class="kicker">${p.id === "drevakthar" ? "The rival · current" : "You · current"}</p>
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
            <p class="kicker">${p.id === "drevakthar" ? "The rival's current kit" : "Your current character's kit"} · ★</p>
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

  function renderChart(scrollMobile = false) {
    const svg = $("#race-chart");
    if (!svg) return;
    const { meta, graveyard } = state.data;
    const { rival, taste } = players();
    const t0 = parse(meta.leagueStart);
    const t1 = parse(meta.generatedAt);
    const maxH = (t1 - t0) / 3600000;
    const lateHours = taste.createdAt ? Math.round((parse(taste.createdAt) - t0) / 3600000) : null;
    const levelClock = taste.timeToLevelHours != null ? fmtDuration(taste.timeToLevelHours) : "—";
    const wallClock = taste.wallClockHours != null ? fmtDuration(taste.wallClockHours) : null;

    const W = 940;
    const H = 420;
    const m = { top: 32, right: 28, bottom: 58, left: 58 };
    const plotW = W - m.left - m.right;
    const plotH = H - m.top - m.bottom;
    const tasteLevels = (taste.history || []).map((h) => h.level);
    const yMax = Math.max(12, rival.level ?? 0, taste.level ?? 0, ...tasteLevels) + 1;

    const x = (ms) => m.left + ((ms - t0) / (t1 - t0)) * plotW;
    const y = (level) => m.top + (1 - (level - 1) / (yMax - 1)) * plotH;

    const el = (tag, attrs = {}, text = null) => {
      const node = document.createElementNS(SVG_NS, tag);
      Object.entries(attrs).forEach(([k, v]) => node.setAttribute(k, v));
      if (text != null) node.textContent = text;
      return node;
    };

    svg.innerHTML = "";

    const title = el("title", { id: "race-chart-title" }, "League timeline of levels and deaths");
    const deadCount = state.data.graveyard.characters.length;
    const desc = el("desc", { id: "race-chart-desc" },
      `Local league attempts plotted over league time. ${deadCount} earlier characters died before ${taste.name} was created about ${lateHours} hours into the league; the current run reached level ${taste.level} after ${levelClock} of active play${wallClock ? ` (${wallClock} of wall clock)` : ""}. ${rival.name} (${rival.class || "current rival"}) is level ${rival.level ?? "?"} on poe.ninja; the rival's level-up history is not public.`);
    svg.append(title, desc);

    const plot = el("g");
    svg.append(plot);

    // horizontal grid + y labels
    for (let lvl = 1; lvl <= yMax; lvl += 1) {
      const yy = y(lvl);
      plot.append(el("line", { x1: m.left, y1: yy, x2: W - m.right, y2: yy, class: "grid-line" }));
      if (lvl === 1 || lvl % 2 === 1) {
        plot.append(el("text", { x: m.left - 12, y: yy + 3.5, "text-anchor": "end", class: "axis-tick" }, lvl));
      }
    }

    // x ticks every 6h
    const tickStep = 6;
    for (let h = 0; h <= maxH; h += tickStep) {
      const xx = x(t0 + h * 3600000);
      plot.append(el("line", { x1: xx, y1: m.top, x2: xx, y2: H - m.bottom, class: "grid-line" }));
      plot.append(el("text", { x: xx, y: H - m.bottom + 20, "text-anchor": "middle", class: "axis-tick" }, `+${h}h`));
    }
    const lastX = x(t1);
    plot.append(el("text", { x: lastX, y: H - m.bottom + 20, "text-anchor": "end", class: "axis-tick is-snapshot" }, "snapshot"));

    // axis labels
    plot.append(el("text", { x: m.left + plotW / 2, y: H - 12, "text-anchor": "middle", class: "axis-title" }, "LEAGUE TIME SINCE START"));
    const yLabel = el("text", { x: 16, y: m.top + plotH / 2, "text-anchor": "middle", class: "axis-title", transform: `rotate(-90 16 ${m.top + plotH / 2})` }, "LEVEL");
    plot.append(yLabel);

    // shaded pre-creation band
    if (taste.createdAt) {
      const createdX = x(parse(taste.createdAt));
      plot.append(el("rect", { x: m.left, y: m.top, width: Math.max(0, createdX - m.left), height: plotH, class: "start-band" }));
      plot.append(el("line", { x1: createdX, y1: m.top, x2: createdX, y2: H - m.bottom, class: "start-line" }));
      plot.append(el("text", { x: createdX + 8, y: m.top + 16, class: "start-label" }, `${taste.name} created · +${lateHours}h`));
    }

    // dead attempts
    const graves = (graveyard.characters || []).slice().reverse();
    graves.forEach((g, i) => {
      const start = parse(g.createdAt);
      const end = parse(g.diedAt);
      const x1 = x(start);
      const x2 = x(end);
      const yy = y(2) + (i - 1) * 10;
      const opacity = Math.max(0.55, 0.95 - i * 0.14);
      const group = el("g");
      group.append(
        el("line", {
          x1, y1: yy, x2, y2: yy,
          class: "death-bar",
          opacity
        }),
        el("line", { x1: x2 - 3.2, y1: yy - 3.2, x2: x2 + 3.2, y2: yy + 3.2, class: "death-x", opacity }),
        el("line", { x1: x2 - 3.2, y1: yy + 3.2, x2: x2 + 3.2, y2: yy - 3.2, class: "death-x", opacity })
      );
      const hit = el("circle", { cx: (x1 + x2) / 2, cy: yy, r: 10, fill: "transparent" });
      const tip = el("title", {}, `${g.name} · ${g.class} · level ${g.level} · ${fmtDuration(g.lifespanMinutes / 60)} alive · died in ${g.area}`);
      hit.append(tip);
      group.append(hit);
      plot.append(group);
    });

    // bracket + label for the graveyard cluster
    const firstGrave = graves.length ? parse(graves[graves.length - 1].createdAt) : null;
    const lastGrave = graves.length ? parse(graves[0].diedAt) : null;
    if (firstGrave && lastGrave) {
      const gx1 = x(firstGrave) - 5;
      const gx2 = x(lastGrave) + 8;
      const gy = y(2) - 20;
      plot.append(el("path", { d: `M${gx1} ${gy} v6 H${gx2} v-6`, fill: "none", class: "death-bracket" }));
      plot.append(el("text", { x: (gx1 + gx2) / 2, y: gy - 6, "text-anchor": "middle", class: "death-count" }, `${graves.length} deaths`));
    }

    // rival current level: reference line only, not a timeline
    if (rival.level != null) {
      const ry = y(rival.level);
      plot.append(el("line", { x1: m.left, y1: ry, x2: lastX, y2: ry, class: "rival-line" }));
    }

    // current run line
    if (taste.history && taste.history.length) {
      const points = taste.history.map((h) => ({ x: x(parse(h.t)), y: y(h.level), level: h.level, t: h.t }));
      const last = points[points.length - 1];
      const snapshotPoint = { x: lastX - 2, y: last.y };

      let d = "";
      const longGaps = [];
      points.forEach((p, i) => {
        if (i === 0) {
          d += `M${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
          return;
        }
        const prev = points[i - 1];
        const gapHours = (parse(p.t) - parse(prev.t)) / 3600000;
        if (gapHours > 2) {
          d += ` M${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
          longGaps.push({ from: prev, to: p, hours: gapHours });
        } else {
          d += ` L${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
        }
      });
      plot.append(el("path", { d, class: "line-glow" }));
      plot.append(el("path", { d, class: "line-main" }));

      longGaps.forEach((gap) => {
        const gx = (gap.from.x + gap.to.x) / 2;
        plot.append(
          el("line", {
            x1: gx,
            y1: m.top,
            x2: gx,
            y2: H - m.bottom,
            class: "gap-line"
          })
        );
        plot.append(
          el(
            "text",
            {
              x: gx,
              y: y(10),
              "text-anchor": "middle",
              class: "gap-label"
            },
            `${Math.round(gap.hours)}h gap`
          )
        );
      });

      // dotted tail to snapshot
      plot.append(el("line", {
        x1: last.x, y1: last.y, x2: snapshotPoint.x, y2: snapshotPoint.y,
        class: "snapshot-tail"
      }));

      points.forEach((p) => {
        const dot = el("circle", { cx: p.x, cy: p.y, r: 4, class: "level-dot" });
        const tip = el("title", {}, `${fmtUTC(p.t)} UTC · level ${p.level}`);
        dot.append(tip);
        plot.append(dot);
      });

      // labels for first and last
      plot.append(el("text", { x: points[0].x - 8, y: points[0].y - 8, class: "level-label is-created", "text-anchor": "end" }, "L1 · created"));
      plot.append(el("text", { x: last.x - 6, y: last.y - 12, class: "taste-label", "text-anchor": "end" }, `L${last.level} · ${levelClock}`));

      // small "no further levels" label near snapshot
      plot.append(el("text", { x: snapshotPoint.x, y: snapshotPoint.y + 18, class: "level-label is-snapshot", "text-anchor": "end", opacity: ".8" }, "snapshot"));
    }

    // rival's current level: known, but without a level-up timeline
    if (rival.level != null) {
      const rx = lastX - 12;
      const ry = y(rival.level);
      const diamond = el("path", {
        d: `M${rx} ${ry - 6} L${rx + 6} ${ry} L${rx} ${ry + 6} L${rx - 6} ${ry} Z`,
        class: "rival-diamond"
      });
      diamond.append(el("title", {}, `${rival.name} · level ${rival.level} · current level from poe.ninja · no level-up history`));
      plot.append(diamond);
      plot.append(el("text", { x: rx - 10, y: ry - 7, class: "rival-label", "text-anchor": "end" }, `L${rival.level} · current`));
    }

    // gap between the last corpse and the current run
    if (taste.createdAt && graves.length) {
      const createdX = x(parse(taste.createdAt));
      const lastDeathX = x(parse(graves[0].diedAt));
      const gapHours = Math.round((parse(taste.createdAt) - parse(graves[0].diedAt)) / 3600000);
      const gapX = (lastDeathX + createdX) / 2;
      if (createdX - lastDeathX > 80) {
        plot.append(el("text", { x: gapX, y: y(6), "text-anchor": "middle", class: "gap-title" }, `${gapHours}h gap`));
        plot.append(el("text", { x: gapX, y: y(6) + 15, "text-anchor": "middle", class: "gap-subtitle" }, "no recorded events"));
      }
    }

    // legend
    const legend = $("#chart-legend");
    if (legend) {
      legend.innerHTML = `
        <span class="legend-item"><i class="legend-swatch is-taste"></i> ${esc(taste.name)}</span>
        <span class="legend-item"><i class="legend-swatch is-deaths"></i> deaths</span>
        <span class="legend-item"><i class="legend-swatch is-rival"></i> ${esc(rival.name)} · current level</span>`;
    }

    // callout
    const callout = $("#chart-callout");
    if (callout) {
      callout.innerHTML = `<strong>Active time: ${levelClock} to level ${taste.level}.</strong> ${wallClock ? `Wall clock: ${wallClock} (gaps over 30 minutes are capped in the active estimate). ` : ""}Character created +${lateHours}h into the league. ${esc(rival.name)} is level ${rival.level ?? "?"}; only the rival's current level is public, not a level-up timeline.`;
    }

    // start mobile readers at the live end of the timeline, where the current run line is
    const scroller = $("#chart-scroll");
    if (scrollMobile && scroller && window.innerWidth < 780) {
      requestAnimationFrame(() => {
        scroller.scrollLeft = scroller.scrollWidth - scroller.clientWidth;
      });
    }

    // campaign track under chart
    const track = $("#campaign-track");
    if (track && taste.campaign) {
      track.className = "campaign-track is-large";
      track.innerHTML = taste.campaign.checkpoints.map((c) => {
        const classes = ["campaign-node"];
        if (c.done) classes.push("is-done");
        if (c.current) classes.push("is-current");
        if (c.unknown) classes.push("is-unknown");
        return `<span class="${classes.join(" ")}">${esc(c.label)}</span>`;
      }).join("");
    }
  }

  /* ---------------------------------------------------------------
     Graveyard
  --------------------------------------------------------------- */

  function renderGraveyard() {
    const { graveyard } = state.data;
    const summary = $("#grave-summary");
    if (summary) {
      summary.innerHTML = `
        <div class="grave-summary-item"><span class="grave-summary-value">${graveyard.leagueAttempts}</span><span class="grave-summary-label">attempts</span></div>
        <div class="grave-summary-item"><span class="grave-summary-value">${graveyard.leagueDeaths}</span><span class="grave-summary-label">deaths</span></div>
        <div class="grave-summary-item"><span class="grave-summary-value">${fmtPct(graveyard.survivalRate)}</span><span class="grave-summary-label">survival rate</span></div>
        <div class="grave-summary-item"><span class="grave-summary-value">${fmtMinutes(graveyard.averageLifeMinutes)}</span><span class="grave-summary-label">average life</span></div>`;
    }

    const list = $("#grave-list");
    if (!list) return;

    const dead = graveyard.characters.map((g) => `
      <article class="grave-card">
        <div class="grave-top">
          <span class="grave-icon"><svg><use href="#i-skull"></use></svg></span>
          <span class="grave-tag">Deceased</span>
        </div>
        <h3 class="grave-name">${esc(g.name)}</h3>
        <p class="grave-meta">${esc(g.class)} · Level ${g.level}</p>
        <div class="grave-life"><strong>${fmtMinutes(g.lifespanMinutes)}</strong><span>lifespan</span></div>
        <p class="grave-area">Died in <b>${esc(g.area)}</b></p>
        <p class="grave-cause">${esc(g.cause)}</p>
      </article>`).join("");

    const cur = graveyard.current;
    const curAge = cur.createdAt ? (state.now - parse(cur.createdAt)) / 3600000 : null;
    const currentCard = `
      <article class="grave-card is-current">
        <div class="grave-top">
          <span class="grave-icon"><svg><use href="#i-eye"></use></svg></span>
          <span class="grave-tag">Alive</span>
        </div>
        <h3 class="grave-name">${esc(cur.name)}</h3>
        <p class="grave-meta">${esc(cur.class)} · Level ${cur.level}</p>
        <div class="grave-life"><strong data-age-since="${esc(cur.createdAt)}">—</strong><span>wall clock</span></div>
        <p class="grave-area">Currently in <b>${esc(getPlayer("taste")?.currentArea || "unknown")}</b></p>
        <p class="grave-cause">Status: ${cur.status === "alive" ? "alive" : "deceased"}.</p>
      </article>`;

    list.innerHTML = dead + currentCard;

    const allTime = $("#graveyard-alltime");
    if (allTime) allTime.textContent = graveyard.allTimeNote;

    const rivalEl = $("#rival-grave");
    if (rivalEl) {
      const rival = getPlayer("drevakthar");
      const characters = rival.characters || [];
      const hc = characters.filter((c) => c.hc);
      const ssf = characters.filter((c) => !c.hc);
      const label = (c) => `<b>${esc(c.name)}</b>${c.current ? " ★" : ""} (${c.level})`;
      const ssfLine = ssf.length
        ? `${ssf.map(label).join(", ")} ${ssf.length === 1 ? "sits" : "sit"} in SSF Conquerors — the league where dead hardcore characters go.`
        : "No SSF characters are visible, so there are no suspected deaths yet.";
      const hcLine = hc.length
        ? `${hc.map(label).join(", ")} ${hc.length === 1 ? "is" : "are"} in HC SSF; ★ ${esc(rival.name)} is the current (last logged-in) character.`
        : "No hardcore character is currently visible.";
      const sheetLine = rival.class && rival.class !== "Unknown"
        ? `The current ${esc(rival.name)} (${esc(rival.class)}) sheet and gear are public; the cause of the suspected deaths is not recorded.`
        : "poe.ninja has not fetched this account's current class or gear yet, so the cause of the suspected deaths remains a mystery.";
      const profileLink = rival.profileUrl
        ? `<a class="rival-grave-link" href="${esc(rival.profileUrl)}" target="_blank" rel="noopener noreferrer">
             <svg><use href="#i-link"></use></svg> poe.ninja
           </a>`
        : "";

      rivalEl.innerHTML = `
        <div class="rival-grave-head">
          <span class="grave-icon"><svg><use href="#i-skull"></use></svg></span>
          <div>
            <p class="kicker">The other account</p>
            <h3 id="rival-grave-title">${esc(rival.account || "Rival")}'s suspected ledger</h3>
          </div>
          ${profileLink}
        </div>
        <div class="rival-grave-grid">
          <div><strong>${rival.attempts}</strong><span>characters visible</span></div>
          <div><strong>${rival.deaths}</strong><span>suspected deaths</span></div>
          <div><strong>${rival.level}</strong><span>current level</span></div>
        </div>
        <p class="rival-grave-note">${ssfLine} ${hcLine} ${sheetLine}</p>
        <p class="rival-grave-fine">League-cycle view only. The all-time character count before this league is not exposed by poe.ninja.</p>`;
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
    $("#ladder-cutoff-sub").textContent = you != null ? `${ladder.cutoffLevel - you} levels above you` : "—";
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
      copy.innerHTML = `The visible ladder starts at <strong>level ${ladder.cutoffLevel}</strong>. Your current character <strong>${esc(taste.name)}</strong> (${youClass}${youLevel}) is <strong>${belowCutoff} levels below the cutoff</strong> and <strong>${belowLeader} below the leader</strong> (level ${ladder.topLevel}).`;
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
