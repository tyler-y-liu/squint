import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser } from "playwright-core";
import type { Act, Walk } from "../src/types.ts";

// Stands in for the model: thinks for a moment, then gives the next line of the script, or fails where that is null. The address of the program is read on import.
const dir = mkdtempSync(join(tmpdir(), "squint-walk-")), stub = join(dir, "claude"), script = join(dir, "script.json"), count = join(dir, "count");
writeFileSync(stub, `#!/usr/bin/env node
const fs = require("fs"); process.stdin.resume().on("end", () => {
  const n = +fs.readFileSync(${JSON.stringify(count)}, "utf8"), { think, replies } = JSON.parse(fs.readFileSync(${JSON.stringify(script)}, "utf8"));
  fs.writeFileSync(${JSON.stringify(count)}, String(n + 1));
  setTimeout(() => console.log(JSON.stringify({ structured_output: replies[Math.min(n, replies.length - 1)] ?? undefined, result: "usage limit reached", total_cost_usd: 0 })), think);
});`);
chmodSync(stub, 0o755);
process.env.SQUINT_CLAUDE = stub;
const { launch, open, perform } = await import("../src/browser.ts");
const { explore } = await import("../src/explore.ts");
const { replay, travel } = await import("../src/replay.ts");
const { REFERENCE, sizeOf } = await import("../src/sizes.ts");

const model = (think: number, ...replies: (object | null)[]) => { writeFileSync(count, "0"); writeFileSync(script, JSON.stringify({ think, replies })); };
const step = (index: number, more: object = {}) => ({ screen: "x", turn: false, do: "click", index, ...more });
let browser: Browser, site: Server, home = "";

before(async () => {
  const pages: Record<string, string> = {
    // Plays on by itself: the question comes some seconds after the start.
    "/ride": `<h1>start</h1><button onclick="this.remove();document.querySelector('h1').textContent='riding';setTimeout(()=>{document.body.innerHTML='<h1>question</h1><button>answer</button>'},6500)">go</button>`,
    "/level": `<h1>menu</h1><button onclick="this.remove();document.querySelector('h1').textContent='level'">start</button>`,
    "/late": `<body style="margin:0"><div id=b style="position:fixed;left:100px;top:100px;width:80px;height:80px"></div><script>setTimeout(()=>{b.onclick=()=>document.title='hit';b.style.background='#c00'},2500)</script>`,
    "/menu": `<meta charset="utf-8"><h1>menu</h1><button>Search</button><button onclick="document.querySelector('h1').textContent='open'">All pages</button>`,
    "/live": `<h1>one</h1><button onclick="document.body.style.background=document.body.style.background?'#0c0':'#c00'">next</button><script>fetch("/feed").then(r=>r.text())</script>`,
    "/text": `<style>html{-webkit-text-size-adjust:100%}</style><p style="margin:0">${"some words ".repeat(80)}</p><script>document.adoptedStyleSheets=[new CSSStyleSheet()]</script>`,
    "/many": `<h1>list</h1><button onclick="document.body.innerHTML='<h1>end</h1><button>item 90</button>'">skip</button>${Array.from({ length: 90 }, (_, i) => `<button>item ${i + 1}</button>`).join(" ")}`,
    "/pedal": `<body style="margin:0;height:100vh"><script>let t;ontouchstart=()=>t=Date.now();ontouchend=()=>document.title=Date.now()-t>1500?'drove':'nothing'</script>`,
  };
  site = createServer((q, res) => q.url === "/feed" ? void res.write("hello") : pages[q.url!]
    ? void res.setHeader("content-type", "text/html").end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">${pages[q.url!]}`)
    : void res.writeHead(404).end());
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  home = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  browser = await launch();
});
after(async () => { await browser.close(); site.closeAllConnections(); site.close(); });

/** The headline at every stop when the walk is repeated. */
async function repeat(walk: Walk): Promise<string[]> {
  const { ctx, page, settled } = await open(browser, REFERENCE, walk.url), seen: string[] = [];
  await travel(page, walk, settled, { at: async () => { seen.push(await page.locator("h1").innerText()); }, broke: async (i, _, e) => { seen.push(`broke at ${i}: ${e}`); } });
  await ctx.close();
  return seen;
}

test("a scene that plays on by itself has got as far on the repeat as it had on the walk", async () => {
  model(2000, step(0), { screen: "x", turn: false, do: "wait" }, step(0), { screen: "x", turn: false, do: "done" });
  const walk = await explore(browser, "s", `${home}/ride`, 4, dir);
  assert.deepEqual(await repeat(walk), ["start", "riding", "question", "question"], JSON.stringify(walk.stops));
});

test("one step that cannot be done here does not cost the rest of the walk", async () => {
  const press = (name: string): Act => ({ do: "click", el: { tag: "button", name, nth: 0 } });
  const stops = [press("close"), press("start"), null].map((next) => ({ screen: "x", capture: true, next }));
  const seen = await repeat({ site: "s", url: `${home}/level`, sideways: false, notes: [], stops });
  assert.deepEqual([seen[0], seen[1]!.startsWith("broke at 0"), seen[2], seen.length], ["menu", true, "level", 3]);
});

test("a jump to a missing address loads the page again on the walk, so the repeat does the same", async () => {
  model(0, step(0), { screen: "x", turn: false, do: "goto", text: "/nope" }, step(0), { screen: "x", turn: false, do: "done" });
  const walk = await explore(browser, "s", `${home}/level`, 4, dir);
  assert.deepEqual(await repeat(walk), ["menu", "level", "menu", "level"], JSON.stringify(walk.stops));
});

test("a drawn button that comes late is hit again on the second trip, when its place is already known", async () => {
  model(0, { visible: false }, { visible: true, x: 140, y: 140 });
  const act: Act = { do: "tap", what: "the red square" };
  for (const trip of [1, 2]) {
    const { ctx, page } = await open(browser, REFERENCE, `${home}/late`);
    // Not there yet when the page opens: only waiting makes it hit.
    await page.evaluate(() => { document.title = ""; });
    await perform(page, act, home);
    assert.equal(await page.title(), "hit", `trip ${trip}`);
    await ctx.close();
  }
});

test("holding keeps the finger down, which a tap does not", async () => {
  model(0, { visible: true, x: 200, y: 300 });
  const { ctx, page } = await open(browser, REFERENCE, `${home}/pedal`);
  await perform(page, { do: "tap", what: "pedal" }, home);
  assert.equal(await page.title(), "nothing");
  await perform(page, { do: "hold", what: "pedal", seconds: 2 }, home);
  assert.equal(await page.title(), "drove");
  await ctx.close();
});

test("a control with another name at this size is found once and pressed again on the second trip, but nothing is pressed when no control fits", async () => {
  const act = (): Act => ({ do: "click", el: { tag: "button", name: "Menu", nth: 0 } }), menu = act();
  model(0, { index: 1 }, {});
  for (const trip of [1, 2]) {
    const { ctx, page } = await open(browser, REFERENCE, `${home}/menu`);
    await perform(page, menu, home);
    assert.equal(await page.locator("h1").innerText(), "open", `trip ${trip}`);
    await ctx.close();
  }
  const { ctx, page } = await open(browser, REFERENCE, `${home}/menu`);
  await assert.rejects(perform(page, act(), home), /missing/);
  assert.equal(await page.locator("h1").innerText(), "menu");
  await ctx.close();
});

test("a place found by eye on the ordinary phone is not used on another size that is just as large", async () => {
  const act: Act = { do: "tap", what: "square" };
  model(0, { visible: true, x: 10, y: 10 }, { visible: true, x: 140, y: 140 });
  for (const [name, title] of [["ref", ""], ["bigtext", "hit"]] as const) {
    const { ctx, page } = await open(browser, sizeOf(name), `${home}/late`);
    await page.waitForTimeout(2600);
    await perform(page, act, home);
    assert.equal(await page.title(), title, name);
    await ctx.close();
  }
});

test("a computer has a mouse instead of a finger", async () => {
  model(0, { visible: true, x: 700, y: 300 });
  const { ctx, page } = await open(browser, sizeOf("desk"), `${home}/pedal`);
  assert.equal(await page.evaluate(() => navigator.maxTouchPoints), 0);
  await page.evaluate(() => { onmousedown = () => (document.title = "down"); onmouseup = () => (document.title += " up"); });
  await perform(page, { do: "tap", what: "pedal" }, home);
  assert.equal(await page.title(), "down up");
  await ctx.close();
});

test("large text and dark mode reach the page, even one that forbids its text to grow", async () => {
  const look = async (name: string) => {
    const { ctx, page } = await open(browser, sizeOf(name), `${home}/text`);
    const r = await page.evaluate(() => [document.querySelector("p")!.offsetHeight, matchMedia("(prefers-color-scheme:dark)").matches] as const);
    await ctx.close();
    return r;
  };
  const [plain, big, dark] = [await look("ref"), await look("bigtext"), await look("dark")];
  assert.ok(big[0] > plain[0] * 1.2, `${plain[0]} ${big[0]}`);
  assert.deepEqual([plain[1], dark[1]], [false, true]);
});

test("a site with a live feed that never ends is photographed beyond its first screen", async () => {
  model(0, step(0), step(0), { screen: "x", turn: false, do: "done" });
  const walk = await explore(browser, "s", `${home}/live`, 3, dir);
  assert.deepEqual(walk.stops.map((s) => s.capture), [true, true, true]);
  // It might have been slow data after all, so the report has to name it.
  assert.deepEqual((await replay(browser, walk, REFERENCE, dir)).endless, ["/feed"]);
});

test("when the model gives up half-way, the screens reached by then are kept, and the walk does not pass for whole", async () => {
  model(0, step(0), null);
  const walk = await explore(browser, "s", `${home}/level`, 9, dir);
  assert.deepEqual([walk.stops.length, walk.cut], [1, true]);
  assert.match(walk.notes.join(), /broke off after 1 step,.*usage limit reached/);
  model(0, null);
  await assert.rejects(explore(browser, "s", `${home}/level`, 9, dir), /usage limit reached/);
});

test("on a screen with more controls than the walk is shown, the report says how many it was never offered", async () => {
  model(0, step(0), { screen: "x", turn: false, do: "done" });
  const said = (await explore(browser, "s", `${home}/many`, 3, dir)).notes.join("\n");
  // 80 of 91 are shown, and one of the others turned up again on the next screen.
  assert.match(said, /10 buttons or links .*no more than 80 .*“item 80”/);
  assert.doesNotMatch(said, /no more than 80 .*“item 90”/);
  model(0, { screen: "x", turn: false, do: "done" });
  assert.doesNotMatch((await explore(browser, "s", `${home}/level`, 1, dir)).notes.join(), /more than 80/);
});
