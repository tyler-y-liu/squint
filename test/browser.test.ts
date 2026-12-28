import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser } from "playwright-core";
import { access, ActError, difference, embeds, launch, login, open, perform, photograph } from "../src/browser.ts";
import { CHANGED } from "../src/explore.ts";
import { REFERENCE, TARGETS } from "../src/sizes.ts";
import type { Act } from "../src/types.ts";

const tiny = TARGETS[0]!, dir = mkdtempSync(join(tmpdir(), "squint-test-"));
const press = (name: string, tag = "button"): Act => ({ do: "click", el: { tag, name, nth: 0 } });
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const writes: string[] = [];
let site: Server, other: Server, home = "", away = "", browser: Browser;

const listen = async (s: Server) => { await new Promise<void>((r) => s.listen(0, "127.0.0.1", r)); return `http://127.0.0.1:${(s.address() as AddressInfo).port}`; };
before(async () => {
  other = createServer((_, res) => res.setHeader("content-type", "text/html").end("<h1>elsewhere</h1>"));
  away = await listen(other);
  const pages: Record<string, string> = {
    "/": `<h1>home</h1><a href="/next">next</a><a href="${away}/">out</a><a href="/redirect">sly</a><a href="${away}/" target="_blank">out tab</a><a href="/next" target="_blank">next tab</a><form method="post" action="/save"><button>Save</button></form>`,
    "/next": "<h1>next page</h1>",
    "/map": `<h1>find us</h1><iframe src="${away}/" width="300" height="200"></iframe><iframe src="/next" width="300" height="100"></iframe>`,
    "/veil": `<body style="margin:0"><h1>buy now</h1><iframe src="${away}/" style="position:fixed;inset:0;width:100%;height:100%;border:0"></iframe>`,
    "/veil-through": `<body style="margin:0"><h1>buy now</h1><iframe src="${away}/" style="position:fixed;inset:0;width:100%;height:100%;border:0;pointer-events:none"></iframe>`,
    "/lightbox": `<body style="margin:0"><h1>buy now</h1><div style="position:fixed;inset:0;background:#000"><iframe src="${away}/" style="width:100%;height:300px;border:0"></iframe></div>`,
    "/signin": `<script>document.cookie="user=ann;path=/";localStorage.setItem("token","t1")</script>signed in`,
    "/account": `<h1></h1><a href="/logout">leave</a><a href="/wp.php?action=logout&n=1">leave by query</a><img src="/icons/logout.png"><script>document.querySelector("h1").textContent=document.cookie+" "+localStorage.getItem("token")</script>`,
    "/login": `<input placeholder="mail">`,
    "/app": `<h1></h1><script>const show=()=>{if(location.hash==="#/old")location.replace("#/new");document.querySelector("h1").textContent=location.hash||"start"};show();onhashchange=show</script>`,
    "/form": `<input type="password">`,
    "/reads-by-post": `<script>for(const p of ["/graphql?q=1","/graphql-admin"])fetch(p,{method:"POST"})</script>`,
    "/writes": `<script>fetch("/w-fetch",{method:"POST"});navigator.sendBeacon("/w-beacon","x");new WebSocket(location.origin.replace("http","ws")+"/w-socket");new Worker("/w.js?worker");navigator.serviceWorker.register("/w.js?service").catch(()=>{});new SharedWorker("/w.js?shared")</script>`,
    "/panel": `<style>body{margin:0;height:100vh;overflow:hidden}</style><div style="height:100vh;overflow-y:auto">${"<p style='height:40px;margin:0'>row</p>".repeat(60)}</div>`,
    "/article": `<body style="margin:0">${Array.from({ length: 200 }, (_, i) => `<p style="margin:0;height:40px;${i === 150 ? "white-space:nowrap" : ""}">${i === 150 ? "far too long for a phone ".repeat(4) : `row ${i}`}</p>`).join("")}`,
    "/wide": `<body style="margin:0;height:2500px"><div style="position:absolute;left:0;top:100px;width:640px;height:10px;background:red"></div>`,
    "/slow": `<button onclick="document.body.innerHTML='<img src=/slow.png width=100 height=100>'">show</button>`,
    "/late": `<button onclick="this.remove();setTimeout(()=>{document.body.innerHTML='<button onclick=&quot;document.title=1&quot;>second</button>'},4200)">first</button>`,
    "/dice": `<canvas id=c></canvas><button onclick="this.textContent='q'+Math.floor(Math.random()*1e6)+'-'+crypto.getRandomValues(new Uint32Array(1))[0]">roll</button><script>(function f(){for(let i=0;i<7;i++)Math.random();requestAnimationFrame(f)})()</script>`,
  };
  site = createServer((q, res) => {
    if (q.url === "/icons/logout.png") return void res.setHeader("content-type", "image/png").end(PNG);
    if (q.url === "/logout" || q.url!.startsWith("/wp.php")) writes.push(q.url!);
    if (q.method !== "GET") { writes.push(q.url!); return void res.end(); }
    if (q.url === "/expired") return void res.writeHead(302, { location: "/login" }).end();
    if (q.url === "/redirect") return void res.writeHead(302, { location: away }).end();
    if (q.url === "/down") return void res.writeHead(503).end("sorry");
    if (q.url!.startsWith("/w.js")) return void res.setHeader("content-type", "text/javascript").end(`fetch("/post-from"+location.search,{method:"POST"})`);
    if (q.url === "/slow.png") return void setTimeout(() => res.setHeader("content-type", "image/png").end(PNG), 2500);
    res.setHeader("content-type", "text/html").end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">${pages[q.url!] ?? ""}`);
  });
  site.on("upgrade", (q, socket) => { writes.push(q.url!); socket.destroy(); });
  home = await listen(site);
  browser = await launch();
});
after(async () => { await browser.close(); site.close(); other.close(); });

test("no kind of write reaches a live server: post, beacon, socket, or a post from any worker", async () => {
  const { ctx } = await open(browser, tiny, `${home}/writes`);
  await ctx.close();
  assert.deepEqual(writes, []);
});

test("a site that is down is a failure, not a page without problems", async () => {
  await assert.rejects(open(browser, tiny, `${home}/down`), /503/);
});

test("an address that does not exist leaves the walk where it was, not on a blank page", async () => {
  const { ctx, page } = await open(browser, REFERENCE, `${home}/next`);
  await assert.rejects(perform(page, { do: "goto", path: "/down" }, home), /503/);
  assert.equal(await page.locator("h1").innerText(), "next page");
  await ctx.close();
});

test("a jump to another view of a one-page site arrives there, while an address that is down is still refused", async () => {
  const { ctx, page } = await open(browser, REFERENCE, `${home}/app`);
  // The last one is where the page already is.
  for (const [path, view] of [["/app#/about", "#/about"], ["/app#/old", "#/new"], ["/app#/new", "#/new"]] as const) {
    await perform(page, { do: "goto", path }, home);
    assert.equal(await page.locator("h1").innerText(), view);
  }
  await assert.rejects(perform(page, { do: "goto", path: "/down#/about" }, home), /503/);
  assert.equal(await page.locator("h1").innerText(), "#/new");
  await ctx.close();
});

test("leaving the site by link, redirect, form or new tab is refused, and the walk can go on from where it was", async () => {
  const { ctx, page } = await open(browser, REFERENCE, `${home}/`);
  for (const act of [press("out", "a"), press("sly", "a"), press("out tab", "a"), press("Save")]) {
    await assert.rejects(perform(page, act, home), (e: unknown) => e instanceof ActError && e.why === "left", JSON.stringify(act));
    assert.equal(await page.locator("h1").innerText(), "home");
  }
  await perform(page, press("next tab", "a"), home);
  assert.equal(await page.locator("h1").innerText(), "next page");
  await ctx.close();
  assert.deepEqual(writes, []);
});

test("a map or video from another host is not loaded, and says so instead of leaving a hole that looks like a mistake of the site", async () => {
  const { ctx, page } = await open(browser, tiny, `${home}/map`);
  assert.ok(await page.frames()[1]!.locator("body").isVisible());
  const [map, own] = await Promise.all(page.frames().slice(1).map((f) => f.locator("body").innerText()));
  assert.match(map!, /squint did not load/);
  assert.equal(own, "next page");
  assert.deepEqual([...embeds(page)], [new URL(away).host]);
  await ctx.close();
});

test("the notice about a page that was not loaded never hides the site's own content, but shows in a window laid over it", async () => {
  const shown: boolean[] = [];
  for (const path of ["/veil", "/veil-through", "/lightbox"]) {
    const { ctx, page } = await open(browser, tiny, home + path);
    shown.push(await page.frames()[1]!.locator("body").isVisible());
    await ctx.close();
  }
  assert.deepEqual(shown, [false, false, true]);
});

test("a panel that scrolls inside itself is photographed further down, and what is left out is said", async () => {
  const { ctx, page } = await open(browser, tiny, `${home}/panel`);
  const all = await photograph(page, join(dir, "panel"));
  assert.deepEqual([all.tiles.length, all.tiles.at(-1)!.scrollY, all.gaps], [5, 60 * 40 - tiny.height, []]);
  const cut = await photograph(page, join(dir, "cut"), 2);
  assert.equal(cut.gaps.length, 1);
  await ctx.close();
});

test("of a very long page the place that measures badly is photographed, though it is far below the first screens", async () => {
  const { ctx, page } = await open(browser, tiny, `${home}/article`);
  const { tiles, gaps } = await photograph(page, join(dir, "article"));
  assert.equal(tiles.length, 6);
  assert.ok(tiles.some((t) => t.scrollY < 6000 && t.scrollY + tiny.height > 6040), tiles.map((t) => t.scrollY).join());
  assert.match(gaps.join(), /6 of 1\d screenfuls looked at/);
  await ctx.close();
});

test("a page that is too wide is photographed without holes, its overflow is measured, and an end it cannot reach is said", async () => {
  const { ctx, page } = await open(browser, tiny, `${home}/wide`);
  const { tiles, gaps } = await photograph(page, join(dir, "wide"));
  tiles.slice(1).forEach((t, i) => assert.ok(t.scrollY - tiles[i]!.scrollY <= tiny.height, `gap before ${t.scrollY}`));
  assert.ok(tiles.at(-1)!.scrollY + tiny.height >= 2500 - 8 || gaps.length === 1);
  assert.ok(tiles[0]!.hints.some((h) => h.kind === "page-scrolls-sideways"));
  await ctx.close();
});

test("a photo waits for a slow picture, so an empty frame is not reported as a missing picture", async () => {
  const { ctx, page } = await open(browser, tiny, `${home}/slow`);
  assert.notEqual(await perform(page, press("show"), home), "loading");
  assert.equal(await page.evaluate(() => document.images[0]!.naturalWidth), 1);
  await ctx.close();
});

test("a random question is the same at every size, even while an animation uses up random numbers", async () => {
  const seen = new Set<string>();
  for (const size of [REFERENCE, tiny, tiny]) {
    const { ctx, page } = await open(browser, size, `${home}/dice`);
    await page.waitForTimeout(100 * seen.size);
    await perform(page, press("roll"), home);
    seen.add(await page.locator("button").innerText());
    await ctx.close();
  }
  assert.equal(seen.size, 1, [...seen].join(" "));
});

test("a control that turns up a little later at this size is waited for, or the whole walk stops there", async () => {
  const { ctx, page } = await open(browser, tiny, `${home}/late`);
  await perform(page, press("first"), home);
  await perform(page, press("second"), home);
  assert.equal(await page.title(), "1");
  await ctx.close();
});

test("a small new label counts as a change, the same screen does not", async () => {
  const { ctx, page } = await open(browser, REFERENCE, `${home}/next`), blank = await browser.newPage();
  const a = await page.screenshot({ scale: "css" }), same = await page.screenshot({ scale: "css" });
  await page.evaluate(() => { document.body.innerHTML += `<b style="position:fixed;left:50px;top:300px;width:90px;height:40px;background:#c00"></b>`; });
  const b = await page.screenshot({ scale: "css" });
  assert.equal(await difference(blank, a, same), 0);
  assert.ok(await difference(blank, a, b) > CHANGED);
  await blank.close(); await ctx.close();
});

test("a sign-in is kept for later runs, in a file only its owner can read, and a run cannot sign out again", async () => {
  let enter = () => {};
  const file = join(dir, "auth.json"), saving = login(browser, `${home}/signin`, file, new Promise<void>((r) => (enter = r)));
  while (!browser.contexts().at(-1)?.pages()[0]?.url().endsWith("/signin")) await new Promise((r) => setTimeout(r, 50));
  await browser.contexts().at(-1)!.pages()[0]!.waitForLoadState();
  assert.ok(!existsSync(file));
  enter();
  await saving;
  assert.equal(statSync(file).mode & 0o777, 0o600);
  access.state = file;
  try {
    const { ctx, page } = await open(browser, tiny, `${home}/account`);
    assert.equal(await page.locator("h1").innerText(), "user=ann t1");
    for (const name of ["leave", "leave by query"]) await assert.rejects(perform(page, press(name, "a"), home), (e: unknown) => e instanceof ActError && e.why === "left");
    assert.equal(await page.locator("h1").innerText(), "user=ann t1");
    assert.equal(await page.evaluate(() => document.images[0]!.naturalWidth), 1);
    await ctx.close();
  } finally { access.state = undefined; }
  assert.deepEqual(writes, []);
});

test("a sign-in that has ended stops the run instead of having the sign-in page inspected", async () => {
  const file = join(dir, "old-auth.json");
  writeFileSync(file, JSON.stringify({ cookies: [], origins: [] }));
  access.state = file;
  try {
    await assert.rejects(open(browser, tiny, `${home}/expired`), /no longer works/);
    await assert.rejects(open(browser, tiny, `${home}/form`), /no longer works/);
  } finally { access.state = undefined; }
  await (await open(browser, tiny, `${home}/form`)).ctx.close();
});

test("closing the window before the sign-in is saved is an error, not an empty sign-in", async () => {
  const file = join(dir, "closed.json"), saving = login(browser, `${home}/signin`, file, new Promise(() => {}));
  while (!browser.contexts().at(-1)?.pages()[0]?.url().endsWith("/signin")) await new Promise((r) => setTimeout(r, 50));
  await Promise.all([assert.rejects(saving, /closed before/), browser.contexts().at(-1)!.pages()[0]!.close()]);
  assert.ok(!existsSync(file));
});

test("only the exact address that was allowed can be posted to", async () => {
  access.posts = [`${new URL(home).host}/graphql`];
  try { await (await open(browser, tiny, `${home}/reads-by-post`)).ctx.close(); } finally { access.posts = []; }
  assert.deepEqual(writes.splice(0), ["/graphql?q=1"]);
});
