"use client";

import type { PageProps } from "@/components/WorkspacePage/pages";
import { BrowserPanel } from "./BrowserPanel";

/**
 * A chat's browser as a page: the phone, the closed Duo, and the desktop
 * without the dock (the old look)
 */
export function BrowserPage({ page, view }: PageProps<"browser">) {
  const session = view.sessions.find((s) => s.id === page.sessionId);
  if (!session)
    return (
      <p className="text-muted-foreground px-5 pt-5 text-[15px]">
        That chat isn&apos;t here any more.
      </p>
    );
  return <BrowserPanel session={session} variant="page" />;
}
