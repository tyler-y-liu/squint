export type Lang = "en" | "zh";

/** Set once from the command line. `locale` is what the visited site is told, `lang` is what the report is written in. */
export const output: { lang: Lang; locale: string } = { lang: "en", locale: "en-US" };
export const LOCALE: Record<Lang, string> = { en: "en-US", zh: "zh-HK" };

export const t = (en: string, zh: string): string => (output.lang === "zh" ? zh : en);
export const quote = (s: string): string => t(`“${s}”`, `「${s}」`);
/** "1 screen", "2 screens" */
export const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
