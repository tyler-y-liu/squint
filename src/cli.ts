#!/usr/bin/env node
import { accessSync, constants, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { dirname, join, resolve } from "node:path";
import { constants as osConstants } from "node:os";
import { parseArgs } from "node:util";
import { masked, readClean, takeLogin, type Login } from "./address.ts";
import { access, difference, launch, launchWebkit, login } from "./browser.ts";
import { accepted, confirm } from "./confirm.ts";
import { CHANGED, explore } from "./explore.ts";
import { sortFaults } from "./faults.ts";
import { LOCALE, output, quote, t, type Lang } from "./lang.ts";
import { droppedBelow, look } from "./look.ts";
import { assemble, merge, type Issue } from "./merge.ts";
import { budget, gone, misconfigured, OverBudget, spent, usage } from "./model.ts";
import { lookalikes, tally, type Measured } from "./measured.ts";
import { pool } from "./pool.ts";
import { revisit, settleAccounts, sortOld, type Done, type Since, type State } from "./recheck.ts";
import { markdown, render } from "./report.ts";
import { replay } from "./replay.ts";
import { EXTRA_NAMES, NAMES, plan, sizeOf } from "./sizes.ts";
import type { Browser } from "playwright-core";
import type { Finding, Size, Walk } from "./types.ts";

export type SiteRun = {
  site: string; url: string; issues: Issue[]; rejected: Finding[]; unchecked: Finding[];
  /** What this run did not cover. A clean result means nothing without it. */
  gaps: string[];
  /** Screens a reviewer really looked at, out of those photographed. */
  inspected: number; photographed: number;
  seconds: number; calls: number; listUsd: number; tokens?: number; sideways: boolean;
  /** Missing in results from before there was a choice; those are Chinese. */
  lang?: Lang;
  /** Sizes looked at besides the reference, for a recheck to repeat. Missing in older results, like the next two. */
  sizes?: string[];
  /** Small targets and faint text: certain, but not judged by anyone. */
  measured?: Measured[];
  since?: Since;
  /** Set when the run stopped early; the rest is then what was known by then. */
  failed: string | null;
};

const HELP = `squint run <name>=<url> [--steps 30] [--out runs/latest] [options]
squint recheck <out>/<name>.json [<name>=<url>] [--only-old] [options]   repeat an earlier run and say what is fixed, still there and new,
                       in the language of that run
  --steps   how many actions to take while walking the site
  --sizes   inspect only these besides the ordinary phone, for example tiny,land (all: ${NAMES.join(", ")})
  --also    inspect these too: ${EXTRA_NAMES.join(", ")}
  --quick   do not look at screens that closely resemble one already looked at; cheaper, and misses more
  --ignore  a text file with things that are on purpose, a line each
  --fail-on  exit with 3 when a problem of this severity or worse is found: blocks, ugly or minor
  --max-usd  stop spending at this list price (Claude Code only)
  --only-old  with recheck: only see to the old problems, do not look for new ones
  --auth    a sign-in saved by "squint login"
  --allow-post  an address that may be posted to, such as /graphql; can be given more than once
  --walk    repeat a saved walk (<out>/<name>/walk.json) instead of exploring
  --lang    language of the report
  --locale  browser language the site sees; by default that of the saved walk, else en-US, or zh-HK with --lang zh
squint login <url> --auth <file>   sign in yourself in a window; the session is kept in <file>
squint report <out>     rebuild report.html from the site results in <out>
If the server itself asks for a user name and password, put them into the address: mysite=https://user:password@example.com/
Exit code: 0 looked at everything it photographed, 1 something was not looked at or could not be told, 2 wrong usage, 3 see --fail-on.`;

const stop = (why: string): never => { console.error(why); process.exit(2); };
const parse = () => parseArgs({ allowPositionals: true, options: {
  help: { type: "boolean", short: "h", default: false },
  steps: { type: "string", default: "30" }, out: { type: "string", default: "runs/latest" }, walk: { type: "string" },
  lang: { type: "string", default: "en" }, locale: { type: "string" },
  also: { type: "string" }, quick: { type: "boolean", default: false }, ignore: { type: "string" }, "fail-on": { type: "string" }, "max-usd": { type: "string" }, "only-old": { type: "boolean", default: false },
  sizes: { type: "string" }, auth: { type: "string" }, "allow-post": { type: "string", multiple: true, default: [] },
} });
const { values, positionals: given } = (() => { try { return parse(); } catch (e) { return stop(`${(e as Error).message}\nsquint --help lists the options.`); } })();
if (values.help) { console.log(HELP); process.exit(0); }
// Taken out before anything else, so that no message, file or prompt can hold the password.
const split = given.map(takeLogin), positionals = split.map((p) => p.address);
const [command, arg] = positionals;
const steps = Number(values.steps), sizes = values.sizes?.split(","), also = values.also?.split(",") ?? [];
const unknown = [...(sizes ?? []), ...also].find((s) => !NAMES.includes(s));
if (unknown !== undefined) stop(`unknown size "${unknown}"; there are ${NAMES.join(", ")}`);
if (values.lang !== "en" && values.lang !== "zh") { console.error(HELP); process.exit(2); }
output.lang = values.lang;
output.locale = values.locale ?? LOCALE[output.lang];
const RANK = ["blocks", "ugly", "minor"], worst = values["fail-on"];
if (worst !== undefined && !RANK.includes(worst)) stop(`--fail-on takes ${RANK.join(", ")}`);
if (values["only-old"] && command !== "recheck") stop("--only-old goes with recheck");
if (command === "recheck" && process.argv.some((a) => /^--lang(=|$)/.test(a))) stop("a recheck is written in the language of the earlier run; leave out --lang");
if (values["max-usd"] !== undefined) {
  budget.usd = Number(values["max-usd"]);
  if (!(budget.usd > 0)) stop("--max-usd takes a number of dollars");
  if (process.env.SQUINT_API_URL) stop("--max-usd works with Claude Code only: another service does not say what a call costs");
}
if (values.ignore !== undefined) {
  if (!existsSync(values.ignore)) stop(`${values.ignore} does not exist`);
  accepted.push(...readFileSync(values.ignore, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")));
}
/** An earlier run that is to be repeated. */
type Before = { run: SiteRun; file: string; root: string; login?: Login };

const extra = positionals.slice(command === "recheck" ? 3 : 2).join(" ");
if ((command === "run" || command === "recheck") && extra) stop(`squint ${command} takes one site at a time; left over: ${masked(extra)}. To have several sites in one report, run them one after another with the same --out.`);

/** user:12/3@host is a valid address of a host called "user", and the password would be taken for its path. Real hosts mostly have a dot. */
const HIDDEN = /^https?:\/\/(?!localhost[:/])[^/?#@.[]+:\d*[/?#].*@/i;
const readable = (url: string): string => URL.canParse(url) && !HIDDEN.test(url) ? url : stop("the address is not valid, or part of a password would be taken for a path. In a user name or password, write / as %2F, ? as %3F, # as %23 and % as %25. If the @ belongs to the path, write it as %40");
const named = (site: string): string => /^[\w-]+=https?:\/\//.test(site) ? (readable(site.slice(site.indexOf("=") + 1)), site)
  : stop(/^https?:\/\//.test(site) ? `the site needs a name, which the results are called after: mysite=${masked(site)}`
    : `"${masked(site)}" is not <name>=<url>, such as mysite=https://example.com. The name has only letters, digits, - and _`);
if (command === "recheck" && arg) {
  if (positionals[2]) named(positionals[2]);
  const before = earlier(arg);
  output.lang = before.run.lang ?? "zh";
  output.locale = values.locale ?? LOCALE[output.lang];
  values.walk ??= join(before.root, before.run.site, "walk.json");
  if (!existsSync(values.walk)) stop(`the walk of that run is gone: ${values.walk}`);
  const out = resolve(process.argv.some((a) => /^--out(=|$)/.test(a)) ? values.out : "runs/recheck");
  if (out === before.root) stop("the results would overwrite the earlier ones; choose another --out");
  access.login = positionals[2] ? split[2]!.login : before.login;
  await start(positionals[2] ?? named(`${before.run.site}=${before.run.url}`), out, before);
} else if (command === "run" && arg) {
  if (!(Number.isInteger(steps) && steps > 0)) stop("--steps takes a whole number above 0");
  access.login = split[1]!.login;
  await start(named(arg), resolve(values.out));
} else if (command === "login" && arg && /^https?:\/\//.test(arg) && values.auth) {
  access.login = split[1]!.login;
  await signIn(readable(arg), values.auth);
}
else if (command === "report") report(resolve(arg ?? values.out));
else { console.error(HELP); process.exit(2); }

function earlier(file: string): Before {
  try {
    const text = readFileSync(file, "utf8"), run = readClean<SiteRun>(text);
    // Results of earlier versions still hold the password, and the site cannot be opened without it.
    if (Array.isArray(run.issues) && run.site && run.url) return { run, file, root: dirname(resolve(file)), login: takeLogin(JSON.parse(text).url).login };
  } catch { /* said below */ }
  return stop(`${file} is not a result of squint run; it is called <out>/<name>.json`);
}

async function start(arg: string, out: string, before?: Before): Promise<void> {
  const cut = arg.indexOf("=");
  const url = arg.slice(cut + 1), wrong = misconfigured();
  if (wrong) stop(wrong);
  if (values.auth && !existsSync(values.auth)) stop(`${values.auth} does not exist; make it with: squint login ${url} --auth ${values.auth}`);
  if (values.auth && resolve(values.auth) === join(out, `${arg.slice(0, cut)}.json`)) stop(`the results would overwrite ${values.auth}; choose another --out`);
  access.state = values.auth;
  access.posts = values["allow-post"].map((p) => { const { host, pathname } = new URL(p, url); return host + pathname; });
  // Read now: the run begins by clearing away the older result.
  const walk = values.walk === undefined ? undefined : saved(values.walk, arg.slice(0, cut), url);
  process.exitCode = await run(arg.slice(0, cut), url, out, walk, before);
  report(out);
}

async function signIn(url: string, file: string): Promise<void> {
  // Found out now, not after someone has signed in for nothing.
  mkdirSync(dirname(resolve(file)), { recursive: true });
  accessSync(dirname(resolve(file)), constants.W_OK);
  console.log("Sign in in the window that opens. When the site shows you signed in, come back here and press Enter.");
  const browser = await launch(false);
  try { await login(browser, url, file, once(process.stdin, "data")); } finally { process.stdin.destroy(); await browser.close(); }
  console.log(`Saved in ${file}. Whoever has this file is signed in as you: keep it out of git.`);
}

function saved(file: string, site: string, url: string): Walk {
  if (!existsSync(file)) stop(`${file} does not exist; a run saves its walk as <out>/<name>/walk.json`);
  const old = ((): Walk => {
    try {
      const w = readClean<Walk>(readFileSync(file, "utf8"));
      if (Array.isArray(w.stops) && Array.isArray(w.notes)) return w;
    } catch { /* said below */ }
    return stop(`${file} is not a saved walk; a run saves its walk as <out>/<name>/walk.json`);
  })();
  const lang = old.lang ?? "zh";
  output.locale = values.locale ?? old.locale ?? LOCALE.zh;
  const notes = old.notes.length && lang !== output.lang
    ? [t(`this walk was recorded in another language; what it did not reach is in the notes of ${file}`, `这条路线是用另一种语言录的，它没走到的地方写在 ${file} 的 notes 里`)] : old.notes;
  return { ...old, cut: undefined, site, url, locale: output.locale, lang, notes };
}

async function run(site: string, url: string, out: string, again?: Walk, before?: Before): Promise<number> {
  const t0 = Date.now(), dir = join(out, site), file = join(out, `${site}.json`);
  const seconds = () => Math.round((Date.now() - t0) / 1000);
  const say = (m: string) => console.log(`[${site} ${seconds()}s] ${m}`);
  const r: SiteRun = { site, url, issues: [], rejected: [], unchecked: [], gaps: [], inspected: 0, photographed: 0, seconds: 0, calls: 0, listUsd: 0, sideways: false, lang: output.lang, failed: t("stopped half-way", "没跑完") }, halfway = r.failed;
  const gap = (m: string) => { if (r.gaps.includes(m)) return; r.gaps.push(m); say(`! ${m}`); };
  const save = () => writeFileSync(file, JSON.stringify({ ...r, seconds: seconds(), ...usage }, null, 1));
  mkdirSync(dir, { recursive: true });
  // An older result must not stand in for a run that crashed.
  rmSync(file, { force: true });
  save();
  let complete = true;
  // For a recheck: what has become of the old problems as far as is known, the sizes walked to the end, and what was noticed but not counted.
  const states = new Map<Finding, State>();
  let whole = new Set<string>(), done: Done = () => false, unsure: (string | Finding)[] = [], everywhere: Finding[] = [];
  /** Reported today and not counted, which is no sign that it is gone. What the owner allows is settled. */
  const uncounted = () => [...r.unchecked, ...r.rejected.filter((f) => !f.meant), ...everywhere];
  /** The comparison is what a recheck is for, so it is kept when the run does not get to its end. */
  const settleEarly = () => {
    if (!before || r.since) return;
    r.since = sortOld(before.run, before.file, states, r.issues, whole, done, unsure, uncounted());
    gap(t("the run stopped before it was done with the earlier problems: what is called fixed rests on what had been compared by then, and which problems are new was not found out", "旧问题还没对完就停了：说修好的，只凭停下之前比过的；哪些是新问题也没分清"));
  };
  const sayOld = () => {
    if (!r.since) return;
    say(`of ${before!.run.issues.length} earlier problems: ${r.since.fixed.length} fixed, ${r.since.still.length} still there, ${r.since.unclear.length} unclear; ${!r.failed && r.issues.every((i) => i.since) ? `${r.issues.filter((i) => i.since === "new").length} new` : "which ones are new is not known"}`);
    for (const k of ["fixed", "still", "unclear"] as const) for (const p of r.since[k]) console.log(`  ${k}: ${p.title}${p.why ? ` - ${p.why}` : ""}`);
  };
  const browser = await launch(true, false);
  // Ten minutes of looking must not be lost to Ctrl-C or to a job that runs out of time. The browser goes down with the process.
  const interrupted = (signal: NodeJS.Signals) => {
    // The signal may also come when all is done and only the browser is still closing.
    if (r.failed === halfway) r.failed = t("interrupted", "中途被停掉");
    settleEarly();
    save();
    say(`interrupted; ${r.issues.length} problems and ${r.unchecked.length} reports without a second look were known by then`);
    sayOld();
    report(out);
    process.exit(128 + osConstants.signals[signal]);
  };
  const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  // Not once: npx passes the signal on, and a second one would cut the report short.
  for (const s of SIGNALS) process.on(s, interrupted);
  let safari: Browser | undefined;
  const browserFor = (s: Size) => (s.webkit ? safari! : browser);
  try {
    // Not installed? Found out before the walk is paid for.
    if ([...(sizes ?? []), ...also].includes("safari")) safari = await launchWebkit();
    const walk: Walk = again ?? await explore(browser, site, url, steps, dir);
    writeFileSync(join(dir, "walk.json"), JSON.stringify(walk, null, 1));
    walk.notes.forEach(gap);
    if (walk.cut) complete = false;
    r.sideways = walk.sideways;
    const captured = walk.stops.filter((s) => s.capture);
    say(`walked ${captured.length} screens: ${captured.map((s) => s.screen).join(" / ")}`);

    const old = before?.run, hit = new Set(old?.issues.flatMap((i) => i.findings.map((f) => f.size)));
    const wanted = sizes ?? (values["only-old"] ? [...hit] : old?.sizes)?.map((s) => s.replace(/-w$/, ""));
    const { ref, targets, left } = plan(walk.sideways, wanted, also);
    r.sizes = targets.map((s) => s.name);
    if (targets.some((s) => s.webkit)) safari ??= await launchWebkit();
    if (left.length && sizes) gap(t(`sizes left out by --sizes: ${left.join(", ")}`, `用 --sizes 跳过的尺寸：${left.join("、")}`));
    if (walk.sideways) gap(t("the site asks to be held sideways, so only sideways sizes were looked at", "一打开就要求横着用，所以只看横屏尺寸"));
    const replays = await pool([ref, ...targets], 3, async (size) => ({ size, ...(await replay(browserFor(size), walk, size, dir, size === ref)) }),
      (s, e) => { complete = false; gap(t(`size ${s.name} could not be walked: ${e}`, `${s.name} 尺寸没走成：${e}`)); });
    for (const p of replays) if (p.stoppedAt) gap(t(`size ${p.size.name} lost the way (${p.stoppedAt}); ${p.missed ? `screens not photographed: ${p.missed}` : "found it again later"}`, `${p.size.name} 尺寸走到一半断了（${p.stoppedAt}），${p.missed ? `有 ${p.missed} 个画面没拍` : "后来接上了"}`));
    const { sure: faults, unsure: once, hunches } = sortFaults(site, replays.map((p) => ({ size: p.size.name, faults: p.faults })), (n) => walk.stops[n]?.screen ?? "");
    // Nobody judges these, so the owner's list is applied here, by the address or the message.
    const meant = (g: Finding[]) => accepted.some((a) => g.some((f) => f.about && a.includes(f.about)));
    const sure = faults.filter((g) => !meant(g)), intended = faults.filter(meant).flat();
    // From here on the result holds what is known so far, in case the run is stopped.
    r.issues = sure.map((g) => ({ title: g[0]!.title, severity: g[0]!.severity, findings: g }));
    once.forEach(gap);
    whole = new Set(replays.filter((p) => !p.missed && !p.stoppedAt).map((p) => p.size.name));
    done = (size, stop) => replays.some((p) => p.size.name === size && p.done.includes(stop));
    unsure = [...hunches, ...replays.flatMap((p) => p.ours)];
    for (const p of replays) for (const o of p.ours) gap(t(`did nothing when pressed, but squint had refused to let the site save or connect, which may be why: ${o}`, `按了没反应，但 squint 之前拦过这个站的保存或连接，可能是这个原因：${o}`));
    const inside = [...new Set(replays.flatMap((p) => p.embeds))];
    if (inside.length) gap(t(`squint stays on one host, so embedded pages from elsewhere were not loaded or looked at: ${inside.join(", ")}`, `squint 不离开这个站，所以没加载、也没看嵌在里面的外站页面：${inside.join("、")}`));
    const feeds = [...new Set(replays.flatMap((p) => p.endless))];
    if (feeds.length) gap(t(`still answering after 8 seconds, so taken for a live feed and not waited for; what depends on it may be missing from the photos: ${feeds.join(", ")}`, `8 秒后还没答完，当成实时数据流没有再等；靠它显示的内容可能没拍到：${feeds.join("、")}`));
    const refs = replays.find((p) => p.size === ref)?.shots ?? [];
    const shots = replays.flatMap((p) => p.shots);
    r.measured = tally(shots);
    for (const s of shots) for (const g of s.gaps) gap(`${s.size}${t(" ", "")}${quote(s.screen)}${t(": ", "")}${g}`);
    // The reference is inspected as well: most people hold a phone like it. It has nothing to be compared with.
    const refOf = (s: { size: string; stop: number }) => (s.size === ref.name ? undefined : refs.find((r) => r.stop === s.stop));
    // If a control cannot be pressed on the reference device either, the replay broke, not the layout.
    const refBlocked = new Set(replays.find((p) => p.size === ref)?.blocked.map((b) => b.stop));
    everywhere = replays.flatMap((p) => p.blocked).filter((b) => refBlocked.has(b.stop));
    const noticed = [...(values["only-old"] ? [] : shots.flatMap((s) => droppedBelow(s, refOf(s)))), ...replays.filter((p) => p.size !== ref).flatMap((p) => p.blocked).filter((b) => !refBlocked.has(b.stop)), ...replays.flatMap((p) => p.silent)];
    r.unchecked = [...noticed];
    const blank = await browser.newPage(), skip = new Set<(typeof shots)[number]>();
    const differ = async (a: string, b: string) => difference(blank, readFileSync(a), readFileSync(b));
    if (values["only-old"]) shots.forEach((s) => skip.add(s));
    // A site without dark colours would be looked at twice for nothing.
    for (const size of targets.filter((s) => s.dark)) {
      const own = shots.filter((s) => s.size === size.name);
      let same = own.length > 0;
      for (const s of own) { const o = refOf(s); if (!o || (await differ(s.tiles[0]!.file, o.tiles[0]!.file)) >= CHANGED) { same = false; break; } }
      if (same) { own.forEach((s) => skip.add(s)); gap(t("the site looks the same in dark mode, so that was not looked at", "深色模式下这个站没有变化，就没再看一遍")); }
    }
    if (values.quick) {
      const alike = await lookalikes(shots.filter((s) => !skip.has(s)), differ);
      alike.forEach((s) => skip.add(s));
      if (alike.length) gap(t(`--quick: ${alike.length} of ${shots.length} photographed screens closely resemble another one and were only measured`, `--quick：${shots.length} 个画面里有 ${alike.length} 个和别的很像，只量了尺寸`));
    }
    await blank.close();
    // In the order of the walk, not size by size: if the money runs out, every size has been looked at a little.
    const chosen = shots.filter((s) => !skip.has(s)).sort((a, b) => a.stop - b.stop);
    r.photographed = chosen.length;
    say(`photographed ${shots.length} screens at ${targets.length + 1} sizes; looking at them takes ${chosen.length} model calls, and some more to check what is found`);

    const undone = (why: string) => { complete = false; gap(why); };
    if (before) await revisit(before.run, before.root, shots, states, undone);
    const seen = await pool(chosen, 4, async (s) => {
      if (gone(0.65)) throw new OverBudget();
      const own = await look(s, refOf(s), s.size === ref.name);
      r.inspected++;
      r.unchecked.push(...own);
      return own;
    }, (s, e) => { complete = false; gap(t(`${s.size} ${quote(s.screen)} could not be looked at: ${e}`, `${s.size}「${s.screen}」没看成：${e}`)); });
    const found = [...seen.flat(), ...noticed];
    [...found, ...sure.flat(), ...intended].forEach((f, i) => (f.id = `${site}-${i + 1}`));
    say(`${found.length} candidates${sure.length ? `, and ${sure.length} errors reported by the browser` : ""}`);

    const byId = new Map<string, Finding>();
    const sort = (): Finding[] => {
      const all = found.map((f) => byId.get(f.id) ?? { ...f, verdict: "unchecked" as const });
      r.rejected = [...all.filter((f) => f.verdict === "not-real"), ...intended.map((f) => ({ ...f, verdict: "not-real" as const, meant: true as const, reason: t("The owner says that this is on purpose.", "站主说这是故意的。") }))];
      r.unchecked = all.filter((f) => f.verdict === "unchecked");
      // A missing picture may have been seen by the reviewer as well as reported by the browser.
      const real = [...all.filter((f) => f.verdict === "real"), ...sure.flat()];
      r.issues = assemble(real, []);
      return real;
    };
    sort();
    await pool([...Map.groupBy(found, (f) => f.size)], 3, async ([name, list]) => {
      const checked = await confirm(browserFor(sizeOf(name)), walk, sizeOf(name), list, (stop) => shots.find((s) => s.size === name && s.stop === stop), (stop) => refOf({ size: name, stop }), dir, out,
        (g, e) => gap(t(`${name} ${quote(g[0]!.screen)}: no second look at ${g.length} of its reports: ${e}`, `${name}「${g[0]!.screen}」有 ${g.length} 条没复核成：${e}`)));
      for (const f of checked) byId.set(f.id, f);
      sort();
    }, ([name], e) => gap(t(`size ${name} got no second look: ${e}`, `${name} 尺寸没复核成：${e}`)));
    const real = sort();
    if (r.unchecked.length) complete = false;
    r.issues = await merge(real).catch((e) => { gap(t(`could not be grouped, so one problem may be listed several times: ${e}`, `没能归类，同一个毛病可能重复列出：${e}`)); return r.issues; });
    if (before) r.since = await settleAccounts(before.run, before.file, states, r.issues, whole, done, unsure, uncounted(), undone);
    r.failed = null;
  } catch (e) {
    r.failed = e instanceof Error ? e.message : String(e);
    settleEarly();
  } finally {
    save();
    await browser.close();
    await safari?.close();
    for (const s of SIGNALS) process.off(s, interrupted);
  }
  if (r.failed) say(`FAILED: ${r.failed}`);
  say(`${r.failed ? "stopped" : "done"}: ${r.issues.length} issues, ${r.rejected.length} rejected, ${r.unchecked.length} unchecked, looked at ${r.inspected}/${r.photographed} screens, ${r.gaps.length} gaps, ${spent()}`);
  for (const i of r.issues) console.log(`  - [${i.severity}]${i.since ? ` [${i.since}]` : ""} ${i.title} (${[...new Set(i.findings.map((f) => f.size))].join(", ")})`);
  sayOld();
  if (r.failed || !complete || r.since?.unclear.length || (r.inspected === 0 && !values["only-old"]) || r.inspected !== r.photographed) return 1;
  const bad = [...r.issues, ...(r.since?.still ?? [])];
  return worst && bad.some((i) => RANK.indexOf(i.severity) <= RANK.indexOf(worst)) ? 3 : 0;
}

function report(out: string) {
  if (!existsSync(out)) { console.error(`no such folder: ${out}`); process.exit(2); }
  const runs = readdirSync(out).filter((f) => f.endsWith(".json")).flatMap((f): SiteRun[] => {
    // The folder may hold other things too.
    try { const r = readClean<SiteRun>(readFileSync(join(out, f), "utf8")); return Array.isArray(r?.issues) ? [r] : []; }
    catch { console.error(`left out of the report, not readable as JSON: ${f}`); return []; }
  });
  writeFileSync(join(out, "report.html"), render(runs, out));
  writeFileSync(join(out, "report.md"), markdown(runs));
  console.log(`report: ${join(out, "report.html")}`);
}
