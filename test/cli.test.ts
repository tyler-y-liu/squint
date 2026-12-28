import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, test } from "node:test";
import type { SiteRun } from "../src/cli.ts";
import { render } from "../src/report.ts";
import { dir, home, run, server, squint, stub, walk } from "./program.ts";

after(() => server.close());

test("a saved walk is run against the address given now, and a wrong image number does not lose a finding", async () => {
  const r = await run("ok");
  assert.equal(r.code, 0, r.out);
  assert.deepEqual([r.json.inspected, r.json.photographed, r.json.failed], [7, 7, null]);
  assert.equal(r.json.issues.flatMap((i: { findings: unknown[] }) => i.findings).length, 7);
  // Nobody has to know a second command to see what was found.
  assert.ok(existsSync(join(r.dir, "report.html")));
  assert.equal((await squint(["report", r.dir])).code, 0);
});

test("when the model answers nothing, the run fails and the report does not claim that screens were looked at", async () => {
  const r = await run("nolook", "look");
  assert.equal(r.code, 1);
  assert.deepEqual([r.json.inspected, r.json.photographed, r.json.gaps.length], [0, 7, 7]);
  await squint(["report", r.dir]);
  assert.match(readFileSync(join(r.dir, "report.html"), "utf8"), /Looked at 0 photographed screens \(of 7;/);
});

test("a run stopped with Ctrl-C reports what it had seen by then, and says that it was stopped", async () => {
  const out = join(dir, "stopped");
  const p = spawn(process.execPath, ["src/cli.ts", "run", `m=${home}`, "--walk", walk, "--sizes", "tiny", "--out", out], { env: { ...process.env, SQUINT_CLAUDE: stub, HANG: "confirm" } });
  const ended = new Promise((r) => p.on("close", r));
  let said = "";
  p.stdout.on("data", (d) => { said += d; if (/candidates/.test(d)) p.kill("SIGINT"); });
  assert.equal(await ended, 130, said);
  const j = JSON.parse(readFileSync(join(out, "m.json"), "utf8")) as SiteRun, page = readFileSync(join(out, "report.html"), "utf8");
  assert.deepEqual([j.failed, j.inspected, j.unchecked.length], ["interrupted", 2, 2]);
  assert.match(page, /no second look: small phone 320×568 “home”: t/);
});

test("confirmed problems survive a failed grouping step", async () => {
  const r = await run("nomerge", "merge");
  assert.equal(r.json.issues.length, 7);
});

test("a report that was judged on the wrong screen is unchecked, not dismissed", async () => {
  const r = await run("wrongscreen", "screen");
  assert.deepEqual([r.code, r.json.rejected.length, r.json.unchecked.length], [1, 0, 7]);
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
  assert.match(zh.page, /找到 7 个问题/);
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
  assert.match(r.json.gaps.join(), /short, padp, padl, desk/);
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

test("a model that leaves out whether the owner allows a report still gets its verdict counted", async () => {
  const api = createServer(async (q, res) => {
    let body = ""; for await (const d of q) body += d;
    const schema: string = JSON.parse(body).messages[0].content;
    const reply = schema.includes('"findings"') ? { findings: [{ title: "t", detail: "d", severity: "ugly", tile: 0, box: [0, 0, 50, 50] }] } : schema.includes('"verdicts"') ? { verdicts: [{ n: 0, sameScreen: true, real: true, reason: "r", severity: "ugly" }] } : { groups: [] };
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }));
  });
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  const out = join(dir, "leaves-out"), list = join(dir, "leaves-out.txt");
  writeFileSync(list, "The clock floats on purpose");
  try {
    const r = await squint(["run", `m=${home}`, "--walk", walk, "--sizes", "tiny", "--ignore", list, "--out", out], "", "", { SQUINT_API_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}/v1`, SQUINT_MODEL: "eyes" });
    const json = JSON.parse(readFileSync(join(out, "m.json"), "utf8")) as SiteRun;
    assert.deepEqual([r.code, json.issues.length, json.unchecked.length], [0, 2, 0], r.out);
  } finally { api.close(); }
});

test("results never overwrite the saved sign-in", async () => {
  const file = join(dir, "m.json");
  writeFileSync(file, "{}");
  assert.equal((await squint(["run", `m=${home}`, "--auth", file, "--out", dir])).code, 2);
  assert.equal(readFileSync(file, "utf8"), "{}");
});

test("asking for help is not an error, and a mistyped option is explained without a stack trace", async () => {
  const [help, typo] = await Promise.all([squint(["--help"]), squint(["run", `m=${home}`, "--stepz", "3"])]);
  assert.equal(help.code, 0);
  assert.match(help.out, /squint recheck/);
  assert.equal(typo.code, 2);
  assert.match(typo.out, /--stepz/);
  assert.doesNotMatch(typo.out, /\bat .*:\d+:\d+/);
});

test("a second site is refused instead of being left out without a word", async () => {
  const out = join(dir, "two"), r = await squint(["run", `a=${home}`, `b=${home}`, "--walk", walk, "--sizes", "tiny", "--out", out]);
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /one site at a time.*b=/);
  assert.ok(!existsSync(out));
});

test("an address without a name is explained in a line, not answered with the whole help page", async () => {
  const [bare, nohttp, again, none] = await Promise.all([squint(["run", home]), squint(["run", "shop=example.com"]), squint(["recheck", "m.json", home]), squint([])]);
  for (const r of [bare, nohttp, again]) { assert.equal(r.code, 2); assert.doesNotMatch(r.out, /--quick/); }
  assert.ok(bare.out.includes(`mysite=${home}`), bare.out);
  assert.match(nohttp.out, /"shop=example.com".*https:\/\//);
  assert.ok(again.out.includes(`mysite=${home}`), again.out);
  assert.match(none.out, /--quick/);
});

test("a walk that cannot be read is refused before the earlier result is touched", async () => {
  const old = await run("kept", "", home, "--sizes", "tiny"), file = join(old.dir, "m.json"), before = readFileSync(file, "utf8");
  for (const [walk, why] of [[join(dir, "no-such-walk.json"), /no-such-walk\.json does not exist/], [file, /m\.json is not a saved walk/]] as const) {
    const r = await squint(["run", `m=${home}`, "--walk", walk, "--out", old.dir]);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, why);
    assert.equal(readFileSync(file, "utf8"), before);
  }
});

test("a model service that cannot be reached is named with the reason, and neither the key nor a password in the address is shown", async () => {
  const gone = createServer();
  await new Promise<void>((r) => gone.listen(0, "127.0.0.1", r));
  const { port } = gone.address() as AddressInfo;
  await new Promise((r) => gone.close(r));
  const out = join(dir, "unreachable"), args = ["run", `m=${home}`, "--walk", walk, "--sizes", "tiny", "--out", out];
  const given = (url: string, key = "sk-secret") => squint(args, "", "", { SQUINT_API_URL: url, SQUINT_API_KEY: key, SQUINT_MODEL: "eyes" });
  const down = await given(`http://127.0.0.1:${port}/token-secret/v1`), page = readFileSync(join(out, "report.md"), "utf8");
  assert.equal(down.code, 1, down.out);
  for (const said of [down.out, page]) { assert.match(said, new RegExp(`cannot reach the model service at http://127\\.0\\.0\\.1:${port}: .*ECONNREFUSED`)); assert.doesNotMatch(said, /secret/); }
  // These could never work, and the browser's own words for them repeat the secret.
  const wrong = await Promise.all([given(`http://me:pw-secret@127.0.0.1:${port}/v1`), given(`127.0.0.1:${port}/secret`), given(`http://127.0.0.1:${port}/v1`, "sk-\nsecret")]);
  for (const [i, why] of [/SQUINT_API_KEY/, /http/, /SQUINT_API_KEY/].entries()) {
    assert.equal(wrong[i]!.code, 2, wrong[i]!.out);
    assert.match(wrong[i]!.out, why);
    assert.doesNotMatch(wrong[i]!.out, /secret/);
  }
});

test("a model service that repeats the key in its answer does not get it into the output or the report", async () => {
  const replies = [(url: string) => [404, `Cannot POST ${url}`], (_: string, key: string) => [401, `${"x".repeat(280)} bad ${key}`], (_: string, key: string) => [200, key], (_: string, key: string) => [200, JSON.stringify({ choices: [{ message: { content: `no: ${key}` } }] })]] as ((url: string, key: string) => [number, string])[];
  await Promise.all(replies.map(async (reply, i) => {
    const api = createServer((q, res) => { q.resume(); const [code, text] = reply(q.url!, q.headers.authorization!.slice(7)); res.writeHead(code).end(text); });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    const out = join(dir, `echo-${i}`);
    const r = await squint(["run", `m=${home}`, "--walk", walk, "--sizes", "tiny", "--out", out], "", "", { SQUINT_API_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}/tok-SECRET/v1`, SQUINT_API_KEY: "SECRET-sk-SECRET", SQUINT_MODEL: "eyes" });
    api.close();
    assert.match(r.out, /could not be looked at/);
    assert.doesNotMatch(r.out + readFileSync(join(out, "report.md"), "utf8"), /SECRET/, `reply ${i}`);
  }));
});
