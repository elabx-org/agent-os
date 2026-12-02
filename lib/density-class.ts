/**
 * The new look's density (Labs' New look): the desktop's compact sizes
 * where there is a fine pointer and a wide window, touch sizes everywhere
 * else (phones, the iOS app, the Duo, a tablet's browser). Pure.
 */

import type { LayoutMode } from "@/hooks/useLayoutMode";

export type Density = "desk" | "touch";

export function densityFor(input: {
  mode: LayoutMode;
  /** Inside the iOS app (window.agentosNative) */
  native: boolean;
  /** matchMedia("(pointer: coarse)") */
  coarse: boolean;
}): Density {
  return input.mode === "desktop" && !input.native && !input.coarse
    ? "desk"
    : "touch";
}

/** Whether the desktop shell (the new sidebar) shows: as DesktopView decides */
export function deskShell(input: {
  newLook: boolean;
  mode: LayoutMode;
  native: boolean;
}): boolean {
  return input.newLook && input.mode === "desktop" && !input.native;
}
