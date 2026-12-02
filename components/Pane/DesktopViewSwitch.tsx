"use client";

import { Activity, PanelRight } from "lucide-react";
import { useSnapshot } from "valtio";
import { cn } from "@/lib/utils";
import { runNav } from "@/lib/nav-actions";
import { mobileNavStore } from "@/stores/mobileNav";
import { placesStore } from "@/stores/places";
import { dockStore, setDockOpen } from "@/stores/dock";

/**
 * The desktop shell has no control column: its views switch in the header
 * (Desk-Chat's Chat | Terminal | Changes), and Live activity opens from
 * here whenever the rail is off (two panes, a narrow window)
 */
export function DesktopLiveButton() {
  const { railShown, liveOpen, viewMode } = useSnapshot(mobileNavStore);
  const { newLook } = useSnapshot(placesStore);
  const dock = useSnapshot(dockStore);
  // New look: where the dock has room, this shows and hides it (the Mac
  // window has its own inspector button)
  if (newLook && dock.room) {
    const label = dock.open ? "Hide side panel" : "Show side panel";
    return (
      <button
        type="button"
        onClick={() => setDockOpen(!dock.open)}
        aria-label={label}
        aria-pressed={dock.open}
        title={label}
        className={cn(
          "hover:bg-accent hover:text-foreground mac-hide flex h-9 w-9 shrink-0 items-center justify-center rounded-full",
          dock.open ? "text-foreground" : "text-muted-foreground"
        )}
      >
        <PanelRight className="h-[18px] w-[18px]" />
      </button>
    );
  }
  // The agents view's detail panel takes the rail's place (D-Tree)
  if (railShown || viewMode === "agents") return null;
  return (
    <button
      type="button"
      onClick={() => runNav("live")}
      aria-label="Live activity"
      aria-pressed={liveOpen}
      title="Live activity"
      className={cn(
        "hover:bg-accent hover:text-foreground mac-hide flex h-9 w-9 shrink-0 items-center justify-center rounded-full",
        liveOpen ? "text-primary" : "text-muted-foreground"
      )}
    >
      <Activity className="h-[18px] w-[18px]" />
    </button>
  );
}
