/** Runs jobs with a cap. A failed job is reported, never silently dropped. */
export async function pool<I, O>(items: I[], cap: number, run: (item: I) => Promise<O>, failed: (item: I, e: unknown) => void): Promise<O[]> {
  const out: O[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(cap, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++]!;
      try { out.push(await run(item)); } catch (e) { failed(item, e); }
    }
  }));
  return out;
}
