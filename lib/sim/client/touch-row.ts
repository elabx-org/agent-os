// The simulator's one row of buttons on touch: which go in the row, which
// go under More, and how big they can be in the width there is.

import type { SimButton } from "@/lib/sim/protocol";

export type TouchRowId =
  | "home"
  | "keyboard"
  | "screenshot"
  | "pose-closed"
  | "pose-book"
  | "pose-open"
  | "more";

export type TouchMoreId =
  | "lock"
  | "rotate-left"
  | "rotate-right"
  | "pose-closed"
  | "pose-book"
  | "pose-open"
  | "record"
  | "clips"
  | "turn"
  | "pause"
  | "stop";

export interface TouchRow {
  /** Pill groups, left to right; More is always the last one */
  groups: TouchRowId[][];
  /** What More holds, top to bottom (the quality line goes after these) */
  more: TouchMoreId[];
  /** A button's side, px: 44 when it fits, never under 40 */
  size: number;
  /** Between groups, px */
  gap: number;
}

/** A group's border and padding, both sides together (1px + 3px, twice) */
export const TOUCH_GROUP_CHROME = 8;

/** Largest first: gaps shrink before buttons, buttons before poses move */
const FITS = [
  { size: 44, gap: 8 },
  { size: 44, gap: 4 },
  { size: 40, gap: 4 },
  { size: 40, gap: 2 },
] as const;

const POSES = ["pose-closed", "pose-book", "pose-open"] as const;

/** The row's width in px for these groups at this size and gap */
export function touchRowWidth(
  groups: readonly (readonly unknown[])[],
  size: number,
  gap: number
): number {
  if (groups.length === 0) return 0;
  return (
    groups.reduce((w, g) => w + g.length * size + TOUCH_GROUP_CHROME, 0) +
    gap * (groups.length - 1)
  );
}

/**
 * Home, Keyboard and Screenshot, a foldable's poses, then More. The row
 * never wraps: at `width` px (0 while not yet measured: the largest), gaps
 * shrink first, then buttons, then the poses move into More.
 */
export function touchRow(
  buttons: readonly SimButton[],
  opts: {
    keyboard: boolean;
    width: number;
    /** This page can record a clip */
    record?: boolean;
    /** This simulator has kept clips */
    clips?: boolean;
  }
): TouchRow {
  const main: TouchRowId[] = [];
  if (buttons.includes("home")) main.push("home");
  if (opts.keyboard) main.push("keyboard");
  main.push("screenshot");
  const poses = POSES.filter((p) => buttons.includes(p));
  const rest: TouchMoreId[] = [
    ...(buttons.includes("lock") ? (["lock"] as const) : []),
    ...(["rotate-left", "rotate-right"] as const).filter((b) =>
      buttons.includes(b)
    ),
  ];
  const tail: TouchMoreId[] = [
    ...(opts.record ? (["record"] as const) : []),
    ...(opts.clips ? (["clips"] as const) : []),
    "turn",
    "pause",
    "stop",
  ];

  const withPoses: TouchRowId[][] = poses.length
    ? [main, [...poses], ["more"]]
    : [main, ["more"]];
  const fit = (groups: TouchRowId[][]) =>
    opts.width <= 0
      ? FITS[0]
      : FITS.find((f) => touchRowWidth(groups, f.size, f.gap) <= opts.width);

  const full = fit(withPoses);
  if (full || poses.length === 0)
    return {
      groups: withPoses,
      more: [...rest, ...tail],
      ...(full ?? FITS[FITS.length - 1]),
    };
  const without: TouchRowId[][] = [main, ["more"]];
  return {
    groups: without,
    more: [...rest, ...poses, ...tail],
    ...(fit(without) ?? FITS[FITS.length - 1]),
  };
}
