"use client";

import type { Session } from "@/lib/db";
import { PagePanel } from "@/components/ui/page-panel";
import { BrowserPanel } from "./BrowserPanel";

/** The open Duo: the chat's browser on the right page beside it */
export function BrowserBeside({
  session,
  onClose,
}: {
  session: Session;
  onClose: () => void;
}) {
  return (
    <PagePanel
      label="Browser"
      onClose={onClose}
      className="bg-background min-w-0 flex-1"
    >
      <BrowserPanel session={session} variant="beside" onClose={onClose} />
    </PagePanel>
  );
}
