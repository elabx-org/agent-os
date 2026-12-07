"use client";

import type { PageProps } from "@/components/WorkspacePage/pages";
import { PageHeader } from "@/components/WorkspacePage/PageHeader";
import { useViewport } from "@/hooks/useViewport";
import { RunPanel } from "./RunPanel";

/**
 * A chat's runs as a page (the dock's Run tab where there is no dock): the
 * phone, the closed and open Duo, and the desktop without the dock
 */
export function RunPage({ page, view }: PageProps<"chatRuns">) {
  const { isTouch } = useViewport();
  const session = view.sessions.find((s) => s.id === page.sessionId);
  if (!session)
    return (
      <p className="text-muted-foreground px-5 pt-5 text-[15px]">
        That chat isn&apos;t here any more.
      </p>
    );
  return (
    <>
      <PageHeader title="Runs" subtitle={session.name || "This chat"} />
      <RunPanel session={session} touch={isTouch} />
    </>
  );
}
