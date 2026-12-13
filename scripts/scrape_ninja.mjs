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
const url = process.argv[2] || DEFAULT_URL;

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
  const { browser, page } = await launch();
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

    console.log(
      JSON.stringify(
        {
          url,
          account: accountSlug,
          fetchedAt: new Date().toISOString(),
          characters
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
