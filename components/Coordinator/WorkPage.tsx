"use client";

import type { PageProps } from "@/components/WorkspacePage/pages";
import { WorkPanel } from "./WorkPanel";

/**
 * A coordinator's Work as a page: the phone, the closed Duo, and the
 * desktop without the dock
 */
export function WorkPage({ page, view }: PageProps<"work">) {
  const session = view.sessions.find((s) => s.id === page.sessionId);
  if (!session)
    return (
      <p className="text-muted-foreground px-5 pt-5 text-[15px]">
        That chat isn&apos;t here any more.
      </p>
    );
  return <WorkPanel session={session} variant="page" planId={page.planId} />;
}
