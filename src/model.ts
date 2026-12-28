import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export type Part = { text: string } | { image: string };
/** `small` marks the easy, frequent questions; they go to the cheaper model. */
export type Ask = { system: string; parts: Part[]; schema: object; small?: boolean };

const env = process.env;
// The installer's own place first: a job without a login shell often has no PATH to it.
const INSTALLED = join(homedir(), ".local/bin/claude");
const CLI = env.SQUINT_CLAUDE ?? (existsSync(INSTALLED) ? INSTALLED : "claude");
const API = env.SQUINT_API_URL?.replace(/\/+$/, "");
const model = (small?: boolean) => (small && env.SQUINT_SMALL_MODEL) || env.SQUINT_MODEL || (small ? "claude-sonnet-5-6" : "claude-opus-5-6");
export const usage = { calls: 0, listUsd: 0, tokens: 0 };
/** Set once from the command line. */
export const budget = { usd: Infinity };
/** Has this share of the money gone? The walk and the first look stop early, so that something is left for checking what was found. */
export const gone = (share: number): boolean => usage.listUsd >= budget.usd * share;
export class OverBudget extends Error { constructor() { super(`the limit of $${budget.usd} was reached`); } }

const sent = () => new Headers({ "content-type": "application/json", ...(env.SQUINT_API_KEY ? { authorization: `Bearer ${env.SQUINT_API_KEY}` } : {}) });

/** What is wrong with the model settings, before anything is spent. The values are not repeated: they may hold a password or a key. */
export function misconfigured(): string | null {
  if (!API) return null;
  const url = URL.parse(API);
  if (!url || !/^https?:$/.test(url.protocol)) return "SQUINT_API_URL must be a whole address, starting with http:// or https://.";
  if (url.username || url.password) return "SQUINT_API_URL must not hold a user name or password. Put the key into SQUINT_API_KEY.";
  try { sent(); } catch { return "SQUINT_API_KEY holds a character that cannot be sent, such as a line break."; }
  return env.SQUINT_MODEL ? null : "SQUINT_API_URL is set, so SQUINT_MODEL must name a model that can look at images.";
}
/** Another service does not say what a call cost. */
export const spent = (): string => `${usage.calls} calls, ${API ? `${usage.tokens} tokens` : `list price $${usage.listUsd.toFixed(2)}`}`;

const base64 = (file: string) => readFileSync(file).toString("base64");

function viaClaude<T>({ system, parts, schema, small }: Ask): Promise<T> {
  const content = parts.map((p) =>
    "text" in p ? { type: "text", text: p.text }
      : { type: "image", source: { type: "base64", media_type: "image/png", data: base64(p.image) } });
  // No tools, settings, hooks or MCP: the page being reviewed is untrusted text and must have nothing to act with.
  const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--setting-sources", "",
    "--strict-mcp-config", "--tools", "", "--no-session-persistence", "--system-prompt", system, "--model", model(small), "--json-schema", JSON.stringify(schema)];
  return new Promise((resolve, reject) => {
    const child = spawn(CLI, args, { cwd: tmpdir(), stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    const timer = setTimeout(() => child.kill(), 150_000);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => { clearTimeout(timer); reject(new Error(`cannot start Claude Code (${CLI}): ${e.message}. Install it, set SQUINT_CLAUDE to its path, or use another service with SQUINT_API_URL`)); });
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

class Refused extends Error {
  readonly status: number;
  /** Milliseconds, when the service says how long. */
  readonly wait?: number;
  constructor(status: number, after: string | null, text: string) {
    super(`model call failed: ${status} ${text.slice(0, 300)}`);
    this.status = status;
    if (after !== null && Number.isFinite(+after)) this.wait = Math.min(+after, 60) * 1000;
  }
}

/** A service may repeat the key or the address in its answer, and an answer that makes no sense is quoted in the report. */
function withoutSecrets(text: string): string {
  const { pathname, search } = new URL(API!);
  // Short parts such as v1 are no secret, and leaving them out would garble the answer.
  const secrets = [env.SQUINT_API_KEY?.trim() ?? "", search, ...pathname.split("/")].filter((s) => s.length >= 8);
  return secrets.sort((a, b) => b.length - a.length).reduce((s, secret) => s.replaceAll(secret, "…"), text);
}

/** fetch itself only says "fetch failed". Of the address only the host is shown, because some services take the key as part of it. */
function unreachable(e: unknown): Error {
  const { name, cause } = e as Error & { cause?: { code?: string; message?: string } };
  const why = name === "TimeoutError" ? "no answer within 150 seconds" : [...new Set([cause?.code, cause?.message])].filter(Boolean).join(", ") || name;
  return new Error(`cannot reach the model service at ${new URL(API!).origin}: ${why}`);
}

/** Any service that speaks OpenAI's chat completions. `plain` leaves out the JSON mode, which some of them refuse. */
async function viaApi<T>({ system, parts, schema, small }: Ask, plain: boolean): Promise<T> {
  const res = await fetch(`${API}/chat/completions`, {
    method: "POST", signal: AbortSignal.timeout(150_000),
    headers: sent(),
    body: JSON.stringify({
      model: model(small),
      messages: [
        { role: "system", content: `${system}\n\nReply with one JSON object and nothing else. It must fit this JSON schema:\n${JSON.stringify(schema)}` },
        { role: "user", content: parts.map((p) => ("text" in p ? { type: "text", text: p.text } : { type: "image_url", image_url: { url: `data:image/png;base64,${base64(p.image)}` } })) },
      ],
      ...(plain ? {} : { response_format: { type: "json_schema", json_schema: { name: "reply", schema } } }),
    }),
  }).catch((e) => { throw unreachable(e); });
  const body = withoutSecrets(await res.text().catch((e) => { throw unreachable(e); }));
  if (!res.ok) throw new Refused(res.status, res.headers.get("retry-after"), body);
  const r = JSON.parse(body);
  usage.calls++;
  usage.tokens += r.usage?.total_tokens ?? 0;
  return parseReply(String(r.choices?.[0]?.message?.content ?? ""), schema) as T;
}

type Schema = { type?: string; enum?: unknown[]; required?: string[]; properties?: Record<string, Schema>; items?: Schema; minItems?: number };

/** Not every service keeps to the schema. A reply that does not fit must count as failed, or it would pass for "nothing wrong". */
export function parseReply(text: string, schema: object): unknown {
  // Some services leave out the opening tag.
  const said = text.slice(text.lastIndexOf("</think>") + 1);
  let v: unknown;
  try { v = JSON.parse(said.slice(said.indexOf("{"), said.lastIndexOf("}") + 1)); }
  catch { throw new Error(`the model did not answer in JSON: ${text.slice(0, 120)}`); }
  const fits = (v: unknown, s: Schema, at: string): void => {
    const bad = s.enum ? !s.enum.includes(v)
      : s.type === "object" ? typeof v !== "object" || v === null || Array.isArray(v)
      : s.type === "array" ? !Array.isArray(v) || v.length < (s.minItems ?? 0)
      : s.type === "integer" ? !Number.isInteger(v) : s.type !== undefined && typeof v !== s.type;
    if (bad) throw new Error(`the model's answer does not fit at ${at}`);
    if (Array.isArray(v)) v.forEach((x, i) => fits(x, s.items ?? {}, `${at}[${i}]`));
    else if (s.properties) {
      const o = v as Record<string, unknown>;
      for (const k of s.required ?? []) if (!(k in o)) throw new Error(`the model's answer lacks ${at}.${k}`);
      for (const [k, p] of Object.entries(s.properties)) if (o[k] === null && !s.required?.includes(k)) delete o[k]; else if (k in o) fits(o[k], p, `${at}.${k}`);
    }
  };
  fits(v, schema as Schema, "reply");
  return v;
}

export async function ask<T>(a: Ask): Promise<T> {
  if (gone(1)) throw new OverBudget();
  if (!API) { try { return await viaClaude<T>(a); } catch { return viaClaude<T>(a); } }
  for (let plain = false, busy = 0, failed = 0; ; ) {
    try { return await viaApi<T>(a, plain); }
    catch (e) {
      const status = e instanceof Refused ? e.status : 0;
      if (status === 429 || status >= 500) {
        if (++busy > 5) throw e;
        await new Promise((r) => setTimeout(r, (e as Refused).wait ?? 1000 * 2 ** busy));
      } else {
        if (++failed > 1) throw e;
        plain = status === 400 || status === 422;
      }
    }
  }
}
