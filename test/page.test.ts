import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, type Browser, type Page } from "playwright-core";
import { ActError, perform } from "../src/browser.ts";
import { listControls, markControl, measure } from "../src/page-scripts.ts";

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
