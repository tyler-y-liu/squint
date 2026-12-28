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
  { name: "desk", width: 1440, height: 790, dpr: 1, mobile: false },
];

// For products that ask the user to turn the device: walked on a tablet held sideways, never inspected upright.
const SIDEWAYS_REFERENCE: Size = { name: "refw", width: 1180, height: 746, dpr: 1.25, mobile: true };
const SHORT_LAND: Size = { name: "lands", width: 667, height: 331, dpr: 2, mobile: true };
const WIDE: Size = { name: "wide", width: 1920, height: 970, dpr: 1, mobile: false };

/** The reference device again with one thing changed. Not looked at unless asked for: each costs as much as another size. */
const VARIANTS: Record<string, Partial<Size>> = { bigtext: { text: 130 }, dark: { dark: true }, safari: { webkit: true } };
const variants = (ref: Size, mark = ""): Size[] => Object.entries(VARIANTS).map(([name, change]) => ({ ...ref, ...change, name: name + mark }));

const EXTRAS = [WIDE, ...variants(REFERENCE)], SIDEWAYS_EXTRAS = [WIDE, ...variants(SIDEWAYS_REFERENCE, "-w")];
const ALL = [REFERENCE, ...TARGETS, SIDEWAYS_REFERENCE, SHORT_LAND, ...EXTRAS, ...SIDEWAYS_EXTRAS];
export const sizeOf = (name: string): Size => {
  const s = ALL.find((s) => s.name === name);
  if (!s) throw new Error(`unknown size ${name}`);
  return s;
};

const asked = (s: Size) => s.name.replace(/-w$/, "");

/** Which screen to compare with, and which others to inspect. The first is inspected too, on its own. `also` adds to the usual ones, `only` replaces them. */
export function plan(sideways: boolean, only?: string[], also: string[] = []): { ref: Size; targets: Size[]; left: string[] } {
  const { ref, usual, extras } = sideways
    ? { ref: SIDEWAYS_REFERENCE, usual: [SHORT_LAND, ...TARGETS.filter((s) => s.width > s.height)], extras: SIDEWAYS_EXTRAS }
    : { ref: REFERENCE, usual: TARGETS, extras: EXTRAS };
  const wanted = (s: Size) => (only ? only.includes(asked(s)) : usual.includes(s)) || also.includes(asked(s));
  return { ref, targets: [...usual, ...extras].filter(wanted), left: usual.filter((s) => !wanted(s)).map((s) => s.name) };
}

export const EXTRA_NAMES = EXTRAS.map((s) => s.name);
export const NAMES = [...TARGETS, SHORT_LAND, ...EXTRAS].map((s) => s.name);

/** What the reviewer has to know about a size besides its pixels. */
export function about(s: Size): string {
  const notes = [
    s.mobile ? "" : "This is a computer with a mouse. A layout made for it may differ a lot from the phone, and a page kept in a centred column with empty sides is a choice, not a mistake.",
    s.text ? `The user has set text to ${s.text}% in the phone's settings. That text is larger and lines break elsewhere is what they asked for; text cut off, lying on other things or pushing controls away is a mistake.` : "",
    s.dark ? "The phone is set to dark mode. Look above all for text, icons and pictures that can hardly be told from what is behind them, and for parts that stayed light. A site that ignores dark mode altogether is not a mistake." : "",
    s.webkit ? "This is Safari's engine; the reference device ran Chrome's. Other fonts and form controls are normal." : "",
  ];
  return notes.filter(Boolean).join(" ");
}

const LABEL: Record<string, [en: string, zh: string]> = {
  ref: ["ordinary phone", "普通手机"],
  refw: ["tablet sideways", "平板横屏"],
  lands: ["small phone sideways", "小手机横屏"],
  tiny: ["small phone", "小手机"],
  short: ["short phone", "矮手机"],
  land: ["phone sideways", "手机横屏"],
  padp: ["tablet upright", "平板竖屏"],
  padl: ["tablet sideways", "平板横屏"],
  desk: ["computer", "电脑"],
  wide: ["large computer screen", "大屏电脑"],
  bigtext: ["phone with large text", "手机放大字体"],
  dark: ["phone in dark mode", "手机深色模式"],
  safari: ["phone, Safari", "手机 Safari"],
};
export const label = (name: string): string => { const { width, height } = sizeOf(name); return `${t(...LABEL[name.replace(/-w$/, "")]!)} ${width}×${height}`; };
