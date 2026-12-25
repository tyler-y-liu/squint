import type { Size } from "./types.ts";

export const REFERENCE: Size = { name: "ref", width: 390, height: 844, dpr: 2, mobile: true };

// Heights leave room for the browser's own bars: a full-device viewport hides the bugs people actually hit.
export const TARGETS: Size[] = [
  { name: "tiny", width: 320, height: 568, dpr: 2, mobile: true },
  { name: "land", width: 844, height: 342, dpr: 1.5, mobile: true },
  { name: "padp", width: 768, height: 954, dpr: 1.25, mobile: true },
  { name: "padl", width: 1024, height: 698, dpr: 1.25, mobile: true },
];

export const LABEL: Record<string, string> = {
  ref: "普通手机 390×844",
  tiny: "小手机 320×568",
  land: "手机横屏 844×342",
  padp: "平板竖屏 768×954",
  padl: "平板横屏 1024×698",
};
