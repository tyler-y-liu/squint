import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The whole program against a small site, with a stand-in for the model. */
export const dir = mkdtempSync(join(tmpdir(), "squint-cli-")), stub = join(dir, "claude"), walk = join(dir, "walk.json");
export const server = createServer((_, res) => res.setHeader("content-type", "text/html").end("<h1>hi</h1>"));

  // Stands in for the model: answers by the shape it is asked for, and fails on the stage named in FAIL. REPLY holds other answers, by stage.
  writeFileSync(stub, `#!/usr/bin/env node
const s = process.argv[process.argv.indexOf("--json-schema") + 1]; let n = "";
if (process.env.ASKED) require("node:fs").appendFileSync(process.env.ASKED, s + "\\n");
process.stdin.on("data", (d) => (n += d)).on("end", () => {
  const stage = s.includes('"findings"') ? "look" : s.includes('"gone"') ? "compare" : s.includes('"verdicts"') ? "confirm" : s.includes('"earlier"') ? "pairs" : "merge";
  if (process.env.TOLD) require("node:fs").appendFileSync(process.env.TOLD, n);
  if (process.env.HANG === stage) return void setTimeout(() => {}, 5000);
  const reply = { look: { findings: [{ title: "t", detail: "d", severity: "blocks", tile: 7, box: [0, 0, 50, 50] }] },
    confirm: { verdicts: [{ n: 0, sameScreen: process.env.FAIL !== "screen", real: true, reason: "r", severity: "ugly" }] }, merge: { groups: [] },
    compare: { verdicts: [{ n: 0, sameScreen: true, gone: true, reason: "g" }] }, pairs: { same: process.env.AGAIN ? [{ today: 0, earlier: 0 }] : [] }, ...JSON.parse(process.env.REPLY || "{}") }[stage];
  console.log(JSON.stringify(process.env.FAIL === stage ? { result: "usage limit reached" } : { structured_output: reply, total_cost_usd: +(process.env.COST || 0) }));
});`);
  chmodSync(stub, 0o755);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
export const home = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  writeFileSync(walk, JSON.stringify({ site: "old", url: "http://127.0.0.1:9/", sideways: false, notes: [], stops: [{ screen: "home", capture: true, next: null }], locale: "en-US", lang: "en" }));

export const squint = (args: string[], fail = "", asked = "", env = {}) => new Promise<{ code: number | null; out: string }>((resolve) => {
  const p = spawn(process.execPath, ["src/cli.ts", ...args], { env: { ...process.env, SQUINT_CLAUDE: stub, FAIL: fail, ASKED: asked, ...env } });
  let out = "";
  p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d));
  p.on("close", (code) => resolve({ code, out }));
});
export const run = async (name: string, fail = "", url = home, ...more: string[]) => {
  const out = join(dir, name);
  const r = await squint(["run", `m=${url}`, "--walk", walk, "--out", out, ...more], fail, `${out}.asked`);
  return { ...r, dir: out, json: JSON.parse(readFileSync(join(out, "m.json"), "utf8")) };
};

