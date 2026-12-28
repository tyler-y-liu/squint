import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { webkit } from "playwright-core";
import { takeLogin } from "../src/address.ts";
import { access, launch, login } from "../src/browser.ts";
import type { SiteRun } from "../src/cli.ts";
import { dir, server, squint, walk } from "./program.ts";

// Whoever puts a password into the address must not find it in what squint writes, prints or sends.
const USER = "tester", PASSWORD = "s3cr:t/p@ß w", inUrl = `${encodeURIComponent(USER)}:${encodeURIComponent(PASSWORD)}@`;
/** As typed, as it goes into an address, as a browser writes it, and as it is sent. */
const FORMS = [PASSWORD, encodeURIComponent(PASSWORD), encodeURI(PASSWORD), "s3cr", Buffer.from(`${USER}:${PASSWORD}`).toString("base64")];
const clean = (text: string, where: string) => { for (const f of FORMS) assert.ok(!text.includes(f), `${where} holds ${f}`); };
const everyFile = (folder: string) => readdirSync(folder, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
const cleanFolder = (folder: string) => { for (const f of everyFile(folder)) clean(readFileSync(f, "latin1") + readFileSync(f, "utf8"), f); };

const heard: (string | undefined)[] = [];
const listen = async (on: RequestListener) => { const s = createServer(on); await new Promise<void>((r) => s.listen(0, "127.0.0.1", r)); return { s, port: (s.address() as AddressInfo).port }; };
/** Another site, which asks for a password as well. */
const other = await listen((q, res) => { heard.push(q.headers.authorization); res.writeHead(401, { "www-authenticate": 'Basic realm="x"' }).end(); });
let changed = false;
const site = await listen((q, res) => {
  if (q.headers.authorization !== `Basic ${FORMS[4]}`) return void res.writeHead(401, { "www-authenticate": 'Basic realm="x"' }).end("who are you?");
  if (q.url === "/app.js") return void res.setHeader("content-type", "text/javascript").end("null.boom");
  if (q.url === "/away.png") return void res.writeHead(302, { location: `http://127.0.0.1:${other.port}/b.png` }).end();
  if (q.url !== "/") return void res.writeHead(404).end();
  res.setHeader("content-type", "text/html").end(`<!doctype html><h1>hi</h1><button>Next</button><a href="/gone">more</a><img src="/lost.png"><img src="/away.png"><img src="http://127.0.0.1:${other.port}/a.png">${changed ? "" : `<script src="/app.js"></script>`}`);
});
after(() => { server.close(); site.s.close(); other.s.close(); });
const plain = `http://127.0.0.1:${site.port}/`, secret = plain.replace("//", `//${inUrl}`), told = join(dir, "password-told.txt"), first = join(dir, "password"), file = join(first, "m.json");
const EXPLORED = { merge: { groups: [], screen: "x", turn: false, do: "done", names: [] } };
const read = (out: string) => JSON.parse(readFileSync(join(out, "m.json"), "utf8")) as SiteRun;
let ran: { code: number | null; out: string };
before(async () => {
  const safari = existsSync(webkit.executablePath()) ? ["--also", "safari"] : [];
  ran = await squint(["run", `m=${secret}`, "--steps", "2", "--sizes", "tiny", ...safari, "--out", first], "", "", { TOLD: told, REPLY: JSON.stringify(EXPLORED) });
});

test("a site behind a password in the address is looked at, and the password is in no file, not printed and not sent to the model", () => {
  const r = read(first);
  assert.deepEqual([r.failed, r.url, r.inspected], [null, plain, r.photographed], ran.out);
  assert.ok(r.inspected >= 2 && r.issues.some((i) => /TypeError/.test(i.title) && i.findings[0]!.detail.includes(`${plain}app.js:1:`)), JSON.stringify(r.issues));
  clean(ran.out, "the terminal");
  clean(readFileSync(told, "utf8"), "a prompt");
  cleanFolder(first);
});

test("the password goes to that site only, not to another one that asks", () => {
  assert.ok(heard.length > 1);
  assert.deepEqual([...new Set(heard)], [undefined]);
});

test("a recheck says when the password is needed again, and takes it", async () => {
  const [without, wrong, again] = await Promise.all([[], [`m=${plain.replace("//", "//tester:s3cr-wrong@")}`], [`m=${secret}`]].map(async (more, i) => {
    const out = join(dir, `password-again-${i}`), told = `${out}.txt`, r = await squint(["recheck", file, ...more, "--sizes", "tiny", "--out", out], "", "", { TOLD: told });
    clean(r.out + (existsSync(told) ? readFileSync(told, "utf8") : ""), "the recheck");
    cleanFolder(out);
    return { ...r, run: read(out) };
  }));
  assert.equal(without!.code, 1);
  assert.match(without!.out, /asks for a user name and password.*https?:\/\/user:password@/);
  assert.equal(wrong!.code, 1);
  assert.match(wrong!.out, /did not accept the user name and password/);
  for (const r of [without!, wrong!]) assert.deepEqual([r.run.since!.fixed.length, r.run.since!.still.length], [0, 0], r.out);
  assert.ok(again!.run.since!.still.length > 0, again!.out);
});

test("an older report with the password in it still works, and is written without it", async () => {
  // What earlier versions left behind: the address as given, and as the browser writes it in messages.
  const old = join(dir, "password-old"), browserForm = plain.replace("//", `//${new URL(secret).username}:${new URL(secret).password}@`), given = plain.replace("//", "//tester:s3cr:t%2Fp@ß w@");
  const dirty = (s: string) => s.replaceAll(plain, browserForm);
  mkdirSync(join(old, "m"), { recursive: true });
  const r = JSON.parse(dirty(JSON.stringify(read(first))));
  writeFileSync(join(old, "m.json"), JSON.stringify({ ...r, url: given, gaps: [`${given} answered 500`, `${browserForm} answered 500`] }));
  writeFileSync(join(old, "m", "walk.json"), JSON.stringify({ ...JSON.parse(readFileSync(walk, "utf8")), url: given, notes: [`${given} answered 500`] }));
  changed = true;
  const out = join(dir, "password-old-again"), told = `${out}.txt`, again = await squint(["recheck", join(old, "m.json"), "--sizes", "tiny", "--out", out], "", "", { TOLD: told });
  assert.ok(read(out).since!.still.length > 0, again.out);
  assert.ok(read(out).since!.fixed.some((p) => /TypeError/.test(p.title)), again.out);
  clean(again.out + readFileSync(told, "utf8"), "the recheck");
  cleanFolder(out);
  clean((await squint(["report", old])).out, "the report command");
  for (const f of ["report.html", "report.md"]) clean(readFileSync(join(old, f), "utf8"), f);
});

test("signing in by hand works on a site that also asks for a password itself", async () => {
  const browser = await launch(), saved = join(dir, "password-auth.json");
  access.login = takeLogin(secret).login;
  let asked = 0;
  site.s.on("request", (q) => { if (q.headers.authorization === `Basic ${FORMS[4]}`) asked++; });
  try { await login(browser, plain, saved, new Promise((r) => setTimeout(r, 1000))); } finally { access.login = undefined; await browser.close(); }
  assert.ok(asked > 0);
  clean(readFileSync(saved, "utf8"), "the saved sign-in");
});

test("a mistake in the command line does not print the password either", async () => {
  const broken = `http://tester:s3cr/x@127.0.0.1:${site.port}/`;
  const wrong = [["run", secret], ["run", `a=${plain}`, `b=${secret}`], ["run", `shop=tester:s3cr@example.com`], ["run", `m=${broken}`], ["run", broken], ["recheck", file, broken], ["recheck", file, `m=${broken}`], ["login", broken, "--auth", join(dir, "a.json")], ["run", `m=${secret}`, "--auth", "missing.json"]];
  await Promise.all(wrong.map(async (args) => { const r = await squint(args); assert.equal(r.code, 2, r.out); clean(r.out, args.join(" ")); }));
  assert.match((await squint(["run", `m=${broken}`])).out, /%2F/);
  // A password that begins with digits passes for a port.
  await Promise.all(["/", "?", "#"].map(async (c) => {
    const url = `http://tester:12${c}s3cr@127.0.0.1:${site.port}/`, old = join(first, `port-${c.charCodeAt(0)}.json`);
    writeFileSync(old, JSON.stringify({ ...read(first), site: "m", url }));
    for (const args of [["run", `m=${url}`, "--out", join(dir, "port")], ["recheck", file, `m=${url}`], ["recheck", old], ["login", url, "--auth", join(dir, "a.json")]]) {
      const r = await squint(args);
      assert.equal(r.code, 2, r.out);
      assert.match(r.out, /%2F.*%40/);
      clean(r.out, args.join(" "));
    }
  }));
});

test("an @ in the path of an ordinary address is no password", async () => {
  await Promise.all([`http://localhost:${site.port}/@bob`, `http://127.0.0.1:${site.port}/react@18`, `http://127.0.0.1:${site.port}/?q=a@b`, "http://web:3000/%40bob"].map(async (url) => {
    // Stopped by what comes after the address has been read.
    const r = await squint(["run", `m=${url}`, "--auth", "missing.json"]);
    assert.match(r.out, /missing\.json does not exist/);
  }));
});

test("a site that leads to another host asking for a password does not have the password sent there", async () => {
  const moved = await listen((_, res) => res.writeHead(302, { location: `http://127.0.0.1:${other.port}/in` }).end()), out = join(dir, "moved");
  const r = await squint(["run", `m=http://127.0.0.1:${moved.port}/`, "--out", out]);
  moved.s.close();
  assert.equal(r.code, 1);
  assert.match(r.out, new RegExp(`leads to another host, 127\\.0\\.0\\.1:${other.port}`));
  assert.doesNotMatch(r.out, /user:password@/);
});
