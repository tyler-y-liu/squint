import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export type Part = { text: string } | { image: string };
export type Ask = { system: string; parts: Part[]; schema: object; model?: string };

// The installer's own place first: a job without a login shell often has no PATH to it.
const INSTALLED = join(homedir(), ".local/bin/claude");
const CLI = process.env.SQUINT_CLAUDE ?? (existsSync(INSTALLED) ? INSTALLED : "claude");
export const usage = { calls: 0, listUsd: 0 };

function once<T>({ system, parts, schema, model = "claude-opus-5-6" }: Ask): Promise<T> {
  const content = parts.map((p) =>
    "text" in p ? { type: "text", text: p.text }
      : { type: "image", source: { type: "base64", media_type: "image/png", data: readFileSync(p.image).toString("base64") } });
  // No tools, settings, hooks or MCP: the page being reviewed is untrusted text and must have nothing to act with.
  const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--setting-sources", "",
    "--strict-mcp-config", "--tools", "", "--no-session-persistence", "--system-prompt", system, "--model", model, "--json-schema", JSON.stringify(schema)];
  return new Promise((resolve, reject) => {
    const child = spawn(CLI, args, { cwd: tmpdir(), stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    const timer = setTimeout(() => child.kill(), 150_000);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => { clearTimeout(timer); reject(new Error(`cannot start Claude Code (${CLI}): ${e.message}. Install it, or set SQUINT_CLAUDE to its path`)); });
    child.on("close", (code) => {
      clearTimeout(timer);
      const line = out.trim().split("\n").at(-1) ?? "";
      try {
        const r = JSON.parse(line);
        usage.calls++;
        usage.listUsd += r.total_cost_usd ?? 0;
        if (r.structured_output === undefined) throw new Error(String(r.result ?? r.subtype).slice(0, 300));
        resolve(r.structured_output as T);
      } catch (e) {
        reject(new Error(`model call failed (exit ${code}): ${e instanceof Error ? e.message : e} ${err.slice(0, 200)}`));
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n");
  });
}

export async function ask<T>(a: Ask): Promise<T> {
  try { return await once<T>(a); } catch { return once<T>(a); }
}
