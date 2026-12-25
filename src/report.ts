import { readFileSync } from "node:fs";
import type { SiteRun } from "./cli.ts";
import { LABEL } from "./sizes.ts";

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const img = (f: string) => `data:image/png;base64,${readFileSync(f).toString("base64")}`;
const SEV = { blocks: "挡住使用", ugly: "明显难看", minor: "小毛病" };

export function render(runs: SiteRun[]): string {
  const total = runs.reduce((n, r) => n + r.issues.length, 0);
  let n = 0;
  return `<!doctype html><html lang="zh-Hans"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>界面检查：${total} 个问题</title>
<style>body{font:16px/1.6 -apple-system,"PingFang SC",sans-serif;max-width:960px;margin:0 auto;padding:24px 16px;color:#1d1d1f;background:#fff}
h1{font-size:26px}h2{margin-top:48px;border-bottom:1px solid #ddd;padding-bottom:6px;font-size:20px}article{margin:28px 0}h3{margin:0 0 4px;font-size:18px}
.meta{color:#666;font-size:14px}.row{display:flex;gap:16px;align-items:flex-start;flex-wrap:wrap;margin-top:12px}figure{margin:0}figcaption{font-size:13px;color:#666}
img{border:1px solid #ccc;max-height:440px;max-width:100%}details{margin:12px 0;color:#444;font-size:14px}</style>
<h1>找到 ${total} 个问题</h1>
${runs.map((r) => `<h2>${esc(r.site)} · <a href="${esc(r.url)}">${esc(r.url)}</a></h2>
<p class="meta">看了 ${r.screens} 个画面，用时 ${r.seconds} 秒，复核时划掉 ${r.rejected.length} 条。</p>
${r.issues.map((i) => { const f = i.findings[0]!; return `<article><h3>${++n}. ${esc(i.title)}</h3>
<div class="meta">${SEV[i.severity]} · ${[...new Set(i.findings.map((x) => `${LABEL[x.size]}「${x.screen}」`))].map(esc).join("、")}</div>
<div>${esc(f.reason ?? f.detail)}</div>
<div class="row">${f.images ? `<figure><img src="${img(f.images.target)}" alt=""><figcaption>${esc(LABEL[f.size]!)}，红框是问题处</figcaption></figure><figure><img src="${img(f.images.crop)}" alt=""><figcaption>放大</figcaption></figure>${f.images.ref ? `<figure><img src="${img(f.images.ref)}" alt=""><figcaption>${esc(LABEL[r.walk.sideways ? "refw" : "ref"]!)}，对照</figcaption></figure>` : ""}` : ""}</div></article>`; }).join("")}
${r.gaps.length || r.unchecked.length ? `<details><summary>没覆盖到的地方（${r.gaps.length + r.unchecked.length}）</summary><ul>${[...r.gaps, ...r.unchecked.map((u) => `没复核：${u.title}`)].map((g) => `<li>${esc(g)}</li>`).join("")}</ul></details>` : ""}
${r.rejected.length ? `<details><summary>复核时划掉的（${r.rejected.length}）</summary><ul>${r.rejected.map((x) => `<li>${esc(`${LABEL[x.size]}「${x.screen}」${x.title}：${x.reason ?? ""}`)}</li>`).join("")}</ul></details>` : ""}`).join("")}
</html>`;
}
