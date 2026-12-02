/**
 * The run page's step model: a run is columns left to right, each column
 * one or more steps (several ran side by side), each step a name, a state,
 * its times, one plain line and what picking it shows. Mapped from what
 * each kind of run already records, nothing invented: where a row or file
 * doesn't say, a step says less (no time, no line). The where-it-stands
 * words come from here only, so the list, the page, the chat's run card
 * and a notification never disagree. Client-safe and pure.
 *
 * The frame saved pipelines will fill: a pipeline is more columns of
 * `command` steps, each pointing at its own command run.
 */

import type { WorkflowInfo } from "../claude-workflows";
import type { Job, JobCode, JobState } from "../jobs/types";
import { tookText } from "../jobs/types";
import { HERE, commandResultText } from "../commands/types";
import type { RunState } from "./types";

export const STEP_STATES = [
  "waiting",
  "going",
  "passed",
  "failed",
  "cancelled",
  "skipped",
] as const;
export type StepState = (typeof STEP_STATES)[number];

export type CommandStage = "queue" | "send" | "setup" | "run";
export const COMMAND_STAGES: readonly CommandStage[] = [
  "queue",
  "send",
  "setup",
  "run",
];
export const isCommandStage = (v: unknown): v is CommandStage =>
  COMMAND_STAGES.includes(v as CommandStage);

export type StepPick =
  /** A command's summary, log and kept files */
  | { kind: "command"; runId: string }
  /** A stage's own facts */
  | {
      kind: "stage";
      stage:
        | "queue"
        | "send"
        | "setup"
        | "ready"
        | "work"
        | "question"
        | "changes";
    }
  /** A workflow agent */
  | { kind: "agent"; sessionId: string; agentId: string }
  /** The run itself (a script, a background agent) */
  | { kind: "run" };

export interface RunStep {
  /** Stable in its run */
  id: string;
  /** Shown as text, at most 120 characters */
  name: string;
  state: StepState;
  /** Epoch ms; null: not stored */
  startedAt: number | null;
  /** Null while going or when not stored */
  endedAt: number | null;
  /** One plain line, at most 200 characters */
  line: string | null;
  /** A workflow agent's tokens, when known */
  tokens?: number | null;
  pick: StepPick;
}

export interface RunColumn {
  id: string;
  /** A phase's title; null for the unnamed stages of a command or a job */
  name: string | null;
  steps: RunStep[];
  /** What an empty column says in place of steps */
  note?: string | null;
}

export interface RunGraph {
  columns: RunColumn[];
  /** The step to pick first: the failed one, else the going one, else the last that ran */
  current: string | null;
  /** Where it stands, in words */
  where: string;
  /** Columns fully passed */
  done: number;
  total: number;
}

const NAME_MAX = 120;
const LINE_MAX = 200;

const clipTo = (text: string, max: number) => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
};
const name = (text: string) => clipTo(text, NAME_MAX) || "Step";
const line = (text: string | null | undefined): string | null =>
  text && text.trim() ? clipTo(text, LINE_MAX) : null;
const firstLine = (text: string | null | undefined): string | null =>
  line(
    text
      ?.split("\n")
      .map((l) => l.trim())
      .find(Boolean)
  );

/** How long a step took, or has taken so far; null when a time isn't stored */
export function stepDuration(s: RunStep, now: number): number | null {
  if (s.startedAt === null) return null;
  if (s.state === "going") return Math.max(0, now - s.startedAt);
  if (s.endedAt === null) return null;
  return Math.max(0, s.endedAt - s.startedAt);
}

export function stepStateWord(s: StepState): string {
  switch (s) {
    case "waiting":
      return "Waiting";
    case "going":
      return "Running";
    case "passed":
      return "Passed";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    case "skipped":
      return "Skipped";
  }
}

/**
 * A step's state in words, by what the step is: a going wait is waiting,
 * not running ("Waiting its turn", "Waiting for you", "Sending")
 */
export function stepWord(s: RunStep): string {
  if (s.state === "going" && s.pick.kind === "stage") {
    switch (s.pick.stage) {
      case "queue":
        return "Waiting its turn";
      case "question":
        return "Waiting for you";
      case "send":
        return "Sending";
      case "setup":
        return "Setting up";
    }
  }
  return stepStateWord(s.state);
}

/** Every step in column order, top to bottom: the keyboard's and the narrow list's order */
export function flatSteps(g: Pick<RunGraph, "columns">): RunStep[] {
  return g.columns.flatMap((c) => c.steps);
}

export function findStep(
  g: Pick<RunGraph, "columns">,
  id: string | null
): RunStep | null {
  if (!id) return null;
  return flatSteps(g).find((s) => s.id === id) ?? null;
}

/** The first step to show: failed, else going, else the last that ran */
function currentOf(columns: RunColumn[]): string | null {
  const steps = columns.flatMap((c) => c.steps);
  return (
    steps.find((s) => s.state === "failed")?.id ??
    steps.find((s) => s.state === "going")?.id ??
    [...steps]
      .reverse()
      .find((s) => s.state === "passed" || s.state === "cancelled")?.id ??
    steps[0]?.id ??
    null
  );
}

const doneCount = (columns: RunColumn[]) =>
  columns.filter(
    (c) => c.steps.length > 0 && c.steps.every((s) => s.state === "passed")
  ).length;

function graph(columns: RunColumn[], where: string): RunGraph {
  return {
    columns,
    current: currentOf(columns),
    where,
    done: doneCount(columns),
    total: columns.length,
  };
}

const single = (id: string, step: RunStep): RunColumn => ({
  id,
  name: null,
  steps: [step],
});

// ---- command runs ----

export interface CommandStepInput {
  id: string;
  title: string;
  state: JobState;
  endReason: string | null;
  exitCode: number | null;
  error: string | null;
  step: string | null;
  machineId: string;
  machineName: string;
  offline: boolean;
  ahead: number;
  createdAt: number;
  sentAt: number | null;
  setupAt: number | null;
  startedAt: number | null;
  endedAt: number | null;
  endStage: CommandStage | null;
  code: JobCode | null;
  limitMs: number;
}

const SETTING_UP = "Setting up on ";
const HERE_SETUP_STEPS = ["Setting up its folder", "Starting"];
const isOverState = (s: JobState) =>
  s === "done" || s === "failed" || s === "stopped";

/** The stage a command run is at now, or ended at; null: an older row that doesn't say */
export function stageOf(
  c: Pick<
    CommandStepInput,
    "state" | "setupAt" | "step" | "startedAt" | "endStage" | "machineId"
  >
): CommandStage | null {
  switch (c.state) {
    case "queued":
      return "queue";
    case "sending":
      if (
        c.setupAt ||
        c.step?.startsWith(SETTING_UP) ||
        (c.machineId === HERE && HERE_SETUP_STEPS.includes(c.step ?? ""))
      )
        return "setup";
      return "send";
    case "running":
    case "waiting":
      return "run";
    default:
      return c.endStage ?? (c.startedAt ? "run" : null);
  }
}

const stageNames = (c: Pick<CommandStepInput, "machineId" | "machineName">) =>
  ({
    queue: "Wait its turn",
    send: c.machineId === HERE ? "Get the code ready" : "Send the code",
    setup:
      c.machineId === HERE ? "Set up the copy" : `Set up on ${c.machineName}`,
  }) as const;

function codeFacts(code: JobCode | null): string | null {
  if (!code) return null;
  const at = code.head ? `Commit ${code.head.slice(0, 7)}` : "The code";
  if (code.unsaved <= 0) return at;
  return `${at} with ${code.unsaved} unsaved ${code.unsaved === 1 ? "file" : "files"}`;
}

const resultOf = (c: CommandStepInput, now: number) =>
  commandResultText(
    {
      state: c.state,
      endReason: c.endReason as never,
      exitCode: c.exitCode,
      error: c.error,
      step: c.step,
      machineName: c.machineName,
      machineId: c.machineId,
      ahead: c.ahead,
      offline: c.offline,
      limitMs: c.limitMs,
      createdAt: c.createdAt,
      startedAt: c.startedAt,
      endedAt: c.endedAt,
    },
    now
  );

export function commandGraph(c: CommandStepInput, now: number): RunGraph {
  const names = stageNames(c);
  const over = isOverState(c.state);
  const stage = stageOf(c);
  const endWord: StepState = c.state === "stopped" ? "cancelled" : "failed";
  const title = name(c.title || "Command");
  const runStep = (state: StepState): RunStep => ({
    id: `cmd:${c.id}`,
    name: title,
    state,
    startedAt: c.startedAt,
    endedAt: state === "going" ? null : c.startedAt ? c.endedAt : null,
    line: line(resultOf(c, now)),
    pick: { kind: "command", runId: c.id },
  });

  // An older row that ended before it ran and doesn't say where: one step
  if (over && stage === null) {
    return graph(
      [
        single("ready", {
          id: "ready",
          name: "Get ready",
          state: endWord,
          startedAt: c.createdAt,
          endedAt: c.endedAt,
          line: line(c.error),
          pick: { kind: "stage", stage: "ready" },
        }),
        single("run", runStep("skipped")),
      ],
      commandWhere(c, null)
    );
  }

  const at = COMMAND_STAGES.indexOf(stage ?? "run");
  // An older row that left the queue: its stage times weren't stored
  const old = c.sentAt === null && at > 0;
  const stateAt = (i: number): StepState => {
    if (c.state === "done") return "passed";
    if (!over) return i < at ? "passed" : i === at ? "going" : "waiting";
    return i < at ? "passed" : i === at ? endWord : "skipped";
  };
  const ends = [
    c.sentAt ?? c.setupAt ?? c.startedAt,
    c.setupAt ?? c.startedAt,
    c.startedAt,
  ];
  const stageStep = (
    i: 0 | 1 | 2,
    id: "queue" | "send" | "setup",
    starts: number | null
  ): RunStep => {
    const state = stateAt(i);
    const endedHere = over && i === at;
    let lineText: string | null = null;
    if (state === "going") {
      lineText =
        i === 0 ? resultOf(c, now) : c.offline ? resultOf(c, now) : c.step;
    } else if (endedHere && state === "failed") lineText = c.error;
    else if (id === "send" && state === "passed") lineText = codeFacts(c.code);
    const startedAt = old && i > 0 ? null : starts;
    const endedAt =
      state === "going" || state === "waiting" || state === "skipped"
        ? null
        : old
          ? null
          : endedHere
            ? c.endedAt
            : ends[i];
    return {
      id,
      name: names[id],
      state,
      startedAt: state === "waiting" || state === "skipped" ? null : startedAt,
      endedAt,
      line: line(lineText),
      pick: { kind: "stage", stage: id },
    };
  };
  const columns = [
    single("queue", stageStep(0, "queue", c.createdAt)),
    single("send", stageStep(1, "send", c.sentAt)),
    single("setup", stageStep(2, "setup", c.setupAt)),
    single("run", runStep(stateAt(3))),
  ];
  return graph(columns, commandWhere(c, stage));
}

/** Where a command run stands, in words */
export function commandWhere(
  c: Pick<
    CommandStepInput,
    | "state"
    | "endReason"
    | "machineId"
    | "machineName"
    | "offline"
    | "title"
    | "startedAt"
  >,
  stage: CommandStage | null
): string {
  const m = c.machineName;
  const here = c.machineId === HERE;
  const title = name(c.title || "Command");
  switch (c.state) {
    case "queued":
      return c.offline
        ? `Waiting for ${m} to come back online`
        : `Waiting its turn on ${m}`;
    case "sending":
      if (c.offline) return `Waiting for ${m} to come back online`;
      if (stage === "setup")
        return here ? "Setting up the copy" : `Setting up on ${m}`;
      return here ? "Getting the code ready" : `Sending the code to ${m}`;
    case "running":
    case "waiting":
      return c.offline
        ? `Running on ${m}, which went offline`
        : `Running on ${m}`;
    case "done":
      return "Passed";
    case "stopped": {
      if (c.endReason === "switch_off")
        return `Cancelled: commands were turned off for ${m}`;
      if (c.endReason === "runs_off") return "Cancelled: Runs was turned off";
      if (!c.startedAt) return "Cancelled before it started";
      return `Cancelled at ${title}`;
    }
    case "failed": {
      if (stage === null) return "Failed before it started";
      if (stage !== "run") {
        const names = stageNames(c);
        return `Failed at ${names[stage]}`;
      }
      switch (c.endReason) {
        case "timeout":
          return `Timed out at ${title}`;
        case "signal":
          return "Stopped from outside AgentOS";
        case "lost":
          return "AgentOS lost track of it";
        default:
          return `Failed at ${title}`;
      }
    }
  }
}

// ---- jobs ----

export type JobStepInput = Pick<
  Job,
  | "id"
  | "title"
  | "state"
  | "step"
  | "question"
  | "jobSession"
  | "result"
  | "changed"
  | "patch"
  | "error"
  | "machineName"
  | "createdAt"
  | "startedAt"
  | "endedAt"
  | "ahead"
> & {
  sentAt: number | null;
  /** The patch is there to bring in (a path on the hub, or just whether) */
  patch: string | boolean | null;
};

/** Whether the job's session began its work, and when */
function workStart(j: JobStepInput): { began: boolean; at: number | null } {
  if (j.state === "running" || j.state === "waiting" || j.state === "done") {
    // Before migration 60 its start was overwritten when it began to work
    return { began: true, at: j.startedAt };
  }
  if (j.sentAt !== null && j.startedAt !== null && j.startedAt !== j.sentAt) {
    return { began: true, at: j.startedAt };
  }
  return { began: false, at: null };
}

export function jobGraph(j: JobStepInput, now: number): RunGraph {
  void now;
  const over = isOverState(j.state);
  const work = workStart(j);
  const endWord: StepState = j.state === "stopped" ? "cancelled" : "failed";
  // An older row that ended before its work began: where isn't known
  const old = j.sentAt === null && j.startedAt !== null && !work.began && over;
  const sent = j.sentAt ?? (j.state === "sending" ? j.startedAt : null);

  const queueState: StepState =
    j.state === "queued"
      ? "going"
      : over && !old && sent === null && !work.began
        ? endWord
        : "passed";
  const queue: RunStep = {
    id: "queue",
    name: "Wait its turn",
    state: queueState,
    startedAt: j.createdAt,
    endedAt:
      queueState === "going"
        ? null
        : queueState === "passed"
          ? (sent ?? null)
          : j.endedAt,
    line:
      queueState === "going"
        ? line(
            j.ahead > 0
              ? `Waiting its turn on ${j.machineName}. ${j.ahead} ${j.ahead === 1 ? "job is" : "jobs are"} ahead of it.`
              : `Waiting its turn on ${j.machineName}`
          )
        : queueState === "failed"
          ? line(j.error)
          : null,
    pick: { kind: "stage", stage: "queue" },
  };

  let sendState: StepState;
  if (j.state === "queued") sendState = "waiting";
  else if (j.state === "sending") sendState = "going";
  else if (work.began) sendState = "passed";
  else if (over && sent !== null) sendState = endWord;
  else sendState = "skipped";
  const send: RunStep = {
    id: "send",
    name: "Send the code",
    state: sendState,
    startedAt: sendState === "waiting" || sendState === "skipped" ? null : sent,
    endedAt:
      sendState === "passed"
        ? sent !== null && work.at !== null
          ? work.at
          : null
        : sendState === "failed" || sendState === "cancelled"
          ? j.endedAt
          : null,
    line:
      sendState === "going"
        ? line(j.step)
        : sendState === "failed"
          ? line(j.error)
          : null,
    pick: { kind: "stage", stage: "send" },
  };

  let workState: StepState;
  if (j.state === "running" || j.state === "waiting") workState = "going";
  else if (j.state === "done") workState = "passed";
  else if (over && (work.began || old)) workState = endWord;
  else if (over) workState = "skipped";
  else workState = "waiting";
  const workStep: RunStep = {
    id: "work",
    name: "Do the task",
    state: workState,
    startedAt:
      workState === "waiting" || workState === "skipped" || old
        ? null
        : work.at,
    endedAt:
      workState === "passed" ||
      workState === "failed" ||
      workState === "cancelled"
        ? old
          ? null
          : j.endedAt
        : null,
    line:
      workState === "going"
        ? j.state === "waiting"
          ? "Waiting for your answer"
          : line(j.step)
        : workState === "passed"
          ? firstLine(j.result)
          : workState === "failed"
            ? firstLine(j.error)
            : null,
    pick: { kind: "stage", stage: "work" },
  };

  // An older row that ended before its work began, as far as it says: its
  // send and its work are one step, so neither is blamed (as a command's
  // older rows are drawn with one Get ready step)
  const columns: RunColumn[] = old
    ? [
        single("queue", queue),
        single("ready", {
          ...workStep,
          id: "ready",
          name: "Send the code and do the task",
        }),
      ]
    : [single("queue", queue), single("send", send), single("work", workStep)];
  if (j.state === "waiting") {
    columns.push(
      single("question", {
        id: "question",
        name: "Your answer",
        state: "going",
        startedAt: null,
        endedAt: null,
        line: firstLine(j.question) ?? "It asks you something",
        pick: { kind: "stage", stage: "question" },
      })
    );
  }
  if (over) {
    let state: StepState = "skipped";
    let text: string | null = null;
    if (j.state === "done") {
      if (j.changed?.tooBig) {
        state = "failed";
        text = "Its changes were too large to bring back";
      } else if (j.changed && j.changed.files.length > 0) {
        state = "passed";
        text = changesLine(j.changed);
        if (j.patch) text = `${text}. Ready to bring in`;
      } else {
        state = "passed";
        text = "It changed nothing";
      }
    }
    columns.push(
      single("changes", {
        id: "changes",
        name: "Bring back its changes",
        state,
        startedAt: null,
        endedAt: null,
        line: line(text),
        pick: { kind: "stage", stage: "changes" },
      })
    );
  }
  const g = graph(columns, "");
  // Waiting on a question: that is what to look at first
  if (j.state === "waiting") g.current = "question";
  g.where = jobWhere(j, g);
  return g;
}

/** "3 files changed, +12 −4" */
export function changesLine(changed: NonNullable<Job["changed"]>): string {
  const files = changed.files.length + changed.more;
  const added = changed.files.reduce((n, f) => n + f.added, 0);
  const removed = changed.files.reduce((n, f) => n + f.removed, 0);
  return `${files} ${files === 1 ? "file" : "files"} changed, +${added} −${removed}`;
}

export function jobWhere(
  j: Pick<JobStepInput, "state" | "machineName" | "changed">,
  g: Pick<RunGraph, "columns">
): string {
  const m = j.machineName;
  switch (j.state) {
    case "queued":
      return `Waiting its turn on ${m}`;
    case "sending":
      return `Sending the code to ${m}`;
    case "running":
      return `Working on ${m}`;
    case "waiting":
      return `Waiting for your answer on ${m}`;
    case "done": {
      const n = j.changed ? j.changed.files.length + j.changed.more : 0;
      return n > 0
        ? `Done, ${n} ${n === 1 ? "file" : "files"} changed`
        : "Done, nothing changed";
    }
    case "stopped":
      return "Cancelled";
    case "failed": {
      const failed = flatSteps(g).find((s) => s.state === "failed");
      // An older row doesn't say which stage it was
      return failed && failed.id !== "ready"
        ? `Failed at ${failed.name}`
        : "Failed";
    }
  }
}

// ---- workflows ----

export type AgentStepState = "going" | "passed" | "failed" | "cancelled";

/** One agent of a workflow run, as its files say */
export interface WorkflowAgentDetail {
  agentId: string;
  label: string;
  phase: string | null;
  state: AgentStepState;
  startedAt: number | null;
  endedAt: number | null;
  tokens: number | null;
  model: string | null;
  /** What it was asked, its start */
  prompt: string | null;
  /** The start of what it returned */
  result: string | null;
  error: string | null;
}

/** A workflow run in full, as its files say */
export interface WorkflowDetail {
  runId: string;
  name: string;
  status: WorkflowInfo["status"];
  /** Declared phases, in order */
  phases: string[];
  agents: WorkflowAgentDetail[];
  /** The run's own narrator lines; null while it runs or when there are none */
  notes: string[] | null;
  startedAt: number | null;
  endedAt: number | null;
  durationMs: number | null;
}

/** A light detail from the list's own read: states and tokens, no times */
export function detailFromInfo(info: WorkflowInfo): WorkflowDetail {
  const live = info.status === "running";
  const startedAt = Date.parse(info.startedAt);
  const updatedAt = Date.parse(info.updatedAt);
  return {
    runId: info.runId,
    name: info.name,
    status: info.status,
    phases: info.phases,
    agents: info.agents.map((a) => ({
      agentId: a.agentId,
      label: a.label,
      phase: a.phase,
      state:
        a.status === "done"
          ? "passed"
          : live && a.status === "running"
            ? "going"
            : "cancelled",
      startedAt: null,
      endedAt: null,
      tokens: a.tokens,
      model: a.model,
      prompt: null,
      result: null,
      error: null,
    })),
    notes: null,
    startedAt: Number.isFinite(startedAt) ? startedAt : null,
    endedAt: !live && Number.isFinite(updatedAt) ? updatedAt : null,
    durationMs: null,
  };
}

/** "135k tokens", "980 tokens", "1.2M tokens" */
export function tokensText(n: number): string {
  if (n >= 1_000_000)
    return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M tokens`;
  if (n >= 1000) return `${Math.round(n / 1000)}k tokens`;
  return `${n} tokens`;
}

const OTHER = "Other";

export function workflowGraph(
  d: WorkflowDetail,
  sessionId: string,
  now: number
): RunGraph {
  void now;
  const live = d.status === "running";
  const order: string[] = [];
  for (const p of d.phases) if (p && !order.includes(p)) order.push(p);
  for (const a of d.agents) {
    const p = a.phase || OTHER;
    if (!order.includes(p)) order.push(p);
  }
  const columns: RunColumn[] = order.map((phase, i) => {
    const steps = d.agents
      .filter((a) => (a.phase || OTHER) === phase)
      .map((a): RunStep => {
        const took =
          a.startedAt !== null && a.endedAt !== null
            ? tookText(Math.max(0, a.endedAt - a.startedAt))
            : null;
        const meta = [took, a.tokens ? tokensText(a.tokens) : null]
          .filter(Boolean)
          .join(", ");
        return {
          id: `agent:${a.agentId}`,
          name: name(a.label || "Agent"),
          state: a.state,
          startedAt: a.startedAt,
          endedAt: a.state === "going" ? null : a.endedAt,
          line:
            a.state === "failed" && a.error
              ? line(`Failed: ${firstLine(a.error) ?? ""}`)
              : line(meta),
          tokens: a.tokens,
          pick: { kind: "agent", sessionId, agentId: a.agentId },
        };
      });
    return {
      id: `phase:${i}`,
      name: clipTo(phase, NAME_MAX),
      steps,
      note: steps.length ? null : live ? "Not started yet" : "Nothing ran",
    };
  });
  if (columns.length === 0) {
    columns.push({
      id: "phase:none",
      name: null,
      steps: [],
      note: live ? "No agents have started yet" : "No agents ran",
    });
  }
  const g = graph(columns, "");
  g.total = order.length;
  g.where = workflowWhere(d.status, g);
  return g;
}

export function workflowWhere(
  status: WorkflowInfo["status"],
  g: Pick<RunGraph, "columns" | "done" | "total">
): string {
  const named = g.columns.filter((c) => c.name !== null);
  const n = named.length;
  const phases = (k: number) => (k === 1 ? "phase" : "phases");
  switch (status) {
    case "running": {
      if (n === 0) return "Running";
      const at =
        named.find((c) => c.steps.some((s) => s.state === "going")) ??
        [...named].reverse().find((c) => c.steps.length > 0) ??
        named[0];
      return `Running: ${at.name}, ${g.done} of ${n} ${phases(n)} done`;
    }
    case "done":
      return n > 1 ? `Finished all ${n} phases` : "Finished";
    case "failed": {
      const col = named.find((c) => c.steps.some((s) => s.state === "failed"));
      return col ? `Failed at ${col.name}` : "Failed";
    }
    case "stopped": {
      const col =
        named.find((c) => c.steps.some((s) => s.state !== "passed")) ??
        [...named].reverse().find((c) => c.steps.length > 0);
      return col ? `Stopped in ${col.name}` : "Stopped";
    }
  }
}

/** A workflow agent's own facts on the run page: its state, what it was asked, how it ended */
export interface WorkflowStepDetail {
  sentences: string[];
  text: { label: string; body: string } | null;
  prompt: string | null;
}

/** Each agent's facts, keyed by its step id in workflowGraph */
export function workflowStepDetails(
  d: Pick<WorkflowDetail, "agents">
): Record<string, WorkflowStepDetail> {
  const out: Record<string, WorkflowStepDetail> = {};
  for (const a of d.agents) {
    const words = stepStateWord(a.state);
    out[`agent:${a.agentId}`] = {
      sentences: a.model ? [`${words}.`, `Model: ${a.model}.`] : [`${words}.`],
      text: a.error
        ? { label: "Its error", body: a.error }
        : a.result
          ? { label: "What it returned", body: a.result }
          : null,
      prompt: a.prompt,
    };
  }
  return out;
}

// ---- a project's script run, a background agent ----

export interface SingleInput {
  kind: "script" | "agent";
  title: string;
  state: RunState;
  startedAt: number | null;
  endedAt: number | null;
  /** A script's exit code */
  exitCode?: number | null;
  /** A script typed into a terminal: it ends there */
  inTerminal?: boolean;
}

const RUN_TO_STEP: Record<RunState, StepState> = {
  queued: "waiting",
  running: "going",
  waiting: "going",
  passed: "passed",
  failed: "failed",
  cancelled: "cancelled",
};

export function singleGraph(r: SingleInput): RunGraph {
  const state = RUN_TO_STEP[r.state];
  let text: string | null = null;
  if (r.kind === "script") {
    if (r.state === "running" && r.inTerminal) text = "Running in a terminal";
    else if (
      (r.state === "passed" || r.state === "failed") &&
      typeof r.exitCode === "number"
    )
      text = `Exited with code ${r.exitCode}`;
  } else {
    text = agentWhere(r.state);
  }
  return graph(
    [
      single("run", {
        id: "run",
        name: name(r.title),
        state,
        startedAt: r.startedAt,
        endedAt: state === "going" ? null : r.endedAt,
        line: text,
        pick: { kind: "run" },
      }),
    ],
    r.kind === "script" ? scriptWhere(r) : agentWhere(r.state)
  );
}

export function scriptWhere(
  r: Pick<SingleInput, "state" | "exitCode" | "inTerminal">
): string {
  switch (r.state) {
    case "queued":
    case "running":
    case "waiting":
      return r.inTerminal ? "Running in a terminal" : "Running";
    case "passed":
      return "Passed";
    case "failed":
      return typeof r.exitCode === "number"
        ? `Failed with code ${r.exitCode}`
        : "Failed";
    case "cancelled":
      return "Stopped";
  }
}

export function agentWhere(state: RunState): string {
  switch (state) {
    case "queued":
    case "running":
      return "Working";
    case "waiting":
      return "Waiting for you";
    case "passed":
      return "Finished";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Stopped";
  }
}
