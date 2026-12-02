"use client";

import type { PageProps } from "@/components/WorkspacePage/pages";
import { useTabMachineId } from "@/data/machines";
import { RunDetail } from "./RunDetail";
import { RunList } from "./RunList";

/**
 * Labs' Runs: everything AgentOS ran or runs for you on one page (jobs on
 * other machines, project scripts, workflows, background agents), and a
 * run's detail on the same page (page.runId), so Back returns to the list
 */
export function RunsPage({ page, view, onOpenSession }: PageProps<"runs">) {
  const tab = useTabMachineId();
  if (page.runId)
    return (
      <RunDetail
        key={page.runId}
        runId={page.runId}
        view={view}
        onOpenSession={onOpenSession}
      />
    );
  // The chat in view is the default code for a new command, when it is here
  return (
    <RunList defaultSession={tab ? null : (view.activeSession?.id ?? null)} />
  );
}
