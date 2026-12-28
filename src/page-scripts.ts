// These functions run inside the page, so each one must be self-contained.
import type { Desc, Hint } from "./types.ts";

export type Listed = Desc & { index: number; inView: boolean; behind: boolean };

export function listControls(): Listed[] {
  const seen = new Map<string, number>();
  const out: Listed[] = [];
  const sel = "button,a[href],[role=button],[role=tab],[role=switch],[role=option],input,select,textarea,summary,[onclick]";
  document.querySelectorAll<HTMLElement>(sel).forEach((e) => {
    const tag = e.tagName.toLowerCase();
    const name = (e.getAttribute("aria-label") || e.innerText || e.getAttribute("placeholder") || e.getAttribute("title") || "")
      .trim().replace(/\s+/g, " ").slice(0, 60);
    const key = tag + "|" + name;
    // Counted before the visibility check: a copy hidden at one size must not shift nth at another.
    const nth = seen.get(key) ?? 0;
    seen.set(key, nth + 1);
    const s = getComputedStyle(e), r = e.getBoundingClientRect();
    if (s.visibility === "hidden" || s.display === "none" || r.width < 2 || r.height < 2 || (e as HTMLButtonElement).disabled) return;
    // squint stays on this site, so a link that leaves it would only cost a step, and is not something it failed to look at.
    const to = tag === "a" ? (e as HTMLAnchorElement).href : "";
    if (/^(mailto|tel|sms):/.test(to) || (/^https?:/.test(to) && new URL(to).host !== location.host)) return;
    const inView = r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
    const top = inView ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
    out.push({ tag, name, nth, index: out.length, inView, behind: !!top && !e.contains(top) && !top.contains(e) });
  });
  return out;
}

/** Marks the described control so Playwright can address it; says whether it exists and is displayed. */
export function markControl(d: Desc): "ok" | "hidden" | "missing" {
  document.querySelectorAll("[data-squint]").forEach((e) => e.removeAttribute("data-squint"));
  const sel = "button,a[href],[role=button],[role=tab],[role=switch],[role=option],input,select,textarea,summary,[onclick]";
  const same = [...document.querySelectorAll<HTMLElement>(sel)].filter((e) => e.tagName.toLowerCase() === d.tag).map((e) => ({
    e, name: (e.getAttribute("aria-label") || e.innerText || e.getAttribute("placeholder") || e.getAttribute("title") || "").trim().replace(/\s+/g, " ").slice(0, 60),
  }));
  let e = same.filter((x) => x.name === d.name)[d.nth]?.e;
  // Clocks and counters change between visits.
  const plain = (n: string) => n.replace(/\d+/g, "#");
  if (!e && /\d/.test(d.name)) e = same.filter((x) => plain(x.name) === plain(d.name))[d.nth]?.e;
  if (!e && d.name.length > 1) {
    // Wider screens often show more of a label. Accept that only when one control fits, or the walk goes astray.
    const near = same.filter((x) => x.name.length > 1 && (x.name.startsWith(d.name) || d.name.startsWith(x.name)));
    if (near.length === 1) e = near[0]!.e;
  }
  if (!e) return "missing";
  e.setAttribute("data-squint", "1");
  const r = e.getBoundingClientRect(), s = getComputedStyle(e);
  return s.display === "none" || s.visibility === "hidden" || r.width < 2 ? "hidden" : "ok";
}

/** Measured facts handed to the model as hints. They over-report on purpose; they are never findings by themselves. */
export function measure({ W, H }: { W: number; H: number }): Hint[] {
  // The size is passed in: in mobile mode innerWidth grows with content that is too wide, hiding exactly that mistake.
  const out: Hint[] = [];
  const label = (e: Element) => {
    const t = ((e as HTMLElement).innerText || e.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ").slice(0, 30);
    return `${e.tagName.toLowerCase()} "${t}"`;
  };
  const at = (r: DOMRect) => `x ${Math.round(r.left)}–${Math.round(r.right)}, y ${Math.round(r.top)}–${Math.round(r.bottom)}`;
  const de = document.documentElement;
  if (de.scrollWidth > W + 1) out.push({ kind: "page-scrolls-sideways", el: "page", detail: `${de.scrollWidth - W}px wider than the screen` });
  for (const e of document.querySelectorAll<HTMLElement>("body *")) {
    const own = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim());
    const control = e.matches("button,a[href],[role=button],input,select");
    if (!own && !control) continue;
    const s = getComputedStyle(e), r = e.getBoundingClientRect();
    if (s.visibility === "hidden" || +s.opacity < 0.05 || r.width < 3 || r.height < 3 || r.bottom <= 0 || r.top >= H) continue;
    // Text that does not wrap runs out of its box without making the box any wider.
    const spills = own && s.overflowX === "visible" && e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 2 && r.left + e.scrollWidth > W + 2;
    if (r.right > W + 2 || r.left < -2 || spills) {
      let p = e.parentElement, scroller = false;
      while (p) { if (/auto|scroll/.test(getComputedStyle(p).overflowX) && p !== document.body && p !== de) { scroller = true; break; } p = p.parentElement; }
      if (!scroller && r.left < W && r.right > 0) out.push({ kind: "past-screen-edge", el: label(e), detail: spills ? `its text runs on to x ${Math.round(r.left + e.scrollWidth)}, y ${Math.round(r.top)}–${Math.round(r.bottom)}` : at(r) });
    }
    if (own && /hidden|clip/.test(s.overflowX + s.overflowY) && (e.scrollWidth > e.clientWidth + 2 || e.scrollHeight > e.clientHeight + 4))
      out.push({ kind: "text-clipped", el: label(e), detail: `content ${e.scrollWidth}×${e.scrollHeight} in ${e.clientWidth}×${e.clientHeight}, ${at(r)}` });
    if (control) {
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const t = x > 0 && x < W && y > 0 && y < H ? document.elementFromPoint(x, y) : null;
      if (t && !e.contains(t) && !t.contains(e) && s.pointerEvents !== "none") out.push({ kind: "covered", el: label(e), detail: `by ${label(t)}, ${at(r)}` });
    }
    if (out.length > 24) break;
  }
  return [...coveredPictures(), ...justBelow(), ...out];

  /** Words lying on a small picture usually hide the very thing they name. Large pictures are backgrounds. */
  function coveredPictures(): Hint[] {
    const shown = (e: Element) => { const s = getComputedStyle(e), r = e.getBoundingClientRect(); return s.visibility !== "hidden" && +s.opacity > 0.3 && r.bottom > 0 && r.top < H && r.right > 0 && r.left < W; };
    const pictures = [...document.images].filter((i) => { const r = i.getBoundingClientRect(); return r.width > 16 && r.height > 16 && r.width * r.height < W * H * 0.2 && shown(i); });
    const words = [...document.querySelectorAll<HTMLElement>("body *")].filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()) && shown(e));
    return pictures.flatMap((i) => words.flatMap((e) => {
      // A button around its own icon is not lying on it.
      if (e.contains(i)) return [];
      const a = i.getBoundingClientRect(), b = e.getBoundingClientRect();
      const share = (Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))) / (a.width * a.height);
      return share > 0.3 ? [{ share, kind: "words-over-picture", el: label(e), detail: `covers ${Math.round(share * 100)}% of the frame of a picture "${i.alt || i.src.split("/").at(-1)!.split("?")[0]}", ${at(a)}` }] : [];
    })).sort((a, b) => b.share - a.share).slice(0, 4).map(({ share, ...h }) => h);
  }

  /** On a page that is only a little too long, people do not know that they can scroll. */
  function justBelow(): Hint[] {
    return [...document.querySelectorAll<HTMLElement>("button,a[href],[role=button]")].flatMap((e) => {
      // Nobody needs the footer to go on.
      if (e.closest("footer,[role=contentinfo]")) return [];
      const r = e.getBoundingClientRect(), s = getComputedStyle(e);
      if (r.right <= 0 || r.left >= W || r.width < 3 || r.height < 3 || s.visibility === "hidden" || (e as HTMLButtonElement).disabled) return [];
      let p: Element | null = e.parentElement;
      while (p && p !== de && p !== document.body && !(/auto|scroll/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight + 8)) p = p.parentElement;
      const box = !p || p === document.body ? de : p;
      const end = box === de ? H : Math.min(H, box.getBoundingClientRect().bottom);
      if (r.top < end - 12) return [];
      const extra = box === de ? de.scrollHeight - H : box.scrollHeight - box.clientHeight;
      return box.scrollTop < 8 && extra < H * 0.4 ? [{ kind: "button-just-below-screen", el: label(e), detail: `starts at y ${Math.round(r.top)}, ${end < H ? `its panel ends` : `the screen ends`} at ${Math.round(end)}, ${extra > 8 ? `the page scrolls only ${Math.round(extra)}px more` : "and the page does not scroll"}` }] : [];
    }).slice(0, 12);
  }
}

/**
 * Finds what a finger in the middle of the screen would scroll (a panel, a dialog, or the page), and moves it to y.
 * Other scrolling areas in view are counted, because nobody photographs their lower part.
 */
export function scrollMain({ y, W, H }: { y: number | null; W: number; H: number }): { top: number; view: number; full: number; others: number } {
  const root = document.scrollingElement ?? document.documentElement;
  const scrolls = (e: Element) => e !== root && e !== document.body && /auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 8;
  let main: Element = root;
  for (let e = document.elementFromPoint(W / 2, H / 2); e; e = e.parentElement) if (scrolls(e) && e.clientHeight > H * 0.3) { main = e; break; }
  (window as Watched).__squintMain = main;
  if (y !== null) main.scrollTo({ top: y, behavior: "instant" });
  const others = [...document.querySelectorAll("body *")].filter((e) => {
    if (e === main || e.contains(main) || !scrolls(e)) return false;
    const r = e.getBoundingClientRect();
    return r.width * r.height > W * H * 0.12 && r.top < H && r.bottom > 0 && e.contains(document.elementFromPoint(r.left + r.width / 2, Math.max(0, Math.min(H - 1, r.top + r.height / 2))));
  }).length;
  return { top: main.scrollTop, view: main === root ? H : main.clientHeight, full: main.scrollHeight, others };
}

/** Does this frame lie on something of the page that would show through it? */
export function coversContent(f: Element): boolean {
  const a = f.getBoundingClientRect(), clear = (e: Element) => /^(transparent|rgba\(.*, 0\))$/.test(getComputedStyle(e).backgroundColor);
  if (!clear(f)) return false;
  return [...document.querySelectorAll("body *")].some((e) => {
    if (e === f || e.contains(f) || !(e.matches("img,svg,canvas,video,button,input,select,textarea") || [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()))) return false;
    const r = e.getBoundingClientRect(), left = Math.max(a.left, r.left, 0), right = Math.min(a.right, r.right, innerWidth), top = Math.max(a.top, r.top, 0), bottom = Math.min(a.bottom, r.bottom, innerHeight);
    if (right - left < 3 || bottom - top < 3) return false;
    const stack = document.elementsFromPoint((left + right) / 2, (top + bottom) / 2), under = stack.indexOf(e), at = stack.indexOf(f);
    if (under < 0) return false;
    // Presses go through such a frame, so the stack leaves it out.
    if (getComputedStyle(f).pointerEvents === "none") return true;
    return at >= 0 && at < under && !stack.slice(at + 1, under).some((p) => p.contains(f) && !clear(p));
  });
}

export const pendingImages = ({ W, H }: { W: number; H: number }): number => [...document.images].filter((i) => {
  const r = i.getBoundingClientRect();
  return !i.complete && r.width > 0 && r.bottom > 0 && r.top < H && r.right > 0 && r.left < W;
}).length;

type Watched = Window & { __squintMain?: Element; __squintCalls?: number; __squintTrace?: { pressed: boolean; did: number; calls: number; fields: string; stop: () => void }; __squintFields?: () => string };

/** Runs before the page's own code: counts what a press can do without changing the page. */
export function countCalls(): void {
  const w = window as Watched;
  w.__squintCalls = 0;
  const count = (owner: object | undefined, ...names: string[]) => {
    for (const name of names) {
      const own = owner && Object.getOwnPropertyDescriptor(owner, name);
      if (typeof own?.value !== "function" || !own.configurable) continue;
      const real = own.value as (...a: unknown[]) => unknown;
      Object.defineProperty(owner, name, { ...own, value(this: unknown, ...a: unknown[]) { w.__squintCalls!++; return real.apply(this, a); } });
    }
  };
  count(HTMLMediaElement.prototype, "play", "pause");
  count(window.AudioScheduledSourceNode?.prototype, "start", "stop");
  count(window.AudioBufferSourceNode?.prototype, "start");
  count(window.SpeechSynthesis?.prototype, "speak", "cancel");
  count(Storage.prototype, "setItem", "removeItem", "clear");
  count(IDBObjectStore.prototype, "put", "add", "delete", "clear");
  count(window.Clipboard?.prototype, "write", "writeText");
  count(Navigator.prototype, "share", "vibrate");
  count(Element.prototype, "requestFullscreen");
  count(window, "open", "print");
  const cookie = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
  if (cookie?.set && cookie.configurable) Object.defineProperty(Document.prototype, "cookie", { ...cookie, set(this: Document, v: string) { w.__squintCalls!++; cookie.set!.call(this, v); } });
  // Code that fills in a field or ticks a box leaves no trace in the document.
  w.__squintFields = () => [...document.querySelectorAll<HTMLInputElement>("input,textarea,select")].map((f) => `${f.value}|${f.checked}`).join("\n");
}

/** The control marked by markControl. Null when a press on it is not expected to do anything. */
export function describePressed(): { box: { x: number; y: number; w: number; h: number }; drawn: boolean } | null {
  const e = document.querySelector("[data-squint]");
  if (!e) return null;
  const on = (a: string) => ![null, "false"].includes(e.getAttribute(a));
  if (["aria-selected", "aria-current", "aria-checked", "aria-disabled"].some(on)) return null;
  // Mail and phone links open another program.
  if (e instanceof HTMLAnchorElement && !/^(https?|javascript):$/.test(e.protocol)) return null;
  const r = e.getBoundingClientRect(), x = Math.max(0, r.left - 12), y = Math.max(0, r.top - 12);
  return {
    box: { x, y, w: Math.max(4, Math.min(innerWidth, r.right + 12) - x), h: Math.max(4, Math.min(innerHeight, r.bottom + 12) - y) },
    drawn: [...document.querySelectorAll("canvas,video,iframe")].some((c) => { const b = c.getBoundingClientRect(); return b.width * b.height > 2000; }),
  };
}

/** Watches the page. What changes before the press goes on by itself, so the same place changing afterwards says nothing. */
export function startTrace(): void {
  const w = window as Watched, idle = new Map<Node, Set<string>>();
  w.__squintTrace?.stop();
  const trace = { pressed: false, did: 0, calls: 0, fields: "", stop: () => {} };
  const take = (list: MutationRecord[]) => {
    for (const m of list) {
      if (m.attributeName === "data-squint" || [...m.addedNodes, ...m.removedNodes].some((n) => (n as Element).id === "squint-outline")) continue;
      const what = m.type + (m.attributeName ?? ""), known = idle.get(m.target);
      if (trace.pressed) { if (!known?.has(what)) trace.did++; }
      else if (known) known.add(what);
      else idle.set(m.target, new Set([what]));
    }
  };
  const eye = new MutationObserver(take);
  // Changes inside a web component do not reach the document's observer.
  const watch = (root: Document | ShadowRoot) => {
    eye.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
    for (const e of root.querySelectorAll("*")) if (e.shadowRoot) watch(e.shadowRoot);
  };
  watch(document);
  // Some menus open as soon as the finger or the mouse arrives, before the press itself.
  const down = (e: Event) => { if (trace.pressed || (e.type === "pointerover" && !(e.target as Element).closest?.("[data-squint]"))) return; take(eye.takeRecords()); trace.pressed = true; trace.calls = w.__squintCalls ?? 0; trace.fields = w.__squintFields?.() ?? ""; };
  const answer = (e: Event) => { if (trace.pressed && (e.type !== "focusin" || (e.target as Element).matches?.("input,textarea,select,[contenteditable]"))) trace.did++; };
  const kinds = ["scroll", "input", "change", "focusin"];
  for (const k of ["pointerover", "pointerdown"]) addEventListener(k, down, true);
  for (const k of kinds) addEventListener(k, answer, true);
  trace.stop = () => { eye.disconnect(); for (const k of ["pointerover", "pointerdown"]) removeEventListener(k, down, true); for (const k of kinds) removeEventListener(k, answer, true); };
  w.__squintTrace = trace;
}

/** Null when the page was replaced by another one, which is an answer too. */
export function readTrace(): { pressed: boolean; did: number } | null {
  const w = window as Watched, trace = w.__squintTrace;
  if (!trace) return null;
  trace.stop();
  return { pressed: trace.pressed, did: trace.did + (w.__squintCalls ?? 0) - trace.calls + (trace.fields === (w.__squintFields?.() ?? "") ? 0 : 1) };
}

/**
 * Two things that can be measured without a doubt: controls so small and so close to another that a finger hits the wrong one, and text in almost the colour of what is behind it.
 * Whatever cannot be told for certain, such as text on a picture, is left out.
 */
export function audit({ W, H, touch }: { W: number; H: number; touch: boolean }): Hint[] {
  const out: Hint[] = [];
  const name = (e: Element) => `${e.tagName.toLowerCase()} "${((e as HTMLElement).innerText || e.getAttribute("aria-label") || e.getAttribute("title") || "").trim().replace(/\s+/g, " ").slice(0, 40)}"`;
  const shown = (e: Element, r: DOMRect) => {
    if (r.width < 3 || r.height < 3 || r.left < 0 || r.top < 0 || r.right > W || r.bottom > H) return false;
    const s = getComputedStyle(e), top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return s.visibility !== "hidden" && !!top && (e.contains(top) || top.contains(e));
  };
  if (touch) {
    const all = [...document.querySelectorAll<HTMLElement>("button,a[href],[role=button],input:not([type=hidden]),select")].map((e) => ({ e, r: e.getBoundingClientRect() })).filter(({ e, r }) => shown(e, r) && !(e as HTMLButtonElement).disabled);
    for (const { e, r } of all) {
      if (r.width >= 24 && r.height >= 24) continue;
      // A link inside a sentence has the height of its line, and pressing the words of a label ticks its box.
      if ((e.tagName === "A" && getComputedStyle(e).display === "inline") || (e as HTMLInputElement).labels?.length) continue;
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      // The area that answers can be larger than what is drawn.
      const reach = ([[-11, 0], [11, 0], [0, -11], [0, 11]] as const).every(([dx, dy]) => { const t = document.elementFromPoint(x + dx, y + dy); return !!t && e.contains(t); });
      if (reach) continue;
      const near = all.find((o) => o.e !== e && !o.e.contains(e) && !e.contains(o.e) && Math.hypot(Math.max(o.r.left - x, 0, x - o.r.right), Math.max(o.r.top - y, 0, y - o.r.bottom)) < 12);
      if (near) out.push({ kind: "small-target", el: name(e), detail: `${Math.round(r.width)}×${Math.round(r.height)} px, right next to ${name(near.e)}` });
    }
  }
  const pen = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true })!;
  /** Any way of writing a colour, as red, green, blue and alpha. */
  const colour = (c: string): [number, number, number, number] => { pen.clearRect(0, 0, 1, 1); pen.fillStyle = "#000"; pen.fillStyle = c; pen.fillRect(0, 0, 1, 1); const d = pen.getImageData(0, 0, 1, 1).data; return [d[0]!, d[1]!, d[2]!, d[3]! / 255]; };
  const light = (c: number[]) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
  const drawn = [...document.querySelectorAll("img,svg,canvas,video,iframe,picture")].map((e) => ({ e, r: e.getBoundingClientRect() })).filter(({ r }) => r.width > 0 && r.height > 0);
  for (const e of document.querySelectorAll<HTMLElement>("body *")) {
    if (out.length > 40) break;
    if (![...e.childNodes].some((n) => n.nodeType === 3 && /[\p{L}\p{N}]/u.test(n.textContent!)) || e.closest("[aria-hidden=true],[disabled],[aria-disabled=true],svg")) continue;
    const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    if (!shown(e, r) || s.textShadow !== "none" || s.mixBlendMode !== "normal" || s.webkitTextFillColor !== s.color || parseFloat(s.webkitTextStrokeWidth) > 0) continue;
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (drawn.some((d) => !e.contains(d.e) && d.r.left < r.right && d.r.right > r.left && d.r.top < r.bottom && d.r.bottom > r.top)) continue;
    const stack = document.elementsFromPoint(x, y), from = stack.indexOf(e);
    if (from < 0) continue;
    let back: number[] | null = null, sure = true;
    for (const b of stack.slice(from)) {
      const c = getComputedStyle(b), fill = colour(c.backgroundColor);
      if (c.backgroundImage !== "none" || c.filter !== "none" || c.backdropFilter !== "none" || (fill[3] > 0 && fill[3] < 1)) { sure = false; break; }
      if (fill[3] === 1) { back = fill.slice(0, 3); break; }
    }
    if (!sure) continue;
    // Nothing painted at all: the browser's own white, unless the page asked for its dark colours.
    if (!back) { if (/dark/.test(getComputedStyle(document.documentElement).colorScheme)) continue; back = [255, 255, 255]; }
    // Half see-through things, and pictures drawn by ::before, may be fading in or lie in between.
    let clear = true;
    for (let p: Element | null = e; p; p = p.parentElement) if (+getComputedStyle(p).opacity < 1 || ["::before", "::after"].some((w) => { const q = getComputedStyle(p!, w); return q.content !== "none" && q.position === "absolute" && (q.backgroundImage !== "none" || colour(q.backgroundColor)[3] > 0); })) { clear = false; break; }
    if (!clear) continue;
    const ink = colour(s.color), mixed = back.map((v, i) => ink[i]! * ink[3] + v * (1 - ink[3]));
    const [hi, lo] = [light(mixed), light(back)].sort((a, b) => b - a) as [number, number], ratio = (hi + 0.05) / (lo + 0.05);
    if (ratio < 3) out.push({ kind: "low-contrast", el: name(e), detail: `${ratio.toFixed(1)}:1, rgb(${mixed.map(Math.round).join(" ")}) on rgb(${back.join(" ")})` });
  }
  return out;
}

/**
 * For a reported place: what floats there while the rest scrolls, which words it covers, and whether scrolling can uncover them.
 * A reviewer looking at photos cannot tell a bar that things merely pass under from one that never gets out of the way.
 */
export function floating({ box, W, H }: { box: { x: number; y: number; w: number; h: number }; W: number; H: number }): string[] {
  const root = document.scrollingElement ?? document.documentElement, main = (window as Watched).__squintMain ?? root;
  const name = (e: Element) => `"${((e as HTMLElement).innerText || e.getAttribute("aria-label") || e.tagName).trim().replace(/\s+/g, " ").slice(0, 40)}"`;
  const meets = (a: DOMRect, b: { left: number; right: number; top: number; bottom: number }) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
  const place = { left: box.x, right: box.x + box.w, top: box.y, bottom: box.y + box.h };
  /** The outermost thing around e that stays where it is when the content scrolls. */
  const floater = (e: Element): Element | null => {
    let found: Element | null = null;
    for (let p: Element | null = e; p && p !== main && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      if (p.contains(main) && main !== root) break;
      if (/fixed|sticky/.test(getComputedStyle(p).position) || (main !== root && !main.contains(p))) found = p;
    }
    return found;
  };
  const visible = [...document.querySelectorAll<HTMLElement>("body *")].filter((e) => { const s = getComputedStyle(e), r = e.getBoundingClientRect(); return s.visibility !== "hidden" && +s.opacity > 0.1 && r.width > 2 && r.height > 2 && meets(r, place); });
  const floats = new Set(visible.map(floater).filter((e) => e !== null));
  const words = visible.filter((e) => !floater(e) && main.contains(e) && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()));
  let window_: Element | null = null;
  if (main !== root) {
    window_ = main.closest("dialog,[role=dialog],[aria-modal=true]");
    for (let p: Element | null = main; !window_ && p; p = p.parentElement) if (getComputedStyle(p).position === "fixed") window_ = p;
  }
  const panel = main === root ? { top: 0, bottom: H } : main.getBoundingClientRect(), now = main.scrollTop, end = main.scrollHeight - main.clientHeight;
  return [...floats].flatMap((f) => {
    const a = f.getBoundingClientRect();
    if (a.width * a.height > W * H * 0.5) return [];
    const covered = words.flatMap((e) => {
      const r = e.getBoundingClientRect();
      if (!meets(a as DOMRect, r)) return [];
      const x = (Math.max(a.left, r.left) + Math.min(a.right, r.right)) / 2, y = (Math.max(a.top, r.top) + Math.min(a.bottom, r.bottom)) / 2;
      // pointer-events:none makes a thing invisible to elementFromPoint, though not to people.
      const top = document.elementFromPoint(x, y);
      if (!top || (!f.contains(top) && getComputedStyle(f).pointerEvents !== "none")) return [];
      const under = (s: number) => a.top < r.bottom - (s - now) - 1 && a.bottom > r.top - (s - now) + 1;
      const free = (s: number) => !under(s) && r.top - (s - now) >= panel.top - 1 && r.bottom - (s - now) <= panel.bottom + 1;
      const tries = [0, end, now + (r.bottom - a.top) + 1, now - (a.bottom - r.top) - 1].map((s) => Math.min(end, Math.max(0, s)));
      return [{ e, opens: under(0) && r.top + now < panel.bottom, free: tries.some(free) }];
    });
    if (!covered.length) return [];
    const stuck = covered.filter((c) => !c.free), opens = covered.filter((c) => c.opens);
    return [`${name(f)} stays in place while the content scrolls under it. Here it covers ${covered.slice(0, 3).map((c) => name(c.e)).join(", ")}. ${stuck.length ? `Scrolling can NOT uncover ${stuck.slice(0, 3).map((c) => name(c.e)).join(", ")}.` : "Scrolling can uncover all of it."}${opens.length ? ` ${name(opens[0]!.e)} is covered as soon as the screen opens.` : ""}${window_ && !window_.contains(f) ? " It is NOT part of the dialog or panel it lies on." : ""}`];
  });
}

/** Names the element a reported place belongs to, so that it can be found in the code. */
export function identify(box: { x: number; y: number; w: number; h: number }): { selector: string; html: string } | null {
  let best: Element | null = null, score = 0.2;
  for (const e of document.querySelectorAll("body *")) {
    const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    if (r.width < 2 || r.height < 2 || s.visibility === "hidden") continue;
    const both = Math.max(0, Math.min(r.right, box.x + box.w) - Math.max(r.left, box.x)) * Math.max(0, Math.min(r.bottom, box.y + box.h) - Math.max(r.top, box.y));
    const share = both / (r.width * r.height + box.w * box.h - both);
    if (share > score) { best = e; score = share; }
  }
  best ??= document.elementFromPoint(box.x + box.w / 2, box.y + box.h / 2);
  if (!best || best === document.body || best === document.documentElement) return null;
  const only = (q: string) => { try { return document.querySelectorAll(q).length === 1; } catch { return false; } };
  const parts: string[] = [];
  for (let e: Element | null = best; e && e !== document.body; e = e.parentElement) {
    const test = e.getAttribute("data-testid"), tag = e.tagName.toLowerCase(), t = e.tagName;
    const own = e.id && /^[A-Za-z][\w-]*$/.test(e.id) ? `#${e.id}` : test ? `[data-testid=${JSON.stringify(test)}]` : "";
    if (own && only([own, ...parts].join(" > "))) { parts.unshift(own); break; }
    const same = [...(e.parentElement?.children ?? [])].filter((x) => x.tagName === t);
    const classes = [...e.classList].filter((c) => /^[A-Za-z][\w-]*$/.test(c)).slice(0, 2).map((c) => `.${c}`).join("");
    parts.unshift(tag + classes + (same.length > 1 ? `:nth-of-type(${same.indexOf(e) + 1})` : ""));
    if (only(parts.join(" > "))) break;
  }
  return { selector: parts.join(" > "), html: (best.cloneNode(false) as Element).outerHTML.replace(/ data-squint="1"/, "").slice(0, 200) };
}
