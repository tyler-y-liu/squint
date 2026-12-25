import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { ActError, open, perform, photograph, scrollTo } from "./browser.ts";
import type { Finding, Shot, Size, Walk } from "./types.ts";

export type Replay = { shots: Shot[]; blocked: Finding[]; stoppedAt: string | null };

/** Follows the walk at one size and photographs each captured stop. */
export async function replay(browser: Browser, walk: Walk, size: Size, dir: string): Promise<Replay> {
  mkdirSync(dir, { recursive: true });
  const { ctx, page, settled } = await open(browser, size, walk.url);
  const shots: Shot[] = [], blocked: Finding[] = [];
  let stoppedAt: string | null = null, lost = false, state = settled;
  try {
    for (const [i, stop] of walk.stops.entries()) {
      if (stop.capture && !lost) {
        const { tiles, gaps } = await photograph(page, join(dir, `${walk.site}-${size.name}-${i}`));
        shots.push({ site: walk.site, size: size.name, stop: i, screen: stop.screen, tiles, gaps: state === "loading" ? ["还在加载就拍了", ...gaps] : gaps });
      }
      if (!stop.next || (lost && stop.next.do !== "goto")) continue;
      try { state = await perform(page, stop.next, walk.url); lost = false; }
      catch (e) {
        lost = true;
        stoppedAt = `${stop.screen}: ${e instanceof Error ? e.message : e}`;
        // "missing" usually means the page showed different content, which says nothing about layout.
        if (e instanceof ActError && (e.why === "hidden" || e.why === "unclickable")) blocked.push(await blockedFinding(page, walk, size, i, e, dir));
      }
    }
  } finally { await ctx.close(); }
  return { shots, blocked, stoppedAt };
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
    title: `按不到：${e.message.slice(0, 80)}`, detail: `在普通手机尺寸按得到，在这个尺寸按不到。${e.message}`,
  };
}

/** Walks to one stop and hands the live page over, for a second look. */
export async function goTo(browser: Browser, walk: Walk, size: Size, stop: number, dpr: number) {
  const { ctx, page } = await open(browser, size, walk.url, dpr);
  try {
    let broken: unknown;
    for (const s of walk.stops.slice(0, stop)) {
      if (!s.next || (broken && s.next.do !== "goto")) continue;
      try { await perform(page, s.next, walk.url); broken = undefined; } catch (e) { broken = e; }
    }
    if (broken) throw broken;
    return { ctx, page };
  } catch (e) { await ctx.close(); throw e; }
}
