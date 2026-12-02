"use client";

import { Check, Pause, Slash, X } from "lucide-react";
import { runStateWord } from "@/lib/runs/format";
import type { RunState } from "@/lib/runs/types";
import { cn } from "@/lib/utils";

/**
 * A run's state as a round mark: a shape and a colour, and the word for a
 * screen reader. Passed a tick, failed a cross, waiting a pause, running a
 * turning ring (still with reduced motion), queued a dashed ring,
 * cancelled a slash
 */
export function RunMark({
  state,
  className,
}: {
  state: RunState;
  className?: string;
}) {
  const base = cn(
    "relative grid h-[18px] w-[18px] flex-none place-items-center rounded-full nx-desk:h-4 nx-desk:w-4",
    className
  );
  const icon = "h-[11px] w-[11px] nx-desk:h-[10px] nx-desk:w-[10px]";
  const word = <span className="sr-only">{runStateWord(state)}</span>;
  switch (state) {
    case "passed":
      return (
        <span className={cn(base, "bg-nx-ok-bg text-nx-ok")}>
          <Check aria-hidden className={icon} strokeWidth={3} />
          {word}
        </span>
      );
    case "failed":
      return (
        <span className={cn(base, "bg-nx-bad-bg text-nx-bad")}>
          <X aria-hidden className={icon} strokeWidth={3} />
          {word}
        </span>
      );
    case "waiting":
      return (
        <span className={cn(base, "bg-nx-warn-bg text-nx-warn")}>
          <Pause aria-hidden className={icon} strokeWidth={3} />
          {word}
        </span>
      );
    case "running":
      return (
        <span className={base}>
          <span
            aria-hidden
            className="border-nx-run-bg border-t-nx-run border-r-nx-run absolute inset-0 rounded-full border-2 motion-safe:animate-spin"
          />
          {word}
        </span>
      );
    case "queued":
      return (
        <span className={base}>
          <span
            aria-hidden
            className="border-nx-q absolute inset-0 rounded-full border-[1.5px] border-dashed"
          />
          {word}
        </span>
      );
    case "cancelled":
      return (
        <span className={cn(base, "bg-foreground/10 text-muted-foreground")}>
          <Slash aria-hidden className={icon} strokeWidth={3} />
          {word}
        </span>
      );
  }
}

const CHIP: Record<RunState, string> = {
  passed: "bg-nx-ok-bg text-nx-ok",
  failed: "bg-nx-bad-bg text-nx-bad",
  waiting: "bg-nx-warn-bg text-nx-warn",
  running: "bg-nx-run-bg text-nx-run",
  queued: "bg-foreground/10 text-muted-foreground",
  cancelled: "bg-foreground/10 text-muted-foreground",
};

/** The state in words on a tinted chip, the mark inside */
export function RunStateChip({ state }: { state: RunState }) {
  return (
    <span
      className={cn(
        "nx-desk:h-[22px] nx-desk:text-[length:var(--nx-fs-sm)] inline-flex h-[26px] flex-none items-center gap-1.5 rounded-full pr-2.5 pl-1 text-[13px] font-medium whitespace-nowrap",
        CHIP[state]
      )}
    >
      <RunMark state={state} className="bg-transparent" />
      <span aria-hidden>{runStateWord(state)}</span>
    </span>
  );
}
