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
    if (r.right > W + 2 || r.left < -2) {
      let p = e.parentElement, scroller = false;
      while (p) { if (/auto|scroll/.test(getComputedStyle(p).overflowX) && p !== document.body && p !== de) { scroller = true; break; } p = p.parentElement; }
      if (!scroller && r.left < W && r.right > 0) out.push({ kind: "past-screen-edge", el: label(e), detail: at(r) });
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
  if (y !== null) main.scrollTo({ top: y, behavior: "instant" });
  const others = [...document.querySelectorAll("body *")].filter((e) => {
    if (e === main || e.contains(main) || !scrolls(e)) return false;
    const r = e.getBoundingClientRect();
    return r.width * r.height > W * H * 0.12 && r.top < H && r.bottom > 0 && e.contains(document.elementFromPoint(r.left + r.width / 2, Math.max(0, Math.min(H - 1, r.top + r.height / 2))));
  }).length;
  return { top: main.scrollTop, view: main === root ? H : main.clientHeight, full: main.scrollHeight, others };
}

export const pendingImages = ({ W, H }: { W: number; H: number }): number => [...document.images].filter((i) => {
  const r = i.getBoundingClientRect();
  return !i.complete && r.width > 0 && r.bottom > 0 && r.top < H && r.right > 0 && r.left < W;
}).length;

type Watched = Window & { __squintCalls?: number; __squintTrace?: { pressed: boolean; did: number; calls: number; fields: string; stop: () => void }; __squintFields?: () => string };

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
