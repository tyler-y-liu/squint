import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { SiteRun } from "../src/cli.ts";
import { render } from "../src/report.ts";

const dir = mkdtempSync(join(tmpdir(), "squint-cli-")), stub = join(dir, "claude"), walk = join(dir, "walk.json");
let server: Server, home = "";

before(async () => {
  // Stands in for the model: answers by the shape it is asked for, and fails on the stage named in FAIL.
  writeFileSync(stub, `#!/usr/bin/env node
const s = process.argv[process.argv.indexOf("--json-schema") + 1]; let n = "";
if (process.env.ASKED) require("node:fs").appendFileSync(process.env.ASKED, s + "\\n");
process.stdin.on("data", (d) => (n += d)).on("end", () => {
  const stage = s.includes('"findings"') ? "look" : s.includes('"verdicts"') ? "confirm" : "merge";
  const reply = { look: { findings: [{ title: "t", detail: "d", severity: "blocks", tile: 7, box: [0, 0, 50, 50] }] },
    confirm: { verdicts: [{ n: 0, sameScreen: process.env.FAIL !== "screen", real: true, reason: "r", severity: "ugly" }] }, merge: { groups: [] } }[stage];
  console.log(JSON.stringify(process.env.FAIL === stage ? { result: "usage limit reached" } : { structured_output: reply, total_cost_usd: 0 }));
});`);
  chmodSync(stub, 0o755);
  server = createServer((_, res) => res.setHeader("content-type", "text/html").end("<h1>hi</h1>"));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  home = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  writeFileSync(walk, JSON.stringify({ site: "old", url: "http://127.0.0.1:9/", sideways: false, notes: [], stops: [{ screen: "home", capture: true, next: null }], locale: "en-US", lang: "en" }));
});
after(() => server.close());

const squint = (args: string[], fail = "", asked = "", env = {}) => new Promise<{ code: number | null; out: string }>((resolve) => {
  const p = spawn(process.execPath, ["src/cli.ts", ...args], { env: { ...process.env, SQUINT_CLAUDE: stub, FAIL: fail, ASKED: asked, ...env } });
  let out = "";
  p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d));
  p.on("close", (code) => resolve({ code, out }));
});
const run = async (name: string, fail = "", url = home, ...more: string[]) => {
  const out = join(dir, name);
  const r = await squint(["run", `m=${url}`, "--walk", walk, "--out", out, ...more], fail, `${out}.asked`);
  return { ...r, dir: out, json: JSON.parse(readFileSync(join(out, "m.json"), "utf8")) };
};

test("a saved walk is run against the address given now, and a wrong image number does not lose a finding", async () => {
  const r = await run("ok");
  assert.equal(r.code, 0, r.out);
  assert.deepEqual([r.json.inspected, r.json.photographed, r.json.failed], [6, 6, null]);
  assert.equal(r.json.issues.flatMap((i: { findings: unknown[] }) => i.findings).length, 6);
  // Nobody has to know a second command to see what was found.
  assert.ok(existsSync(join(r.dir, "report.html")));
  assert.equal((await squint(["report", r.dir])).code, 0);
});

test("when the model answers nothing, the run fails and the report does not claim that screens were looked at", async () => {
  const r = await run("nolook", "look");
  assert.equal(r.code, 1);
  assert.deepEqual([r.json.inspected, r.json.photographed, r.json.gaps.length], [0, 6, 6]);
  await squint(["report", r.dir]);
  assert.match(readFileSync(join(r.dir, "report.html"), "utf8"), /Looked at 0 photographed screens \(of 6;/);
});

test("confirmed problems survive a failed grouping step", async () => {
  const r = await run("nomerge", "merge");
  assert.equal(r.json.issues.length, 6);
});

test("a report that was judged on the wrong screen is unchecked, not dismissed", async () => {
  const r = await run("wrongscreen", "screen");
  assert.deepEqual([r.code, r.json.rejected.length, r.json.unchecked.length], [1, 0, 6]);
});

test("a run that breaks replaces the older good result, so nobody reads a stale one", async () => {
  await run("stale");
  const r = await run("stale", "", "http://127.0.0.1:9/");
  assert.equal(r.code, 1);
  assert.equal(r.json.issues.length, 0);
});

test("nonsense arguments are refused instead of walking zero screens", async () => {
  assert.equal((await squint(["run", `m=${home}`, "--steps", "ten"])).code, 2);
});

test("a report is in one language throughout, and the reviewer is asked to write in it too", async () => {
  const both = async (name: string, ...more: string[]) => {
    // A failed grouping adds a gap, so the notes are covered as well.
    const r = await run(name, "merge", home, ...more);
    await squint(["report", r.dir]);
    return { said: r.out + JSON.stringify(r.json), page: readFileSync(join(r.dir, "report.html"), "utf8"), asked: readFileSync(`${r.dir}.asked`, "utf8") };
  };
  const [en, zh] = await Promise.all([both("en"), both("zh", "--lang", "zh")]);
  assert.doesNotMatch(en.said + en.page, /\p{Script=Han}|[「」（），：、]/u);
  assert.doesNotMatch(en.asked, /Chinese/);
  assert.match(en.asked, /plain English/);
  // report was not told the language: it follows the run.
  assert.match(zh.page, /找到 6 个问题/);
  assert.match(zh.asked, /plain simplified Chinese/);
  assert.doesNotMatch(zh.asked, /English/);
});

test("a site is shown the browser language that was asked for, and a repeated walk keeps its own", async () => {
  const heard: Record<string, string[]> = { "/own": [], "/told": [] };
  const listen = (q: { url?: string; headers: Record<string, unknown> }) => heard[q.url ?? ""]?.push(String(q.headers["accept-language"]));
  server.on("request", listen);
  const french = join(dir, "french.json");
  writeFileSync(french, JSON.stringify({ ...JSON.parse(readFileSync(walk, "utf8")), locale: "fr-FR" }));
  await Promise.all([run("own", "", `${home}own`, "--walk", french), run("told", "", `${home}told`, "--walk", french, "--locale", "de-DE")]);
  server.off("request", listen);
  assert.ok(heard["/own"]!.length && heard["/own"]!.every((l) => l.startsWith("fr-FR")), heard["/own"]!.join());
  assert.ok(heard["/told"]!.length && heard["/told"]!.every((l) => l.startsWith("de-DE")), heard["/told"]!.join());
});

test("a walk saved before there was a choice still opens the site in Chinese, and its Chinese notes stay out of an English report", async () => {
  const old = join(dir, "old.json"), heard: string[] = [];
  const listen = (q: { url?: string; headers: Record<string, unknown> }) => { if (q.url === "/old") heard.push(String(q.headers["accept-language"])); };
  server.on("request", listen);
  writeFileSync(old, JSON.stringify({ site: "s", url: home, sideways: false, notes: ["有按钮没按过"], stops: [{ screen: "home", capture: true, next: null }] }));
  const r = await run("before", "", `${home}old`, "--walk", old);
  server.off("request", listen);
  assert.ok(heard.length && heard.every((l) => l.startsWith("zh-HK")), heard.join());
  assert.equal(r.json.gaps.length, 1);
  assert.doesNotMatch(r.json.gaps[0], /\p{Script=Han}/u);
  assert.equal(JSON.parse(readFileSync(join(r.dir, "m", "walk.json"), "utf8")).locale, "zh-HK");
});

test("sites reported in different languages each keep their own", () => {
  const site = (name: string, lang?: "en" | "zh"): SiteRun => ({ site: name, url: home, issues: [], rejected: [], unchecked: [], gaps: ["g"], inspected: 1, photographed: 1, seconds: 1, calls: 0, listUsd: 0, sideways: false, failed: null, lang });
  const page = render([site("a"), site("b", "en")], dir), [, a, b] = page.split("<h2>");
  assert.match(a!, /没覆盖到的地方/);
  assert.match(b!, /Not covered/);
});

test("an unknown report language is refused", async () => {
  assert.equal((await squint(["run", `m=${home}`, "--lang", "fr"])).code, 2);
});

test("only the chosen sizes are looked at, and the report says which were left out", async () => {
  const r = await run("sizes", "", home, "--sizes", "tiny,land");
  assert.deepEqual([r.code, r.json.photographed], [0, 3]);
  assert.match(r.json.gaps.join(), /short, padp, padl/);
  assert.equal((await squint(["run", `m=${home}`, "--sizes", "tiny,huge"])).code, 2);
});

test("another model service can do the looking, even one that is busy at first, has no JSON mode and chats around its answer", async () => {
  const keys = new Set<unknown>(), models = new Set<string>();
  let images = 0, busy = 3;
  const api = createServer(async (q, res) => {
    let body = ""; for await (const d of q) body += d;
    if (busy-- > 0) return void res.writeHead(429, { "retry-after": "0" }).end("slow down");
    const b = JSON.parse(body);
    if (b.response_format) return void res.writeHead(400).end("response_format is not supported");
    keys.add(q.headers.authorization); models.add(b.model); images += body.split("data:image/png;base64,").length - 1;
    const schema: string = b.messages[0].content;
    const reply = schema.includes('"findings"') ? { findings: [] } : {};
    res.end(JSON.stringify({ choices: [{ message: { content: `<think>{hm}</think>Sure!\n\`\`\`json\n${JSON.stringify(reply)}\n\`\`\`` } }], usage: { total_tokens: 10 } }));
  });
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(api.address() as AddressInfo).port}/v1/`, out = join(dir, "api");
  mkdirSync(out);
  // A file of someone else in the folder must not cost the report.
  writeFileSync(join(out, "tsconfig.json"), "{ // comment\n}");
  const args = ["run", `m=${home}`, "--walk", walk, "--sizes", "tiny", "--out", out];
  try {
    const r = await squint(args, "", "", { SQUINT_API_URL: url, SQUINT_API_KEY: "k", SQUINT_MODEL: "eyes" });
    const json = JSON.parse(readFileSync(join(out, "m.json"), "utf8"));
    assert.deepEqual([r.code, json.inspected, json.tokens], [0, 2, 20], r.out);
    assert.deepEqual([[...keys], [...models]], [["Bearer k"], ["eyes"]]);
    assert.equal(images, 3);
    assert.ok(existsSync(join(out, "report.html")));
    // Without a model name every call would fail, after the walk was paid for.
    assert.equal((await squint(args, "", "", { SQUINT_API_URL: url })).code, 2);
  } finally { api.close(); }
});

test("results never overwrite the saved sign-in", async () => {
  const file = join(dir, "m.json");
  writeFileSync(file, "{}");
  assert.equal((await squint(["run", `m=${home}`, "--auth", file, "--out", dir])).code, 2);
  assert.equal(readFileSync(file, "utf8"), "{}");
});
