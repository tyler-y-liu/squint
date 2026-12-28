import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { ActError, embeds, endless, open, perform, photograph, scrollTo, takeFaults, type Settled } from "./browser.ts";
import type { Seen } from "./faults.ts";
import { quote, t } from "./lang.ts";
import { watchPress } from "./press.ts";
import type { Finding, Shot, Size, Stop, Walk } from "./types.ts";

export type Replay = { shots: Shot[]; blocked: Finding[]; stoppedAt: string | null; missed: number; faults: Seen[]; silent: Finding[]; ours: string[]; embeds: string[]; endless: string[];
  /** Stops whose action was carried out: the control was there and took the press. */
  done: number[] };

type Travel = { at: (i: number, stop: Stop, state: Settled) => Promise<void>; broke?: (i: number, stop: Stop, e: unknown) => Promise<void>;
  /** Stands around every action, which it has to carry out itself. */
  around?: (i: number, stop: Stop, act: () => Promise<Settled>) => Promise<Settled> };

/**
 * Repeats the walk in the walk's own rhythm. `at` is called on every stop that was really reached.
 * After a step that cannot be done the later ones are still tried: often only that one screen differs, a dialog that has closed by itself for one.
 */
export async function travel(page: Page, walk: Walk, settled: Settled, { at, broke, around = (_i, _s, act) => act() }: Travel): Promise<void> {
  let state = settled, lost = false;
  for (const [i, stop] of walk.stops.entries()) {
    const arrived = Date.now();
    const played = async () => { if (!lost) await page.waitForTimeout(Math.max(0, (stop.pause ?? 0) - (Date.now() - arrived))); };
    if (!lost) await at(i, stop, state);
    const next = stop.next;
    if (!next) { await played(); continue; }
    try { state = await around(i, stop, async () => { await played(); return perform(page, next, walk.url); }); lost = false; }
    catch (e) {
      if (stop.fails && (next.do === "goto" || (e instanceof ActError && e.why === "left"))) { lost = false; continue; }
      if (!lost) await broke?.(i, stop, e);
      lost = true;
    }
  }
}

/** Follows the walk at one size and photographs each captured stop. */
export async function replay(browser: Browser, walk: Walk, size: Size, dir: string, watch = false): Promise<Replay> {
  mkdirSync(dir, { recursive: true });
  const { ctx, page, settled } = await open(browser, size, walk.url);
  const shots: Shot[] = [], blocked: Finding[] = [], faults: Seen[] = [], silent: Finding[] = [], ours: string[] = [], done: number[] = [], tried = new Set<string>();
  const blank = watch ? await browser.newPage() : null;
  const collect = (stop: number) => faults.push(...takeFaults(page).map((f) => ({ ...f, stop })));
  let stoppedAt: string | null = null, inside: string[] = [], feeds: string[] = [];
  try {
    await travel(page, walk, settled, {
      at: async (i, stop, state) => {
        collect(i);
        if (!stop.capture) return;
        const { tiles, gaps } = await photograph(page, join(dir, `${walk.site}-${size.name}-${i}`));
        shots.push({ site: walk.site, size: size.name, stop: i, screen: stop.screen, tiles, gaps: state === "loading" ? [t("photographed while still loading", "还在加载就拍了"), ...gaps] : gaps });
      },
      broke: async (i, stop, e) => {
        stoppedAt ??= `${stop.screen}: ${e instanceof Error ? e.message : e}`;
        // "missing" usually means the page showed different content, which says nothing about layout.
        if (e instanceof ActError && (e.why === "hidden" || e.why === "unclickable")) blocked.push(await blockedFinding(page, walk, size, i, e, dir));
      },
      around: async (i, stop, act) => {
        const press = async () => {
          // What leaves the site was pressed as well.
          const state = await act().catch((e) => { if (e instanceof ActError && e.why === "left") done.push(i); throw e; });
          done.push(i);
          return state;
        };
        if (!blank) return press();
        const next = stop.next!, r = await watchPress(page, next, blank, press);
        if (!r.silent || next.do !== "click") return r.state;
        const name = next.el.name || next.el.tag, key = `${stop.screen}|${next.el.tag}|${next.el.name}|${next.el.nth}`;
        if (tried.has(key)) return r.state;
        tried.add(key);
        if (r.ours) ours.push(`${quote(name)}${t(" on ", "，画面：")}${stop.screen}`);
        else silent.push({
          id: "", site: walk.site, size: size.name, stop: i, screen: stop.screen, source: "press", severity: "blocks", box: r.silent, scrollY: 0,
          title: t(`${quote(name)} does nothing when pressed`, `按${quote(name)}没反应`), detail: t("After the press nothing changed on the page, no sound was started, and nothing was requested, stored or opened.", "按下之后页面没变、没出声，也没有请求、保存或打开任何东西。"),
        });
        return r.state;
      },
    });
    collect(walk.stops.length - 1);
    inside = [...embeds(page)];
    feeds = [...endless(page)];
  } finally { await ctx.close(); await blank?.close(); }
  return { shots, blocked, faults, silent, ours, embeds: inside, endless: feeds, done, stoppedAt, missed: walk.stops.filter((s) => s.capture).length - shots.length };
}

async function blockedFinding(page: Page, walk: Walk, size: Size, i: number, e: ActError, dir: string): Promise<Finding> {
  const file = join(dir, `${walk.site}-${size.name}-${i}-blocked.png`);
  writeFileSync(file, await page.screenshot());
  const r = await page.evaluate(() => {
    const b = document.querySelector("[data-squint]")?.getBoundingClientRect();
    return b ? { x: b.left, y: b.top, w: b.width, h: b.height } : { x: 0, y: 0, w: innerWidth, h: innerHeight };
  });
  return {
    id: "", site: walk.site, size: size.name, stop: i, screen: walk.stops[i]!.screen, source: "replay", severity: "blocks", box: r,
    scrollY: (await scrollTo(page, null)).top,
    title: t(`Cannot be pressed: ${e.message.slice(0, 80)}`, `按不到：${e.message.slice(0, 80)}`), detail: t(`It can be pressed on an ordinary phone, but not at this size. ${e.message}`, `在普通手机尺寸按得到，在这个尺寸按不到。${e.message}`),
  };
}
