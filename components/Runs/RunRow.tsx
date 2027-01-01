"use client";

import { Laptop, MessageSquare, Server, User, Zap } from "lucide-react";
import { HUB_TARGET } from "@/lib/machine-marker";
import {
  SOURCE_SHORT,
  SOURCE_WORD,
  durationText,
  runDuration,
  runStateWord,
  triggerText,
  whenText,
} from "@/lib/runs/format";
import type { RunView } from "@/lib/runs/types";
import { cn } from "@/lib/utils";
import { RunMark } from "./RunMark";

export const machineIcon = (id: string) =>
  id === HUB_TARGET ? Server : Laptop;

/** How long, or what it waits for: the duration column's words */
export function durationCell(run: RunView, now: number): string {
  if (run.state === "waiting") return "Waiting for you";
  if (run.state === "queued") return "Queued";
  const ms = runDuration(run, now);
  return ms === null ? "" : durationText(ms);
}

/** The owner started these from Runs themselves, never a chat */
const byYou = (run: RunView) =>
  run.source === "command" ||
  run.source === "research" ||
  run.source === "compare";

const from = (run: RunView) =>
  (run.trigger ? triggerText(run.trigger) : null) ??
  run.startedBy?.name ??
  // A command, research or a comparison the person started from Runs
  (byYou(run) ? "You" : "Not from a chat");

/**
 * One run in the list. Wide: the title and what started it, then the
 * machine, how long and when in columns (the machine folds into the meta
 * line when the list is narrow). Narrow: a card with one meta line
 */
export function RunRow({
  run,
  now,
  wide,
  flat,
  project,
  onOpen,
}: {
  run: RunView;
  now: number;
  wide: boolean;
  /** The compact desktop's flat rows; else cards */
  flat: boolean;
  /** Its project's name, where the group above doesn't already say it */
  project?: string;
  onOpen: (run: RunView) => void;
}) {
  const Machine = machineIcon(run.machine.id);
  const kind = SOURCE_SHORT[run.source];
  const took = durationCell(run, now);
  const when = whenText(run.startedAt, now);
  const label = `${run.title}, ${SOURCE_WORD[run.source]}, ${runStateWord(run.state)}, ${run.where}, ${when}`;
  const title = (
    <span className="flex min-w-0 items-baseline gap-1.5">
      <span className="min-w-0 truncate font-medium">{run.title}</span>
      {!run.title.toLowerCase().includes(kind.toLowerCase()) && (
        <span className="text-muted-foreground flex-none text-[length:max(0.85em,11px)] font-normal">
          {kind}
        </span>
      )}
    </span>
  );
  if (wide)
    return (
      <button
        type="button"
        onClick={() => onOpen(run)}
        aria-label={label}
        className={cn(
          "flex w-full min-w-0 items-center gap-3 text-left",
          flat
            ? "hover:bg-nx-b3 min-h-[44px] rounded-[8px] px-2.5 py-1.5 text-[length:var(--nx-fs)] focus-visible:outline-offset-[-2px]"
            : "bg-card hover:bg-accent min-h-[56px] rounded-2xl px-3.5 py-2 text-[15px]"
        )}
      >
        <RunMark state={run.state} />
        <span className="flex min-w-0 flex-[2.2] flex-col gap-0.5">
          {title}
          <span className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-[length:max(0.85em,11px)]">
            {/* Where it stands, the same words as its page */}
            <span className="max-w-[60%] flex-none truncate" title={run.where}>
              {run.where}
            </span>
            <span aria-hidden>·</span>
            {run.trigger?.kind === "you" ? (
              <User aria-hidden className="h-3 w-3 flex-none" />
            ) : run.trigger ? (
              <Zap aria-hidden className="h-3 w-3 flex-none" />
            ) : byYou(run) && !run.startedBy ? (
              // The person started it themselves, not a chat
              <User aria-hidden className="h-3 w-3 flex-none" />
            ) : (
              <MessageSquare aria-hidden className="h-3 w-3 flex-none" />
            )}
            <span className="truncate">{from(run)}</span>
            {project && (
              <span className="flex min-w-0 items-center gap-1.5">
                <span aria-hidden>·</span>
                <span className="truncate">{project}</span>
              </span>
            )}
            <span className="flex min-w-0 items-center gap-1.5 @min-[900px]:hidden">
              <span aria-hidden>·</span>
              <span className="truncate">{run.machine.name}</span>
            </span>
          </span>
        </span>
        <span className="text-muted-foreground hidden w-[120px] min-w-0 flex-none items-center gap-1.5 text-[length:max(0.85em,11px)] @min-[900px]:flex">
          <Machine aria-hidden className="h-3.5 w-3.5 flex-none" />
          <span className="truncate">{run.machine.name}</span>
        </span>
        <span
          className={cn(
            "w-[100px] flex-none truncate text-[length:max(0.85em,11px)] tabular-nums",
            run.state === "waiting" ? "text-nx-warn" : "text-muted-foreground"
          )}
        >
          {took}
        </span>
        <span className="text-muted-foreground w-[78px] flex-none truncate text-right text-[length:max(0.85em,11px)]">
          {when}
        </span>
      </button>
    );
  const meta = [run.machine.name, took, from(run), project]
    .filter(Boolean)
    .join(" · ");
  return (
    <button
      type="button"
      onClick={() => onOpen(run)}
      aria-label={label}
      className="bg-card active:bg-accent flex min-h-[56px] w-full min-w-0 items-center gap-3 rounded-2xl px-3.5 py-2.5 text-left text-[15px]"
    >
      <RunMark state={run.state} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        {title}
        <span className="text-foreground/80 truncate text-[13px]">
          {run.where}
        </span>
        <span className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-[13px]">
          <Machine aria-hidden className="h-3.5 w-3.5 flex-none" />
          <span className="truncate">{meta}</span>
        </span>
      </span>
      <span className="text-muted-foreground flex-none text-[13px]">
        {when}
      </span>
    </button>
  );
}
