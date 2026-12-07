/**
 * The rules of saved pipelines, kept pure so each is tested with an
 * injected clock: what the runner does next (nextMove), a step's outcome
 * from its row and its command run, who may start which version, a file's
 * approval state, and the words for where a run stands and for steps that
 * didn't run. Client-safe.
 */

import type { CommandRun } from "../commands/types";
import { HERE } from "../commands/types";
import type { CommandStage } from "../runs/steps";
import { PLACEHOLDER_LINE } from "./sim-steps";
import {
  RESERVED_NAMES,
  STALE_MS,
  type ApprovalState,
  type FinishReason,
  type MayStart,
  type Move,
  type Outcome,
  type PipelineRunRow,
  type PipelineStepRow,
  type ReservedKind,
  type StepRowState,
  type StopReason,
  type SpaceMode,
  type SpaceStepMode,
} from "./types";

export interface MoveInput {
  steps: readonly { reserved: boolean; keepGoing: boolean }[];
  outcomes: readonly Outcome[];
  /** Asked to stop: the owner or a chat (cancelled), or a flag went off */
  stop: StopReason | null;
  /** The newest ended step's end, else the run's start */
  lastEndAt: number;
  now: number;
  staleMs?: number;
}

const FAIL_KEEPS_GOING = new Set(["exit", "timeout"]);

/** What the runner does next with one live run */
export function nextMove({
  steps,
  outcomes,
  stop,
  lastEndAt,
  now,
  staleMs = STALE_MS,
}: MoveInput): Move {
  if (stop) {
    const going = outcomes.findIndex((o) => o.at === "going");
    return { kind: "stop", index: going < 0 ? null : going, reason: stop };
  }
  let firstFailed: number | null = null;
  for (let i = 0; i < steps.length; i++) {
    const o: Outcome = steps[i].reserved
      ? { at: "reserved" }
      : (outcomes[i] ?? { at: "pending" });
    switch (o.at) {
      case "reserved":
      case "passed":
      case "carried":
        continue;
      case "going":
        return { kind: "wait" };
      case "failed":
        firstFailed ??= i;
        if (steps[i].keepGoing && FAIL_KEEPS_GOING.has(o.reason)) continue;
        return {
          kind: "finish",
          state: "failed",
          endReason: "step_failed",
          failedAt: firstFailed,
        };
      case "stopped":
        return {
          kind: "finish",
          state: "cancelled",
          endReason: o.reason,
          failedAt: null,
        };
      case "pending":
        if (now - lastEndAt > staleMs) {
          return {
            kind: "finish",
            state: "cancelled",
            endReason: "lost",
            failedAt: null,
          };
        }
        return { kind: "start", index: i };
    }
  }
  return firstFailed !== null
    ? {
        kind: "finish",
        state: "failed",
        endReason: "step_failed",
        failedAt: firstFailed,
      }
    : { kind: "finish", state: "passed", endReason: "passed", failedAt: null };
}

const FAILED_REASONS = ["exit", "timeout", "signal", "lost", "error"] as const;
type FailedReason = (typeof FAILED_REASONS)[number];

/** A step's outcome from its row and its command run (null: the run is gone) */
export function outcomeOf(
  row: Pick<PipelineStepRow, "state" | "cmd_id">,
  command: Pick<CommandRun, "state" | "endReason"> | null
): Outcome {
  switch (row.state) {
    case "refused":
      return { at: "failed", reason: "refused" };
    case "waiting":
      return { at: "pending" };
    case "reserved":
      return { at: "reserved" };
    case "not_run":
      return { at: "stopped", reason: "cancelled" };
    case "carried":
      return { at: "carried" };
    // An approve step: waiting for the owner, or approved
    case "asking":
      return { at: "going" };
    case "answered":
      return { at: "passed" };
    case "started":
      break;
  }
  // A step whose command run is gone never starts again
  if (!row.cmd_id || !command) return { at: "failed", reason: "lost" };
  switch (command.state) {
    case "queued":
    case "sending":
    case "running":
    case "waiting":
      return { at: "going" };
    case "done":
      return { at: "passed" };
    case "failed":
      return {
        at: "failed",
        reason: FAILED_REASONS.includes(command.endReason as FailedReason)
          ? (command.endReason as FailedReason)
          : "error",
      };
    case "stopped":
      return {
        at: "stopped",
        reason:
          command.endReason === "switch_off" || command.endReason === "runs_off"
            ? command.endReason
            : "cancelled",
      };
  }
}

/**
 * Whether a chat may start a version: one the owner approved, or one this
 * same chat saved through AgentOS (pipeline_writes). Nothing else counts
 */
export function mayChatStart({
  approved,
  writers,
  session,
}: {
  approved: boolean;
  writers: readonly string[];
  session: string;
}): MayStart {
  if (approved) return "approved";
  if (session && writers.includes(session)) return "own";
  return null;
}

/** A file's approval, from what the hub's database holds */
export function approvalState({
  approved,
  earlierApproved,
  chatWrote,
}: {
  /** These exact bytes were approved */
  approved: boolean;
  /** An earlier version of the same file was */
  earlierApproved: boolean;
  /** A chat saved these exact bytes through AgentOS */
  chatWrote: boolean;
}): ApprovalState {
  if (approved) return "approved";
  if (earlierApproved) return "changed";
  if (chatWrote) return "chat";
  return "new";
}

// ---- words ----

/** The line of a step that runs nothing: one that names only its simulator kind */
export const RESERVED_LINE = PLACEHOLDER_LINE;

export const reservedName = (kind: ReservedKind) => RESERVED_NAMES[kind];

export interface WhereStep {
  name: string;
  row: StepRowState;
  /** Its command run, once it started */
  command: { state: CommandRun["state"]; stage: CommandStage | null } | null;
  /** false: a later step of a shared copy, which sends no code */
  sendsCode?: boolean;
}

export interface WhereInput {
  state: PipelineRunRow["state"];
  endReason: FinishReason | null;
  machineId: string;
  machineName: string;
  steps: readonly WhereStep[];
  failedStep: number | null;
}

const LIVE = new Set(["queued", "sending", "running", "waiting"]);

/** Where a pipeline run stands, in words: the list, the page and the chat say the same */
export function pipelineWhere(w: WhereInput): string {
  const m = w.machineName;
  const here = w.machineId === HERE;
  if (w.state === "running") {
    const asking = w.steps.find((s) => s.row === "asking");
    if (asking) return `Waiting for you at ${asking.name}`;
    const going = w.steps.find(
      (s) => s.row === "started" && s.command && LIVE.has(s.command.state)
    );
    if (!going?.command) return `Waiting its turn on ${m}`;
    switch (going.command.state) {
      case "queued":
        return `Waiting its turn on ${m}`;
      case "sending":
        if (going.sendsCode === false) return `Starting ${going.name} on ${m}`;
        return here
          ? `Getting the code ready for ${going.name}`
          : `Sending the code to ${m} for ${going.name}`;
      default:
        return `Running ${going.name} on ${m}`;
    }
  }
  if (w.state === "passed") return "Passed";
  const at = (i: number | null) =>
    i !== null && w.steps[i] ? w.steps[i].name : null;
  switch (w.endReason) {
    case "switch_off":
      return `Cancelled: commands were turned off for ${m}`;
    case "runs_off":
      return "Cancelled: Runs was turned off";
    case "pipelines_off":
      return "Cancelled: Pipelines was turned off";
    case "lost":
      return "AgentOS stopped following it";
  }
  if (w.state === "failed") {
    const name = at(w.failedStep);
    return name ? `Failed at ${name}` : "Failed";
  }
  // Cancelled: at the step that was going or was stopped
  const stopped = w.steps.findIndex(
    (s) =>
      s.row === "started" &&
      s.command &&
      (s.command.state === "stopped" || LIVE.has(s.command.state))
  );
  const name = at(stopped < 0 ? null : stopped);
  return name ? `Cancelled at ${name}` : "Cancelled";
}

/** The line of a step that hasn't a command run: waiting, not run, reserved or refused */
export function stepLine({
  row,
  index,
  names,
  error,
  runState,
  failedStep,
}: {
  row: StepRowState;
  index: number;
  names: readonly string[];
  error: string | null;
  runState: PipelineRunRow["state"];
  failedStep: number | null;
}): string | null {
  switch (row) {
    case "reserved":
      return RESERVED_LINE;
    case "refused":
      return error;
    case "waiting":
      return index === 0 ? "Runs first." : `Runs after ${names[index - 1]}.`;
    case "not_run":
      return runState === "failed" &&
        failedStep !== null &&
        names[failedStep] !== undefined
        ? `Didn't run because ${names[failedStep]} failed.`
        : "Didn't run because the run was cancelled.";
    case "started":
    case "carried":
    case "asking":
    case "answered":
      return null;
  }
}

// ---- the second slice: one copy of the code per run, run again from a step ----

/** The line of a step kept from an earlier run */
export const carriedLine = (n: number) =>
  `Kept from #${n}. It doesn't run again.`;

/**
 * The step a failed or stopped run can run again from: the step it failed
 * at, or the first command step a stop left unfinished. null otherwise
 */
export function againFromIndex({
  state,
  failedStep,
  steps,
  outcomes,
}: {
  state: PipelineRunRow["state"];
  failedStep: number | null;
  steps: readonly { reserved: boolean }[];
  outcomes: readonly Outcome[];
}): number | null {
  if (state === "failed") {
    return failedStep !== null &&
      Number.isInteger(failedStep) &&
      failedStep >= 0 &&
      failedStep < steps.length &&
      !steps[failedStep].reserved
      ? failedStep
      : null;
  }
  if (state !== "cancelled") return null;
  for (let i = 0; i < steps.length; i++) {
    if (steps[i].reserved) continue;
    const at = outcomes[i]?.at;
    if (at === "passed" || at === "carried") continue;
    return i;
  }
  return null;
}

/**
 * How a step of a shared run gets its copy: the first command step at or
 * after where the run starts makes it (or, running again from a step,
 * takes the earlier run's kept copy); every later one uses it
 */
export function spaceAskMode({
  idx,
  fromStep,
  againOf,
  reserved,
}: {
  idx: number;
  fromStep: number | null;
  againOf: string | null;
  reserved: readonly boolean[];
}): SpaceStepMode {
  const start = fromStep ?? 0;
  let first = -1;
  for (let i = start; i < reserved.length; i++) {
    if (!reserved[i]) {
      first = i;
      break;
    }
  }
  if (idx === first) return againOf && fromStep !== null ? "adopt" : "make";
  return "use";
}

/**
 * One copy for all the steps: always on this server, and on a machine that
 * names the capability; an older (or unknown) machine gets main's fresh
 * copy per step
 */
export function spaceModeFor({
  machineId,
  hasCap,
}: {
  machineId: string;
  hasCap: boolean | null | undefined;
}): SpaceMode {
  return machineId === HERE || hasCap === true ? "shared" : "fresh";
}
