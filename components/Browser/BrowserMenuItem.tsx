"use client";

import { useSnapshot } from "valtio";
import { Globe } from "lucide-react";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import type { Session } from "@/lib/db";
import { useFlag } from "@/hooks/useFlags";
import { useLayoutMode } from "@/hooks/useLayoutMode";
import { toggleMacInspector, useMacApp } from "@/hooks/useMacHost";
import { inspectorShown } from "@/lib/mac-host";
import { openBrowserBeside } from "@/stores/browser";
import { dockStore, setDockOpen, setDockTab } from "@/stores/dock";
import { macHostStore } from "@/stores/macHost";
import { mobileNavStore } from "@/stores/mobileNav";
import { openPage } from "@/stores/workspacePage";

/**
 * Where "Browser" opens a chat's browser: the dock's tab where there is a
 * dock, the right page on the open Duo, its page anywhere else
 */
export function useOpenBrowser(session: Session): () => void {
  const { room } = useSnapshot(dockStore);
  const mode = useLayoutMode();
  const mac = useMacApp();
  return () => {
    if (room) {
      if (mac && !inspectorShown(macHostStore, mobileNavStore.viewMode))
        toggleMacInspector();
      else setDockOpen(true);
      setDockTab("browser");
    } else if (mode === "duo-open" || mode === "book") openBrowserBeside();
    else openPage({ kind: "browser", sessionId: session.id });
  };
}

/** The session's More menu: "Browser", while Labs' Browser for chats is on */
export function BrowserMenuItem({ session }: { session: Session }) {
  const on = useFlag("chatBrowser");
  if (!on) return null;
  return <BrowserMenuItemOn session={session} />;
}

function BrowserMenuItemOn({ session }: { session: Session }) {
  const open = useOpenBrowser(session);
  return (
    <>
      <DropdownMenuItem onSelect={open}>
        <Globe className="h-4 w-4" />
        Browser
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  );
}
