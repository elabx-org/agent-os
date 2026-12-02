"use client";

import { useSnapshot } from "valtio";
import { PAGE_BARS } from "@/components/ControlColumn/columnState";
import { useIsNative } from "@/hooks/useIsNative";
import { useLayoutMode } from "@/hooks/useLayoutMode";
import { useViewport } from "@/hooks/useViewport";
import { densityFor } from "@/lib/density-class";
import { nativeCaps } from "@/lib/native-bridge";
import { placesStore } from "@/stores/places";

export interface RunsLayout {
  /** The new look's compact desktop: a 46px bar, flat rows */
  bar: boolean;
  /** Room for the machine, duration and when columns */
  wide: boolean;
  /** A control column on the right holds Back (the closed Duo) */
  column: boolean;
  /** The list's own Back (no column, no sidebar to go back by) */
  listBack: boolean;
  mode: ReturnType<typeof useLayoutMode>;
}

/** How the Runs page lays itself out here */
export function useRunsLayout(): RunsLayout {
  const mode = useLayoutMode();
  const native = useIsNative();
  const { isTouch } = useViewport();
  const { newLook } = useSnapshot(placesStore);
  const bar =
    newLook && densityFor({ mode, native, coarse: isTouch }) === "desk";
  const column = mode === "duo-closed" || (native && nativeCaps().column);
  return {
    bar,
    wide: mode === "desktop",
    column,
    listBack: PAGE_BARS.includes(mode) || (native && !nativeCaps().column),
    mode,
  };
}

/** The page's own padding, as All sessions has it in each layout */
export function pagePad(mode: RunsLayout["mode"]): string {
  if (mode === "desktop") return "px-6 pt-5";
  if (mode === "duo-closed") return "pt-[18px] pr-2 pl-5";
  return "px-5 pt-5";
}
