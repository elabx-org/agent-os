"use client";

import { useMemo } from "react";
import { MissionControl } from "@/components/MissionControl";
import type { PageProps } from "./pages";

/**
 * Labs' New look on the desktop: Now as a page beside the sidebar, with the
 * 46px top bar and compact rows (the kit's shell)
 */
export function NowPage({ view, onOpenSession }: PageProps<"now">) {
  const projectNames = useMemo(
    () =>
      Object.fromEntries(
        view.projects
          .filter((p) => p.name !== "Uncategorized")
          .map((p) => [p.id, p.name])
      ),
    [view.projects]
  );
  return (
    <MissionControl
      bar
      sessions={view.sessions}
      sessionStatuses={view.sessionStatuses}
      projectNames={projectNames}
      activeSessionId={view.focusedActiveTab?.sessionId || undefined}
      onOpenSession={onOpenSession}
    />
  );
}
