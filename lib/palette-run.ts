"use client";

import type { AppearanceMode, PaletteRun } from "./palette-actions";
import { runNav } from "./nav-actions";
import { switchMachine } from "./client/machine";
import { openSettings } from "@/stores/settingsPage";
import { openPage } from "@/stores/workspacePage";
import { dockStore, setDockOpen } from "@/stores/dock";
import { setSplitOn, splitStore } from "@/stores/split";
import { isMacApp } from "./mac-host";
import { toggleMacInspector } from "@/hooks/useMacHost";

/** Carries out a Find item (lib/palette-actions.ts) */
export function runPaletteRun(
  run: PaletteRun,
  ctx: { setAppearance?: (mode: AppearanceMode) => void }
): void {
  switch (run.kind) {
    case "nav":
      return runNav(run.action);
    case "settings":
      return openSettings(run.section);
    case "project":
      return openPage({ kind: "project", projectId: run.projectId });
    case "machine":
      return switchMachine(run.machine);
    case "appearance":
      return ctx.setAppearance?.(run.mode);
    case "dock":
      // The Mac window's inspector button holds the dock there
      if (isMacApp()) return toggleMacInspector();
      return setDockOpen(!dockStore.open);
    case "split":
      return setSplitOn(!splitStore.on);
    case "session":
      return runNav(run.action);
  }
}
