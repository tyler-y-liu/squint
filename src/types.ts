export type Size = { name: string; width: number; height: number; dpr: number; mobile: boolean;
  /** Text enlarged in the settings of the phone, in percent. */
  text?: number;
  dark?: boolean;
  /** Safari's engine instead of Chrome's. */
  webkit?: boolean;
};

/** Finds the same control again on a different screen size, where indexes and positions differ. */
export type Desc = { tag: string; name: string; nth: number };

export type Act =
  | { do: "click"; el: Desc }
  | { do: "fill"; el: Desc; text: string }
  | { do: "goto"; path: string }
  /** For drawn (canvas) controls: found again by eye at every size, because positions do not carry over. */
  | { do: "tap"; what: string }
  /** Pedals, accelerators, press-and-hold buttons: a tap does nothing there. */
  | { do: "hold"; what: string; seconds: number }
  /** Something is still going on. Part of the walk, or the other sizes run ahead of the screen. */
  | { do: "wait" };

/** One stop on the walk: what the screen is called, and the action that leads to the next stop. */
export type Stop = {
  screen: string; capture: boolean; next: Act | null;
  /** Milliseconds this screen was left to play on before the action. Without it the other sizes run ahead of the walk. */
  pause?: number;
  /** The action failed on the walk too, and put the page back by loading it again. */
  fails?: boolean;
};
export type Walk = { site: string; url: string; sideways: boolean; stops: Stop[]; notes: string[];
  /** Browser language of the walk. Buttons are found again by their text, so a repeat needs the same one. */
  locale?: string;
  /** What the names and notes are written in. Both are missing in walks from before there was a choice: Chinese, zh-HK. */
  lang?: "en" | "zh";
  /** Something went wrong half-way, so the run cannot pass for complete. */
  cut?: true;
};

export type Hint = { kind: string; el: string; detail: string };
export type Tile = { file: string; scrollY: number; hints: Hint[];
  /** How far down the page, 0 to 1: the same content sits at another scrollY on another size. */
  at: number;
  /** Certain enough to list without asking a model. */
  facts: Hint[] };
export type Box = { x: number; y: number; w: number; h: number };

export type Shot = {
  site: string;
  size: string;
  stop: number;
  screen: string;
  tiles: Tile[];
  /** What the photos leave out, in words for the report. */
  gaps: string[];
};

export type Finding = {
  id: string;
  site: string;
  size: string;
  stop: number;
  screen: string;
  title: string;
  detail: string;
  severity: "blocks" | "ugly" | "minor";
  /** Scroll position of the photo the box belongs to. */
  scrollY: number;
  /** CSS pixels on the screen. */
  box: Box;
  /** press: a control that did nothing. browser: an error the browser reported. */
  /** The box is only the lower edge of the screen: what the report is about lies below it. */
  below?: true;
  /** browser: the address or the message, as it is. */
  about?: string;
  source: "look" | "replay" | "press" | "browser";
  /** What to look for in the code. */
  element?: { selector: string; html: string };
  verdict?: "real" | "not-real" | "unchecked";
  reason?: string;
  /** Struck out only because the owner's list allows it, not because it was not seen. */
  meant?: true;
  /** Relative to the run folder, so a run can be moved. */
  images?: { target: string; crop: string; ref: string | null; after?: string };
};
