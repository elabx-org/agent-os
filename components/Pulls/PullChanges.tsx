"use client";

import { useMemo } from "react";
import { FileDiffCard } from "@/components/DiffViewer/FileDiffCard";
import { usePullDiff } from "@/data/pulls";
import { parseMultiDiff } from "@/lib/diff-parser";
import type { PullView } from "@/lib/pulls/types";
import { READING_CHANGES, diffCutLine, partLine } from "@/lib/pulls/words";
import { PlainLine } from "./PullList";

/** Files past this start folded */
const OPEN_FILES = 20;

/** The changes, read when the tab opens, in the product's own diff cards */
export function ChangesTab({
  view,
  wrap,
}: {
  view: PullView;
  /** A phone or the closed Duo: long lines wrap */
  wrap: boolean;
}) {
  const { data, isPending, isError } = usePullDiff(
    view.pull.repo,
    view.pull.number,
    true
  );
  const text = data?.state === "ok" ? data.text : "";
  const files = useMemo(() => (text ? parseMultiDiff(text) : []), [text]);
  if (isPending)
    return <PlainLine className="px-1">{READING_CHANGES}</PlainLine>;
  if (isError || !data)
    return (
      <PlainLine className="px-1">
        AgentOS couldn&apos;t read the changes. Try again.
      </PlainLine>
    );
  if (data.state !== "ok")
    return (
      <PlainLine className="px-1">
        {partLine(data.state, "the changes")}
      </PlainLine>
    );
  return (
    <div className="flex min-w-0 flex-col gap-2" data-pull-tab="changes">
      {data.cut && (
        <PlainLine className="px-1">
          {diffCutLine(data.shownFiles, data.files)}
        </PlainLine>
      )}
      {files.length === 0 && (
        <PlainLine className="px-1">No changes to show.</PlainLine>
      )}
      {files.map((d, i) => {
        const path =
          d.newFile && d.newFile !== "/dev/null" ? d.newFile : d.oldFile;
        return (
          <FileDiffCard
            key={`${path}:${i}`}
            diff={d}
            path={path}
            badge={d.isNew ? "A" : d.isDeleted ? "D" : "M"}
            defaultExpanded={i < OPEN_FILES}
            wrap={wrap}
            className="min-w-0"
          />
        );
      })}
    </div>
  );
}
