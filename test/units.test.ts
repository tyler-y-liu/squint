import assert from "node:assert/strict";
import { test } from "node:test";
import { allowed } from "../src/browser.ts";
import { cropRect } from "../src/confirm.ts";
import { pace } from "../src/explore.ts";
import { droppedBelow, toCssBox } from "../src/look.ts";
import { assemble } from "../src/merge.ts";
import { parseReply } from "../src/model.ts";
import { pool } from "../src/pool.ts";
import { esc } from "../src/report.ts";
import { plan, TARGETS } from "../src/sizes.ts";
import type { Finding, Shot } from "../src/types.ts";

const f = (id: string, severity: Finding["severity"] = "minor"): Finding =>
  ({ id, site: "s", size: "tiny", stop: 0, screen: "x", title: id, detail: "", severity, scrollY: 0, box: { x: 0, y: 0, w: 1, h: 1 }, source: "look" });

test("a run cannot write to a live site or wander off to another one", () => {
  const home = "https://a.test/try";
  assert.equal(allowed("GET", true, "https://a.test/other", home), true);
  assert.equal(allowed("GET", false, "https://fonts.test/f.woff2", home), true);
  assert.equal(allowed("POST", false, "https://a.test/api", home), false);
  assert.equal(allowed("DELETE", false, "https://a.test/api", home), false);
  assert.equal(allowed("GET", true, "https://login.test/", home), false);
});

test("a box drawn outside the photo still gives a croppable area on the screen", () => {
  const tiny = TARGETS[0]!;
  const b = toCssBox([208, 182, 700, 274], tiny);
  assert.deepEqual(b, { x: 104, y: 91, w: 216, h: 46 });
  const c = cropRect(b, tiny.width, tiny.height);
  assert.ok(c.x >= 0 && c.x + c.width <= tiny.width && c.y + c.height <= tiny.height);
  const edge = cropRect(toCssBox([9999, 9999, 9999, 9999], tiny), tiny.width, tiny.height);
  assert.ok(edge.width > 0 && edge.height > 0);
});

test("grouping never loses or repeats a confirmed problem, even if the model garbles the ids", () => {
  const issues = assemble([f("a"), f("b", "blocks"), f("c")], [{ title: "g", ids: ["a", "a", "ghost"] }, { title: "h", ids: ["a"] }]);
  assert.deepEqual(issues.flatMap((i) => i.findings.map((x) => x.id)).sort(), ["a", "b", "c"]);
  assert.equal(issues[0]!.severity, "blocks");
});

test("a job that fails is reported and does not stop the others", async () => {
  const lost: number[] = [];
  const out = await pool([1, 2, 3], 2, async (n) => { if (n === 2) throw new Error("x"); return n; }, (n) => lost.push(n));
  assert.deepEqual([out.sort(), lost], [[1, 3], [2]]);
});

test("text taken from a site cannot become markup in the report", () => {
  assert.ok(!/[<>"]/.test(esc(`<img src=x onerror="a">`)));
});

test("a product that must be held sideways is never judged upright, where it only shows a turn-me screen", () => {
  const { ref, targets } = plan(true);
  assert.ok([ref, ...targets].every((s) => s.width > s.height));
  assert.ok(targets.length >= 2);
});

test("a walk that plays the same game over and over is told to leave", () => {
  assert.equal(pace(["home", "question 1", "question 2"]), "");
  assert.match(pace(["home", "question 1", "question 2", "question 3", "question 4"]), /Leave it now/);
});

test("a button the ordinary phone shows at once and this one does not is always put forward, but not one below on both", () => {
  const shot = (size: string, ...els: string[]): Shot => ({ site: "s", size, stop: 1, screen: "x", gaps: [],
    tiles: [{ file: "", scrollY: 0, hints: els.map((el) => ({ kind: "button-just-below-screen", el, detail: "" })) }] });
  const [f, ...more] = droppedBelow(shot("short", 'button "Next"', 'a "Terms"'), shot("ref", 'a "Terms"'));
  assert.equal(more.length, 0);
  assert.match(f!.title, /“Next”$/);
  assert.deepEqual(droppedBelow(shot("short", 'a "Terms"'), shot("ref", 'a "Terms"')), []);
  assert.deepEqual(droppedBelow(shot("ref", 'button "Next"'), undefined), []);
});

test("an answer that does not fit the question is a failed call, never an empty list of problems", () => {
  const schema = { type: "object", properties: { findings: { type: "array", items: { type: "object", properties: { box: { type: "array", items: { type: "number" }, minItems: 4 }, note: { type: "string" } }, required: ["box"] } } }, required: ["findings"] };
  assert.deepEqual(parseReply('{"findings":[{"box":[1,2,3,4],"note":null}]}', schema), { findings: [{ box: [1, 2, 3, 4] }] });
  assert.deepEqual(parseReply('It wants {findings: ...}</think>{"findings":[]}', schema), { findings: [] });
  for (const bad of ["I see no image.", "{}", '{"findings":"none"}', '{"findings":[{"box":[1,2]}]}', '{"findings":[{"box":["1",2,3,4]}]}']) assert.throws(() => parseReply(bad, schema), bad);
});
