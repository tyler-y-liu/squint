import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { locate } from "./locate.ts";
import { listControls, markControl, measure, pendingImages, scrollMain } from "./page-scripts.ts";
import type { Act, Size, Tile } from "./types.ts";

export const MAX_TILES = 6;

export const launch = (): Promise<Browser> => chromium.launch();

/** Same host, or an asset. Documents from other hosts and every write are refused, so a run cannot change a live site. */
export function allowed(method: string, isDocument: boolean, url: string, home: string): boolean {
  if (method !== "GET" && method !== "HEAD") return false;
  return !isDocument || new URL(url).host === new URL(home).host;
}

const inFlight = new WeakMap<Page, Set<object>>();
/** What a photo covers, in the page's own pixels. innerWidth is no use: it grows with content that is too wide. */
const view = (page: Page) => page.evaluate(() => ({ W: Math.round(visualViewport!.width), H: Math.round(visualViewport!.height) }));

export async function open(browser: Browser, size: Size, home: string, dpr = size.dpr): Promise<{ ctx: BrowserContext; page: Page; settled: Settled }> {
  const ctx = await browser.newContext({
    viewport: { width: size.width, height: size.height }, deviceScaleFactor: dpr, isMobile: size.mobile, hasTouch: size.mobile, locale: "zh-HK",
  });
  try {
    await ctx.route("**/*", (r) => {
      const q = r.request();
      return allowed(q.method(), q.resourceType() === "document", q.url(), home) ? r.continue() : r.abort();
    });
    // The filter above does not see sockets, and a socket can write.
    await ctx.routeWebSocket(/.*/, (ws) => ws.close());
    // Seeded randomness: the same walk has to reach the same screens at every size.
    await ctx.addInitScript(() => {
      let s = 42;
      const next = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
      Math.random = next;
      crypto.getRandomValues = (a) => { const b = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); for (let i = 0; i < b.length; i++) b[i] = next() * 256; return a; };
      // An animation draws numbers all the time, so restart the row at each press, before the page reacts to it.
      let presses = 0;
      for (const t of ["pointerdown", "touchstart", "click"]) addEventListener(t, () => { s = 42 + ++presses * 7919; }, true);
    });
    const page = await ctx.newPage();
    const busy = new Set<object>();
    inFlight.set(page, busy);
    page.on("request", (r) => { if (!["media", "eventsource", "websocket", "ping"].includes(r.resourceType())) busy.add(r); });
    page.on("requestfinished", (r) => busy.delete(r));
    page.on("requestfailed", (r) => busy.delete(r));
    page.on("dialog", (d) => void d.dismiss().catch(() => {}));
    await visit(page, home);
    return { ctx, page, settled: await settle(page) };
  } catch (e) { await ctx.close(); throw e; }
}

/** An error page must never pass for the site: photographed, it would look like a clean result. */
async function visit(page: Page, url: string): Promise<void> {
  const res = await page.goto(url, { waitUntil: "load", timeout: 25_000 });
  if (!res?.ok()) throw new Error(`${url} answered ${res?.status() ?? "nothing"}`);
  if (new URL(page.url()).host !== new URL(url).host) throw new Error(`${url} leads to another host, ${new URL(page.url()).host}; start there instead`);
}

export type Settled = "still" | "moving" | "loading";

/** Waits for pictures and requests, then for two equal photos in a row. Some screens never stop moving; that is fine. */
export async function settle(page: Page, maxLoad = 8000, maxMove = 2800): Promise<Settled> {
  await page.waitForTimeout(500);
  const loadEnd = Date.now() + maxLoad;
  let quiet = 0;
  while (quiet < 2 && Date.now() < loadEnd) {
    quiet = !inFlight.get(page)?.size && !(await page.evaluate(pendingImages, await view(page))) ? quiet + 1 : 0;
    await page.waitForTimeout(150);
  }
  let last = "";
  for (const end = Date.now() + maxMove; Date.now() < end; ) {
    const h = createHash("md5").update(await page.screenshot({ scale: "css" })).digest("hex");
    if (h === last) return quiet < 2 ? "loading" : "still";
    last = h;
    await page.waitForTimeout(300);
  }
  return quiet < 2 ? "loading" : "moving";
}

export const controls = (page: Page) => page.evaluate(listControls);

export class ActError extends Error {
  readonly why: "missing" | "hidden" | "unclickable" | "left";
  constructor(why: ActError["why"], message: string) { super(message); this.why = why; }
}

export async function perform(page: Page, act: Act, home: string): Promise<Settled> {
  if (act.do === "goto") {
    await visit(page, new URL(act.path, home).href);
    return settle(page);
  }
  const before = page.url();
  const popup = page.context().waitForEvent("page", { timeout: 1500 }).catch(() => null);
  if (act.do === "tap") {
    const at = await locate(page, act);
    if (!at) throw new ActError("missing", `「${act.what}」 is not on this screen`);
    await page.touchscreen.tap(at.x, at.y);
  } else {
    const found = await page.evaluate(markControl, act.el);
    if (found !== "ok") throw new ActError(found, `${act.el.tag} "${act.el.name}" is ${found}`);
    const target = page.locator("[data-squint]");
    try {
      if (act.do === "fill") await target.fill(act.text, { timeout: 5000 });
      else await target.click({ timeout: 5000 });
    } catch (e) {
      const m = String(e).match(/from <[^>]+>.{0,80}intercepts pointer events|<[^>]+>.{0,80}intercepts pointer events|outside of the viewport|not stable|not enabled/);
      throw new ActError("unclickable", `${act.el.tag} "${act.el.name}": ${m?.[0] ?? String(e).slice(0, 200)}`);
    }
  }
  const settled = await settle(page);
  const other = await popup;
  if (other) {
    const url = other.url();
    await other.close();
    if (!url.startsWith("http") || new URL(url).host !== new URL(home).host) throw new ActError("left", "it opens another site in a new tab");
    await visit(page, url);
    return settle(page);
  }
  if (!page.url().startsWith("http") || new URL(page.url()).host !== new URL(home).host) {
    // A refused navigation leaves the browser's own error page behind, which would be photographed as a blank screen.
    await visit(page, before);
    await settle(page);
    throw new ActError("left", "it leads to another site or sends a form");
  }
  return settled;
}

export const scrollTo = async (page: Page, y: number | null) => page.evaluate(scrollMain, { y, ...(await view(page)) });

export async function photograph(page: Page, base: string, max = MAX_TILES): Promise<{ tiles: Tile[]; gaps: string[] }> {
  const start = await scrollTo(page, null), gaps: string[] = [];
  const step = Math.round(start.view * 0.88);
  const count = start.full > start.view + 8 ? 1 + Math.ceil((start.full - start.view) / step) : 1;
  const tiles: Tile[] = [];
  for (let i = 0; i < Math.min(count, max); i++) {
    let top = start.top;
    if (count > 1) { top = (await scrollTo(page, i * step)).top; if ((await settle(page, 5000, 900)) === "loading") gaps.push(`第 ${i + 1} 屏的图没加载完`); }
    if (i && top <= tiles[i - 1]!.scrollY) break;
    const file = `${base}-${i}.png`;
    writeFileSync(file, await page.screenshot());
    tiles.push({ file, scrollY: top, hints: await page.evaluate(measure, await view(page)) });
  }
  if (count > 1) await scrollTo(page, start.top);
  if (count > max) gaps.push(`太长，后面 ${count - max} 屏没看`);
  // Content that is too wide also stops the browser from scrolling all the way down.
  else if (tiles.at(-1)!.scrollY + start.view < start.full - 8) gaps.push("最下面一截滚不到，没拍");
  if (start.others) gaps.push(`还有 ${start.others} 块自己能滚的区域，只看了露出来的部分`);
  return { tiles, gaps };
}
