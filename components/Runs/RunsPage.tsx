"use client";

import type { PageProps } from "@/components/WorkspacePage/pages";
import { PageEmpty, PageHeader } from "@/components/WorkspacePage/PageHeader";

/**
 * Labs' Runs: every run on one page. A seam for now: the list, filters and
 * the run's detail come with the runs read model (lib/runs)
 */
export function RunsPage(_props: PageProps<"runs">) {
  return (
    <>
      <PageHeader title="Runs" />
      <PageEmpty>Nothing to show yet.</PageEmpty>
    </>
  );
}
