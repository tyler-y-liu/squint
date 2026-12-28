#!/usr/bin/env node
import { accessSync, constants, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { access, launch, login } from "./browser.ts";
import { confirm } from "./confirm.ts";
import { explore } from "./explore.ts";
import { sortFaults } from "./faults.ts";
import { LOCALE, output, quote, t, type Lang } from "./lang.ts";
import { droppedBelow, look } from "./look.ts";
import { assemble, merge, type Issue } from "./merge.ts";
import { misconfigured, spent, usage } from "./model.ts";
import { pool } from "./pool.ts";
import { render } from "./report.ts";
import { replay } from "./replay.ts";
import { NAMES, plan, sizeOf } from "./sizes.ts";
import type { Finding, Walk } from "./types.ts";

export type SiteRun = {
  site: string; url: string; issues: Issue[]; rejected: Finding[]; unchecked: Finding[];
  /** What this run did not cover. A clean result means nothing without it. */
  gaps: string[];
  /** Screens a reviewer really looked at, out of those photographed. */
  inspected: number; photographed: number;
  seconds: number; calls: number; listUsd: number; tokens?: number; sideways: boolean;
  /** Missing in results from before there was a choice; those are Chinese. */
  lang?: Lang;
  /** Set when the run stopped early; the rest is then what was known by then. */
  failed: string | null;
};

const HELP = `squint run <name>=<url> [--steps 30] [--out runs/latest] [options]
  --steps   how many actions to take while walking the site
  --sizes   inspect only these besides the ordinary phone, for example tiny,land (all: ${NAMES.join(", ")})
  --auth    a sign-in saved by "squint login"
  --allow-post  an address that may be posted to, such as /graphql; can be given more than once
  --walk    repeat a saved walk (<out>/<name>/walk.json) instead of exploring
  --lang    language of the report
  --locale  browser language the site sees; by default that of the saved walk, else en-US, or zh-HK with --lang zh
squint login <url> --auth <file>   sign in yourself in a window; the session is kept in <file>
squint report <out>     rebuild report.html from the site results in <out>
Exit code: 0 looked at everything it photographed, 1 something was not looked at, 2 wrong usage.`;

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  steps: { type: "string", default: "30" }, out: { type: "string", default: "runs/latest" }, walk: { type: "string" },
  lang: { type: "string", default: "en" }, locale: { type: "string" },
  sizes: { type: "string" }, auth: { type: "string" }, "allow-post": { type: "string", multiple: true, default: [] },
} });
const [command, arg] = positionals;
const steps = Number(values.steps), sizes = values.sizes?.split(",");
const stop = (why: string): never => { console.error(why); process.exit(2); };
const unknown = sizes?.find((s) => !NAMES.includes(s));
if (unknown !== undefined) stop(`unknown size "${unknown}"; there are ${NAMES.join(", ")}`);
if (values.lang !== "en" && values.lang !== "zh") { console.error(HELP); process.exit(2); }
output.lang = values.lang;
output.locale = values.locale ?? LOCALE[output.lang];

if (command === "run" && arg && /^[\w-]+=https?:\/\//.test(arg) && Number.isInteger(steps) && steps > 0) {
  const cut = arg.indexOf("=");
  const url = arg.slice(cut + 1), out = resolve(values.out), wrong = misconfigured();
  if (wrong) stop(wrong);
  if (values.auth && !existsSync(values.auth)) stop(`${values.auth} does not exist; make it with: squint login ${url} --auth ${values.auth}`);
  if (values.auth && resolve(values.auth) === join(out, `${arg.slice(0, cut)}.json`)) stop(`the results would overwrite ${values.auth}; choose another --out`);
  access.state = values.auth;
  access.posts = values["allow-post"].map((p) => { const { host, pathname } = new URL(p, url); return host + pathname; });
  process.exitCode = await run(arg.slice(0, cut), url, out);
  report(out);
} else if (command === "login" && arg && /^https?:\/\//.test(arg) && values.auth) {
  // Found out now, not after someone has signed in for nothing.
  mkdirSync(dirname(resolve(values.auth)), { recursive: true });
  accessSync(dirname(resolve(values.auth)), constants.W_OK);
  console.log("Sign in in the window that opens. When the site shows you signed in, come back here and press Enter.");
  const browser = await launch(false);
  try { await login(browser, arg, values.auth, once(process.stdin, "data")); } finally { process.stdin.destroy(); await browser.close(); }
  console.log(`Saved in ${values.auth}. Whoever has this file is signed in as you: keep it out of git.`);
} else if (command === "report") report(resolve(arg ?? values.out));
else { console.error(HELP); process.exit(2); }

function saved(file: string, site: string, url: string): Walk {
  const old = JSON.parse(readFileSync(file, "utf8")) as Walk, lang = old.lang ?? "zh";
  output.locale = values.locale ?? old.locale ?? LOCALE.zh;
  const notes = old.notes.length && lang !== output.lang
    ? [t(`this walk was recorded in another language; what it did not reach is in the notes of ${file}`, `这条路线是用另一种语言录的，它没走到的地方写在 ${file} 的 notes 里`)] : old.notes;
  return { ...old, site, url, locale: output.locale, lang, notes };
}

async function run(site: string, url: string, out: string): Promise<number> {
  const t0 = Date.now(), dir = join(out, site), file = join(out, `${site}.json`);
  const seconds = () => Math.round((Date.now() - t0) / 1000);
  const say = (m: string) => console.log(`[${site} ${seconds()}s] ${m}`);
  const r: SiteRun = { site, url, issues: [], rejected: [], unchecked: [], gaps: [], inspected: 0, photographed: 0, seconds: 0, calls: 0, listUsd: 0, sideways: false, lang: output.lang, failed: t("stopped half-way", "没跑完") };
  const gap = (m: string) => { r.gaps.push(m); say(`! ${m}`); };
  const save = () => writeFileSync(file, JSON.stringify({ ...r, seconds: seconds(), ...usage }, null, 1));
  mkdirSync(dir, { recursive: true });
  // An older result must not stand in for a run that crashed.
  rmSync(file, { force: true });
  save();
  let complete = true;
  const browser = await launch();
  try {
    const walk: Walk = values.walk
      ? saved(values.walk, site, url)
      : await explore(browser, site, url, steps, dir);
    writeFileSync(join(dir, "walk.json"), JSON.stringify(walk, null, 1));
    walk.notes.forEach(gap);
    r.sideways = walk.sideways;
    const captured = walk.stops.filter((s) => s.capture);
    say(`walked ${captured.length} screens: ${captured.map((s) => s.screen).join(" / ")}`);

    const { ref, targets, left } = plan(walk.sideways, sizes);
    if (left.length) gap(t(`sizes left out by --sizes: ${left.join(", ")}`, `用 --sizes 跳过的尺寸：${left.join("、")}`));
    if (walk.sideways) gap(t("the site asks to be held sideways, so only sideways sizes were looked at", "一打开就要求横着用，所以只看横屏尺寸"));
    const replays = await pool([ref, ...targets], 3, async (size) => ({ size, ...(await replay(browser, walk, size, dir, size === ref)) }),
      (s, e) => { complete = false; gap(t(`size ${s.name} could not be walked: ${e}`, `${s.name} 尺寸没走成：${e}`)); });
    for (const p of replays) if (p.stoppedAt) gap(t(`size ${p.size.name} lost the way (${p.stoppedAt}); ${p.missed ? `screens not photographed: ${p.missed}` : "found it again later"}`, `${p.size.name} 尺寸走到一半断了（${p.stoppedAt}），${p.missed ? `有 ${p.missed} 个画面没拍` : "后来接上了"}`));
    const { sure, unsure } = sortFaults(site, replays.map((p) => ({ size: p.size.name, faults: p.faults })), (n) => walk.stops[n]?.screen ?? "");
    unsure.forEach(gap);
    for (const p of replays) for (const o of p.ours) gap(t(`did nothing when pressed, but squint had refused to let the site save or connect, which may be why: ${o}`, `按了没反应，但 squint 之前拦过这个站的保存或连接，可能是这个原因：${o}`));
    const refs = replays.find((p) => p.size === ref)?.shots ?? [];
    const shots = replays.flatMap((p) => p.shots);
    for (const s of shots) for (const g of s.gaps) gap(`${s.size}${t(" ", "")}${quote(s.screen)}${t(": ", "")}${g}`);
    // The reference is inspected as well: most people hold a phone like it. It has nothing to be compared with.
    const refOf = (s: { size: string; stop: number }) => (s.size === ref.name ? undefined : refs.find((r) => r.stop === s.stop));
    r.photographed = shots.length;
    say(`photographed ${shots.length} screens at ${targets.length + 1} sizes; looking at them takes ${shots.length} model calls, and some more to check what is found`);

    const seen = await pool(shots, 4, (s) => look(s, refOf(s), s.size === ref.name), (s, e) => { complete = false; gap(t(`${s.size} ${quote(s.screen)} could not be looked at: ${e}`, `${s.size}「${s.screen}」没看成：${e}`)); });
    r.inspected = seen.length;
    // If a control cannot be pressed on the reference device either, the replay broke, not the layout.
    const refBlocked = new Set(replays.find((p) => p.size === ref)?.blocked.map((b) => b.stop));
    const found = [...seen.flat(), ...shots.flatMap((s) => droppedBelow(s, refOf(s))), ...replays.filter((p) => p.size !== ref).flatMap((p) => p.blocked).filter((b) => !refBlocked.has(b.stop)), ...replays.flatMap((p) => p.silent)];
    [...found, ...sure.flat()].forEach((f, i) => (f.id = `${site}-${i + 1}`));
    say(`${found.length} candidates${sure.length ? `, and ${sure.length} errors reported by the browser` : ""}`);

    const checked = (await pool([...Map.groupBy(found, (f) => f.size)], 3, ([name, list]) =>
      confirm(browser, walk, sizeOf(name), list, (stop) => shots.find((s) => s.size === name && s.stop === stop), (stop) => refOf({ size: name, stop }), dir, out,
        (g, e) => gap(t(`${name} ${quote(g[0]!.screen)}: no second look at ${g.length} of its reports: ${e}`, `${name}「${g[0]!.screen}」有 ${g.length} 条没复核成：${e}`))),
      ([name], e) => gap(t(`size ${name} got no second look: ${e}`, `${name} 尺寸没复核成：${e}`)))).flat();
    const byId = new Map(checked.map((f) => [f.id, f]));
    const all = found.map((f) => byId.get(f.id) ?? { ...f, verdict: "unchecked" as const });
    r.rejected = all.filter((f) => f.verdict === "not-real");
    r.unchecked = all.filter((f) => f.verdict === "unchecked");
    if (r.unchecked.length) complete = false;
    // A missing picture may have been seen by the reviewer as well as reported by the browser.
    const real = [...all.filter((f) => f.verdict === "real"), ...sure.flat()];
    r.issues = await merge(real).catch((e) => { gap(t(`could not be grouped, so one problem may be listed several times: ${e}`, `没能归类，同一个毛病可能重复列出：${e}`)); return assemble(real, []); });
    r.failed = null;
  } catch (e) {
    r.failed = e instanceof Error ? e.message : String(e);
  } finally {
    save();
    await browser.close();
  }
  if (r.failed) say(`FAILED: ${r.failed}`);
  say(`${r.failed ? "stopped" : "done"}: ${r.issues.length} issues, ${r.rejected.length} rejected, ${r.unchecked.length} unchecked, looked at ${r.inspected}/${r.photographed} screens, ${r.gaps.length} gaps, ${spent()}`);
  for (const i of r.issues) console.log(`  - [${i.severity}] ${i.title} (${[...new Set(i.findings.map((f) => f.size))].join(", ")})`);
  return !r.failed && complete && r.inspected > 0 && r.inspected === r.photographed ? 0 : 1;
}

function report(out: string) {
  if (!existsSync(out)) { console.error(`no such folder: ${out}`); process.exit(2); }
  const runs = readdirSync(out).filter((f) => f.endsWith(".json")).flatMap((f): SiteRun[] => {
    // The folder may hold other things too.
    try { const r = JSON.parse(readFileSync(join(out, f), "utf8")); return Array.isArray(r?.issues) ? [r] : []; }
    catch { console.error(`left out of the report, not readable as JSON: ${f}`); return []; }
  });
  writeFileSync(join(out, "report.html"), render(runs, out));
  console.log(`report: ${join(out, "report.html")}`);
}
