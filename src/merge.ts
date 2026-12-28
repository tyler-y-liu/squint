import { t } from "./lang.ts";
import { ask } from "./model.ts";
import type { Finding } from "./types.ts";

export type Issue = { title: string; severity: Finding["severity"]; findings: Finding[];
  /** Only after a recheck. */
  since?: "new" | "still" };
const RANK = { blocks: 0, ugly: 1, minor: 2 };

/** One cause often shows at several sizes and screens. Every finding lands in exactly one issue, whatever the model returns. */
export function assemble(findings: Finding[], groups: { title: string; ids: string[] }[]): Issue[] {
  const left = new Map(findings.map((f) => [f.id, f]));
  const issues: Issue[] = [];
  for (const g of groups) {
    const own = g.ids.flatMap((id) => { const f = left.get(id); left.delete(id); return f ? [f] : []; });
    if (own.length) issues.push(issue(g.title, own));
  }
  for (const f of left.values()) issues.push(issue(f.title, [f]));
  return issues.sort((a, b) => RANK[a.severity] - RANK[b.severity] || b.findings.length - a.findings.length);
}

function issue(title: string, findings: Finding[]): Issue {
  const sorted = [...findings].sort((a, b) => RANK[a.severity] - RANK[b.severity]);
  return { title, severity: sorted[0]!.severity, findings: sorted };
}

export async function merge(findings: Finding[]): Promise<Issue[]> {
  if (findings.length < 2) return assemble(findings, []);
  const { groups } = await ask<{ groups: { title: string; ids: string[] }[] }>({
    system: "Group bug reports from one website that one code fix would most likely solve. A picture seen to be missing and the browser saying that this picture does not load are one bug. Keep different causes apart. Use every id exactly once.",
    parts: [{ text: findings.map((f) => `${f.id} [${f.size}, ${f.screen}] ${f.title}. ${f.reason ?? f.detail}`).join("\n") }],
    schema: { type: "object", properties: { groups: { type: "array", items: { type: "object", properties: {
      title: { type: "string", description: t("Plain English, under 70 characters", "Plain simplified Chinese, under 30 characters") }, ids: { type: "array", items: { type: "string" } } }, required: ["title", "ids"] } } }, required: ["groups"] },
  });
  return assemble(findings, groups);
}
