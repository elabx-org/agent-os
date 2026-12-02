"use client";

import { ChevronRight, Copy } from "lucide-react";
import { toast } from "sonner";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import {
  codeLine,
  commandSentence,
  skippedLine,
} from "@/lib/commands/screen-text";
import { limitWords } from "@/lib/commands/types";
import type { JobState } from "@/lib/jobs/types";
import { durationText, fullWhenText, isLive } from "@/lib/runs/format";
import type { CommandFacts as Facts, RunView } from "@/lib/runs/types";
import { cn } from "@/lib/utils";
import { RunStateChip } from "./RunMark";
import { machineIcon } from "./RunRow";

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </>
  );
}

/** The state first: its chip, then the sentence, larger */
export function CommandSummary({
  run,
  facts,
  now,
}: {
  run: RunView;
  facts: Facts;
  now: number;
}) {
  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
      <RunStateChip state={run.state} />
      <p
        className={cn(
          "nx-desk:text-[0.9375rem] text-[18px] leading-snug font-semibold [overflow-wrap:anywhere]",
          run.state === "failed" && "text-nx-bad"
        )}
      >
        {commandSentence(run.machine.name, facts, now)}
      </p>
      {facts.offline && isLive(run.state) && run.state !== "queued" && (
        <p className="text-muted-foreground nx-desk:text-[length:var(--nx-fs)] text-[14px]">
          The command keeps going there. Its output catches up here when the
          machine is back.
        </p>
      )}
    </div>
  );
}

/** What ran, where, on whose code, who started it, when and for how long */
export function CommandFactsList({
  run,
  facts,
  now,
  bar,
  onOpenChat,
}: {
  run: RunView;
  facts: Facts;
  now: number;
  bar: boolean;
  onOpenChat: (() => void) | null;
}) {
  const { copy } = useCopyToClipboard();
  const Machine = machineIcon(run.machine.id);
  const skipped = skippedLine(facts.code);
  const until = run.endedAt ?? (isLive(run.state) ? now : null);
  const took =
    facts.startedAt === null || until === null
      ? null
      : Math.max(0, until - facts.startedAt);
  const copyCommand = async () => {
    const ok = await copy(facts.command);
    if (ok) toast.success("Copied the command");
    else toast.error("Couldn't copy. Select the text instead.");
  };
  return (
    <dl className="nx-desk:gap-y-2 nx-desk:text-[length:var(--nx-fs)] grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-[15px]">
      <Field label="What">
        <div className="flex min-w-0 flex-col items-start gap-1.5">
          {/* Code stays in code letters, on the page's own light surface */}
          <pre className="bg-nx-b1 border-border nx-desk:text-[length:var(--nx-fs-sm)] max-h-[40vh] w-full min-w-0 overflow-x-hidden overflow-y-auto rounded-[10px] border px-3 py-2 font-mono text-[13px] [overflow-wrap:anywhere] whitespace-pre-wrap">
            {facts.command}
          </pre>
          <button
            type="button"
            onClick={() => void copyCommand()}
            className={cn(
              "pill pill-secondary focus-visible:ring-ring flex items-center gap-1.5 focus-visible:ring-2 focus-visible:outline-none",
              bar
                ? "h-[var(--nx-btn-sm)] px-3 text-[length:var(--nx-fs-sm)]"
                : "h-[38px] px-3.5 text-[14px]"
            )}
          >
            <Copy aria-hidden className="h-3.5 w-3.5" />
            Copy
          </button>
        </div>
      </Field>
      <Field label="Where">
        <span className="inline-flex max-w-full items-center gap-1.5">
          <Machine
            aria-hidden
            className="text-muted-foreground h-3.5 w-3.5 flex-none"
          />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {run.machine.name}
            {run.project ? ` · ${run.project.name}` : ""}
          </span>
        </span>
      </Field>
      <Field label="Code">
        <span className="flex flex-col">
          <span>
            {codeLine(facts.codeFrom, facts.code, facts.state as JobState)}
          </span>
          {facts.codeFrom && (
            <span className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] text-[13px]">
              {facts.codeFrom.kind === "project" ? "Project" : "Chat"}:{" "}
              {facts.codeFrom.name}
            </span>
          )}
          {skipped && (
            <span className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] text-[13px]">
              {skipped}
            </span>
          )}
        </span>
      </Field>
      <Field label="Started by">
        {run.startedBy ? (
          onOpenChat ? (
            <button
              type="button"
              onClick={onOpenChat}
              className={cn(
                "text-nx-ac2 inline-flex max-w-full items-center gap-0.5 text-left font-medium hover:underline",
                !bar && "-my-[7px] min-h-[38px]"
              )}
            >
              <span className="truncate">{run.startedBy.name}</span>
              <ChevronRight aria-hidden className="h-3.5 w-3.5 flex-none" />
            </button>
          ) : (
            run.startedBy.name
          )
        ) : (
          "You"
        )}
      </Field>
      <Field label="When">{fullWhenText(run.startedAt, now)}</Field>
      <Field label="How long">
        {took === null
          ? run.state === "queued"
            ? "Not started yet"
            : "Not known"
          : `${durationText(took)}${isLive(run.state) ? " so far" : ""}`}
      </Field>
      <Field label="Time limit">{limitWords(facts.limitMs)}</Field>
    </dl>
  );
}
