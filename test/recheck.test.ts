import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, test } from "node:test";
import { webkit } from "playwright-core";
import type { SiteRun } from "../src/cli.ts";
import { dir, home, run, server, squint, stub, walk } from "./program.ts";

after(() => server.close());

test("a recheck says what is fixed, what is still there and what is new, at the sizes of the earlier run", async () => {
  const old = await run("first", "", home, "--sizes", "tiny,desk"), file = join(old.dir, "m.json");
  assert.deepEqual([old.json.sizes, old.json.issues.length], [["tiny", "desk"], 3]);
  const again = async (name: string, env = {}, ...more: string[]) => {
    const out = join(dir, name), r = await squint(["recheck", file, `m=${home}`, "--out", out, ...more], "", "", env);
    return { ...r, json: JSON.parse(readFileSync(join(out, "m.json"), "utf8")) as SiteRun, md: readFileSync(join(out, "report.md"), "utf8") };
  };
  const [plain, found, only] = await Promise.all([again("then"), again("then-again", { AGAIN: "1" }), again("then-only", {}, "--only-old", "--fail-on", "minor")]);
  assert.deepEqual([plain.json.since!.fixed.length, plain.json.issues.map((i) => i.since), plain.json.photographed], [3, ["new", "new", "new"], 3], plain.out);
  // Seen again by a reviewer who had not heard of it: the comparison of photos was wrong.
  assert.deepEqual([found.json.since!.fixed.length, found.json.since!.still.length, found.json.issues.map((i) => i.since)], [2, 1, ["still", "new", "new"]]);
  assert.deepEqual([only.code, only.json.issues.length, only.json.since!.fixed.length], [0, 0, 3], only.out);
  assert.match(plain.md, /## Fixed/);
  assert.equal((await squint(["recheck", file, "--out", old.dir])).code, 2);
});

test("a recheck stopped with Ctrl-C keeps what it had compared, and calls nothing fixed that it had not", async (t) => {
  t.after(() => site.close());
  const site = createServer((_, res) => res.setHeader("content-type", "text/html").end("<h1>hi</h1><button>dead</button>"));
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  const press = join(dir, "press.json");
  writeFileSync(press, JSON.stringify({ ...JSON.parse(readFileSync(walk, "utf8")), stops: [{ screen: "home", capture: true, next: { do: "click", el: { tag: "button", name: "dead", nth: 0 } } }, { screen: "home", capture: false, next: null }] }));
  const old = await run("before-stop", "", `http://127.0.0.1:${(site.address() as AddressInfo).port}/`, "--sizes", "tiny", "--walk", press), file = join(old.dir, "m.json");
  const dead = (list: { title: string }[]) => list.filter((p) => p.title.includes("dead")).length;
  assert.deepEqual([old.json.issues.length, dead(old.json.issues)], [3, 1], old.out);
  const stopped = async (hang: string, when: RegExp, name = hang, reply = {}) => {
    const out = join(dir, `stop-${name}`);
    const p = spawn(process.execPath, ["src/cli.ts", "recheck", file, "--out", out], { env: { ...process.env, SQUINT_CLAUDE: stub, HANG: hang, REPLY: JSON.stringify(reply) } });
    let said = "";
    p.stdout.on("data", (d) => { said += d; if (when.test(d)) { p.kill("SIGINT"); p.kill("SIGINT"); } });
    assert.equal(await new Promise((r) => p.on("close", r)), 130, said);
    return { ...JSON.parse(readFileSync(join(out, "m.json"), "utf8")) as SiteRun, md: readFileSync(join(out, "report.md"), "utf8"), said };
  };
  const [late, early, quiet] = await Promise.all([stopped("confirm", /candidates/), stopped("compare", /photographed/), stopped("confirm", /candidates/, "quiet", { look: { findings: [] } })]);
  // The two seen on photos had been compared and looked gone, but were reported again on the same screens. Nobody had judged that yet, nor the button.
  assert.deepEqual([late.since!.fixed.length, late.since!.unclear.length], [0, 3], late.said);
  // Only the button was reported again, so the comparison of the other two stands.
  assert.deepEqual([quiet.since!.fixed.length, dead(quiet.since!.fixed), quiet.since!.unclear.length, dead(quiet.since!.unclear)], [2, 0, 1, 1], quiet.said);
  assert.match(quiet.md, /## Fixed/);
  assert.match(quiet.md, /stopped before.*which problems are new/);
  assert.match(quiet.said, /of 3 earlier problems: 2 fixed/);
  assert.deepEqual([early.since!.fixed.length, early.since!.unclear.length], [0, 3], early.said);
  assert.match(early.md, /stopped before this was compared/);
  assert.doesNotMatch(late.said, /\b0 new/);
  assert.equal((await squint(["recheck", file, `a=${home}`, `b=${home}`])).code, 2);
});

/** Runs against a page, and rechecks another version of it with other answers from the model. */
async function twice(name: string, before: string, today: string, first: object, second: object, ...more: string[]) {
  let page = before;
  const site = createServer((q, res) => { if (q.url === "/") res.setHeader("content-type", "text/html").end(`<!doctype html><meta name="viewport" content="width=device-width">${page}`); else res.writeHead(404).end(); });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  const out = join(dir, name), again = `${out}-again`, press = `${out}-walk.json`, url = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
  writeFileSync(press, JSON.stringify({ ...JSON.parse(readFileSync(walk, "utf8")), stops: [{ screen: "home", capture: true, next: { do: "click", el: { tag: "button", name: "Next", nth: 0 } } }, { screen: "after", capture: false, next: null }] }));
  try {
    const old = await squint(["run", `m=${url}`, "--walk", press, "--sizes", "tiny", "--out", out], "", "", { REPLY: JSON.stringify(first) });
    page = today;
    const r = await squint(["recheck", join(out, "m.json"), "--out", again, ...more], "", "", { REPLY: JSON.stringify(second) });
    const { since } = JSON.parse(readFileSync(join(again, "m.json"), "utf8")) as SiteRun;
    return { code: r.code, out: old.out + r.out, since: since!, md: readFileSync(join(again, "report.md"), "utf8"), was: (["fixed", "still", "unclear"] as const).flatMap((k) => since![k].map((p) => `${k}: ${p.title.slice(0, 20)}`)) };
  } finally { site.close(); }
}
const NOTHING = { look: { findings: [] } }, verdict = (v: object) => ({ confirm: { verdicts: [{ n: 0, sameScreen: true, real: false, reason: "looks fine", severity: "ugly", ...v }] } });
const STRUCK = verdict({}), UNSEEN = verdict({ sameScreen: false }), PAIR = { pairs: { same: [{ today: 0, earlier: 0 }] } };

test("a dead button that is still dead is not called fixed because the second look struck it out, and a mended one is", async () => {
  const dead = "<h1>hi</h1><button>Next</button>", alive = `<h1>hi</h1><button onclick="document.body.append('x')">Next</button>`;
  const [struck, mended, meant] = await Promise.all([twice("dead-struck", dead, dead, NOTHING, { ...NOTHING, ...STRUCK }), twice("dead-mended", dead, alive, NOTHING, NOTHING),
    twice("dead-meant", dead, dead, NOTHING, { ...NOTHING, ...verdict({ onPurpose: true }) }, "--ignore", intended())]);
  assert.deepEqual([struck.code, struck.was], [1, ["unclear: “Next” does nothing "]], struck.out);
  assert.match(struck.md, /struck it out.*looks fine/);
  assert.deepEqual([mended.code, mended.was], [0, ["fixed: “Next” does nothing "]], mended.out);
  assert.deepEqual([meant.code, meant.was], [0, ["fixed: “Next” does nothing "]], meant.out);
});

test("a button under a see-through layer is not called fixed because the photos look fine", async () => {
  const button = `<h1>hi</h1><button onclick="document.body.append('x')">Next</button>`;
  const veil = (at: string) => `${button}<style>@media(max-width:${at}){i{position:fixed;inset:0;z-index:9}}</style><i></i>`;
  const [struck, unseen, everywhere, mended] = await Promise.all([twice("veil-struck", veil("350px"), veil("350px"), NOTHING, { ...NOTHING, ...STRUCK }), twice("veil-unseen", veil("350px"), veil("350px"), NOTHING, { ...NOTHING, ...UNSEEN }),
    twice("veil-everywhere", veil("350px"), veil("9999px"), NOTHING, NOTHING), twice("veil-mended", veil("350px"), button, NOTHING, NOTHING)]);
  for (const r of [struck, unseen, everywhere]) assert.deepEqual([r.code, r.was], [1, ["unclear: Cannot be pressed: b"]], r.out);
  assert.deepEqual([mended.code, mended.was], [0, ["fixed: Cannot be pressed: b"]], mended.out);
});

test("a button that got another name is called fixed only where it could be pressed again", async () => {
  const veil = "<style>@media(max-width:350px){i{position:fixed;inset:0;z-index:9}}</style><i></i>", button = (name: string) => `<h1>hi</h1><button onclick="document.body.append('x')">${name}</button>`;
  // The model recognizes the button under its new name, or it does not.
  const known = { merge: { groups: [], index: 0 } };
  const [covered, mended] = await Promise.all([twice("renamed-covered", button("Next") + veil, button("Go on") + veil, NOTHING, NOTHING), twice("renamed-mended", button("Next") + veil, button("Go on"), NOTHING, { ...NOTHING, ...known })]);
  assert.deepEqual([covered.code, covered.was], [1, ["unclear: Cannot be pressed: b"]], covered.out);
  assert.match(covered.md, /could not be pressed at this size today/);
  assert.deepEqual([mended.code, mended.was], [0, ["fixed: Cannot be pressed: b"]], mended.out);
});

test("a layout problem that was reported again without being confirmed is unclear; other reports on that screen do not hold it back", async () => {
  const page = `<h1>hi</h1><button onclick="document.body.append('x')">Next</button>`, was = (r: { was: string[] }) => r.was.map((w) => w.split(":")[0]).sort();
  const [struck, unseen, other, meant] = await Promise.all([twice("t-struck", page, page, {}, { ...STRUCK, ...PAIR }), twice("t-unseen", page, page, {}, { ...UNSEEN, ...PAIR }),
    twice("t-other", page, page, {}, STRUCK), twice("t-meant", page, page, {}, { ...verdict({ onPurpose: true }), ...PAIR }, "--ignore", intended())]);
  assert.deepEqual([struck.code, was(struck)], [1, ["fixed", "unclear"]], struck.out);
  assert.deepEqual([unseen.code, was(unseen)], [1, ["fixed", "unclear"]], unseen.out);
  assert.deepEqual([other.code, was(other)], [0, ["fixed", "fixed"]], other.out);
  assert.deepEqual([meant.code, was(meant)], [0, ["fixed", "fixed"]], meant.out);
});

function intended(): string { const file = join(dir, "intended.txt"); writeFileSync(file, "It is meant to be like that\n"); return file; }

test("while it is not known which of today's problems are old ones, nothing is called fixed on a screen where one was found", async () => {
  const old = await run("unpaired", "", home, "--sizes", "tiny"), file = join(old.dir, "m.json");
  const read = (out: string) => (JSON.parse(readFileSync(join(out, "m.json"), "utf8")) as SiteRun).since!;
  const failed = join(dir, "pairs-failed"), stopped = join(dir, "pairs-stopped"), asked = join(dir, "pairs-asked");
  const p = spawn(process.execPath, ["src/cli.ts", "recheck", file, "--out", stopped], { env: { ...process.env, SQUINT_CLAUDE: stub, HANG: "pairs", ASKED: asked } });
  const ended = new Promise((r) => p.on("close", r));
  const watch = setInterval(() => { if (existsSync(asked) && readFileSync(asked, "utf8").includes('"earlier"')) { clearInterval(watch); p.kill("SIGINT"); } }, 50);
  await squint(["recheck", file, "--out", failed], "pairs");
  assert.equal(await ended, 130);
  for (const since of [read(failed), read(stopped)]) assert.deepEqual([since.fixed.length, since.unclear.length], [0, 2]);
});

test("an old problem on a screen that was not reached is unclear, never fixed", async () => {
  const old = await run("lost", "", home, "--sizes", "tiny"), file = join(old.dir, "m.json");
  const j = old.json as SiteRun;
  j.issues.forEach((i) => i.findings.forEach((f) => (f.stop = 9)));
  writeFileSync(file, JSON.stringify(j));
  const out = join(dir, "lost-again");
  await squint(["recheck", file, "--out", out]);
  const { since } = JSON.parse(readFileSync(join(out, "m.json"), "utf8")) as SiteRun;
  assert.deepEqual([since!.fixed.length, since!.unclear.length], [0, 2]);
});

test("an error seen only on large screens is not called fixed by a recheck that looked at a small one", async () => {
  const site = createServer((q, res) => { if (q.url === "/") res.setHeader("content-type", "text/html").end(`<meta name="viewport" content="width=device-width"><h1>hi</h1><script>if (innerWidth > 700) new Image().src = "/wide.png"</script>`); else res.writeHead(404).end(); });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  const old = await run("large", "", `http://127.0.0.1:${(site.address() as AddressInfo).port}/`, "--sizes", "padl,desk"), file = join(old.dir, "m.json");
  const of = async (sizes: string) => {
    const out = join(dir, `large-${sizes}`);
    await squint(["recheck", file, "--sizes", sizes, "--out", out]);
    const { since } = JSON.parse(readFileSync(join(out, "m.json"), "utf8")) as SiteRun;
    return (["fixed", "still", "unclear"] as const).filter((k) => since![k].some((p) => p.title.includes("/wide.png")));
  };
  const [small, same] = await Promise.all([of("tiny"), of("padl,desk")]);
  site.removeAllListeners("request").on("request", (_, res) => res.end("<h1>hi</h1>"));
  const mended = await of("desk");
  site.close();
  assert.deepEqual([small, same, mended], [["unclear"], ["still"], ["fixed"]]);
});

test("a file that is still broken but answers with another error is the same problem, not one fixed and one new", async (t) => {
  t.after(() => site.close());
  let status = 404, seen = 0;
  const site = createServer((q, res) => { if (q.url === "/") return void res.setHeader("content-type", "text/html").end(`<h1>hi</h1><img src="/a.png">`); if (q.url === "/a.png") seen++; res.writeHead(status).end(); });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  const old = await run("status", "", `http://127.0.0.1:${(site.address() as AddressInfo).port}/`, "--sizes", "tiny"), out = join(dir, "status-again");
  status = 500;
  const quiet = { REPLY: JSON.stringify({ look: { findings: [] } }) }, r = await squint(["recheck", join(old.dir, "m.json"), "--out", out], "", "", quiet);
  const { since, issues } = JSON.parse(readFileSync(join(out, "m.json"), "utf8")) as SiteRun, file = (l: { title: string }[]) => l.filter((p) => p.title.includes("/a.png")).length;
  assert.deepEqual([file(since!.fixed), file(since!.still), issues.map((i) => i.since)], [0, 2, ["still", "still"]], r.out);
  // Seen in only one visit today, so not counted, but it is no sign of a repair either.
  const once = join(dir, "status-once");
  seen = 0;
  site.removeAllListeners("request").on("request", (q, res) => { if (q.url === "/") return void res.setHeader("content-type", "text/html").end(`<h1>hi</h1><img src="/a.png">`); res.writeHead(q.url === "/a.png" && !seen++ ? 500 : 200).end(); });
  const s = await squint(["recheck", join(old.dir, "m.json"), "--out", once], "", "", quiet);
  const single = (JSON.parse(readFileSync(join(once, "m.json"), "utf8")) as SiteRun).since!;
  assert.deepEqual([s.code, file(single.fixed), file(single.unclear)], [1, 0, 2], s.out);
});

test("an error the browser reports can be accepted by its address, and only that one", async () => {
  const page = (q: { url?: string }, res: ServerResponse) => { if (q.url === "/broken") { res.end(`<h1>hi</h1><img src="/old.png"><img src="/new.png">`); } else if (q.url!.endsWith(".png")) res.writeHead(404).end(); };
  const site = createServer(page), file = join(dir, "accept.txt");
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  writeFileSync(file, "/old.png is gone and that is fine");
  const r = await run("accepting", "", `http://127.0.0.1:${(site.address() as AddressInfo).port}/broken`, "--sizes", "tiny", "--ignore", file);
  site.close();
  const about = (l: { about?: string }[]) => [...new Set(l.map((f) => f.about).filter(Boolean))];
  assert.deepEqual([about(r.json.issues.flatMap((i: { findings: object[] }) => i.findings)), about(r.json.rejected)], [["/new.png"], ["/old.png"]]);
});

test("--fail-on turns problems into an exit code of their own, and only bad enough ones", async () => {
  const codes = await Promise.all(["blocks", "ugly"].map(async (s) => (await run(`fail-${s}`, "", home, "--sizes", "tiny", "--fail-on", s)).code));
  assert.deepEqual(codes, [0, 3]);
  assert.equal((await squint(["run", `m=${home}`, "--fail-on", "terrible"])).code, 2);
});

test("what the owner calls intended reaches the reviewer, without the comments in the file", async () => {
  const file = join(dir, "ignore.txt"), told = join(dir, "heard.txt"), out = join(dir, "ignoring");
  writeFileSync(file, "# ours\nThe close button floats on purpose\n\n");
  await squint(["run", `m=${home}`, "--walk", walk, "--sizes", "tiny", "--out", out, "--ignore", file], "", "", { TOLD: told });
  const said = readFileSync(told, "utf8");
  assert.match(said, /these are on purpose[^"]*- The close button floats on purpose/);
  assert.doesNotMatch(said, /# ours/);
});

test("when the money is used up the run stops looking, says so and does not pass for complete", async () => {
  const out = join(dir, "poor"), r = await squint(["run", `m=${home}`, "--walk", walk, "--out", out, "--max-usd", "3"], "", "", { COST: "1" });
  const j = JSON.parse(readFileSync(join(out, "m.json"), "utf8")) as SiteRun;
  assert.equal(r.code, 1);
  assert.ok(j.inspected < j.photographed && j.inspected > 0, r.out);
  assert.match(j.gaps.join(), /limit of \$3/);
  assert.equal((await squint(["run", `m=${home}`, "--max-usd", "lots"])).code, 2);
});

test("when the money is short a recheck sees to the old problems first", async () => {
  const old = await run("rich", "", home, "--sizes", "tiny"), out = join(dir, "short");
  const r = await squint(["recheck", join(old.dir, "m.json"), `m=${home}`, "--out", out, "--max-usd", "3"], "", "", { COST: "1" });
  const j = JSON.parse(readFileSync(join(out, "m.json"), "utf8")) as SiteRun;
  assert.deepEqual([r.code, j.since!.fixed.length, j.inspected], [1, old.json.issues.length, 0], r.out);
});

test("a site without dark colours is not looked at twice", async () => {
  const r = await run("dark", "", home, "--sizes", "dark");
  assert.deepEqual([r.code, r.json.photographed], [0, 1], r.out);
  assert.match(r.json.gaps.join(), /same in dark mode/);
});

test("Safari's engine takes the same way through", { skip: !existsSync(webkit.executablePath()) && "not installed" }, async () => {
  const r = await run("safari", "", home, "--sizes", "tiny", "--also", "safari");
  assert.deepEqual([r.code, r.json.sizes, r.json.photographed, r.json.issues.length], [0, ["tiny", "safari"], 3, 3], r.out);
});
