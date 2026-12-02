/**
 * Chat and terminal side by side (New look): the pure sizing and fallback
 * rules. The Pane measures its own content box and asks these what to draw;
 * stores/split.ts keeps the per-device choice and divider position.
 */

/** Narrowest the chat side gets, in px */
export const SPLIT_MIN_CHAT = 320;
/** Narrowest the terminal side gets, in px (about 50 columns at 13px) */
export const SPLIT_MIN_TERM = 400;
/** The chat's share of the width out of the box (the mock's 1.15:1) */
export const SPLIT_DEFAULT = 0.54;
/** How far one arrow key press moves the divider, in px */
export const SPLIT_STEP = 32;
/** A saved ratio outside this range is ignored */
export const SPLIT_RATIO_MIN = 0.2;
export const SPLIT_RATIO_MAX = 0.8;

export const SPLIT_STORAGE_KEY = "agentos:split";

export interface SplitPref {
  on: boolean;
  ratio: number;
}

export const SPLIT_PREF_DEFAULT: SplitPref = {
  on: false,
  ratio: SPLIT_DEFAULT,
};

/** Whether a box this wide holds both sides at their minimum */
export function splitFits(width: number): boolean {
  return width >= SPLIT_MIN_CHAT + SPLIT_MIN_TERM;
}

/** The chat side's width in px for a box this wide, both minimums kept */
export function chatWidth(width: number, ratio: number): number {
  const want = Math.round(width * ratio);
  const max = Math.max(SPLIT_MIN_CHAT, width - SPLIT_MIN_TERM);
  return Math.min(Math.max(want, SPLIT_MIN_CHAT), max);
}

/** The ratio that puts the chat edge at chatPx (clamped like chatWidth) */
export function ratioFor(width: number, chatPx: number): number {
  if (width <= 0) return SPLIT_DEFAULT;
  return chatWidth(width, chatPx / width) / width;
}

/** One keyboard step of the divider: SPLIT_STEP px left (-1) or right (1) */
export function stepRatio(ratio: number, width: number, dir: -1 | 1): number {
  return ratioFor(width, chatWidth(width, ratio) + dir * SPLIT_STEP);
}

/** The edges for Home and End: the chat at its narrowest or widest */
export function edgeRatio(width: number, edge: "min" | "max"): number {
  return ratioFor(width, edge === "min" ? 0 : width);
}

/** Reads what localStorage kept; anything odd gives the default */
export function parseSplit(raw: string | null | undefined): SplitPref {
  if (!raw) return { ...SPLIT_PREF_DEFAULT };
  try {
    const v = JSON.parse(raw) as Partial<SplitPref> | null;
    if (!v || typeof v !== "object") return { ...SPLIT_PREF_DEFAULT };
    const ratio =
      typeof v.ratio === "number" &&
      Number.isFinite(v.ratio) &&
      v.ratio >= SPLIT_RATIO_MIN &&
      v.ratio <= SPLIT_RATIO_MAX
        ? v.ratio
        : SPLIT_DEFAULT;
    return { on: v.on === true, ratio };
  } catch {
    return { ...SPLIT_PREF_DEFAULT };
  }
}

export type SplitMode = "off" | "desk" | "pages";

export interface SplitInput {
  newLook: boolean;
  /** The person's choice (stores/split.ts) */
  on: boolean;
  /** hooks/useLayoutMode's mode */
  layout: string;
  /** The pane's view in front */
  viewMode: string;
  /** The pane's content box width in px (0 while unmeasured) */
  width: number;
  /** The open Duo's fold, when the pane spans it */
  duoPages: boolean;
}

/**
 * What the pane draws: one view ('off'), the two sides with a divider the
 * person drags ('desk'), or the two sides on the open Duo's pages with the
 * fold between them ('pages'). Too narrow falls back to one view silently.
 */
export function splitMode(i: SplitInput): SplitMode {
  if (!i.newLook || !i.on) return "off";
  if (i.viewMode !== "chat" && i.viewMode !== "terminal") return "off";
  if (i.duoPages) return "pages";
  if (i.layout === "desktop" && splitFits(i.width)) return "desk";
  return "off";
}

/** Whether a layout offers side by side at all (the toggle shows) */
export function splitOffered(layout: string): boolean {
  return layout === "desktop" || layout === "duo-open";
}
