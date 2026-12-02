"use client";

import { useSnapshot } from "valtio";
import { Smartphone } from "lucide-react";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import type { Session } from "@/lib/db";
import { useSimTargets } from "@/data/simulator";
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
 * The session's More menu: "Simulator", while Labs' iOS Simulator is on and
 * a Mac can show one. It opens the dock's tab where there is a dock, the
 * right page on the open Duo, and the simulator's page anywhere else
 */
export function SimulatorMenuItem(_: { session: Session }) {
  const on = useFlag("simulator");
  if (!on) return null;
  return <SimulatorMenuItemOn />;
}

function SimulatorMenuItemOn() {
  const { data } = useSimTargets();
  const { room } = useSnapshot(dockStore);
  const mode = useLayoutMode();
  const mac = useMacApp();
  if (!data?.targets.length) return null;
  const open = () => {
    if (room) {
      if (mac && !inspectorShown(macHostStore, mobileNavStore.viewMode))
        toggleMacInspector();
      else setDockOpen(true);
      setDockTab("simulator");
    } else if (mode === "duo-open" || mode === "book") openSimBeside();
    else openPage({ kind: "simulator" });
  };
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
