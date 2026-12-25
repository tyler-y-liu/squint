export type Size = { name: string; width: number; height: number; dpr: number; mobile: boolean };

/** Finds the same control again on a different screen size, where indexes and positions differ. */
export type Desc = { tag: string; name: string; nth: number };

export type Act =
  | { do: "click"; el: Desc }
  | { do: "fill"; el: Desc; text: string }
  | { do: "goto"; path: string };

/** One stop on the walk: what the screen is called, and the action that leads to the next stop. */
export type Stop = { screen: string; capture: boolean; next: Act | null };
export type Walk = { site: string; url: string; sideways: boolean; stops: Stop[] };

export type Hint = { kind: string; el: string; detail: string };
export type Tile = { file: string; scrollY: number; hints: Hint[] };
export type Box = { x: number; y: number; w: number; h: number };

export type Shot = {
  site: string;
  size: string;
  stop: number;
  screen: string;
  tiles: Tile[];
  /** Tiles that exist on the page but were not photographed. */
  skippedTiles: number;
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
  tile: number;
  /** CSS pixels inside the tile. */
  box: Box;
  source: "look" | "replay";
  verdict?: "real" | "not-real" | "unchecked";
  reason?: string;
  images?: { target: string; crop: string; ref: string | null };
};
