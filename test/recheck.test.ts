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
  const stopped = async (hang: string, when: RegExp) => {
    const out = join(dir, `stop-${hang}`);
    const p = spawn(process.execPath, ["src/cli.ts", "recheck", file, "--out", out], { env: { ...process.env, SQUINT_CLAUDE: stub, HANG: hang } });
    let said = "";
    p.stdout.on("data", (d) => { said += d; if (when.test(d)) { p.kill("SIGINT"); p.kill("SIGINT"); } });
    assert.equal(await new Promise((r) => p.on("close", r)), 130, said);
    return { ...JSON.parse(readFileSync(join(out, "m.json"), "utf8")) as SiteRun, md: readFileSync(join(out, "report.md"), "utf8"), said };
  };
  const [late, early] = await Promise.all([stopped("confirm", /candidates/), stopped("compare", /photographed/)]);
  // The two seen on photos had been compared. The button did nothing again, but nobody had judged that yet.
  assert.deepEqual([late.since!.fixed.length, dead(late.since!.fixed), late.since!.unclear.length, dead(late.since!.unclear)], [2, 0, 1, 1], late.said);
  assert.match(late.md, /## Fixed/);
  assert.match(late.md, /stopped before.*which problems are new/);
  assert.match(late.said, /of 3 earlier problems: 2 fixed/);
  assert.deepEqual([early.since!.fixed.length, early.since!.unclear.length], [0, 3], early.said);
  assert.match(early.md, /stopped before this was compared/);
  assert.doesNotMatch(late.said, /\b0 new/);
  assert.equal((await squint(["recheck", file, `a=${home}`, `b=${home}`])).code, 2);
});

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
