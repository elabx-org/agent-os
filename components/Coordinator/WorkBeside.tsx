"use client";

import type { Session } from "@/lib/db";
import { PagePanel } from "@/components/ui/page-panel";
import { WorkPanel } from "./WorkPanel";

/** The open Duo: the coordinator's Work on the right page beside it */
export function WorkBeside({
  session,
  onClose,
}: {
  session: Session;
  onClose: () => void;
}) {
  return (
    <PagePanel
      label="Work"
      onClose={onClose}
      className="bg-background min-w-0 flex-1"
    >
      <WorkPanel session={session} variant="beside" onClose={onClose} />
    </PagePanel>
  );
}
