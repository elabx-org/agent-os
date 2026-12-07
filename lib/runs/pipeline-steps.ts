/**
 * A pipeline run in the run page's step model: one column per step, a
 * started command step pointing at its own command run (its summary, log
 * and kept files), the others with one plain line (waiting, not run,
 * arrives with the simulator, refused). Pure and client-safe.
 */

import { isOver } from "../jobs/types";
import { commandResultText, type CommandRun } from "../commands/types";
import { parsePipeline, stepKind } from "../pipelines/format";
import { isSimStep, simStepLine, simStepWords } from "../pipelines/sim-steps";
import {
  APPROVE_WORDS,
  approveUntil,
  extraKind,
  extraStepWords,
} from "../pipelines/extra-steps";
import { failedTestsLine } from "../pipelines/junit";
import {
  againFromIndex,
  carriedLine,
  outcomeOf,
  pipelineWhere,
  spaceAskMode,
  stepLine,
  type WhereStep,
} from "../pipelines/rules";
import type {
  PipelineDef,
  PipelineFacts,
  PipelineRunRow,
  PipelineStepFacts,
  PipelineStepRow,
  StepProgress,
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
  /** The going step's progress by index (the hub's memory; the owner's page only) */
  progress?: ReadonlyMap<number, StepProgress>;
  /** The number of the run its carried steps were kept from */
  carriedNumber?: number | null;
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
    case "carried":
      return "passed";
    case "waiting":
    case "asking":
      return "waiting";
    case "answered":
      return "passed";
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
        // Waiting its turn on a busy machine: not running yet
        case "queued":
          return "waiting";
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
    const progress =
      s.state === "started" && cmd && !isOver(cmd.state)
        ? (input.progress?.get(i) ?? null)
        : null;
    const tests = cmd?.tests ?? null;
    if (s.state === "carried") {
      line = carriedLine(input.carriedNumber ?? 0);
    } else if (s.state === "asking") {
      line = APPROVE_WORDS.waiting(def?.approve ?? "");
    } else if (s.state === "answered") {
      line = APPROVE_WORDS.approved;
    } else if (s.state === "started") {
      // A failed step with a test report: the failing tests by name
      const failedTests =
        cmd && cmd.state === "failed" && tests ? failedTestsLine(tests) : null;
      line = cmd
        ? def && isSimStep(def)
          ? (progress?.doing ?? simStepLine(def, cmd))
          : (progress?.doing ?? failedTests ?? commandResultText(cmd, now))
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
      about:
        def && def.uses !== undefined
          ? simStepWords(def)
          : def && extraKind(def)
            ? extraStepWords(def)
            : null,
      state: stateOf(s, cmd),
      commandRun: s.cmd_id,
      line: line ? clipTo(line, LINE_MAX) : null,
      carriedFrom: s.state === "carried" ? (input.carriedNumber ?? null) : null,
      progress,
      ...(def && (isSimStep(def) || extraKind(def) === "poses")
        ? { usesSimulator: true }
        : {}),
      ...(def?.agent !== undefined ? { task: def.agent } : {}),
      ...(def?.approve !== undefined
        ? {
            question: def.approve,
            asking:
              s.state === "asking"
                ? { until: approveUntil(s.started_at ?? now, def) }
                : null,
          }
        : {}),
      ...(tests ? { tests } : {}),
    };
  });
}

/** Where it stands, in words */
export function pipelineRunWhere(input: PipelineRunInput): string {
  const all = names(input);
  // An approve step makes no copy: as the runner reads it (lib/pipelines/hub.ts)
  const reserved = input.steps.map(
    (s, i) =>
      s.state === "reserved" || input.def?.steps[i]?.approve !== undefined
  );
  const steps: WhereStep[] = input.steps.map((s, i) => {
    const cmd = commandOf(input, s);
    return {
      name: all[i],
      sendsCode: !(
        input.row.space === "shared" &&
        (!!input.row.home ||
          spaceAskMode({
            idx: i,
            fromStep: input.row.from_step ?? null,
            againOf: input.row.again_of,
            reserved,
          }) !== "make")
      ),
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
    steps.find((s) => s.state === "waiting" && s.pick.kind === "command")?.id ??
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
              : s.state === "carried" && s.carried_cmd
                ? { kind: "command", runId: s.carried_cmd }
                : { kind: "run" },
        },
      ],
    };
  });
  // A step waiting for the owner's answer is the one to open on
  const asking = input.steps.findIndex((s) => s.state === "asking");
  return {
    columns,
    current: asking >= 0 ? `s${asking}` : currentOf(columns),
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
  // An approve step waits for the owner: "Waiting for you"
  if (input.steps.some((s) => s.state === "asking")) return "waiting";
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

/**
 * The second slice's facts of a run: its copy of the code, a machine
 * project's machine, where a "run again from" started, and whether (and
 * until when) it can run again from the step it stopped at
 */
export function spaceFacts(
  input: PipelineRunInput,
  now: number
): Pick<
  PipelineFacts,
  "space" | "home" | "fromStep" | "againFrom" | "copyGone"
> {
  const { row } = input;
  const space = row.space === "shared" ? "shared" : "fresh";
  const over = row.state === "failed" || row.state === "cancelled";
  const until = row.space_until ?? null;
  const taken = !!row.space_taken;
  let againFrom: PipelineFacts["againFrom"] = null;
  // Offered once every step's process has ended: a stopped one may still
  // write in the copy for a few seconds
  const ending = input.steps.some((s) => {
    const c = commandOf(input, s);
    return !!c && c.startedAt !== null && !(isOver(c.state) && c.log.final);
  });
  if (
    over &&
    !ending &&
    space === "shared" &&
    !taken &&
    until !== null &&
    until > now
  ) {
    // Never in a run with simulator steps: its simulator went with the run
    const sims = !!input.def?.steps.some(
      (d) => isSimStep(d) || extraKind(d) === "poses"
    );
    const reserved = input.steps.map((s) => sims || s.state === "reserved");
    const index = againFromIndex({
      state: row.state,
      failedStep: row.failed_step,
      steps: reserved.map((r) => ({ reserved: r })),
      outcomes: input.steps.map((s) => outcomeOf(s, commandOf(input, s))),
    });
    if (index !== null) {
      againFrom = { index, name: names(input)[index] ?? "", until };
    }
  }
  return {
    space,
    home: row.home
      ? { machineId: row.home, machineName: input.machineName }
      : null,
    fromStep: row.from_step ?? null,
    againFrom,
    copyGone:
      over && space === "shared" && (taken || (until !== null && until <= now)),
  };
}
