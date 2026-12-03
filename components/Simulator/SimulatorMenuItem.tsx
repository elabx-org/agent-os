"use client";

import { useSnapshot } from "valtio";
import { Smartphone } from "lucide-react";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import type { Session } from "@/lib/db";
import { useFlag } from "@/hooks/useFlags";
import { useLayoutMode } from "@/hooks/useLayoutMode";
import { toggleMacInspector, useMacApp } from "@/hooks/useMacHost";
import { inspectorShown } from "@/lib/mac-host";
import { dockStore, setDockOpen, setDockTab } from "@/stores/dock";
import { macHostStore } from "@/stores/macHost";
import { mobileNavStore } from "@/stores/mobileNav";
import { openSimBeside } from "@/stores/simulator";
import { openPage } from "@/stores/workspacePage";

/**
 * Where "Simulator" opens it: the dock's tab where there is a dock, the
 * right page on the open Duo, the simulator's page anywhere else. Offered
 * whenever Labs' iOS Simulator is on: with no Mac to show, the panel says
 * why (call only with the flag on)
 */
export function useOpenSimulator(): () => void {
  const { room } = useSnapshot(dockStore);
  const mode = useLayoutMode();
  const mac = useMacApp();
  return () => {
    if (room) {
      if (mac && !inspectorShown(macHostStore, mobileNavStore.viewMode))
        toggleMacInspector();
      else setDockOpen(true);
      setDockTab("simulator");
    } else if (mode === "duo-open" || mode === "book") openSimBeside();
    else openPage({ kind: "simulator" });
  };
}

/** The session's More menu: "Simulator", while Labs' iOS Simulator is on */
export function SimulatorMenuItem(_: { session: Session }) {
  const on = useFlag("simulator");
  if (!on) return null;
  return <SimulatorMenuItemOn />;
}

function SimulatorMenuItemOn() {
  const open = useOpenSimulator();
  return (
    <>
      <DropdownMenuItem onSelect={open}>
        <Smartphone className="h-4 w-4" />
        Simulator
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  );
}
