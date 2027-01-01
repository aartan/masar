/**
 * Audit screenshot harness: captures every route at three viewports in both
 * themes, plus a few interaction states (command palette, shortcuts dialog,
 * mobile navigation sheet), and records console/page errors per route.
 *
 * Output: /tmp/opencode/ui-audit/<theme>/<viewport>/<route-slug>.png + errors.json
 * (staging; final evidence is archived to docs/assets/ui-audit in Phase 4).
 *
 * Usage: npm run dev (seeded DB) + `npx tsx scripts/audit-screenshots.ts`
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { chromium, type Page } from "@playwright/test";

const API = "http://127.0.0.1:4782";
const APP = "http://localhost:5173";
const OUT = "/tmp/opencode/ui-audit";

const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 720, hasTouch: false },
  { name: "tablet", width: 834, height: 1112, hasTouch: true },
  { name: "mobile", width: 390, height: 844, hasTouch: true },
] as const;

const THEMES = ["light", "dark"] as const;

interface ApiBoard {
  id: string;
  type: string;
  name: string;
}

async function waitForApi(timeoutMs = 60_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const response = await fetch(`${API}/api/boards`);
      if (response.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`API at ${API} did not become ready within ${timeoutMs}ms`);
}

async function discoverRoutes(): Promise<Array<{ path: string; slug: string }>> {
  const boardsResponse = await fetch(`${API}/api/boards`);
  const { boards } = (await boardsResponse.json()) as { boards: ApiBoard[] };
  const projectsResponse = await fetch(`${API}/api/projects`);
  const { projects } = (await projectsResponse.json()) as { projects: ApiBoard[] };

  const routes: Array<{ path: string; slug: string }> = [
    { path: "/", slug: "overview" },
    { path: "/calendar", slug: "calendar" },
    { path: "/conflicts", slug: "conflicts" },
    { path: "/account", slug: "account" },
    { path: "/account/delete", slug: "account-delete" },
    { path: "/no-such-route", slug: "not-found" },
  ];
  for (const project of projects.slice(0, 1)) {
    routes.push({ path: `/projects/${project.id}`, slug: "project" });
  }
  for (const board of boards.slice(0, 6)) {
    routes.push({ path: `/boards/${board.id}`, slug: `space-${board.type}` });
  }
  return routes;
}

/** Scroll the main scrollable container to its bottom so both folds are captured. */
async function scrollableElement(page: Page) {
  return page.evaluate(() => {
    const candidates = Array.from(document.querySelectorAll("main *")).filter((el) => {
      const style = getComputedStyle(el);
      return (
        el.scrollHeight > el.clientHeight + 24 &&
        (style.overflowY === "auto" || style.overflowY === "scroll")
      );
    });
    candidates.sort((a, b) => b.scrollHeight - a.scrollHeight);
    return candidates.length;
  });
}

async function capture(
  page: Page,
  route: { path: string; slug: string },
  dir: string,
  errors: Record<string, string[]>,
  errorKey: string,
) {
  errors[errorKey] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors[errorKey]!.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => errors[errorKey]!.push(`pageerror: ${error.message}`));

  await page.goto(`${APP}${route.path}`, { waitUntil: "networkidle" });
  await page.waitForTimeout(600); // let entrance animations settle
  await page.screenshot({ path: join(dir, `${route.slug}.png`) });

  if ((await scrollableElement(page)) > 0) {
    await page.evaluate(() => {
      const candidates = Array.from(document.querySelectorAll("main *"))
        .filter((el) => {
          const style = getComputedStyle(el);
          return (
            el.scrollHeight > el.clientHeight + 24 &&
            (style.overflowY === "auto" || style.overflowY === "scroll")
          );
        })
        .sort((a, b) => b.scrollHeight - a.scrollHeight);
      candidates[0]?.scrollTo({ top: candidates[0].scrollHeight });
    });
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(dir, `${route.slug}-bottom.png`) });
  }

  if (route.path === "/") {
    await page.keyboard.press("ControlOrMeta+K");
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(dir, "overview-palette.png") });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    await page.keyboard.press("?");
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(dir, "overview-shortcuts.png") });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
  }
}

async function main() {
  await waitForApi();
  const routes = await discoverRoutes();

  const browser = await chromium.launch();
  const errors: Record<string, string[]> = {};

  for (const theme of THEMES) {
    for (const viewport of VIEWPORTS) {
      const dir = join(OUT, theme, `${viewport.width}x${viewport.height}`);
      mkdirSync(dir, { recursive: true });

      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        hasTouch: viewport.hasTouch,
        deviceScaleFactor: 1,
      });
      await context.addInitScript((value) => {
        localStorage.setItem("masar:theme", value);
      }, theme);
      const page = await context.newPage();

      for (const route of routes) {
        const key = `${theme}/${viewport.name}/${route.slug}`;
        try {
          await capture(page, route, dir, errors, key);
        } catch (error) {
          console.error(`FAILED ${key}:`, error);
          (errors[key] ??= []).push(String(error));
        }
      }

      if (viewport.name === "mobile") {
        // Open the mobile navigation sheet on the overview.
        await page.goto(`${APP}/`, { waitUntil: "networkidle" });
        await page.waitForTimeout(500);
        const menuButton = page.locator("header button").first();
        if (await menuButton.isVisible().catch(() => false)) {
          await menuButton.click();
          await page.waitForTimeout(500);
          await page.screenshot({ path: join(dir, "overview-sheet.png") });
          await page.keyboard.press("Escape");
        }
      }

      await context.close();
    }
  }

  await browser.close();
  writeFileSync(join(OUT, "errors.json"), JSON.stringify(errors, null, 2));
  const total = routes.length * THEMES.length * VIEWPORTS.length;
  console.log(
    `[audit-screenshots] Captured ~${total * 2} shots to ${OUT} (routes: ${routes.length})`,
  );
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
