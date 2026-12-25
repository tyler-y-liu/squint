#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { launch } from "./browser.ts";
import { confirm } from "./confirm.ts";
import { explore } from "./explore.ts";
import { look } from "./look.ts";
import { merge, type Issue } from "./merge.ts";
import { usage } from "./model.ts";
import { pool } from "./pool.ts";
import { render } from "./report.ts";
import { replay } from "./replay.ts";
import { plan } from "./sizes.ts";
import type { Finding, Walk } from "./types.ts";

export type SiteRun = {
  site: string; url: string; walk: Walk; issues: Issue[]; rejected: Finding[]; unchecked: Finding[];
  /** What this run did not cover. A clean result means nothing without it. */
  gaps: string[]; screens: number; seconds: number; calls: number; listUsd: number;
};

const HELP = `squint run <name>=<url> [--steps 10] [--out runs/latest] [--walk saved.json]
squint report <out>     rebuild report.html from the site results in <out>`;

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  steps: { type: "string", default: "10" }, out: { type: "string", default: "runs/latest" }, walk: { type: "string" },
} });
const [command, arg] = positionals;

if (command === "run" && arg?.includes("=")) await run(arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1), resolve(values.out));
else if (command === "report") report(resolve(arg ?? values.out));
else { console.error(HELP); process.exit(2); }

async function run(site: string, url: string, out: string) {
  const t0 = Date.now(), dir = join(out, site), gaps: string[] = [];
  const say = (m: string) => console.log(`[${site} ${Math.round((Date.now() - t0) / 1000)}s] ${m}`);
  const gap = (m: string) => { gaps.push(m); say(`! ${m}`); };
  mkdirSync(dir, { recursive: true });
  const browser = await launch();
  try {
    const walk: Walk = values.walk ? JSON.parse(readFileSync(values.walk, "utf8")) : await explore(browser, site, url, Number(values.steps), dir);
    writeFileSync(join(dir, "walk.json"), JSON.stringify(walk, null, 1));
    say(`walked ${walk.stops.filter((s) => s.capture).length} screens: ${walk.stops.filter((s) => s.capture).map((s) => s.screen).join(" / ")}`);

    const { ref, targets } = plan(walk.sideways);
    if (walk.sideways) gap("产品要求横着用，所以只看横屏尺寸");
    const replays = await pool([ref, ...targets], 3, async (size) => ({ size, ...(await replay(browser, walk, size, dir)) }),
      (s, e) => gap(`${s.name} 尺寸没走成：${e}`));
    for (const r of replays) if (r.stoppedAt) gap(`${r.size.name} 尺寸走到一半断了（${r.stoppedAt}）`);
    const refs = replays.find((r) => r.size === ref)?.shots ?? [];
    const shots = replays.filter((r) => r.size !== ref).flatMap((r) => r.shots);
    for (const s of shots) if (s.skippedTiles) gap(`${s.size}「${s.screen}」太长，后面 ${s.skippedTiles} 屏没看`);
    const refOf = (stop: number) => refs.find((r) => r.stop === stop);
    say(`photographed ${shots.length} screens at ${targets.length} sizes`);

    const seen = await pool(shots, 4, (s) => look(s, refOf(s.stop)), (s, e) => gap(`${s.size}「${s.screen}」没看成：${e}`));
    // If a control cannot be pressed on the reference device either, the replay broke, not the layout.
    const refBlocked = new Set(replays.find((r) => r.size === ref)?.blocked.map((b) => b.stop));
    const found = [...seen.flat(), ...replays.filter((r) => r.size !== ref).flatMap((r) => r.blocked).filter((b) => !refBlocked.has(b.stop))];
    found.forEach((f, i) => (f.id = `${site}-${i + 1}`));
    say(`${found.length} candidates`);

    const groups = [...Map.groupBy(found, (f) => `${f.size}/${f.stop}`).values()];
    const checked = (await pool(groups, 2, (g) => {
      const shot = shots.find((s) => s.size === g[0]!.size && s.stop === g[0]!.stop);
      if (!shot) throw new Error("no photo of this screen");
      return confirm(browser, walk, g, shot, refOf(shot.stop), dir);
    }, (g, e) => gap(`${g[0]!.size}「${g[0]!.screen}」有 ${g.length} 条没复核成：${e}`))).flat();
    const byId = new Map(checked.map((f) => [f.id, f]));
    const all = found.map((f) => byId.get(f.id) ?? { ...f, verdict: "unchecked" as const });
    const issues = await merge(all.filter((f) => f.verdict === "real"));
    const result: SiteRun = {
      site, url, walk, issues, gaps, rejected: all.filter((f) => f.verdict === "not-real"), unchecked: all.filter((f) => f.verdict === "unchecked"),
      screens: shots.length, seconds: Math.round((Date.now() - t0) / 1000), calls: usage.calls, listUsd: usage.listUsd,
    };
    writeFileSync(join(out, `${site}.json`), JSON.stringify(result, null, 1));
    say(`done: ${issues.length} issues, ${result.rejected.length} rejected, ${result.unchecked.length} unchecked, ${usage.calls} calls, list price $${usage.listUsd.toFixed(2)}`);
    for (const i of issues) console.log(`  - [${i.severity}] ${i.title} (${[...new Set(i.findings.map((f) => f.size))].join(", ")})`);
  } finally { await browser.close(); }
}

function report(out: string) {
  if (!existsSync(out)) { console.error(`no such folder: ${out}`); process.exit(2); }
  const runs = readdirSync(out).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(out, f), "utf8")) as SiteRun);
  writeFileSync(join(out, "report.html"), render(runs));
  console.log(join(out, "report.html"));
}
