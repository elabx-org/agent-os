"use client";

import { useSnapshot } from "valtio";
import { Play } from "lucide-react";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import type { Session } from "@/lib/db";
import { useTabMachineId } from "@/data/machines";
import { toggleMacInspector, useMacApp } from "@/hooks/useMacHost";
import { inspectorShown } from "@/lib/mac-host";
import { HUB_TARGET } from "@/lib/machine-marker";
import { dockStore, setDockOpen, setDockTab } from "@/stores/dock";
import { macHostStore } from "@/stores/macHost";
import { mobileNavStore } from "@/stores/mobileNav";
import { placesStore } from "@/stores/places";
import { openPage } from "@/stores/workspacePage";

/**
 * Where "Runs" opens a chat's runs: the dock's Run tab where there is a
 * dock, its page anywhere else (the phone, the Duo, the desktop without
 * the dock)
 */
export function useOpenChatRuns(session: Session): () => void {
  const { room } = useSnapshot(dockStore);
  const mac = useMacApp();
  return () => {
    if (room) {
      if (mac && !inspectorShown(macHostStore, mobileNavStore.viewMode))
        toggleMacInspector();
      else setDockOpen(true);
      setDockTab("run");
    } else openPage({ kind: "chatRuns", sessionId: session.id });
  };
}

/**
 * The session's More menu: "Runs", while Labs' Runs is on and the chat is
 * on this server (where its runs start), as the dock's Run tab
 */
export function RunMenuItem({ session }: { session: Session }) {
  const { runs } = useSnapshot(placesStore);
  const tab = useTabMachineId();
  if (!runs || (tab && tab !== HUB_TARGET)) return null;
  return <RunMenuItemOn session={session} />;
}

function RunMenuItemOn({ session }: { session: Session }) {
  const open = useOpenChatRuns(session);
  return (
    <>
      <DropdownMenuItem onSelect={open}>
        <Play className="h-4 w-4" />
        Runs
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  );
}
