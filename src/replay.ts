import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { ActError, open, perform, photograph, scrollTo, type Settled } from "./browser.ts";
import { t } from "./lang.ts";
import type { Finding, Shot, Size, Stop, Walk } from "./types.ts";

export type Replay = { shots: Shot[]; blocked: Finding[]; stoppedAt: string | null; missed: number };

type Travel = { at: (i: number, stop: Stop, state: Settled) => Promise<void>; broke?: (i: number, stop: Stop, e: unknown) => Promise<void> };

/**
 * Repeats the walk in the walk's own rhythm. `at` is called on every stop that was really reached.
 * After a step that cannot be done the later ones are still tried: often only that one screen differs, a dialog that has closed by itself for one.
 */
export async function travel(page: Page, walk: Walk, settled: Settled, { at, broke }: Travel): Promise<void> {
  let state = settled, lost = false;
  for (const [i, stop] of walk.stops.entries()) {
    const arrived = Date.now();
    if (!lost) {
      await at(i, stop, state);
      await page.waitForTimeout(Math.max(0, (stop.pause ?? 0) - (Date.now() - arrived)));
    }
    if (!stop.next) continue;
    try { state = await perform(page, stop.next, walk.url); lost = false; }
    catch (e) {
      if (stop.fails && (stop.next.do === "goto" || (e instanceof ActError && e.why === "left"))) { lost = false; continue; }
      if (!lost) await broke?.(i, stop, e);
      lost = true;
    }
  }
}

/** Follows the walk at one size and photographs each captured stop. */
export async function replay(browser: Browser, walk: Walk, size: Size, dir: string): Promise<Replay> {
  mkdirSync(dir, { recursive: true });
  const { ctx, page, settled } = await open(browser, size, walk.url);
  const shots: Shot[] = [], blocked: Finding[] = [];
  let stoppedAt: string | null = null;
  try {
    await travel(page, walk, settled, {
      at: async (i, stop, state) => {
        if (!stop.capture) return;
        const { tiles, gaps } = await photograph(page, join(dir, `${walk.site}-${size.name}-${i}`));
        shots.push({ site: walk.site, size: size.name, stop: i, screen: stop.screen, tiles, gaps: state === "loading" ? [t("photographed while still loading", "还在加载就拍了"), ...gaps] : gaps });
      },
      broke: async (i, stop, e) => {
        stoppedAt ??= `${stop.screen}: ${e instanceof Error ? e.message : e}`;
        // "missing" usually means the page showed different content, which says nothing about layout.
        if (e instanceof ActError && (e.why === "hidden" || e.why === "unclickable")) blocked.push(await blockedFinding(page, walk, size, i, e, dir));
      },
    });
  } finally { await ctx.close(); }
  return { shots, blocked, stoppedAt, missed: walk.stops.filter((s) => s.capture).length - shots.length };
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
