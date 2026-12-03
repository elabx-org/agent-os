/**
 * A pipeline run in the run page's step model: one column per step, a
 * started command step pointing at its own command run (its summary, log
 * and kept files), the others with one plain line (waiting, not run,
 * arrives with the simulator, refused). Pure and client-safe.
 */

import { isOver } from "../jobs/types";
import { commandResultText, type CommandRun } from "../commands/types";
import { parsePipeline, stepKind } from "../pipelines/format";
import { pipelineWhere, stepLine, type WhereStep } from "../pipelines/rules";
import type {
  PipelineDef,
  PipelineRunRow,
  PipelineStepFacts,
  PipelineStepRow,
} from "../pipelines/types";
import type { HistoryRow } from "./history";
import type { RunPageData } from "./page";
import {
  stageOf,
  type RunColumn,
  type RunGraph,
  type StepState,
} from "./steps";
import type { RunState } from "./types";

export interface PipelineRunInput {
  row: PipelineRunRow;
  steps: readonly PipelineStepRow[];
  /** Each started step's command run by id; null or missing: gone */
  commands: ReadonlyMap<string, CommandRun | null>;
  /** Parsed from the run's stored text */
  def: PipelineDef | null;
  /** Its machine's name, as its command runs say it */
  machineName: string;
}

const NAME_MAX = 120;
const LINE_MAX = 200;
const clipTo = (text: string, max: number) => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
};

/** The definition a run was started from (its stored bytes) */
export function runDefinition(text: string): PipelineDef | null {
  const parsed = parsePipeline(text);
  return parsed.ok ? parsed.def : null;
}

const commandOf = (input: PipelineRunInput, s: PipelineStepRow) =>
  s.cmd_id ? (input.commands.get(s.cmd_id) ?? null) : null;

function stateOf(s: PipelineStepRow, cmd: CommandRun | null): StepState {
  switch (s.state) {
    case "reserved":
    case "not_run":
      return "skipped";
    case "waiting":
      return "waiting";
    case "refused":
      return "failed";
    case "started":
      if (!cmd) return "failed";
      switch (cmd.state) {
        case "done":
          return "passed";
        case "failed":
          return "failed";
        case "stopped":
          return "cancelled";
        default:
          return "going";
      }
  }
}

const names = (input: PipelineRunInput) =>
  input.steps.map((s, i) =>
    clipTo(input.def?.steps[i]?.name ?? `Step ${i + 1}`, NAME_MAX)
  );

/** Each step's facts: name, kind, state, its command run and its line */
export function pipelineStepFacts(
  input: PipelineRunInput,
  now: number
): PipelineStepFacts[] {
  const all = names(input);
  return input.steps.map((s, i) => {
    const cmd = commandOf(input, s);
    const def = input.def?.steps[i];
    let line: string | null;
    if (s.state === "started") {
      line = cmd
        ? commandResultText(cmd, now)
        : "AgentOS lost track of it. Its command run is gone.";
    } else {
      line = stepLine({
        row: s.state,
        index: i,
        names: all,
        error: s.error,
        runState: input.row.state,
        failedStep: input.row.failed_step,
      });
    }
    return {
      name: all[i],
      kind: def ? stepKind(def) : "command",
      state: stateOf(s, cmd),
      commandRun: s.cmd_id,
      line: line ? clipTo(line, LINE_MAX) : null,
    };
  });
}

/** Where it stands, in words */
export function pipelineRunWhere(input: PipelineRunInput): string {
  const all = names(input);
  const steps: WhereStep[] = input.steps.map((s, i) => {
    const cmd = commandOf(input, s);
    return {
      name: all[i],
      row: s.state,
      command: cmd
        ? {
            state: cmd.state,
            stage: stageOf({
              state: cmd.state,
              setupAt: cmd.setupAt,
              step: cmd.step,
              startedAt: cmd.startedAt,
              endStage: cmd.endStage,
              machineId: cmd.machineId,
            }),
          }
        : null,
    };
  });
  return pipelineWhere({
    state: input.row.state,
    endReason: input.row.end_reason,
    machineId: input.row.machine_id,
    machineName: input.machineName,
    steps,
    failedStep: input.row.failed_step,
  });
}

/** The step to show first: the failed one, else the going one, else the last that ran */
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

export function pipelineGraph(input: PipelineRunInput, now: number): RunGraph {
  const facts = pipelineStepFacts(input, now);
  const columns: RunColumn[] = input.steps.map((s, i) => {
    const cmd = commandOf(input, s);
    const f = facts[i];
    const startedAt = cmd ? (cmd.startedAt ?? cmd.createdAt) : s.started_at;
    return {
      id: `s${i}`,
      name: null,
      steps: [
        {
          id: `s${i}`,
          name: f.name || "Step",
          state: f.state,
          startedAt:
            f.state === "waiting" || f.state === "skipped" ? null : startedAt,
          endedAt:
            f.state === "going" ||
            f.state === "waiting" ||
            f.state === "skipped"
              ? null
              : cmd
                ? (cmd.endedAt ?? null)
                : s.ended_at,
          line: f.line,
          pick:
            s.state === "started" && s.cmd_id && cmd
              ? { kind: "command", runId: s.cmd_id }
              : { kind: "run" },
        },
      ],
    };
  });
  return {
    columns,
    current: currentOf(columns),
    where: pipelineRunWhere(input),
    done: columns.filter((c) => c.steps.every((s) => s.state === "passed"))
      .length,
    total: columns.length,
  };
}

/** The run's state on Runs */
export function pipelineRunState(input: PipelineRunInput): RunState {
  const { row } = input;
  if (row.state !== "running") return row.state;
  // Nothing has run yet and the first command step waits its turn
  const started = input.steps.filter((s) => s.state === "started");
  if (started.length === 1 && !input.steps.some((s) => s.state === "refused")) {
    const cmd = commandOf(input, started[0]);
    if (cmd && cmd.state === "queued") return "queued";
  }
  return "running";
}

/** A started command step's own page, when the step picked is one */
export function pipelineStepData(
  data: Pick<RunPageData, "pipeline">,
  stepId: string | null
): RunPageData | null {
  if (!stepId) return null;
  return data.pipeline?.stepPages[stepId] ?? null;
}

/** The failed step's own page (for "Send the failure to the chat") */
export function failedStepData(
  data: Pick<RunPageData, "pipeline">
): RunPageData | null {
  const at = data.pipeline?.facts.failedStep;
  return at === null || at === undefined
    ? null
    : pipelineStepData(data, `s${at}`);
}

/** An earlier run as "Earlier runs of this pipeline" lists it */
export function pipelineHistoryRow(
  row: PipelineRunRow,
  machineName: string
): HistoryRow {
  const def = runDefinition(row.text);
  const steps: WhereStep[] = (def?.steps ?? []).map((s) => ({
    name: s.name,
    row: "waiting",
    command: null,
  }));
  return {
    runId: `pipeline:${row.id}`,
    label: `#${row.number}`,
    state: row.state,
    at: row.created_at,
    ranFrom: row.created_at,
    endedAt: row.ended_at,
    where:
      row.state === "running"
        ? "Running"
        : pipelineWhere({
            state: row.state,
            endReason: row.end_reason,
            machineId: row.machine_id,
            machineName,
            steps,
            failedStep: row.failed_step,
          }),
  };
}

/** Over, and every started step's command run with it */
export const pipelineSettled = (input: PipelineRunInput) =>
  input.row.state !== "running" &&
  input.steps.every((s) => {
    const cmd = commandOf(input, s);
    return !cmd || (isOver(cmd.state) && cmd.log.final);
  });
