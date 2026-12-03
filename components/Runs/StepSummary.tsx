"use client";

import { useState } from "react";
import { commandSentence } from "@/lib/commands/screen-text";
import { isLive } from "@/lib/runs/format";
import { usualText } from "@/lib/runs/history";
import type { RunPageData } from "@/lib/runs/page";
import { agentEndText, reportedText } from "@/lib/runs/screen";
import { progressWords } from "@/lib/pipelines/screen";
import type { StepProgress } from "@/lib/pipelines/types";
import type { RunStep } from "@/lib/runs/steps";
import type { RunSummary, SummaryQuote } from "@/lib/runs/summary";
import { cn } from "@/lib/utils";

export interface Jump {
  text: string;
  fromEnd: number;
  nonce: number;
}

const TEXT = "nx-desk:text-[length:var(--nx-fs)] text-[15px]";
const SMALL = "nx-desk:text-[length:var(--nx-fs-sm)] text-[13px]";
const LABEL =
  "text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] text-[13px] font-semibold";

/** Plain sentences, then text the step reported under its label */
function Said({
  sentences,
  text,
}: {
  sentences: string[];
  text?: { label: string; body: string } | null;
}) {
  const shown = reportedText(sentences, text);
  return (
    <>
      {sentences.map((s, i) => (
        <p key={i} className={cn(TEXT, "[overflow-wrap:anywhere]")}>
          {s}
        </p>
      ))}
      {shown && (
        <div className="flex min-w-0 flex-col gap-1">
          <span className={LABEL}>{shown.label}</span>
          {/* Text it reported: shown as text, never followed */}
          <p
            className={cn(
              "bg-nx-b1 border-border max-h-[40vh] overflow-y-auto rounded-[10px] border px-3 py-2 [overflow-wrap:anywhere] whitespace-pre-wrap",
              SMALL
            )}
          >
            {shown.body}
          </p>
        </div>
      )}
    </>
  );
}

function Quotes({
  quotes,
  onJump,
  touch,
}: {
  quotes: SummaryQuote[];
  onJump: ((text: string, fromEnd: number) => void) | null;
  touch: boolean;
}) {
  if (quotes.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="run-log nx-desk:text-[12.5px] overflow-x-hidden rounded-[8px] px-2.5 py-1.5 font-mono text-[13px] leading-[1.45] [overflow-wrap:anywhere] whitespace-pre-wrap">
        {quotes.map((q, i) => (
          <div key={i}>{q.text}</div>
        ))}
      </div>
      {onJump && (
        <button
          type="button"
          onClick={() => onJump(quotes[0].text, quotes[0].fromEnd)}
          className={cn(
            "text-nx-ac2 focus-visible:ring-ring self-start rounded px-1 font-medium hover:underline focus-visible:ring-2 focus-visible:outline-none",
            touch
              ? "min-h-[38px] text-[14px]"
              : "min-h-[26px] text-[length:var(--nx-fs-sm)]"
          )}
        >
          Show it in the log
        </button>
      )}
    </div>
  );
}

/** How a command ended: its headline, what was found, or its last lines */
function CommandEnd({
  summary,
  failed,
  onJump,
  touch,
}: {
  summary: RunSummary;
  failed: boolean;
  onJump: ((text: string, fromEnd: number) => void) | null;
  touch: boolean;
}) {
  return (
    <div className="bg-nx-b1 border-border flex min-w-0 flex-col gap-3 rounded-[10px] border px-3.5 py-3">
      <p
        className={cn(
          "nx-desk:text-[0.9375rem] text-[16px] leading-snug font-medium [overflow-wrap:anywhere]",
          failed && "text-nx-bad"
        )}
      >
        {summary.headline}
      </p>
      {summary.findings.map((f, i) => (
        <div key={i} className="flex min-w-0 flex-col gap-1.5">
          <p className={cn(TEXT, "[overflow-wrap:anywhere]")}>{f.text}</p>
          <Quotes quotes={f.quotes} onJump={onJump} touch={touch} />
        </div>
      ))}
      {summary.shape === null && summary.last.length > 0 && (
        <div className="flex min-w-0 flex-col gap-1.5">
          <p className={TEXT}>These are the last lines of its output:</p>
          <Quotes
            quotes={summary.last}
            onJump={
              onJump
                ? (_text, _from) => {
                    const end = summary.last[summary.last.length - 1];
                    onJump(end.text, end.fromEnd);
                  }
                : null
            }
            touch={touch}
          />
        </div>
      )}
      {summary.next && (
        <p className={cn("text-muted-foreground", TEXT)}>{summary.next}</p>
      )}
    </div>
  );
}

/** "Asked": a short one in full, a long one in one line with the whole on asking */
function Asked({ prompt }: { prompt: string }) {
  const [all, setAll] = useState(false);
  const long = prompt.length > 140 || prompt.includes("\n");
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className={LABEL}>Asked</span>
      <p
        className={cn(
          TEXT,
          "[overflow-wrap:anywhere]",
          all || !long ? "whitespace-pre-wrap" : "truncate"
        )}
      >
        {prompt}
      </p>
      {long && (
        <button
          type="button"
          aria-expanded={all}
          onClick={() => setAll(!all)}
          className="text-nx-ac2 nx-touch:min-h-[38px] self-start text-[13px] font-medium hover:underline"
        >
          {all ? "Show less" : "Show all"}
        </button>
      )}
    </div>
  );
}

const linkButton =
  "pill pill-secondary focus-visible:ring-ring self-start focus-visible:ring-2 focus-visible:outline-none";

/**
 * The plain summary of the picked step: what happened in a few true
 * sentences before any log, every word from what is stored
 */
export function StepSummary({
  data,
  step,
  now,
  touch,
  onJump,
  onOpenChat,
  onOpenAgent,
  onOpenJobChat,
  progress = null,
  pipelineStep = false,
}: {
  data: RunPageData;
  step: RunStep | null;
  now: number;
  touch: boolean;
  onJump: ((text: string, fromEnd: number) => void) | null;
  onOpenChat: (() => void) | null;
  onOpenAgent: ((agentId: string) => void) | null;
  onOpenJobChat: (() => void) | null;
  /** A pipeline's going step: what it is doing, in everyday words */
  progress?: StepProgress | null;
  /** A step of a pipeline run (its command is that step's own) */
  pipelineStep?: boolean;
}) {
  const { run } = data;
  const btn = touch
    ? "h-[38px] px-3.5 text-[14px]"
    : "h-[var(--nx-btn-sm)] px-3 text-[length:var(--nx-fs-sm)]";
  if (!step)
    return <p className={cn("text-muted-foreground", TEXT)}>Nothing ran.</p>;
  const pick = step.pick;
  const detail = data.steps[step.id];
  const facts = run.command;

  if (pick.kind === "command" && facts) {
    if (data.summary)
      return (
        <CommandEnd
          summary={data.summary}
          failed={run.state === "failed"}
          onJump={onJump}
          touch={touch}
        />
      );
    const live = isLive(run.state);
    // A step whose command is made and waits its turn on a busy machine
    // says so, not that it waits for the steps before it
    const turn =
      pipelineStep && step.state === "waiting" && facts.state === "queued";
    // A pipeline's going step says what it is doing, how long it usually
    // takes and what is next, in place of the command's own sentence
    const words =
      live && progress && step.state === "going" && facts.state === "running"
        ? progressWords(progress, now)
        : null;
    return (
      <div className="flex min-w-0 flex-col gap-2">
        <p className={cn(TEXT, "[overflow-wrap:anywhere]")}>
          {(step.state === "waiting" && !turn) || step.state === "skipped"
            ? step.state === "waiting"
              ? "It runs once the steps before it are done."
              : "It didn't run."
            : words
              ? words.doing
              : commandSentence(run.machine.name, facts, now)}
        </p>
        {words?.after && (
          <p className={cn("text-muted-foreground", TEXT)}>{words.after}</p>
        )}
        {live && facts.offline && run.state !== "queued" && (
          <p className={cn("text-muted-foreground", TEXT)}>
            The command keeps going there. Its output catches up here when the
            machine is back.
          </p>
        )}
        {live && data.usual && step.state === "going" && !words && (
          <p className={cn("text-muted-foreground", TEXT)}>
            {usualText(data.usual, run.machine.name)}
          </p>
        )}
      </div>
    );
  }

  if (pick.kind === "agent") {
    const prompt = detail?.prompt ?? null;
    const returned = detail?.text?.label === "What it returned";
    return (
      <div className="flex min-w-0 flex-col gap-3">
        {prompt && <Asked prompt={prompt} />}
        <div className="flex min-w-0 flex-col gap-1">
          <span className={LABEL}>How it ended</span>
          <p className={cn(TEXT, "[overflow-wrap:anywhere]")}>
            {agentEndText(step, now)}
          </p>
          {detail?.sentences.slice(1).map((s, i) => (
            <p key={i} className={cn("text-muted-foreground", SMALL)}>
              {s}
            </p>
          ))}
        </div>
        {detail?.text && <Said sentences={[]} text={detail.text} />}
        {returned && (
          <p className={cn("text-muted-foreground", SMALL)}>
            This is the start. Open its chat for all of it.
          </p>
        )}
        {onOpenAgent && (
          <button
            type="button"
            onClick={() => onOpenAgent(pick.agentId)}
            className={cn(linkButton, btn)}
          >
            Open its chat
          </button>
        )}
      </div>
    );
  }

  if (pick.kind === "stage") {
    const sentences = detail?.sentences.length
      ? detail.sentences
      : step.line
        ? [step.line]
        : [];
    const jobChat =
      (pick.stage === "work" || pick.stage === "question") && onOpenJobChat;
    return (
      <div className="flex min-w-0 flex-col gap-3">
        {sentences.length === 0 && !detail?.text ? (
          <p className={cn("text-muted-foreground", TEXT)}>
            {step.state === "waiting"
              ? "It hasn't started yet."
              : step.state === "skipped"
                ? "It didn't run."
                : "Nothing more was recorded about this step."}
          </p>
        ) : (
          <Said sentences={sentences} text={detail?.text} />
        )}
        {jobChat && (
          <button
            type="button"
            onClick={jobChat}
            className={cn(linkButton, btn)}
          >
            Open its chat
          </button>
        )}
      </div>
    );
  }

  // The run itself: a script, a background agent
  const sentences = detail?.sentences ?? (step.line ? [step.line] : []);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {sentences.length ? (
        <Said sentences={sentences} text={detail?.text} />
      ) : (
        <p className={cn("text-muted-foreground", TEXT)}>
          {isLive(run.state) ? "It is running." : "Nothing more was recorded."}
        </p>
      )}
      {onOpenChat && run.source !== "script" && run.source !== "agent" && (
        <button
          type="button"
          onClick={onOpenChat}
          className={cn(linkButton, btn)}
        >
          Open the chat
        </button>
      )}
    </div>
  );
}
