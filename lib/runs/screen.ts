/**
 * The run page's own small decisions, kept pure so they are tested: which
 * tabs a run has, a step's words, whether its failure can go to its chat
 * and what that note says, which actions the touch bar keeps, and which
 * links open a run. Client-safe: type imports and pure helpers only.
 */

import { isKeptFileView } from "../commands/keep";
import type { FailureDraftInput } from "./draft";
import { durationText } from "./format";
import { parseMachineRunId } from "./machine-workflows";
import type { RunPageData } from "./page";
import { failedStepData } from "./pipeline-steps";
import {
  flatSteps,
  stepDuration,
  stepWord,
  tokensText,
  type RunStep,
} from "./steps";

export type PanelTab = "summary" | "log" | "kept" | "changes";

/** Which tabs a run's page has, in order, with their labels */
export function panelTabs(
  data: Pick<RunPageData, "run" | "logKind" | "kept" | "changes">
): { id: PanelTab; label: string }[] {
  const tabs: { id: PanelTab; label: string }[] = [
    { id: "summary", label: "Summary" },
  ];
  const { run } = data;
  if (run.source === "command" || run.source === "workflow" || data.logKind)
    tabs.push({ id: "log", label: "Log" });
  const kept = data.kept;
  if (
    run.source === "command" &&
    kept &&
    (kept.asked.length > 0 || kept.state !== "none")
  ) {
    const n = kept.items.filter(isKeptFileView).length;
    tabs.push({ id: "kept", label: n > 0 ? `Kept files ${n}` : "Kept files" });
  }
  if (run.source === "job" && data.changes)
    tabs.push({ id: "changes", label: "Changes" });
  return tabs;
}

/** "Failed · 48s", "Running · 1m 09s", "Passed · 3m 12s · 135k tokens", "Skipped" */
export function stepMeta(step: RunStep, now: number): string {
  const took = stepDuration(step, now);
  // A pipeline step kept from an earlier run ("run again from") says so
  const kept = step.line ? KEPT_LINE.exec(step.line) : null;
  if (step.state === "passed" && kept) return `Passed · Kept from #${kept[1]}`;
  return [
    stepWord(step),
    took === null ? null : durationText(took),
    step.tokens ? tokensText(step.tokens) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** lib/pipelines/rules.ts carriedLine, as the server words it */
const KEPT_LINE = /^Kept from #(\d{1,9})\. It doesn't run again\.$/;

/** What a screen reader says for a step: "Unit tests, Failed, 48s" */
export function stepLabel(step: RunStep, now: number): string {
  return `${step.name}, ${stepMeta(step, now).replace(/ · /g, ", ")}`;
}

/** A workflow agent's end in a sentence, from its state, times and tokens */
export function agentEndText(step: RunStep, now: number): string {
  const took = stepDuration(step, now);
  const t = took === null ? null : durationText(took);
  const tokens = step.tokens ? `, ${tokensText(step.tokens)}` : "";
  switch (step.state) {
    case "passed":
      return t ? `Finished in ${t}${tokens}.` : `Finished${tokens}.`;
    case "failed":
      return t ? `Failed after ${t}${tokens}.` : `Failed${tokens}.`;
    case "going":
      return t ? `Running, ${t} so far${tokens}.` : `Running${tokens}.`;
    case "cancelled":
      return t
        ? `Stopped after ${t}${tokens}, before it finished.`
        : `Stopped before it finished${tokens}.`;
    default:
      return "It didn't run.";
  }
}

/** The failure note's facts, from what the page holds */
export function draftInput(
  data: Pick<RunPageData, "run" | "summary" | "tail" | "steps" | "graph"> &
    Partial<Pick<RunPageData, "pipeline">>
): FailureDraftInput | null {
  const { run } = data;
  const base = {
    title: run.title,
    machine: run.machine.name,
    sourceId: run.sourceId,
    where: run.where,
  };
  if (run.source === "command")
    return {
      ...base,
      kind: "command",
      headline: data.summary?.headline ?? null,
      findings: data.summary?.findings ?? [],
      tail: data.tail,
    };
  if (run.source === "job") {
    const work = data.steps.work?.text;
    return { ...base, kind: "job", error: work?.body ?? null };
  }
  if (run.source === "workflow") {
    const agents = flatSteps(data.graph)
      .filter((s) => s.state === "failed")
      .map((s) => {
        const text = data.steps[s.id]?.text;
        return {
          label: s.name,
          error: text?.label === "Its error" ? text.body : null,
        };
      });
    return { ...base, kind: "workflow", agents };
  }
  // A pipeline: the failed step's own command, named as that step
  if (run.source === "pipeline") {
    const step = failedStepData(data);
    const at = data.pipeline?.facts.failedStep;
    const name =
      at !== null && at !== undefined
        ? data.pipeline?.facts.steps[at]?.name
        : undefined;
    const input = step ? draftInput(step) : null;
    return input && name ? { ...input, title: `${run.title}, ${name}` } : input;
  }
  return null;
}

/**
 * Whether "Send the failure to the chat" is offered: a failed command, job
 * or workflow, started by a chat on this server that is still here.
 * "gone": it was, but that chat is no longer here (the page says so)
 */
export function failureChoice({
  data,
  sessionIds,
  onHub,
}: {
  data: Pick<RunPageData, "run" | "session">;
  /** The chats on this server the page knows */
  sessionIds: readonly string[];
  /** The tab looks at this server, not a linked machine */
  onHub: boolean;
}): "send" | "gone" | null {
  const { run } = data;
  if (run.state !== "failed" || !run.startedBy) return null;
  if (
    run.source !== "command" &&
    run.source !== "job" &&
    run.source !== "workflow" &&
    run.source !== "pipeline"
  )
    return null;
  if (!onHub) return null;
  // A linked machine's workflow: its chat is there, not here
  if (parseMachineRunId(run.id)) return null;
  if (!sessionIds.includes(run.startedBy.sessionId)) return "gone";
  if (data.session && !data.session.exists) return "gone";
  return "send";
}

const FOOT_RANK: Record<string, number> = {
  send: 0,
  cancel: 1,
  again: 2,
  open: 3,
};

/**
 * The touch bar's buttons: at most two, in one row, the primary last (on
 * the right, or on its own line at the foot when they don't fit side by
 * side). "Open the chat" gives way first when the meta line has the chat
 */
export function footActions<T extends { id: string; tone?: string }>(
  buttons: T[],
  { openInMeta = false }: { openInMeta?: boolean } = {}
): T[] {
  let pool = [...buttons].sort(
    (a, b) => (FOOT_RANK[a.id] ?? 9) - (FOOT_RANK[b.id] ?? 9)
  );
  // The meta line has the chat: "Open the chat" stays only when it is all there is
  if (pool.length > 1 && openInMeta) pool = pool.filter((b) => b.id !== "open");
  return pool
    .slice(0, 2)
    .sort(
      (a, b) => (a.tone === "primary" ? 1 : 0) - (b.tone === "primary" ? 1 : 0)
    );
}

/** A RunView id as a notification's link carries it, each kind its own pattern */
const RUN_LINK =
  /^(?:command:cmd_[0-9a-f]{12}|job:job_[0-9a-f]{12}|script:sr_[a-z0-9]{1,64}|agent:[\w-]{1,100}|workflow:[\w-]{1,100}:wf_[\w-]{1,64}|pipeline:pl_[0-9a-f]{12}|ask:ask_[0-9a-f]{12})$/;

export const isRunLink = (id: string | null | undefined): id is string =>
  typeof id === "string" && id.length <= 300 && RUN_LINK.test(id);

/**
 * The text a step reported, unless a sentence above it already says the
 * same thing (a job that failed before it ran reports its own error)
 */
export function reportedText(
  sentences: string[],
  text: { label: string; body: string } | null | undefined
): { label: string; body: string } | null {
  if (!text) return null;
  const body = text.body.trim().replace(/\s+/g, " ");
  if (!body) return null;
  const same = sentences.some((s) => s.trim().replace(/\s+/g, " ") === body);
  return same ? null : text;
}
