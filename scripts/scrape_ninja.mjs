#!/usr/bin/env node
/**
 * Scrape the public character list from a poe.ninja PoE2 profile.
 *
 * IMPORTANT: this script is headless-only. It must never open a visible
 * browser window. The player may be in a hardcore fight; a stray window is
 * not worth the risk. Do not change `headless: true`.
 *
 * Usage:
 *   node scripts/scrape_ninja.mjs https://poe.ninja/poe2/profile/4lfalfa-4706
 *
 * Output is JSON on stdout. Exit codes:
 *   0  characters found
 *   2  page loaded but no character links (challenge/empty profile)
 *   1  unexpected error
 */

import { chromium } from "playwright";
import { pathToFileURL } from "node:url";

const DEFAULT_URL = "https://poe.ninja/poe2/profile/4lfalfa-4706";
const args = process.argv.slice(2);
const listOnly = args.includes("--list-only");
const url = args.find((arg) => !arg.startsWith("--")) || DEFAULT_URL;

const parseCharacterPage = (text) => {
  const grab = (label) => {
    const match = text.match(new RegExp(`${label}\\n([^\\n]+)`));
    return match ? match[1].trim() : null;
  };
  const number = (label) => {
    const value = grab(label);
    if (!value) return null;
    const match = value.replace(/,/g, "").match(/-?\d+(?:\.\d+)?/);
    return match ? Number(match[0]) : null;
  };

  // poe.ninja shows the ascendancy here once the character has one, e.g.
  // "Level 34 Disciple of Varashta" or "Level 42 Titan". Capture the whole
  // line instead of only the first word (which used to truncate "Martial
  // Artist" to "Martial" and "Disciple of Varashta" to "Disciple").
  const header = text.match(/Level\s+(\d+)\s+([^\n]+)/);
  const lastFetchedText = text.match(/LAST FETCHED\n([^\n]+)/)?.[1]?.trim() || null;

  const skillsBlock =
    text.split(/\nSkills\n/)[1]?.split(/\n(?:Account|Contribute)\n/)[0] || "";
  const lines = skillsBlock
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  const skills = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^\d+$/.test(line) || /^(Passive tree|OPEN|ENLARGE)$/i.test(line)) {
      if (/^(Passive tree|OPEN|ENLARGE)$/i.test(line)) break;
      continue;
    }
    const next = lines[index + 1];
    const level = next && /^\d+$/.test(next) ? Number(next) : null;
    if (level !== null) index += 1;
    skills.push({ name: line, level });
  }

  return {
    level: header ? Number(header[1]) : null,
    class: header ? header[2].trim() : null,
    ascendancy: null,
    lastFetchedText,
    sheet: {
      attributes: grab("Attributes"),
      movementSpeed: grab("Movement Speed"),
      charges: grab("Charges"),
      life: number("Life"),
      energyShield: number("Energy shield"),
      mana: number("Mana"),
      spirit: number("Spirit"),
      armour: number("Armour"),
      damageReduction: grab("Damage Reduction"),
      evasion: number("Evasion rating"),
      evadeChance: grab("Evade chance"),
      block: grab("Block"),
      resistances: grab("Resistances"),
      ehp: grab("Effective Health Pool"),
      maxHit: grab("Max Hit"),
      lifeRegen: grab("Life regen"),
      manaRegen: grab("Mana regen"),
      energyShieldRecharge: grab("Energy shield recharge"),
      passiveTree: grab("Passive tree"),
      skills
    }
  };
};

const cleanGameText = (value) =>
  String(value || "")
    .replace(/\[([^|\]]+)\|([^\]]+)\]/g, "$2")
    .replace(/\[([^\]]+)\]/g, "$1");

const itemProperties = (item) => {
  const result = [];
  for (const property of item.properties || []) {
    const name = cleanGameText(property.name || "");
    const values = (property.values || []).map((value) => cleanGameText(value[0]));
    if (!values.length) continue;
    if (name.includes("{")) {
      let text = name;
      values.forEach((value, index) => {
        text = text.replace(new RegExp(`\\{${index}\\}`, "g"), value);
      });
      result.push(text);
    } else {
      result.push(`${name}: ${values.join(" / ")}`);
    }
  }
  return result;
};

const compactSkills = (model) =>
  (model.skills || [])
    .map((group) => {
      const gems = group.allGems || [];
      const main = gems.find((gem) => !gem.itemData?.support);
      if (!main) return null;
      return {
        main: main.name,
        level: main.level ?? null,
        supports: gems
          .filter((gem) => gem.itemData?.support)
          .map((gem) => gem.name)
      };
    })
    .filter(Boolean);

const compactGear = (model) => {
  const slotLabels = {
    Helm: "Helmet",
    BodyArmour: "Body Armour",
    Ring: "Ring 1",
    Ring2: "Ring 2",
    Weapon2: "Weapon Swap"
  };
  const order = {
    Helm: 0,
    Amulet: 1,
    BodyArmour: 2,
    Weapon: 3,
    Offhand: 4,
    Weapon2: 5,
    Gloves: 6,
    Belt: 7,
    Ring: 8,
    Ring2: 9,
    Boots: 10
  };
  const flaskLabels = { 0: "Life Flask", 1: "Mana Flask", 2: "Charm", 3: "Charm" };

  const items = (model.items || []).map((entry) => {
    const item = entry.itemData || {};
    return {
      slot: slotLabels[item.inventoryId] || item.inventoryId || "Item",
      slotKey: item.inventoryId || "Item",
      name: cleanGameText(item.name || item.typeLine || item.baseType),
      base: cleanGameText(item.baseType || item.typeLine),
      rarity: item.rarity || "Normal",
      ilvl: item.ilvl ?? null,
      icon: item.icon || "",
      properties: itemProperties(item),
      mods: (item.explicitMods || []).map(cleanGameText),
      implicit: (item.implicitMods || []).map(cleanGameText),
      runes: (item.runeMods || []).map(cleanGameText),
      sockets: (item.sockets || []).length
    };
  });
  items.sort((left, right) => (order[left.slotKey] ?? 99) - (order[right.slotKey] ?? 99));

  const flasks = (model.flasks || []).map((entry) => {
    const item = entry.itemData || {};
    const x = item.x ?? 0;
    return {
      slot: flaskLabels[x] || "Flask",
      name: cleanGameText(item.name || item.typeLine || item.baseType),
      base: cleanGameText(item.baseType || item.typeLine),
      rarity: item.rarity || "Normal",
      ilvl: item.ilvl ?? null,
      icon: item.icon || "",
      properties: itemProperties(item),
      mods: (item.explicitMods || []).map(cleanGameText),
      implicit: (item.implicitMods || []).map(cleanGameText),
      runes: [],
      sockets: 0
    };
  });
  const flaskOrder = { "Life Flask": 0, "Mana Flask": 1, Charm: 2 };
  flasks.sort((left, right) => (flaskOrder[left.slot] ?? 9) - (flaskOrder[right.slot] ?? 9));

  return {
    updatedAt: model.updatedUtc || model.lastCheckedUtc || null,
    items,
    flasks,
    pob: model.pathOfBuildingExport || null
  };
};

const relativeMinutes = (text) => {
  if (!text) return null;
  if (/just now/i.test(text)) return 0;
  const match = text.match(/(\d+)\s*(minute|hour|day)/i);
  if (!match) return null;
  const value = Number(match[1]);
  const unit = match[2].toLowerCase();
  if (unit === "hour") return value * 60;
  if (unit === "day") return value * 1440;
  return value;
};

const launch = async () => {
  const browser = await chromium.launch({
    // Safety rail: do not make this visible. See the header comment.
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--disable-blink-features=AutomationControlled"
    ]
  });
  const context = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 " +
      "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    viewport: { width: 1500, height: 1100 }
  });
  const page = await context.newPage();
  return { browser, page };
};

const normalizeHref = (href) => {
  try {
    return decodeURIComponent(new URL(href, "https://poe.ninja").pathname).toLowerCase();
  } catch {
    return String(href || "").toLowerCase();
  }
};

const cleanClass = (value) =>
  String(value || "")
    .replace(/\s+/g, " ")
    .trim() || null;

const updatedMs = (item) => {
  const value = Date.parse(item?.updated || "");
  return Number.isFinite(value) ? value : 0;
};

// poe.ninja can keep a stale HC SSF row after a character dies and moves to
// SSF Conquerors (non-HC), leaving two rows with the same name: an older HC
// snapshot and the newer SSF row. A non-HC row with the same/higher level or a
// newer/equal timestamp supersedes the stale HC row. If a name is later reused
// for a fresh HC character newer than the old SSF row, both are kept.
const canonicalizeCharacters = (characters) => {
  const groups = new Map();
  const order = [];
  characters.forEach((item, index) => {
    if (!item?.name) return;
    const key = String(item.name).trim().toLowerCase();
    if (!groups.has(key)) {
      groups.set(key, []);
      order.push(key);
    }
    groups.get(key).push({ item, index });
  });

  const bestPair = (pairs) =>
    pairs
      .slice()
      .sort((left, right) => {
        const diff = updatedMs(right.item) - updatedMs(left.item);
        if (diff) return diff;
        return (right.item.level || 0) - (left.item.level || 0);
      })[0];

  const mergedRow = (chosen, group) => {
    const merged = { ...chosen.item };
    const originals = group.map((pair) => pair.item);
    if (originals.some((item) => item.current)) merged.current = true;
    if (!merged.class) {
      const fallbackClass = originals.find((item) => item.class)?.class;
      if (fallbackClass) merged.class = fallbackClass;
    }
    if (!Array.isArray(merged.skills) || !merged.skills.length) {
      const fallbackSkills = originals.find(
        (item) => Array.isArray(item.skills) && item.skills.length
      )?.skills;
      if (fallbackSkills) merged.skills = [...fallbackSkills];
    }
    return { item: merged, index: chosen.index };
  };

  const nonHcSupersedes = (nonHc, hc) => {
    if (hc.current && !nonHc.current) return false;
    const hcTs = updatedMs(hc);
    const ssfTs = updatedMs(nonHc);
    const hcLevel = hc.level || 0;
    const ssfLevel = nonHc.level || 0;
    if (hcTs && ssfTs) return ssfTs >= hcTs;
    if (ssfTs && !hcTs) return true;
    if (hcTs && !ssfTs) return ssfLevel >= hcLevel;
    return ssfLevel >= hcLevel;
  };

  const output = [];
  for (const nameKey of order) {
    const group = groups.get(nameKey);
    const hcRows = group.filter((pair) => Boolean(pair.item.hc));
    const nonHcRows = group.filter((pair) => !pair.item.hc);
    if (hcRows.length && nonHcRows.length) {
      const staleHc = new Set(
        hcRows
          .filter((pair) =>
            nonHcRows.some((other) => nonHcSupersedes(other.item, pair.item))
          )
          .map((pair) => pair.item)
      );
      let survivors;
      if (staleHc.size === hcRows.length) {
        // All HC rows were stale tombstones for this dead character; merge
        // missing metadata (e.g. class) from the whole group too.
        survivors = [mergedRow(bestPair(nonHcRows), group)];
      } else {
        const replacement = mergedRow(bestPair(nonHcRows), nonHcRows);
        const remainingHc = hcRows.filter((pair) => !staleHc.has(pair.item));
        survivors = [];
        if (remainingHc.length) {
          survivors.push(mergedRow(bestPair(remainingHc), remainingHc));
        }
        survivors.push(replacement);
        survivors.sort((left, right) => left.index - right.index);
      }
      output.push(...survivors.map((pair) => pair.item));
    } else {
      const chosen = mergedRow(bestPair(group), group);
      output.push(chosen.item);
    }
  }
  return output;
};

const main = async () => {
  let { browser, page } = await launch();
  try {
    // The profile table is rendered from this API. Capturing the JSON gives
    // us poe.ninja's own `isCurrent` flag (the character the account last
    // logged into) instead of guessing by highest level.
    let profileCharacters = null;
    page.on("response", async (response) => {
      if (!/\/poe2\/api\/profile\/characters\/[^/]+\/\d+/.test(response.url())) return;
      try {
        const payload = await response.json();
        if (Array.isArray(payload)) profileCharacters = payload;
      } catch {
        /* fall back to the DOM table below */
      }
    });

    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });

    // Give the profile table and the cookie banner time to settle.
    await page.waitForTimeout(8000);

    const consent = page.getByText("Continue with Recommended Cookies", { exact: true });
    if (await consent.count()) {
      await consent.first().click().catch(() => {});
      await page.waitForTimeout(1200);
    }

    for (let attempt = 0; attempt < 16; attempt += 1) {
      const hasLinks = await page.locator('a[href*="/character/"]').count();
      if (profileCharacters || hasLinks) break;
      await page.waitForTimeout(500);
    }
    await page.waitForTimeout(500);

    const title = await page.title();
    if (/just a moment|attention required/i.test(title)) {
      console.error(`Cloudflare challenge: ${title}`);
      process.exitCode = 2;
      return;
    }

    const rows = await page.$$eval('a[href*="/character/"]', (anchors) =>
      anchors.map((anchor) => {
        const href = anchor.getAttribute("href") || "";
        const row = anchor.closest("tr");
        const cells = row ? Array.from(row.querySelectorAll("td")) : [];
        const classImg = row?.querySelector("img[title], img[alt]");
        return {
          name: (anchor.textContent || "").trim(),
          href,
          levelText: cells[1]?.innerText?.trim() || "",
          rowText: row?.innerText?.trim() || "",
          classTitle: classImg?.getAttribute("title") || classImg?.getAttribute("alt") || null,
          classIcon: classImg?.getAttribute("src") || null,
          current: Boolean(row?.innerText?.includes("★"))
        };
      })
    );

    const urlParts = new URL(url).pathname.split("/").filter(Boolean);
    let accountSlug = urlParts[2] || null;
    let characters = [];

    if (Array.isArray(profileCharacters) && profileCharacters.length) {
      const rowsByHref = new Map(
        rows.filter((row) => row.href).map((row) => [normalizeHref(row.href), row])
      );
      for (const item of profileCharacters) {
        if (!item?.name) continue;
        const leagueSlug = item.leagueUrl || "";
        const league =
          item.league ||
          (/hcssf/i.test(leagueSlug)
            ? "HC SSF Conquerors of Wraeclast"
            : "SSF Conquerors of Wraeclast");
        const href = `https://poe.ninja/poe2/profile/${accountSlug || "unknown"}/${leagueSlug}/character/${encodeURIComponent(item.name)}`;
        const row = rowsByHref.get(normalizeHref(href)) || null;
        const fallbackHc = /HC SSF/i.test(league) || /hcssf/i.test(leagueSlug);
        characters.push({
          name: item.name,
          level: item.level ?? null,
          class: cleanClass(item.className || row?.classTitle || null),
          hc: typeof item.hc === "boolean" ? item.hc : fallbackHc,
          current: typeof item.isCurrent === "boolean" ? item.isCurrent : Boolean(row?.current),
          league,
          leagueSlug,
          updated: item.updated || null,
          eligibility: item.eligibility?.type || null,
          deletable: Boolean(item.deletable),
          skills: (item.skills || []).map((skill) => skill?.name).filter(Boolean),
          classIcon: row?.classIcon || null,
          href
        });
      }
    } else {
      // DOM fallback for when the profile API response is not captured.
      const seen = new Set();
      for (const row of rows) {
        if (!row.href || seen.has(row.href)) continue;
        seen.add(row.href);
        const parts = row.href.split("/").filter(Boolean);
        // /poe2/profile/<account>/<leagueSlug>/character/<name>
        const account = parts[2] || "";
        const leagueSlug = parts[3] || "";
        if (account && !accountSlug) accountSlug = account;
        if (parts[4] !== "character") continue;
        if (!row.name || /^in builds section$/i.test(row.name)) continue;
        const levelMatch = row.levelText.match(/\d+/);
        const level = levelMatch ? Number(levelMatch[0]) : null;
        const isHc = /hcssf/i.test(leagueSlug);
        characters.push({
          name: row.name,
          level,
          class: cleanClass(row.classTitle),
          hc: isHc,
          current: row.current || /★/.test(row.rowText),
          league: isHc
            ? "HC SSF Conquerors of Wraeclast"
            : "SSF Conquerors of Wraeclast",
          leagueSlug,
          updated: null,
          eligibility: null,
          deletable: false,
          skills: [],
          classIcon: row.classIcon,
          href: new URL(row.href, "https://poe.ninja").href
        });
      }
    }

    characters = canonicalizeCharacters(characters);

    if (!characters.length) {
      console.error("No character links found on the profile page.");
      process.exitCode = 2;
      return;
    }

    // Current character = the one the account last logged into (poe.ninja's
    // star / `isCurrent`). Highest level is only a fallback for old profiles.
    const currentCharacter = characters.find((item) => item.current) || null;
    const hc = characters.filter((item) => item.hc);
    const fallbackList = (hc.length ? hc : characters).slice();
    const activeCharacter =
      currentCharacter ||
      fallbackList.sort((left, right) => (right.level || 0) - (left.level || 0))[0] ||
      characters[0];

    let active = {
      ...activeCharacter,
      class: activeCharacter.class || null,
      ascendancy: null,
      lastFetchedText: null,
      sheetFetchedAt: null,
      sheet: null,
      gear: null,
      skillGroups: null
    };

    // The profile API lists characters; the character model has the actual
    // sheet, gem groups, and equipped items. Fetch it only after the list.
    if (!listOnly && activeCharacter?.href) {
      try {
        // Cloudflare challenges a same-page jump from the profile table, but
        // a direct navigation in a fresh browser passes. Use a fresh browser.
        await browser.close();
        const characterSession = await launch();
        browser = characterSession.browser;
        page = characterSession.page;

        let model = null;
        page.on("response", async (response) => {
          if (!/\/model\//.test(response.url())) return;
          try {
            const payload = await response.json();
            if (payload?.charModel) model = payload.charModel;
          } catch {
            /* non-JSON model response; the DOM fallback still works */
          }
        });

        await page.goto(activeCharacter.href, {
          waitUntil: "domcontentloaded",
          timeout: 60000
        });
        await page.waitForTimeout(7000);
        const characterConsent = page.getByText("Continue with Recommended Cookies", {
          exact: true
        });
        if (await characterConsent.count()) {
          await characterConsent.first().click().catch(() => {});
          await page.waitForTimeout(1000);
        }
        for (let attempt = 0; attempt < 20; attempt += 1) {
          if (model) break;
          await page.waitForTimeout(500);
        }

        const characterText = await page.innerText("body").catch(() => "");
        if (characterText && !/not been fetched|has not been fetched/i.test(characterText)) {
          const parsed = parseCharacterPage(characterText);
          const minutes = relativeMinutes(parsed.lastFetchedText);
          active = {
            ...active,
            ...parsed,
            level: activeCharacter.level ?? parsed.level ?? model?.level ?? active.level,
            class: activeCharacter.class || parsed.class || model?.className || null,
            sheetFetchedAt:
              minutes === null
                ? activeCharacter.updated || null
                : new Date(Date.now() - minutes * 60000).toISOString()
          };
          if (activeCharacter.class) active.class = activeCharacter.class;
        }
        if (model) {
          active.gear = compactGear(model);
          active.gearFetchedAt =
            model.updatedUtc || model.lastCheckedUtc || activeCharacter.updated || null;
          active.skillGroups = compactSkills(model);
        }
      } catch (error) {
        console.error(
          `Character page fetch failed: ${error?.message || String(error)}`
        );
      }
    }

    console.log(
      JSON.stringify(
        {
          url,
          account: accountSlug,
          fetchedAt: new Date().toISOString(),
          characters,
          active
        },
        null,
        2
      )
    );
  } finally {
    await browser.close();
  }
};

export { compactGear, compactSkills, parseCharacterPage };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error?.stack || String(error));
    process.exitCode = 1;
  });
}
