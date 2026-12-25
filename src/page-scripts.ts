// These functions run inside the page, so each one must be self-contained.
import type { Desc, Hint } from "./types.ts";

export type Listed = Desc & { index: number; inView: boolean };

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
    out.push({ tag, name, nth, index: out.length, inView: r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth });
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
export function measure(): Hint[] {
  const W = innerWidth, H = innerHeight, out: Hint[] = [];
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
  return out;
}
