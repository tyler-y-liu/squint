import type { Shot } from "./types.ts";

export type Measured = { kind: string; el: string; detail: string; screen: string; sizes: string[] };

/** One line for each element, however many screens and sizes it was measured on. */
export function tally(shots: Shot[]): Measured[] {
  const all = new Map<string, Measured>();
  for (const s of shots) for (const tile of s.tiles) for (const f of tile.facts) {
    const key = `${f.kind}|${f.el}`, m = all.get(key);
    if (!m) all.set(key, { ...f, screen: s.screen, sizes: [s.size] });
    else if (!m.sizes.includes(s.size)) m.sizes.push(s.size);
  }
  return [...all.values()].sort((a, b) => a.kind.localeCompare(b.kind) || b.sizes.length - a.sizes.length);
}

/** Tried on an old run of 52 screens: at this share the looking cost 58% less, and 3 of the 12 problems, 2 of them small, were no longer seen. */
const ALIKE = 0.2;

/**
 * Screens so much like an earlier one of the same kind that --quick does not look at them.
 * The name alone will not do: a new picture in the same frame is where mistakes hide. Nor is one skipped where a measurement stands out that the earlier one did not have.
 */
export async function lookalikes(shots: Shot[], differ: (a: string, b: string) => Promise<number>): Promise<Shot[]> {
  const out: Shot[] = [], looked = new Map<string, Shot[]>();
  const telling = (s: Shot) => new Set(s.tiles.flatMap((t) => t.hints).filter((h) => h.kind !== "page-scrolls-sideways").map((h) => `${h.kind}|${h.el}`));
  for (const s of [...shots].sort((a, b) => a.stop - b.stop)) {
    const key = `${s.size}|${s.screen.replace(/\d+/g, "#")}`, before = looked.get(key) ?? [];
    looked.set(key, before);
    let alike = false;
    for (const b of before) {
      const known = telling(b);
      if (b.tiles.length === s.tiles.length && [...telling(s)].every((h) => known.has(h)) && (await differ(s.tiles[0]!.file, b.tiles[0]!.file)) < ALIKE) { alike = true; break; }
    }
    if (alike) out.push(s); else before.push(s);
  }
  return out;
}
