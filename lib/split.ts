/**
 * Chat and terminal side by side (New look): the pure sizing and fallback
 * rules. The Pane measures its own content box and asks these what to draw;
 * stores/split.ts keeps the per-device choice and divider position.
 *
 * The minimums are in rem so they follow the text size. The columns
 * themselves are laid out in CSS (splitColumns), so they are right in the
 * same frame the box changes: the terminal is never squeezed for a frame
 * and never tells tmux a size it can't use.
 */

/** Narrowest the chat side gets, in rem */
export const SPLIT_MIN_CHAT_REM = 20;
/** Narrowest the terminal side gets, in rem (about 60 columns at 13px) */
export const SPLIT_MIN_TERM_REM = 30;
/** The divider between them, px */
export const SPLIT_GAP = 1;
/** The root font size the px defaults assume */
const REM = 16;
/** Narrowest the chat side gets at the default text size, px */
export const SPLIT_MIN_CHAT = SPLIT_MIN_CHAT_REM * REM;
/** Narrowest the terminal side gets at the default text size, px */
export const SPLIT_MIN_TERM = SPLIT_MIN_TERM_REM * REM;
/** The chat's share of the width out of the box (the mock's 1.15:1) */
export const SPLIT_DEFAULT = 0.54;
/** How far one arrow key press moves the divider, in px */
export const SPLIT_STEP = 32;
/** A saved ratio outside this range is ignored (px clamps do the rest) */
export const SPLIT_RATIO_MIN = 0.05;
export const SPLIT_RATIO_MAX = 0.95;

export const SPLIT_STORAGE_KEY = "agentos:split";

export interface SplitPref {
  on: boolean;
  ratio: number;
}

export const SPLIT_PREF_DEFAULT: SplitPref = {
  on: false,
  ratio: SPLIT_DEFAULT,
};

/** The chat side's minimum in px at this root font size */
export function minChat(rem = REM): number {
  return SPLIT_MIN_CHAT_REM * rem;
}

/** The terminal side's minimum in px at this root font size */
export function minTerm(rem = REM): number {
  return SPLIT_MIN_TERM_REM * rem;
}

/** Whether a box this wide holds both sides at their minimum */
export function splitFits(width: number, rem = REM): boolean {
  return width >= minChat(rem) + SPLIT_GAP + minTerm(rem);
}

/** The chat side's width in px for a box this wide, both minimums kept */
export function chatWidth(width: number, ratio: number, rem = REM): number {
  const want = Math.round(width * ratio);
  const max = Math.max(minChat(rem), width - minTerm(rem) - SPLIT_GAP);
  return Math.min(Math.max(want, minChat(rem)), max);
}

/** The ratio that puts the chat edge at chatPx (clamped like chatWidth) */
export function ratioFor(width: number, chatPx: number, rem = REM): number {
  if (width <= 0) return SPLIT_DEFAULT;
  return chatWidth(width, chatPx / width, rem) / width;
}

/** One keyboard step of the divider: SPLIT_STEP px left (-1) or right (1) */
export function stepRatio(
  ratio: number,
  width: number,
  dir: -1 | 1,
  rem = REM
): number {
  return ratioFor(width, chatWidth(width, ratio, rem) + dir * SPLIT_STEP, rem);
}

/** The edges for Home and End: the chat at its narrowest or widest */
export function edgeRatio(
  width: number,
  edge: "min" | "max",
  rem = REM
): number {
  return ratioFor(width, edge === "min" ? 0 : width, rem);
}

/** The divider's real range, as whole percentages of the width */
export function splitRange(
  width: number,
  rem = REM
): { min: number; max: number } {
  if (width <= 0) return { min: 0, max: 100 };
  const pct = (px: number) => Math.round((px / width) * 100);
  return {
    min: pct(chatWidth(width, 0, rem)),
    max: pct(chatWidth(width, 1, rem)),
  };
}

/**
 * The grid's columns, worked out by the browser in the same layout pass as
 * the box: the chat at its share, never under its minimum, and the
 * terminal never under its own
 */
export function splitColumns(ratio: number): string {
  const pct = Math.round(ratio * 100000) / 1000;
  return `clamp(${SPLIT_MIN_CHAT_REM}rem, ${pct}%, calc(100% - ${SPLIT_MIN_TERM_REM}rem - ${SPLIT_GAP}px)) ${SPLIT_GAP}px minmax(0,1fr)`;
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

/** A ratio fit to keep: inside the range parseSplit reads back */
export function keepRatio(ratio: number): number {
  return Math.min(Math.max(ratio, SPLIT_RATIO_MIN), SPLIT_RATIO_MAX);
}

export interface SplitWantInput {
  newLook: boolean;
  /** The person's choice (stores/split.ts) */
  on: boolean;
  hasSession: boolean;
  /** Handed off or settled: one view, as before */
  paused: boolean;
  /** The pane's view in front */
  viewMode: string;
}

/**
 * Whether side by side is wanted for this session at all, before room is
 * looked at. The Pane and SessionSpread both ask this, so the open Duo's
 * fold is only taken from the views when the pane really splits
 */
export function splitWanted(i: SplitWantInput): boolean {
  return (
    i.newLook &&
    i.on &&
    i.hasSession &&
    !i.paused &&
    (i.viewMode === "chat" || i.viewMode === "terminal")
  );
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
  /** The root font size in px (the text size) */
  rem?: number;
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
  if (i.layout === "desktop" && splitFits(i.width, i.rem)) return "desk";
  return "off";
}

/** Whether a layout offers side by side at all (the toggle shows) */
export function splitOffered(layout: string): boolean {
  return layout === "desktop" || layout === "duo-open";
}
