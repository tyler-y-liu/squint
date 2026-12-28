import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, type Browser, type Page } from "playwright-core";
import { ActError, perform } from "../src/browser.ts";
import { audit, floating, identify, listControls, markControl, measure, scrollMain } from "../src/page-scripts.ts";

let browser: Browser, page: Page;
before(async () => { browser = await chromium.launch(); page = await browser.newPage({ viewport: { width: 320, height: 300 }, isMobile: true, hasTouch: true }); });
after(() => browser.close());

test("the walk still finds a control whose label is longer on a wider screen, but never guesses between two", async () => {
  await page.setContent(`<button>For parents, three minutes</button><button>Level one</button><button>Level two</button>`);
  assert.equal(await page.evaluate(markControl, { tag: "button", name: "For parents", nth: 0 }), "ok");
  assert.equal(await page.locator("[data-squint]").innerText(), "For parents, three minutes");
  assert.equal(await page.evaluate(markControl, { tag: "button", name: "Level", nth: 0 }), "missing");
});

test("a copy hidden at one size does not make the walk press the wrong twin", async () => {
  await page.setContent(`<button style="display:none">Go</button><button id="b">Go</button>`);
  const [go] = await page.evaluate(listControls);
  assert.equal(await page.evaluate(markControl, go!), "ok");
  assert.equal(await page.locator("[data-squint]").getAttribute("id"), "b");
});

test("the walk is told which controls lie behind an open scene, so it does not waste steps on them", async () => {
  await page.setContent(`<button>Tab</button><div style="position:fixed;inset:0;background:#fff"><button>Leave</button></div>`);
  assert.deepEqual((await page.evaluate(listControls)).map((c) => [c.name, c.behind]), [["Tab", true], ["Leave", false]]);
});

test("a link that leaves the site is not offered to the walk, and does not shift the twin that stays", async () => {
  await page.route("http://here.test/", (r) => r.fulfill({ contentType: "text/html", body: `<a href="https://there.test/">Open</a> <a id="b" href="/x">Open</a> <a href="#y">Down</a> <a href="mailto:a@b.test">Mail</a>` }));
  await page.goto("http://here.test/");
  const list = await page.evaluate(listControls);
  assert.deepEqual(list.map((c) => c.name), ["Open", "Down"]);
  assert.equal(await page.evaluate(markControl, list[0]!), "ok");
  assert.equal(await page.locator("[data-squint]").getAttribute("id"), "b");
});

test("a button that something else covers is reported as unpressable, not skipped", async () => {
  await page.setContent(`<button style="position:fixed;left:10px;top:10px">Go</button><div style="position:fixed;inset:0;background:#fff">over</div>`);
  await assert.rejects(perform(page, { do: "click", el: { tag: "button", name: "Go", nth: 0 } }, "https://a.test/"),
    (e: unknown) => e instanceof ActError && e.why === "unclickable");
});

test("measuring sees text past the screen edge, but not cards waiting inside a sideways scroller", async () => {
  await page.setContent(`<p style="position:absolute;left:250px;width:100px;margin:0">bubble</p>
    <div style="overflow-x:auto;width:300px"><p style="margin:80px 0 0 280px;width:200px">card</p></div>`);
  const kinds = (await page.evaluate(measure, { W: 320, H: 300 })).filter((h) => h.kind === "past-screen-edge").map((h) => h.el);
  assert.deepEqual(kinds, ['p "bubble"']);
});

test("measuring sees a label that hides the small picture it belongs to, but not one standing beside it", async () => {
  const pic = (left: number, alt: string) => `<img alt="${alt}" src="data:," style="position:absolute;left:${left}px;top:50px;width:60px;height:60px">`;
  await page.setContent(`${pic(20, "bird")}<b style="position:absolute;left:20px;top:60px;width:60px;height:40px">bird label</b>${pic(200, "tree")}<b style="position:absolute;left:200px;top:120px">tree label</b>`);
  const hits = (await page.evaluate(measure, { W: 320, H: 300 })).filter((h) => h.kind === "words-over-picture").map((h) => h.el);
  assert.deepEqual(hits, ['b "bird label"']);
  await page.setContent(`<button style="width:80px;height:80px"><img src="data:," width="60" height="60">Play</button>`);
  assert.equal((await page.evaluate(measure, { W: 320, H: 300 })).filter((h) => h.kind === "words-over-picture").length, 0);
});

test("a button just below a page that is a little too long is measured, but not one far down a long page", async () => {
  const kinds = async (gap: number) => {
    await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0"><p style="margin:0;height:${gap}px">question</p><button style="display:block;height:40px">Next</button>`);
    return (await page.evaluate(measure, { W: 320, H: 300 })).filter((h) => h.kind === "button-just-below-screen").length;
  };
  assert.deepEqual([await kinds(310), await kinds(1500), await kinds(100)], [1, 0, 0]);
});

const view = { W: 320, H: 300 };

test("a footer that drops below the screen is nobody's missing button", async () => {
  await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0"><p style="margin:0;height:310px">text</p><button style="height:40px">Next</button><footer><a href="/terms">Terms</a></footer>`);
  assert.deepEqual((await page.evaluate(measure, view)).filter((h) => h.kind === "button-just-below-screen").map((h) => h.el), ['button "Next"']);
});

test("small targets count only where a finger would hit the neighbour, and only on a touch screen", async () => {
  const b = (left: number, name: string, more = "") => `<button aria-label="${name}" style="position:absolute;top:50px;left:${left}px;width:16px;height:16px;padding:0;border:0;${more}"></button>`;
  await page.setContent(`${b(20, "a")}${b(38, "b")}${b(200, "alone")}<p style="position:absolute;top:120px">see <a href="/x">this</a> <a href="/y">that</a></p>`);
  const small = async (touch: boolean) => (await page.evaluate(audit, { ...view, touch })).filter((h) => h.kind === "small-target").map((h) => h.el);
  assert.deepEqual([await small(true), await small(false)], [['button "a"', 'button "b"'], []]);
});

test("faint text is measured on a plain ground in any way of writing colours, and nothing is claimed about text on a picture, a gradient or a disabled button", async () => {
  await page.setContent(`<body style="background:#fff"><p style="color:#ccc">faint</p><p style="color:oklch(0.9 0 0)">modern</p><p style="color:#555">fine</p>
    <p style="color:#ddd;background:linear-gradient(#000,#111)">gradient</p><button disabled style="color:#ddd;background:#fff">off</button>
    <div style="position:relative;height:40px"><img src="data:," style="position:absolute;inset:0;width:200px;height:40px;pointer-events:none"><b style="position:relative;color:#eee">on a picture</b></div>`);
  assert.deepEqual((await page.evaluate(audit, { ...view, touch: true })).filter((h) => h.kind === "low-contrast").map((h) => h.el), ['p "faint"', 'p "modern"']);
});

test("the reviewer is told whether scrolling uncovers the words, and whether the thing on top belongs to the window", async () => {
  const say = async (html: string, top: number, y: number) => {
    await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0">${html}`);
    await page.evaluate(scrollMain, { y: top, ...view });
    return (await page.evaluate(floating, { box: { x: 0, y, w: 320, h: 40 }, ...view })).join();
  };
  const clock = `<div style="position:fixed;left:0;right:0;Y;height:40px;background:#fc0">clock</div>`, lines = Array.from({ length: 40 }, (_, i) => `<p style="margin:0;height:20px">line ${i}</p>`).join("");
  const passing = await say(clock.replace("Y", "top:0") + `<div style="height:60px"></div>${lines}`, 200, 0);
  assert.match(passing, /"clock" stays in place.*Scrolling can uncover all of it/);
  assert.doesNotMatch(passing, /NOT|as soon as/);
  // The last line has nowhere to go.
  assert.match(await say(clock.replace("Y", "bottom:0") + lines, 9999, 260), /can NOT uncover.*"line 39"/);
  const dialog = (inside: string) => `<div role="dialog" style="position:fixed;inset:20px;background:#fff"><div style="height:260px;overflow-y:auto"><div style="height:60px"></div>${lines}</div>${inside}</div>`;
  const bar = `<div style="position:fixed;top:100px;left:40px;width:100px;height:40px;background:#fc0">clock</div>`;
  assert.match(await say(dialog("") + bar, 100, 100), /NOT part of the dialog/);
  assert.doesNotMatch(await say(dialog(bar), 100, 100), /NOT part/);
});

test("a reported place is named so that exactly that element is found in the code", async () => {
  await page.setContent(`<main><ul>${["one", "two", "three"].map((x, i) => `<li class="card" style="position:absolute;top:${i * 60}px;left:0;width:100px;height:50px">${x}</li>`).join("")}</ul></main>`);
  const e = await page.evaluate(identify, { x: 0, y: 58, w: 104, h: 54 });
  assert.equal(await page.locator(e!.selector).innerText(), "two");
  assert.match(e!.html, /^<li class="card"/);
});
