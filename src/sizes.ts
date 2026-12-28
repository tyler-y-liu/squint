import { t } from "./lang.ts";
import type { Size } from "./types.ts";

export const REFERENCE: Size = { name: "ref", width: 390, height: 844, dpr: 2, mobile: true };

// Heights leave room for the browser's own bars: a full-device viewport hides the bugs people actually hit.
export const TARGETS: Size[] = [
  { name: "tiny", width: 320, height: 568, dpr: 2, mobile: true },
  { name: "short", width: 375, height: 553, dpr: 2, mobile: true },
  { name: "land", width: 844, height: 342, dpr: 1.5, mobile: true },
  { name: "padp", width: 768, height: 954, dpr: 1.25, mobile: true },
  { name: "padl", width: 1024, height: 698, dpr: 1.25, mobile: true },
];

// For products that ask the user to turn the device: walked on a tablet held sideways, never inspected upright.
const SIDEWAYS_REFERENCE: Size = { name: "refw", width: 1180, height: 746, dpr: 1.25, mobile: true };
const SHORT_LAND: Size = { name: "lands", width: 667, height: 331, dpr: 2, mobile: true };

const ALL = [REFERENCE, ...TARGETS, SIDEWAYS_REFERENCE, SHORT_LAND];
export const sizeOf = (name: string): Size => {
  const s = ALL.find((s) => s.name === name);
  if (!s) throw new Error(`unknown size ${name}`);
  return s;
};

/** Which screen to compare with, and which others to inspect. The first is inspected too, on its own. */
export function plan(sideways: boolean, only?: string[]): { ref: Size; targets: Size[]; left: string[] } {
  const { ref, targets } = sideways
    ? { ref: SIDEWAYS_REFERENCE, targets: [SHORT_LAND, ...TARGETS.filter((s) => s.width > s.height)] }
    : { ref: REFERENCE, targets: TARGETS };
  const wanted = (s: Size) => !only || only.includes(s.name);
  return { ref, targets: targets.filter(wanted), left: targets.filter((s) => !wanted(s)).map((s) => s.name) };
}

export const NAMES = [...TARGETS, SHORT_LAND].map((s) => s.name);

const LABEL: Record<string, [en: string, zh: string]> = {
  ref: ["ordinary phone", "普通手机"],
  refw: ["tablet sideways", "平板横屏"],
  lands: ["small phone sideways", "小手机横屏"],
  tiny: ["small phone", "小手机"],
  short: ["short phone", "矮手机"],
  land: ["phone sideways", "手机横屏"],
  padp: ["tablet upright", "平板竖屏"],
  padl: ["tablet sideways", "平板横屏"],
};
export const label = (name: string): string => { const { width, height } = sizeOf(name); return `${t(...LABEL[name]!)} ${width}×${height}`; };
