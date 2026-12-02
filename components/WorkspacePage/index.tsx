"use client";

import { useEffect, useRef, type ComponentType } from "react";
import { useSnapshot } from "valtio";
import type { Session } from "@/lib/db";
import type { ViewProps } from "@/components/views/types";
import { workspacePageStore } from "@/stores/workspacePage";
import { cn } from "@/lib/utils";
import { navStore, runNav } from "@/lib/nav-actions";
import { layoutStore } from "@/hooks/useLayoutMode";
import { surfaceStore } from "@/stores/surface";
import { PAGES, type PageProps } from "./pages";
import { PageEdge } from "@/components/ui/page-edge";

export { PageHeader, PageEmpty } from "./PageHeader";
export type { PageProps } from "./pages";

interface WorkspacePageProps {
  view: ViewProps;
  onOpenSession: (session: Session) => void;
  className?: string;
}

/** The open workspace page (stores/workspacePage.ts), or nothing */
export function WorkspacePage({
  view,
  onOpenSession,
  className,
}: WorkspacePageProps) {
  const { page } = useSnapshot(workspacePageStore);
  // Beside Now on the open Duo: dragged toward the fold it takes both pages
  const { home } = useSnapshot(surfaceStore);
  const { mode } = useSnapshot(layoutStore);
  const beside = home && (mode === "duo-open" || mode === "book");
  const ref = useRef<HTMLDivElement>(null);
  const kind = page?.kind;

  // Off the terminal (and the iOS keyboard) so keys and Esc land here
  useEffect(() => {
    if (kind) ref.current?.focus({ preventScroll: true });
  }, [kind]);

  // Esc goes back as the column's back does, unless a dialog or sheet on
  // top takes it, or something outside the page (the home's search) has focus
  useEffect(() => {
    if (!kind) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector('[role="dialog"]')) return;
      const active = document.activeElement;
      if (active && active !== document.body && !ref.current?.contains(active))
        return;
      e.preventDefault();
      runNav("back");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [kind]);

  if (!page) return null;
  const Page = PAGES[page.kind] as ComponentType<PageProps>;
  return (
    <div
      ref={ref}
      tabIndex={-1}
      // The new look's desktop sizes for the whole page (styles/next.css)
      data-nx-page
      className={cn(
        "bg-background relative flex h-full min-h-0 flex-col outline-none",
        className
      )}
    >
      <PageEdge
        label="Back"
        onClose={() => runNav("back")}
        onExpand={beside ? () => navStore.putHomeAway() : undefined}
      />
      <Page
        // A new subject starts fresh (another project, another agent)
        key={JSON.stringify(page)}
        page={page as PageProps["page"]}
        view={view}
        onOpenSession={onOpenSession}
      />
    </div>
  );
}
