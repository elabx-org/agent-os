"use client";

import type { ReactNode } from "react";
import {
  ChevronLeft,
  ChevronRight,
  MessageSquare,
  User,
  Zap,
} from "lucide-react";
import { codeLine } from "@/lib/commands/screen-text";
import type { JobState } from "@/lib/jobs/types";
import {
  durationText,
  fullWhenText,
  isLive,
  runDuration,
  triggerText,
} from "@/lib/runs/format";
import { usualText, type UsualTime } from "@/lib/runs/history";
import type { RunState, RunView } from "@/lib/runs/types";
import { cn } from "@/lib/utils";
import { backPage } from "@/stores/workspacePage";
import { RunMark } from "./RunMark";
import { durationCell, machineIcon } from "./RunRow";

const CHIP: Record<RunState, string> = {
  passed: "bg-nx-ok-bg text-nx-ok",
  failed: "bg-nx-bad-bg text-nx-bad",
  waiting: "bg-nx-warn-bg text-nx-warn",
  running: "bg-nx-run-bg text-nx-run",
  queued: "bg-foreground/10 text-muted-foreground",
  cancelled: "bg-foreground/10 text-muted-foreground",
};

/** Where the run stands, in words, on a chip tinted by its state */
export function WhereChip({
  run,
  wrap,
}: {
  run: RunView;
  /** Touch: the whole sentence, wrapping */
  wrap?: boolean;
}) {
  return (
    <span
      title={run.where}
      className={cn(
        "nx-desk:text-[length:var(--nx-fs-sm)] inline-flex min-w-0 items-center gap-1.5 rounded-full pr-2.5 pl-1 text-[13px] font-medium",
        wrap ? "min-h-[26px] py-0.5" : "h-[22px] max-w-[40ch]",
        CHIP[run.state]
      )}
    >
      <RunMark state={run.state} className="bg-transparent" />
      <span
        className={cn(
          "min-w-0",
          wrap ? "[overflow-wrap:anywhere]" : "truncate"
        )}
      >
        {run.where}
      </span>
    </span>
  );
}

export interface HeaderButton {
  id: "cancel" | "again" | "send" | "open";
  label: string;
  busyLabel?: string;
  busy?: boolean;
  disabled?: boolean;
  tone: "primary" | "secondary" | "danger";
  onClick: () => void;
}

export function HeaderButtons({
  buttons,
  bar,
}: {
  buttons: HeaderButton[];
  bar: boolean;
}) {
  return (
    <>
      {buttons.map((b) => (
        <button
          key={b.id}
          type="button"
          disabled={b.disabled}
          onClick={b.onClick}
          className={cn(
            "pill focus-visible:ring-ring whitespace-nowrap focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50",
            b.tone === "primary" && "pill-primary",
            b.tone === "secondary" && "pill-secondary",
            b.tone === "danger" &&
              "text-nx-bad border-border border bg-transparent",
            bar
              ? "h-[var(--nx-btn-sm)] px-3 text-[length:var(--nx-fs-sm)]"
              : "h-[44px] px-4 text-[15px]"
          )}
        >
          {b.busy ? (b.busyLabel ?? b.label) : b.label}
        </button>
      ))}
    </>
  );
}

/** "Started by <chat>" as a link to that chat, where there is one to open */
function StartedBy({
  run,
  onOpenChat,
  touch,
}: {
  run: RunView;
  onOpenChat: (() => void) | null;
  touch: boolean;
}) {
  if (run.trigger)
    return (
      <span className="flex min-w-0 items-center gap-1">
        {run.trigger.kind === "you" ? (
          <User aria-hidden className="h-3.5 w-3.5 flex-none" />
        ) : (
          <Zap aria-hidden className="h-3.5 w-3.5 flex-none" />
        )}
        <span className="truncate">{triggerText(run.trigger)}</span>
      </span>
    );
  if (!run.startedBy)
    return run.source === "command" ? <span>Started by you</span> : null;
  return (
    <span className="flex min-w-0 items-center gap-1">
      <MessageSquare aria-hidden className="h-3.5 w-3.5 flex-none" />
      <span className="flex-none">Started by</span>
      {onOpenChat ? (
        <button
          type="button"
          onClick={onOpenChat}
          className={cn(
            "text-nx-ac2 inline-flex min-w-0 items-center gap-0.5 font-medium hover:underline",
            touch && "-my-[9px] min-h-[38px]"
          )}
        >
          <span className="truncate">{run.startedBy.name}</span>
          <ChevronRight aria-hidden className="h-3.5 w-3.5 flex-none" />
        </button>
      ) : (
        <span className="text-foreground truncate font-medium">
          {run.startedBy.name}
        </span>
      )}
    </span>
  );
}

/** The run's facts in a line: who, what code, where, how long, usually */
export function FactsLine({
  run,
  now,
  usual,
  extra,
  onOpenChat,
  touch,
  wrap,
}: {
  run: RunView;
  now: number;
  usual: UsualTime | null;
  /** A workflow's agent count */
  extra?: string | null;
  onOpenChat: (() => void) | null;
  touch: boolean;
  /** Touch: the facts wrap onto more lines */
  wrap?: boolean;
}) {
  const Machine = machineIcon(run.machine.id);
  const took = runDuration(run, now);
  const live = isLive(run.state);
  const facts = run.command;
  const code = facts
    ? codeLine(facts.codeFrom, facts.code, facts.state as JobState)
    : null;
  const parts: ReactNode[] = [];
  const by = <StartedBy run={run} onOpenChat={onOpenChat} touch={touch} />;
  if (run.trigger || run.startedBy || run.source === "command") parts.push(by);
  if (code) parts.push(<span className="truncate">{code}</span>);
  parts.push(
    <span className="flex min-w-0 items-center gap-1">
      <Machine aria-hidden className="h-3.5 w-3.5 flex-none" />
      <span className="truncate">
        {run.machine.name}
        {run.project ? ` · ${run.project.name}` : ""}
      </span>
    </span>
  );
  parts.push(
    <span className="truncate">
      {[
        took === null
          ? live
            ? durationCell(run, now)
            : null
          : run.state === "queued"
            ? // Nothing has run yet: the time is time spent waiting
              `Waiting for ${durationText(took)}`
            : `${durationText(took)}${live ? " so far" : ""}`,
        fullWhenText(run.startedAt, now),
      ]
        .filter(Boolean)
        .join(", ")}
    </span>
  );
  if (extra) parts.push(<span className="truncate">{extra}</span>);
  if (usual && live && run.state !== "queued")
    parts.push(
      <span className="truncate">
        {usualText(
          usual,
          run.source === "command" || run.source === "job"
            ? run.machine.name
            : null
        )}
      </span>
    );
  return (
    <div
      className={cn(
        "text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] flex min-w-0 items-center gap-x-3.5 gap-y-1 text-[13px]",
        wrap ? "flex-wrap" : "overflow-hidden whitespace-nowrap"
      )}
    >
      {parts.map((p, i) => (
        <span
          key={i}
          className={cn("flex min-w-0 items-center", !wrap && "flex-shrink")}
        >
          {p}
        </span>
      ))}
    </div>
  );
}

/** The page's own Back, where no column or sidebar holds one */
export function BackButton({ bar }: { bar: boolean }) {
  return (
    <button
      type="button"
      onClick={backPage}
      aria-label="Back to runs"
      className={cn(
        "text-muted-foreground hover:bg-accent active:bg-accent focus-visible:ring-ring grid flex-none place-items-center rounded-full focus-visible:ring-2 focus-visible:outline-none",
        bar ? "h-[30px] w-[30px] rounded-[8px]" : "-ml-2 h-[44px] w-[44px]"
      )}
    >
      <ChevronLeft className="h-5 w-5" />
    </button>
  );
}
