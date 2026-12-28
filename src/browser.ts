import { createHash } from "node:crypto";
import { chmodSync, writeFileSync } from "node:fs";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { codeFault, loadFault, sameSite, type Fault } from "./faults.ts";
import { count as plural, output, quote, t } from "./lang.ts";
import { locate, patiently } from "./locate.ts";
import { countCalls, listControls, markControl, measure, pendingImages, scrollMain } from "./page-scripts.ts";
import type { Act, Box, Size, Tile } from "./types.ts";

export const MAX_TILES = 6;

/** Set once from the command line. `state`: a saved sign-in. `posts`: host and path of addresses that may be posted to, for sites that also read that way. */
export const access: { state?: string; posts: string[] } = { posts: [] };

export async function launch(headless = true): Promise<Browser> {
  try { return await chromium.launch({ headless }); }
  catch (e) {
    if (!String(e).includes("Executable doesn't exist")) throw e;
    // Most people have Chrome already, which saves them a download.
    try { return await chromium.launch({ headless, channel: "chrome" }); }
    catch (e) {
      if (!String(e).includes("is not found")) throw e;
      throw new Error("no browser found. Install Google Chrome, or run: npx playwright-core@1.64.0 install chromium");
    }
  }
}

/** Opens a window for the user to sign in, and keeps the session once `done`. squint never sees the password. */
export async function login(browser: Browser, url: string, file: string, done: Promise<unknown>): Promise<void> {
  const ctx = await browser.newContext({ viewport: null, locale: output.locale });
  const page = await ctx.newPage();
  const closed = new Promise<never>((_, no) => {
    const check = () => { if (!ctx.pages().length) no(new Error("the window was closed before the sign-in was saved")); };
    ctx.on("page", (p) => p.on("close", check));
    page.on("close", check);
    browser.on("disconnected", check);
  });
  closed.catch(() => {});
  try {
    // A page that never finishes loading can still be signed in to.
    await page.goto(url, { waitUntil: "commit" });
    await Promise.race([done, closed]);
    // Read once, at the end: for every other site visited on the way this opens a tab for a moment, which would take the keyboard.
    const state = JSON.stringify(await ctx.storageState({ indexedDB: true }));
    writeFileSync(file, state, { mode: 0o600 });
    // The mode above only counts for a new file.
    chmodSync(file, 0o600);
  } finally { await ctx.close(); }
}

/** Same host, or an asset. Documents from other hosts and every write are refused, so a run cannot change a live site. */
export function allowed(method: string, isDocument: boolean, url: string, home: string): boolean {
  const { pathname, host } = new URL(url);
  if (method !== "GET" && method !== "HEAD" && !(method === "POST" && access.posts.includes(host + pathname))) return false;
  return !isDocument || host === new URL(home).host;
}

/** Signing out would end the session for every size still to come. A picture of the sign-out button does not. */
function signsOut(type: string, url: string): boolean {
  const { pathname, search } = new URL(url);
  return !!access.state && ["document", "fetch", "xhr"].includes(type) && /(?<!dia|de)(log|sign)[-_]?(out|off)(?![a-z])/i.test(pathname + search);
}

/** A session that has ended shows a sign-in page, which would be inspected as if it were the site. */
async function signedOut(page: Page, home: string): Promise<boolean> {
  const signIn = (url: string) => /(log|sign)[-_]?in(?![a-z])/i.test(new URL(url).pathname);
  return (signIn(page.url()) && !signIn(home)) || page.locator("input[type=password]:visible").first().isVisible();
}

/** Counting visitors is a write as well, but no page depends on it. */
const COUNTER = /\b(track|tracking|telemetry|metrics?|collect|beacon|funnel|events?|logs?|sentry|rum)\b|analytics/i;
/** Development servers use a socket to reload the page after an edit. The site itself does not need it. */
const RELOADER = /webpack-hmr|__webpack|livereload|^wss?:\/\/[^/]+\/\?token=/;
const inFlight = new WeakMap<Page, Set<object>>();
type Log = { faults: Fault[]; refused: boolean; socket: boolean; visiting: boolean };
const logs = new WeakMap<Page, Log>();
/** Has squint refused a write that this site may have needed? */
export const doubt = (page: Page): boolean => logs.get(page)!.refused;
export const refusedSocket = (page: Page): boolean => logs.get(page)!.socket;
/** What the browser reported since the last call. */
export const takeFaults = (page: Page): Fault[] => logs.get(page)!.faults.splice(0);
/** What a photo covers, in the page's own pixels. innerWidth is no use: it grows with content that is too wide. */
const view = (page: Page) => page.evaluate(() => ({ W: Math.round(visualViewport!.width), H: Math.round(visualViewport!.height) }));

export async function open(browser: Browser, size: Size, home: string, dpr = size.dpr): Promise<{ ctx: BrowserContext; page: Page; settled: Settled }> {
  const ctx = await browser.newContext({
    viewport: { width: size.width, height: size.height }, deviceScaleFactor: dpr, isMobile: size.mobile, hasTouch: size.mobile, locale: output.locale, storageState: access.state,
    // The filter below does not see what a service worker or a shared worker sends.
    serviceWorkers: "block",
  });
  const log: Log = { faults: [], refused: false, socket: false, visiting: false }, refused = new WeakSet<object>();
  try {
    await ctx.route("**/*", (r) => {
      const q = r.request();
      if (allowed(q.method(), q.resourceType() === "document", q.url(), home) && !signsOut(q.resourceType(), q.url())) return r.continue();
      refused.add(q);
      // A beacon is a report to the owner; the page does not wait for its answer.
      if (q.method() !== "GET" && q.method() !== "HEAD" && q.resourceType() !== "ping" && !COUNTER.test(new URL(q.url()).pathname) && sameSite(q.url(), home)) log.refused = true;
      return r.abort();
    });
    // The filter above does not see sockets, and a socket can write.
    await ctx.routeWebSocket(/.*/, (ws) => { if (sameSite(ws.url(), home) && !RELOADER.test(ws.url())) log.socket = true; return ws.close(); });
    await ctx.addInitScript(countCalls);
    // Seeded randomness: the same walk has to reach the same screens at every size.
    await ctx.addInitScript(() => {
      Reflect.deleteProperty(window, "SharedWorker");
      // Blocked, it would resolve to nothing, and pages stumble over that. A refusal is what they know from private windows.
      if (navigator.serviceWorker) Object.defineProperty(navigator.serviceWorker, "register", { value: () => Promise.reject(new DOMException("service worker refused by squint", "SecurityError")), configurable: false, writable: false });
      let s = 42;
      const next = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
      Math.random = next;
      crypto.getRandomValues = (a) => { const b = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); for (let i = 0; i < b.length; i++) b[i] = next() * 256; return a; };
      // An animation draws numbers all the time, so restart the row at each press, before the page reacts to it.
      let presses = 0;
      for (const t of ["pointerdown", "touchstart", "click"]) addEventListener(t, () => { s = 42 + ++presses * 7919; }, true);
    });
    const page = await ctx.newPage();
    logs.set(page, log);
    const busy = new Set<object>();
    const fault = (f: Fault | null) => { if (f) log.faults.push(f); };
    page.on("pageerror", (e) => fault(codeFault(e, log.refused || log.socket)));
    page.on("response", (r) => {
      // An address the walk made up may well be missing.
      if (r.status() >= 400 && !(log.visiting && r.request().resourceType() === "document")) fault(loadFault(r.request(), r.status(), "", home, log.refused));
    });
    page.on("requestfailed", (q) => { if (!refused.has(q)) fault(loadFault(q, 0, q.failure()?.errorText ?? "", home, log.refused)); });
    inFlight.set(page, busy);
    page.on("request", (r) => { if (!["media", "eventsource", "websocket", "ping"].includes(r.resourceType())) busy.add(r); });
    page.on("requestfinished", (r) => busy.delete(r));
    page.on("requestfailed", (r) => busy.delete(r));
    page.on("dialog", (d) => void d.dismiss().catch(() => {}));
    await visit(page, home);
    const settled = await settle(page);
    if (access.state && await signedOut(page, home)) throw new Error("the site asks to sign in, so the saved sign-in no longer works; make a new one with squint login");
    return { ctx, page, settled };
  } catch (e) { await ctx.close(); throw e; }
}

/** An error page must never pass for the site: photographed, it would look like a clean result. */
async function visit(page: Page, url: string): Promise<void> {
  const log = logs.get(page)!;
  log.visiting = true;
  const res = await page.goto(url, { waitUntil: "load", timeout: 25_000 }).finally(() => { log.visiting = false; });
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

async function hold(page: Page, at: { x: number; y: number }, seconds: number): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
    await page.waitForTimeout(Math.min(Math.max(seconds, 0.5), 10) * 1000);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } finally { await cdp.detach(); }
}

/** Share of the picture that differs between two photos of the same size, 0 to 1. `except`: a place to leave out, in pixels of the photo. */
export async function difference(blank: Page, a: Buffer, b: Buffer, except?: Box): Promise<number> {
  return blank.evaluate(async ({ files, except: x }) => {
    const [p, q] = await Promise.all(files.map(async (f) => {
      const i = await createImageBitmap(await (await fetch(`data:image/png;base64,${f}`)).blob());
      const c = new OffscreenCanvas(i.width, i.height).getContext("2d")!;
      c.drawImage(i, 0, 0);
      if (x) c.clearRect(x.x, x.y, x.w, x.h);
      return c.getImageData(0, 0, i.width, i.height).data;
    }));
    if (p!.length !== q!.length) return 1;
    let n = 0;
    for (let i = 0; i < p!.length; i += 4) if (Math.abs(p![i]! - q![i]!) + Math.abs(p![i + 1]! - q![i + 1]!) + Math.abs(p![i + 2]! - q![i + 2]!) > 60) n++;
    return n / (p!.length / 4);
  }, { files: [a.toString("base64"), b.toString("base64")], except });
}

export async function perform(page: Page, act: Act, home: string): Promise<Settled> {
  if (act.do === "goto") {
    const from = page.url();
    // Without the way back, the error page stays and every later step looks at nothing.
    try { await visit(page, new URL(act.path, home).href); } catch (e) { await visit(page, from); await settle(page); throw e; }
    return settle(page);
  }
  if (act.do === "wait") { await page.waitForTimeout(2500); return settle(page); }
  const before = page.url();
  const tabs: Page[] = [], opened = (p: Page) => void tabs.push(p);
  page.context().on("page", opened);
  try { await press(page, act); } catch (e) { page.context().off("page", opened); throw e; }
  const settled = await settle(page);
  page.context().off("page", opened);
  const other = tabs[0];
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

async function press(page: Page, act: Exclude<Act, { do: "goto" | "wait" }>): Promise<void> {
  if (act.do === "tap" || act.do === "hold") {
    const at = await locate(page, act);
    if (!at) throw new ActError("missing", `${quote(act.what)} is not on this screen`);
    if (act.do === "tap") await page.touchscreen.tap(at.x, at.y);
    else await hold(page, at, act.seconds);
  } else {
    const found = await patiently(() => page.evaluate(markControl, act.el), (f) => f === "ok");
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
}

export const scrollTo = async (page: Page, y: number | null) => page.evaluate(scrollMain, { y, ...(await view(page)) });

export async function photograph(page: Page, base: string, max = MAX_TILES): Promise<{ tiles: Tile[]; gaps: string[] }> {
  const start = await scrollTo(page, null), gaps: string[] = [];
  const step = Math.round(start.view * 0.88);
  const count = start.full > start.view + 8 ? 1 + Math.ceil((start.full - start.view) / step) : 1;
  const tiles: Tile[] = [];
  for (let i = 0; i < Math.min(count, max); i++) {
    let top = start.top;
    if (count > 1) { top = (await scrollTo(page, i * step)).top; if ((await settle(page, 5000, 900)) === "loading") gaps.push(t(`pictures on screenful ${i + 1} had not finished loading`, `第 ${i + 1} 屏的图没加载完`)); }
    if (i && top <= tiles[i - 1]!.scrollY) break;
    const file = `${base}-${i}.png`;
    writeFileSync(file, await page.screenshot());
    tiles.push({ file, scrollY: top, hints: await page.evaluate(measure, await view(page)) });
  }
  if (count > 1) await scrollTo(page, start.top);
  if (count > max) gaps.push(t(`too long: the last ${plural(count - max, "screenful")} not looked at`, `太长，后面 ${count - max} 屏没看`));
  // Content that is too wide also stops the browser from scrolling all the way down.
  else if (tiles.at(-1)!.scrollY + start.view < start.full - 8) gaps.push(t("the very bottom could not be scrolled to, so it was not photographed", "最下面一截滚不到，没拍"));
  if (start.others) gaps.push(t(`${plural(start.others, "more area")} with its own scrolling: only the visible part was looked at`, `还有 ${start.others} 块自己能滚的区域，只看了露出来的部分`));
  return { tiles, gaps };
}
