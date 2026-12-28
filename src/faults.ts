import type { Request } from "playwright-core";
import { t } from "./lang.ts";
import type { Finding } from "./types.ts";

/** Something the browser itself reported: no model is asked. */
export type Fault = {
  kind: "code" | "link" | "file"; what: string; why: string;
  /** What sort of file. */
  type?: string;
  /** squint had already refused a write of this site, so the fault may be its own doing. */
  ours: boolean;
};
export type Seen = Fault & { stop: number };

/** example.com and api.example.com belong together. Too wide for co.uk, which only makes squint more careful. */
export const sameSite = (a: string, b: string): boolean => {
  const site = (u: string) => { const h = new URL(u).hostname; return /^[\d.]+$|:/.test(h) ? h : h.split(".").slice(-2).join("."); };
  return site(a) === site(b);
};

// Without the query: it can hold keys, and it differs from visit to visit.
const address = (url: string, home: string) => { const u = new URL(url); return (u.host === new URL(home).host ? "" : u.host) + u.pathname.slice(0, 120); };

/** Harmless, or caused by the way squint visits: refused writes, no workers, a browser without every video format. */
const NOISE = /ResizeObserver loop|^Script error|AbortError|aborted|interrupted by|Failed to fetch|NetworkError|Load failed|dynamically imported module|SharedWorker|service ?worker|no supported source|play\(\) failed|WebSocket closed without/i;

export function codeFault(e: Error, ours: boolean): Fault | null {
  const what = (e.message || String(e)).split("\n")[0]!.trim().slice(0, 160);
  if (!what || NOISE.test(`${e.name}: ${what}`)) return null;
  // Up to the end of the address: a port looks like a line number.
  const at = e.stack?.match(/https?:\/\/[^\s)]+?:\d+(?::\d+)?(?=[\s)]|$)/)?.[0].replace(/[?#].*?(?=(?::\d+){1,2}$)/, "") ?? "";
  return { kind: "code", what: e.name && !what.startsWith(e.name) ? `${e.name}: ${what}` : what, why: at, ours };
}

export function loadFault(q: Request, status: number, error: string, home: string, ours: boolean): Fault | null {
  const type = q.resourceType(), url = q.url();
  if (!/^https?:/.test(url) || (!status && /ERR_ABORTED|ERR_BLOCKED/.test(error))) return null;
  const why = status ? String(status) : error.replace(/^net::/, "");
  if (type === "document") return status && !q.frame().parentFrame() ? { kind: "link", what: address(url, home), why, ours: false } : null;
  if (type === "fetch" || type === "xhr") {
    // Asking "who am I" without a sign-in is answered with 401 on healthy sites.
    if (!sameSite(url, home) || [400, 401, 403, 422].includes(status)) return null;
    return { kind: "file", what: address(url, home), why, type, ours };
  }
  if (!["script", "stylesheet", "image", "font", "media"].includes(type)) return null;
  // A refused save cannot make a file disappear.
  return { kind: "file", what: address(url, home), why, type, ours: false };
}

const TYPE: Record<string, [en: string, zh: string]> = {
  script: ["a script", "脚本"], stylesheet: ["a style sheet", "样式表"], image: ["a picture", "图片"], font: ["a font", "字体"], media: ["a sound or video", "声音或影片"], fetch: ["data", "数据"], xhr: ["data", "数据"],
};

const key = (f: Fault) => `${f.kind} ${f.kind === "code" ? f.what.replace(/\d+/g, "#") : f.what}`;

function words(f: Fault): Pick<Finding, "title" | "detail" | "severity"> {
  if (f.kind === "link") return { severity: "blocks", title: t(`Broken link: ${f.what} answers ${f.why}`, `链接坏了：${f.what} 回应 ${f.why}`), detail: t("A link or button on the site leads to this address, and the server has no page there.", "网站上有链接或按钮通往这个地址，但服务器给不出页面。") };
  if (f.kind === "file") return {
    severity: f.type === "script" || f.type === "stylesheet" ? "blocks" : f.type === "image" || f.type === "media" ? "ugly" : "minor",
    title: t(`Does not load: ${TYPE[f.type!]![0]}, ${f.what} (${f.why})`, `${TYPE[f.type!]![1]}加载不了：${f.what}（${f.why}）`),
    detail: t("The page asks for this file and does not get it.", "页面要用这个文件，但拿不到。"),
  };
  return { severity: "minor", title: t(`Error in the page's code: ${f.what}`, `页面脚本报错：${f.what}`), detail: t(`The browser reported it${f.why ? ` at ${f.why}` : ""}. squint cannot tell what it breaks for a visitor.`, `浏览器报的错${f.why ? `，位置 ${f.why}` : ""}。它让访客用不了什么，squint 判断不了。`) };
}

/**
 * Every size is a visit of its own, so a fault that came up in two of them is no accident. One seen once, or possibly caused by squint, is only mentioned; `hunches` are the same ones for a recheck to compare with.
 */
export function sortFaults(site: string, visits: { size: string; faults: Seen[] }[], screen: (stop: number) => string): { sure: Finding[][]; unsure: string[]; hunches: Finding[] } {
  const all = new Map<string, Map<string, Seen>>();
  for (const { size, faults } of visits) for (const f of faults) {
    const at = all.get(key(f)) ?? new Map<string, Seen>();
    all.set(key(f), at);
    if (!at.has(size)) at.set(size, f);
  }
  const sure: Finding[][] = [], unsure: string[] = [], hunches: Finding[] = [];
  const finding = ([size, f]: [string, Seen]): Finding => ({ id: "", site, size, stop: f.stop, screen: screen(f.stop), source: "browser", scrollY: 0, box: { x: 0, y: 0, w: 1, h: 1 }, verdict: "real", about: f.what, ...words(f) });
  for (const at of all.values()) {
    const seen = [...at], clean = seen.filter(([, f]) => !f.ours), { title } = words(seen[0]![1]);
    if (clean.length > 1) { sure.push(clean.map(finding)); continue; }
    hunches.push(finding(seen[0]!));
    if (clean.length === seen.length) unsure.push(t(`seen in only one visit (${seen[0]![0]}), so not counted: ${title}`, `只有一次访问（${seen[0]![0]}）见到，没算进去：${title}`));
    else unsure.push(t(`may be squint's own doing, because it refuses to save anything: ${title}`, `可能是 squint 拦住保存请求造成的，没算进去：${title}`));
  }
  return { sure, unsure, hunches };
}
