"use client";

import { useMemo, useState } from "react";
import { FileDiffCard } from "@/components/DiffViewer/FileDiffCard";
import { usePullDiff } from "@/data/pulls";
import { cn } from "@/lib/utils";
import { parseMultiDiff, type ParsedDiff } from "@/lib/diff-parser";
import type { PullView } from "@/lib/pulls/types";
import {
  HIDDEN_CHARS_LINE,
  LONG_LINES_LABEL,
  READING_CHANGES,
  diffCutLine,
  longFileLabel,
  partLine,
} from "@/lib/pulls/words";
import { LONG_FILE_LINES, diffPlan, firstLines } from "./filters";
import { NoteButton, PlainLine, Retry } from "./PullList";

/** One file: a long one draws its first lines until the owner asks for all */
function FileCard({
  diff,
  index,
  open,
  lines,
  long,
  wide,
  hidden,
  wrap,
}: {
  diff: ParsedDiff;
  index: number;
  open: boolean;
  lines: number;
  long: boolean;
  /** Folded for a very long line, whatever its line count */
  wide: boolean;
  hidden: boolean;
  wrap: boolean;
}) {
  const [all, setAll] = useState(false);
  const [expanded, setExpanded] = useState(open);
  const path =
    diff.newFile && diff.newFile !== "/dev/null" ? diff.newFile : diff.oldFile;
  const shown = useMemo(
    () => (long && !all ? firstLines(diff, LONG_FILE_LINES) : diff),
    [diff, long, all]
  );
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-pull-file={index}>
      {hidden && (
        <PlainLine className="text-nx-warn px-1">
          <span data-pull-hidden>{HIDDEN_CHARS_LINE}</span>
        </PlainLine>
      )}
      <FileDiffCard
        diff={shown}
        path={path}
        badge={diff.isNew ? "A" : diff.isDeleted ? "D" : "M"}
        expanded={expanded}
        onToggle={setExpanded}
        wrap={wrap}
        className="min-w-0"
      />
      {expanded && long && !all && (
        <div className="px-1">
          <NoteButton onClick={() => setAll(true)}>
            {wide && lines <= LONG_FILE_LINES
              ? LONG_LINES_LABEL
              : longFileLabel(lines)}
          </NoteButton>
        </div>
      )}
    </div>
  );
}

/** The changes, read when the tab opens, in the product's own diff cards */
export function ChangesTab({
  view,
  wrap,
  touch,
}: {
  view: PullView;
  /** A phone or the closed Duo: long lines wrap */
  wrap: boolean;
  /** A touch layout: the diff cards' Fold buttons get a 38px target */
  touch: boolean;
}) {
  const { data, isPending, isError, refetch } = usePullDiff(
    view.pull.repo,
    view.pull.number,
    true
  );
  const text = data?.state === "ok" ? data.text : "";
  const files = useMemo(() => (text ? parseMultiDiff(text) : []), [text]);
  const plan = useMemo(() => diffPlan(files), [files]);
  const retry = () => void refetch();
  if (isPending)
    return <PlainLine className="px-1">{READING_CHANGES}</PlainLine>;
  if (isError || !data)
    return <Retry line="AgentOS couldn't read the changes." retry={retry} />;
  if (data.state !== "ok")
    return <Retry line={partLine(data.state, "the changes")} retry={retry} />;
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-2 pointer-coarse:[&_button:not([aria-expanded])]:min-h-[38px] pointer-coarse:[&_button:not([aria-expanded])]:min-w-[38px]",
        touch &&
          "[&_button:not([aria-expanded])]:min-h-[38px] [&_button:not([aria-expanded])]:min-w-[38px]"
      )}
      data-pull-tab="changes"
    >
      {data.cut && (
        <PlainLine className="px-1">
          {diffCutLine(data.shownFiles, data.files)}
        </PlainLine>
      )}
      {files.length === 0 && (
        <PlainLine className="px-1">No changes to show.</PlainLine>
      )}
      {files.map((d, i) => (
        <FileCard
          key={`${d.newFile}:${d.oldFile}:${i}`}
          diff={d}
          index={i}
          wrap={wrap}
          {...plan[i]}
        />
      ))}
    </div>
  );
}
