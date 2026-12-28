import { createHash } from "node:crypto";
import { chmodSync, writeFileSync } from "node:fs";
import { chromium, webkit, type Browser, type BrowserContext, type Page, type Request, type Response } from "playwright-core";
import type { Login } from "./address.ts";
import { codeFault, loadFault, sameSite, type Fault } from "./faults.ts";
import { count as plural, output, quote, t } from "./lang.ts";
import { locate, patiently, renamed, sizeNames } from "./locate.ts";
import { audit, countCalls, coversContent, listControls, markControl, measure, pendingImages, scrollMain } from "./page-scripts.ts";
import type { Act, Box, Size, Tile } from "./types.ts";

export const MAX_TILES = 6;

/** Set once from the command line. `state`: a saved sign-in. `posts`: host and path of addresses that may be posted to, for sites that also read that way. `login`: a user name and password that the server itself asks for. */
export const access: { state?: string; login?: Login; posts: string[] } = { posts: [] };

/** For a caller that answers Ctrl-C itself. */
const OWN = { handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false };

export async function launch(headless = true, signals = true): Promise<Browser> {
  const options = { headless, ...(signals ? {} : OWN) };
  try { return await chromium.launch(options); }
  catch (e) {
    if (!String(e).includes("Executable doesn't exist")) throw e;
    // Most people have Chrome already, which saves them a download.
    try { return await chromium.launch({ ...options, channel: "chrome" }); }
    catch (e) {
      if (!String(e).includes("is not found")) throw e;
      throw new Error("no browser found. Install Google Chrome, or run: npx playwright-core@1.64.0 install chromium");
    }
  }
}

/** Safari's engine, or as near to it as there is outside Apple's own devices. */
export async function launchWebkit(): Promise<Browser> {
  try { return await webkit.launch(OWN); }
  catch (e) {
    if (!String(e).includes("Executable doesn't exist")) throw e;
    throw new Error("Safari's engine is not installed. Run once: npx playwright-core@1.64.0 install webkit");
  }
}

/** Opens a window for the user to sign in, and keeps the session once `done`. squint never sees the password. */
export async function login(browser: Browser, url: string, file: string, done: Promise<unknown>): Promise<void> {
  const ctx = await browser.newContext({ viewport: null, locale: output.locale, httpCredentials: access.login });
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
  return !isDocument || sameHost(url, home);
}

const sameHost = (url: string, home: string) => new URL(url).host === new URL(home).host;
/** The browser cannot name the frame of a request that opens a new tab. */
const isEmbedded = (q: Request): boolean => { try { return q.frame().parentFrame() !== null; } catch { return false; } };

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
const inFlight = new WeakMap<Page, Map<Request, "asked" | "answering">>();
type Log = { faults: Fault[]; embeds: Set<string>; endless: Set<string>; refused: boolean; socket: boolean; visiting: boolean; touch: boolean;
  /** How often a missing control was looked for under another name. */
  asked: number };
const logs = new WeakMap<Page, Log>();
/** Hosts of pages inside the page (maps, videos) that were not loaded, because squint stays on one host. */
export const embeds = (page: Page): Set<string> => logs.get(page)!.embeds;
/** Addresses whose answer began but did not end while a screen was waited for. */
export const endless = (page: Page): Set<string> => logs.get(page)!.endless;
/** Left empty, such a frame looks like something the site has broken. */
const placeholder = (host: string) => `<!doctype html><meta charset="utf-8"><style>html.shown{background:#e4e4e4}html.shown body{visibility:visible!important}</style><body style="margin:0;height:100vh;display:grid;place-content:center;text-align:center;visibility:hidden;color:#333;font:14px/1.4 sans-serif;overflow:hidden">${t(`squint did not load this embedded page from ${host}`, `squint 没有加载这个来自 ${host} 的嵌入页面`)}`;
/** Shows the notice, except in a see-through frame that lies on the site's own content: there it would hide what is to be looked at. */
async function labelEmbeds(page: Page): Promise<void> {
  if (!logs.get(page)?.embeds.size) return;
  await Promise.all(page.frames().filter((f) => f.parentFrame() && embeds(page).has(URL.parse(f.url())?.host ?? "")).map(async (f) => {
    const lies = await (await f.frameElement()).evaluate(coversContent);
    await f.evaluate((show) => { document.documentElement.classList.toggle("shown", show); }, !lies);
  }).map((p) => p.catch(() => {})));
}
/** Has squint refused a write that this site may have needed? */
export const doubt = (page: Page): boolean => logs.get(page)!.refused;
export const refusedSocket = (page: Page): boolean => logs.get(page)!.socket;
/** What the browser reported since the last call. */
export const takeFaults = (page: Page): Fault[] => logs.get(page)!.faults.splice(0);
/** What a photo covers, in the page's own pixels. innerWidth is no use: it grows with content that is too wide. */
const view = (page: Page) => page.evaluate(() => ({ W: Math.round(visualViewport!.width), H: Math.round(visualViewport!.height) }));

export async function open(browser: Browser, size: Size, home: string, dpr = size.dpr): Promise<{ ctx: BrowserContext; page: Page; settled: Settled }> {
  const ctx = await browser.newContext({
    viewport: { width: size.width, height: size.height }, deviceScaleFactor: dpr, isMobile: size.mobile, hasTouch: size.mobile, colorScheme: size.dark ? "dark" : "light", locale: output.locale, storageState: access.state, httpCredentials: access.login,
    // The filter below does not see what a service worker or a shared worker sends.
    serviceWorkers: "block",
  });
  const log: Log = { faults: [], embeds: new Set(), endless: new Set(), refused: false, socket: false, visiting: false, touch: size.mobile, asked: 0 }, refused = new WeakSet<object>();
  try {
    await ctx.route("**/*", (r) => {
      const q = r.request();
      if (allowed(q.method(), q.resourceType() === "document", q.url(), home) && !signsOut(q.resourceType(), q.url())) return r.continue();
      if (q.method() === "GET" && q.resourceType() === "document" && !sameHost(q.url(), home) && isEmbedded(q)) {
        const { host } = new URL(q.url());
        log.embeds.add(host);
        return r.fulfill({ contentType: "text/html", body: placeholder(host) });
      }
      refused.add(q);
      // A beacon is a report to the owner; the page does not wait for its answer.
      if (q.method() !== "GET" && q.method() !== "HEAD" && q.resourceType() !== "ping" && !COUNTER.test(new URL(q.url()).pathname) && sameSite(q.url(), home)) log.refused = true;
      return r.abort();
    });
    // The filter above does not see sockets, and a socket can write.
    await ctx.routeWebSocket(/.*/, (ws) => { if (sameSite(ws.url(), home) && !RELOADER.test(ws.url())) log.socket = true; return ws.close(); });
    await ctx.addInitScript(countCalls);
    // What a phone does with its text size setting. The site's own text-size-adjust does not stop the setting, so it must not win here.
    if (size.text) await ctx.addInitScript((percent) => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(`*{-webkit-text-size-adjust:${percent}%!important;text-size-adjust:${percent}%!important}`);
      document.adoptedStyleSheets = [sheet];
      // Pages that set their own list would throw this one out without a word.
      const own = Object.getOwnPropertyDescriptor(Document.prototype, "adoptedStyleSheets")!;
      Object.defineProperty(document, "adoptedStyleSheets", { configurable: true, get: () => own.get!.call(document), set: (list: CSSStyleSheet[]) => own.set!.call(document, [...[...list].filter((s) => s !== sheet), sheet]) });
    }, size.text);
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
    sizeNames.set(page, size.name);
    const busy = new Map<Request, "asked" | "answering">();
    const fault = (f: Fault | null) => { if (f) log.faults.push(f); };
    page.on("pageerror", (e) => fault(codeFault(e, log.refused || log.socket)));
    page.on("response", (r) => {
      // An address the walk made up may well be missing.
      if (r.status() >= 400 && !(log.visiting && r.request().resourceType() === "document")) fault(loadFault(r.request(), r.status(), "", home, log.refused));
    });
    page.on("requestfailed", (q) => { if (!refused.has(q)) fault(loadFault(q, 0, q.failure()?.errorText ?? "", home, log.refused)); });
    inFlight.set(page, busy);
    page.on("request", (r) => { if (!["media", "eventsource", "websocket", "ping"].includes(r.resourceType())) busy.set(r, "asked"); });
    page.on("response", (r) => { if (busy.has(r.request())) busy.set(r.request(), "answering"); });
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
  const log = logs.get(page)!, bare = (u: string) => u.split("#")[0];
  // Only the part after the # differs: the page stays and shows another view, so nothing is asked for and nothing answers.
  const stays = url.includes("#") && bare(page.url()) === bare(url);
  log.visiting = true;
  const res = await page.goto(url, { waitUntil: "load", timeout: 25_000 }).finally(() => { log.visiting = false; });
  if (!res?.ok() && !(stays && !res)) throw new Error(`${url} answered ${res?.status() ?? "nothing"}${res?.status() === 401 ? await whyRefused(res, url) : ""}`);
  if (new URL(page.url()).host !== new URL(url).host) throw new Error(`${url} leads to another host, ${new URL(page.url()).host}; start there instead`);
}

/** Only for the password that the browser itself would ask for in a window of its own. */
async function whyRefused(res: Response, asked: string): Promise<string> {
  if (!/^(basic|digest)\b/im.test((await res.headerValue("www-authenticate")) ?? "")) return "";
  const { origin, protocol, host } = new URL(res.url());
  if (host !== new URL(asked).host) return `: it leads to another host, ${host}, which asks for a password. squint stays on the host it was given`;
  if (access.login?.origin === origin) return " and did not accept the user name and password given";
  return `: ${origin} asks for a user name and password. Give them in the address: <name>=${protocol}//user:password@${host}/`;
}

export type Settled = "still" | "moving" | "loading";

/** Waits for pictures and requests, then for two equal photos in a row. Some screens never stop moving; that is fine. */
export async function settle(page: Page, maxLoad = 8000, maxMove = 2800): Promise<Settled> {
  await page.waitForTimeout(500);
  const loadEnd = Date.now() + maxLoad;
  const busy = inFlight.get(page), pictures = async () => page.evaluate(pendingImages, await view(page));
  let quiet = 0;
  while (quiet < 2 && Date.now() < loadEnd) {
    quiet = !busy?.size && !(await pictures()) ? quiet + 1 : 0;
    await page.waitForTimeout(150);
  }
  // An answer that began and never ends is a live feed. Waited for each time, it would pass every screen off as unfinished.
  if (quiet < 2 && busy) {
    for (const [q, state] of busy) if (state === "answering" && ["fetch", "xhr"].includes(q.resourceType())) { busy.delete(q); endless(page).add(new URL(q.url()).pathname); }
    if (!busy.size && !(await pictures())) quiet = 2;
  }
  await labelEmbeds(page);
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
  // A computer has no finger, and only Chrome lets a program keep one down.
  if (!logs.get(page)?.touch || page.context().browser()?.browserType().name() !== "chromium") {
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.waitForTimeout(Math.min(Math.max(seconds, 0.5), 10) * 1000);
    return page.mouse.up();
  }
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
    if (act.do === "tap") await (logs.get(page)?.touch ? page.touchscreen.tap(at.x, at.y) : page.mouse.click(at.x, at.y));
    else await hold(page, at, act.seconds);
  } else {
    let found = await patiently(() => page.evaluate(markControl, act.el), (f) => f === "ok");
    // Other sizes often call the same control something else, "Menu" for one. Where the walk is lost anyway, three questions are enough.
    const log = logs.get(page);
    if (found === "missing" && log && log.asked++ < 3) {
      const other = await renamed(page, act, await controls(page)).catch(() => null);
      if (other) found = await page.evaluate(markControl, other);
    }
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

export const scrollTo = async (page: Page, y: number | null) => {
  const at = await page.evaluate(scrollMain, { y, ...(await view(page)) });
  await labelEmbeds(page);
  return at;
};

/** Screenfuls of a long page that are measured without being photographed. */
const SURVEY = 40;
/** Measurements that point at a mistake more often than the rest. */
const TELLING = ["past-screen-edge", "text-clipped", "words-over-picture"];

/** Which screenfuls of a page that is too long to photograph whole: the first ones, then those where the measurements look worst, else the middle and the end. */
export function worthwhile(count: number, max: number, scores: Map<number, number>): number[] {
  if (count <= max) return Array.from({ length: count }, (_, i) => i);
  const first = Array.from({ length: max - 2 }, (_, i) => i);
  const worst = [...scores].filter(([i, n]) => i >= max - 2 && n > 0).sort((a, b) => b[1] - a[1]).map(([i]) => i);
  const rest = [...new Set([...worst, count - 1, Math.floor((max - 2 + count - 1) / 2)])].slice(0, 2);
  return [...first, ...rest].sort((a, b) => a - b);
}

export async function photograph(page: Page, base: string, max = MAX_TILES): Promise<{ tiles: Tile[]; gaps: string[] }> {
  const start = await scrollTo(page, null), gaps: string[] = [];
  const step = Math.round(start.view * 0.88);
  const count = start.full > start.view + 8 ? 1 + Math.ceil((start.full - start.view) / step) : 1;
  const scores = new Map<number, number>(), measured = Math.min(count, SURVEY);
  if (count > max) for (let i = max - 2; i < measured; i++) {
    await scrollTo(page, i * step);
    await page.waitForTimeout(120);
    scores.set(i, (await page.evaluate(measure, await view(page))).filter((h) => TELLING.includes(h.kind)).length);
  }
  const chosen = worthwhile(count, max, scores), tiles: Tile[] = [];
  for (const [n, i] of chosen.entries()) {
    let top = start.top;
    if (count > 1) { top = (await scrollTo(page, i * step)).top; if ((await settle(page, 5000, 900)) === "loading") gaps.push(t(`pictures on screenful ${i + 1} had not finished loading`, `第 ${i + 1} 屏的图没加载完`)); }
    if (n && top <= tiles[n - 1]!.scrollY) break;
    const file = `${base}-${n}.png`;
    writeFileSync(file, await page.screenshot());
    const seen = await view(page);
    tiles.push({ file, scrollY: top, at: start.full > start.view ? Math.min(1, top / (start.full - start.view)) : 0, hints: await page.evaluate(measure, seen), facts: await page.evaluate(audit, { ...seen, touch: !!logs.get(page)?.touch }) });
  }
  if (count > 1) await scrollTo(page, start.top);
  if (count > max) gaps.push(t(`long page: ${tiles.length} of ${count} screenfuls looked at, the others ${measured < count ? `only measured, and those after number ${measured} not even that` : "only measured"}`, `页面很长：${count} 屏里看了 ${tiles.length} 屏，其余只量了尺寸${measured < count ? `，第 ${measured} 屏以后连尺寸也没量` : ""}`));
  // Content that is too wide also stops the browser from scrolling all the way down.
  else if (tiles.at(-1)!.scrollY + start.view < start.full - 8) gaps.push(t("the very bottom could not be scrolled to, so it was not photographed", "最下面一截滚不到，没拍"));
  if (start.others) gaps.push(t(`${plural(start.others, "more area")} with its own scrolling: only the visible part was looked at`, `还有 ${start.others} 块自己能滚的区域，只看了露出来的部分`));
  return { tiles, gaps };
}
