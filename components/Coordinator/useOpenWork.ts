"use client";

import { useSnapshot } from "valtio";
import type { Session } from "@/lib/db";
import { useLayoutMode } from "@/hooks/useLayoutMode";
import { toggleMacInspector, useMacApp } from "@/hooks/useMacHost";
import { inspectorShown } from "@/lib/mac-host";
import { closeBrowserBeside } from "@/stores/browser";
import { workStore } from "@/stores/coordinator";
import { dockStore, setDockOpen, setDockTab } from "@/stores/dock";
import { macHostStore } from "@/stores/macHost";
import { mobileNavStore } from "@/stores/mobileNav";
import { closeSimBeside } from "@/stores/simulator";
import { openPage } from "@/stores/workspacePage";

/** The open Duo: Work on the right page, in the simulator's and browser's place */
export function openWorkBeside() {
  closeBrowserBeside();
  closeSimBeside();
  workStore.besideOpen = true;
}

/**
 * Where a coordinator's Work opens: the dock's tab where there is a dock,
 * the right page on the open Duo, its page anywhere else (the phone, the
 * closed Duo)
 */
export function useOpenWork(session: Session): () => void {
  const { room } = useSnapshot(dockStore);
  const mode = useLayoutMode();
  const mac = useMacApp();
  return () => {
    if (room) {
      if (mac && !inspectorShown(macHostStore, mobileNavStore.viewMode))
        toggleMacInspector();
      else setDockOpen(true);
      setDockTab("work");
    } else if (mode === "duo-open" || mode === "book") openWorkBeside();
    else openPage({ kind: "work", sessionId: session.id });
  };
}
