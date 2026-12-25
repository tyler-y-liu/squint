import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { listControls, markControl, measure } from "./page-scripts.ts";
import type { Act, Size, Tile } from "./types.ts";

export const MAX_TILES = 5;

export const launch = (): Promise<Browser> => chromium.launch();

/** Same host, or an asset. Documents from other hosts and every write are refused, so a run cannot change a live site. */
export function allowed(method: string, isDocument: boolean, url: string, home: string): boolean {
  if (method !== "GET" && method !== "HEAD") return false;
  return !isDocument || new URL(url).host === new URL(home).host;
}

export async function open(browser: Browser, size: Size, home: string, dpr = size.dpr): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    viewport: { width: size.width, height: size.height }, deviceScaleFactor: dpr, isMobile: size.mobile, hasTouch: size.mobile, locale: "zh-HK",
  });
  await ctx.route("**/*", (r) => {
    const q = r.request();
    return allowed(q.method(), q.resourceType() === "document", q.url(), home) ? r.continue() : r.abort();
  });
  // Seeded randomness: the same walk has to reach the same screens at every size.
  await ctx.addInitScript(() => {
    let s = 42;
    Math.random = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  });
  const page = await ctx.newPage();
  page.on("dialog", (d) => void d.dismiss().catch(() => {}));
  await page.goto(home, { waitUntil: "load", timeout: 25_000 });
  await settle(page);
  return { ctx, page };
}

/** Waits until two photos in a row match, or gives up: some screens never stop moving. */
export async function settle(page: Page, max = 3500): Promise<boolean> {
  await page.waitForTimeout(700);
  let last = "";
  for (const end = Date.now() + max; Date.now() < end; ) {
    const h = createHash("md5").update(await page.screenshot({ scale: "css" })).digest("hex");
    if (h === last) return true;
    last = h;
    await page.waitForTimeout(350);
  }
  return false;
}

export const controls = (page: Page) => page.evaluate(listControls);

export class ActError extends Error {
  readonly why: "missing" | "hidden" | "unclickable";
  constructor(why: "missing" | "hidden" | "unclickable", message: string) { super(message); this.why = why; }
}

export async function perform(page: Page, act: Act, home: string): Promise<void> {
  if (act.do === "goto") {
    await page.goto(new URL(act.path, home).href, { waitUntil: "load", timeout: 25_000 });
  } else {
    const found = await page.evaluate(markControl, act.el);
    if (found !== "ok") throw new ActError(found, `${act.el.tag} "${act.el.name}" is ${found}`);
    const target = page.locator("[data-squint]");
    try {
      if (act.do === "fill") await target.fill(act.text, { timeout: 5000 });
      else await target.click({ timeout: 5000 });
    } catch (e) {
      const m = String(e).match(/<[^>]+>.{0,80}intercepts pointer events|outside of the viewport|not stable|not enabled/);
      throw new ActError("unclickable", `${act.el.tag} "${act.el.name}": ${m?.[0] ?? String(e).slice(0, 200)}`);
    }
  }
  await settle(page);
}

export async function photograph(page: Page, base: string, max = MAX_TILES): Promise<{ tiles: Tile[]; skipped: number }> {
  const { h, full, y0 } = await page.evaluate(() => ({ h: innerHeight, full: document.documentElement.scrollHeight, y0: scrollY }));
  const step = Math.round(h * 0.88);
  const count = full > h + 8 ? 1 + Math.ceil((full - h) / step) : 1;
  const tiles: Tile[] = [];
  for (let i = 0; i < Math.min(count, max); i++) {
    if (count > 1) { await page.evaluate((y) => scrollTo({ top: y, behavior: "instant" }), i * step); await page.waitForTimeout(450); }
    const file = `${base}-${i}.png`;
    writeFileSync(file, await page.screenshot());
    tiles.push({ file, scrollY: await page.evaluate(() => scrollY), hints: await page.evaluate(measure) });
  }
  if (count > 1) await page.evaluate((y) => scrollTo({ top: y, behavior: "instant" }), y0);
  return { tiles, skipped: Math.max(0, count - max) };
}
