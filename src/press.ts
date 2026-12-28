import type { Page } from "playwright-core";
import { difference, doubt, refusedSocket, type Settled } from "./browser.ts";
import { CHANGED } from "./explore.ts";
import { patiently } from "./locate.ts";
import { describePressed, readTrace, startTrace, markControl } from "./page-scripts.ts";
import type { Act, Box } from "./types.ts";

export type Pressed = {
  state: Settled;
  /** Set only when nothing at all came of the press: where the control was. */
  silent: Box | null;
  /** False when the press says nothing either way, such as one on a tab that is already chosen. */
  watched: boolean;
  /** squint refuses writes, and a page that could not save or connect may stay silent for that reason. */
  ours: boolean;
};

/** How long a screen is watched before the press, to know what changes by itself. A clock ticks once a second. */
const IDLE = 1100;
const bare = (url: string) => url.replace(/#$/, "");

/**
 * Presses, and looks for any trace of it: another address, a change in the page or the picture, a sound, a request, something stored or opened.
 * It takes the page's word for "something happened" easily, so that what is left really is nothing.
 */
export async function watchPress(page: Page, act: Act, blank: Page, press: () => Promise<Settled>, linger = 0): Promise<Pressed> {
  const loud = async (): Promise<Pressed> => ({ state: await press(), silent: null, watched: false, ours: false });
  // Drawn buttons are found by eye, so a miss would look the same as a dead button.
  if (act.do !== "click" || /^(input|select|textarea)$/.test(act.el.tag)) return loud();
  if ((await patiently(() => page.evaluate(markControl, act.el), (f) => f === "ok")) !== "ok") return loud();
  // Scrolling to the control and the mouse leaving the last one change the picture too, so both happen before the first photo.
  await page.locator("[data-squint]").scrollIntoViewIfNeeded({ timeout: 1500 }).catch(() => {});
  await page.mouse.move(0, 0);
  const about = await page.evaluate(describePressed);
  if (!about) return loud();
  await page.evaluate(startTrace);
  const before = await page.screenshot({ scale: "css" }), url = page.url();
  await page.waitForTimeout(IDLE);
  const still = (await difference(blank, before, await page.screenshot({ scale: "css" }))) === 0;
  let did = 0;
  const heard = () => void did++;
  const events = ["request", "dialog", "download", "filechooser", "popup"] as const;
  for (const e of events) page.on(e as "request", heard);
  let state: Settled;
  try {
    state = await press();
    await page.waitForTimeout(linger);
  } finally { for (const e of events) page.off(e as "request", heard); }
  const none: Pressed = { state, silent: null, watched: true, ours: false };
  if (did || bare(page.url()) !== bare(url)) return none;
  const trace = await page.evaluate(readTrace);
  if (!trace?.pressed || trace.did) return none;
  // Only a drawing can answer without a change in the page, and one that moves by itself cannot be judged. Elsewhere a small change is a star that blinks.
  // The control's own look changes under any finger, so that is left out.
  if (still ? (await difference(blank, before, await page.screenshot({ scale: "css" }), about.box)) > (about.drawn ? 0 : CHANGED) : about.drawn) return none;
  return { state, silent: about.box, watched: true, ours: doubt(page) || refusedSocket(page) };
}
