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

  const header = text.match(/Level\s+(\d+)\s+([A-Za-z]+)/);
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
    class: header ? header[2] : null,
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

const main = async () => {
  let { browser, page } = await launch();
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });

    // Give the profile table and the cookie banner time to settle.
    await page.waitForTimeout(10000);

    const consent = page.getByText("Continue with Recommended Cookies", { exact: true });
    if (await consent.count()) {
      await consent.first().click().catch(() => {});
      await page.waitForTimeout(1200);
    }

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
        return {
          name: (anchor.textContent || "").trim(),
          href,
          levelText: cells[1]?.innerText?.trim() || "",
          rowText: row?.innerText?.trim() || ""
        };
      })
    );

    const seen = new Set();
    const characters = [];
    let accountSlug = null;

    for (const row of rows) {
      if (!row.href || seen.has(row.href)) continue;
      seen.add(row.href);

      const parts = row.href.split("/").filter(Boolean);
      // /poe2/profile/<account>/<leagueSlug>/character/<name>
      const account = parts[2] || "";
      const leagueSlug = parts[3] || "";
      if (account && !accountSlug) accountSlug = account;
      const levelMatch = row.levelText.match(/\d+/);
      const level = levelMatch ? Number(levelMatch[0]) : null;
      const isHc = /hcssf/i.test(leagueSlug);

      characters.push({
        name: row.name,
        level,
        leagueSlug,
        league: isHc
          ? "HC SSF Conquerors of Wraeclast"
          : "SSF Conquerors of Wraeclast",
        hc: isHc,
        href: new URL(row.href, "https://poe.ninja").href
      });
    }

    if (!characters.length) {
      console.error("No character links found on the profile page.");
      process.exitCode = 2;
      return;
    }

    const hc = characters.filter((item) => item.hc);
    const ssf = characters.filter((item) => !item.hc);
    const activeCharacter = (hc.length ? hc : ssf).sort(
      (left, right) => (right.level || 0) - (left.level || 0)
    )[0];

    let active = {
      ...activeCharacter,
      class: null,
      ascendancy: null,
      lastFetchedText: null,
      sheetFetchedAt: null,
      sheet: null
    };

    // The profile table only knows name/level. The character sheet has the
    // class, skills, and defensive stats. Fetch it only after the list.
    if (!listOnly && activeCharacter?.href) {
      try {
        // Cloudflare challenges a same-page jump from the profile table, but
        // a direct navigation in a fresh browser passes. Use a fresh browser.
        await browser.close();
        const characterSession = await launch();
        browser = characterSession.browser;
        page = characterSession.page;

        await page.goto(activeCharacter.href, {
          waitUntil: "domcontentloaded",
          timeout: 60000
        });
        await page.waitForTimeout(10000);
        const characterText = await page.innerText("body");
        if (!/not been fetched/i.test(characterText)) {
          const parsed = parseCharacterPage(characterText);
          const minutes = relativeMinutes(parsed.lastFetchedText);
          active = {
            ...active,
            ...parsed,
            sheetFetchedAt:
              minutes === null
                ? null
                : new Date(Date.now() - minutes * 60000).toISOString()
          };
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

main().catch((error) => {
  console.error(error?.stack || String(error));
  process.exitCode = 1;
});
