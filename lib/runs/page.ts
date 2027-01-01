/**
 * One run in full, for its page (GET /api/runs/[id]): the run itself read
 * straight from its own source (never cut off by the list's 200), its step
 * graph, the summary of a command that is over, each step's own facts, a
 * job's changes, a workflow's narrator lines, kept files, earlier runs of
 * the same thing and how long it usually takes. Hub only. Server only.
 */

import os from "os";
import { cachedBackgroundAgents } from "../claude-background";
import { listWorkflows } from "../claude-workflows";
import { commandView } from "../commands/hub";
import type { KeptView } from "../commands/keep";
import { tailLines } from "../commands/log-text";
import { readTail } from "../commands/log-store";
import { CMD_ID, type CommandRun } from "../commands/types";
import { getDb, type Session } from "../db";
import { getFlag } from "../flags";
import { jobView } from "../jobs/hub";
import { isOver, JOB_ID } from "../jobs/types";
import { isMachineMode } from "../link/machine";
import { machinesOn } from "../link/server";
import type { ScriptRun } from "../project-config-types";
import { readProjectConfigSync } from "../project-config";
import {
  commandHistoryRow,
  earlierRuns,
  jobHistoryRow,
  scriptHistoryRow,
  usualTime,
  type CommandHistorySource,
  type EarlierRun,
  type HistoryRow,
  type JobHistorySource,
  type ScriptHistorySource,
  type UsualTime,
} from "./history";
import type { CompareView } from "../asks/compare";
import { ASK_ID } from "../asks/types";
import {
  askRun,
  automationRun,
  context,
  listRuns,
  planRun,
  sessionThere,
  transcriptOf,
} from "./server";
import { researchFacts, type ResearchFacts } from "./sources/asks";
import { agentToRun } from "./sources/agents";
import { commandStepInput, commandToRun } from "./sources/commands";
import { jobToRun } from "./sources/jobs";
import { PLAN_RUN_ID, planGraph, planStepDetails } from "./sources/plans";
import {
  AUTOMATION_RUN_ID,
  automationGraph,
  automationStepDetails,
} from "./sources/automations";
import { scriptToRun } from "./sources/scripts";
import { workflowToRun } from "./sources/workflows";
import {
  commandGraph,
  flatSteps,
  jobGraph,
  singleGraph,
  stepDuration,
  stepStateWord,
  workflowGraph,
  workflowStepDetails,
  type RunGraph,
  type WorkflowDetail,
} from "./steps";
import {
  summarizeCommand,
  summarizeStep,
  SUMMARY_BYTES,
  SUMMARY_LINES,
  type RunSummary,
  type StepSummary,
} from "./summary";
import type { RunView } from "./types";
import { pipelinesOn } from "../pipelines/on";
import { runOfCommand } from "../pipelines/hub";
import { PL_ID, type PipelinePage } from "../pipelines/types";
import { pipelinePage } from "./pipeline-page";
import { readWorkflowDetail, WORKFLOW_RUN_ID } from "./workflow-detail";

/** A step's own facts: sentences, text it reported, a workflow agent's ask */
export interface StepDetail extends StepSummary {
  /** What a workflow agent was asked (its start) */
  prompt?: string | null;
}

export interface RunPageData {
  run: RunView;
  graph: RunGraph;
  /** A command's, once it is over */
  summary: RunSummary | null;
  steps: Record<string, StepDetail>;
  /** A workflow's narrator lines */
  notes: string[] | null;
  kept: KeptView | null;
  /** A job's changes */
  changes: {
    files: { path: string; added: number; removed: number }[];
    more: number;
    tooBig: boolean;
    patch: boolean;
  } | null;
  earlier: EarlierRun[];
  usual: UsualTime | null;
  /** A failed command's last lines, for sending to its chat */
  tail: string[] | null;
  /** The chat that started it, and whether it is still here */
  session: { id: string; exists: boolean } | null;
  logKind: "command" | "notes" | "script" | null;
  /** A job's own session on its machine, for "Open its chat" */
  jobChat?: { machineId: string; sessionId: string } | null;
  /** A pipeline run's definition, steps and each started step's own page */
  pipeline?: PipelinePage | null;
  /** A command run that is a pipeline's step: that pipeline run */
  partOf?: { runId: string; title: string } | null;
  /** A research run's question, report and chat (Labs' Research) */
  research?: ResearchFacts | null;
  /** A comparison's prompt and answers, blinded until its names are shown */
  compare?: CompareView | null;
}

export const RUN_ID_MAX = 300;
const SCRIPT_ID = /^sr_[a-z0-9]{1,64}$/;
const AGENT_ID = /^[\w-]{1,100}$/;
const SESSION_ID = /^[\w-]{1,100}$/;
const TAIL_LINES = 30;
const HISTORY_ROWS = 20;
const MEMO_MAX = 200;

export type RunRef =
  | { source: "command" | "job" | "script" | "agent"; id: string }
  | { source: "workflow"; sessionId: string; runId: string }
  | { source: "pipeline"; id: string }
  | { source: "plan"; id: string }
  | { source: "automation"; id: number }
  /** Research or a comparison (both ask:<id>), told apart by the run */
  | { source: "research"; id: string };

/** A RunView id, checked against each kind's own pattern; null: not a run */
export function parseRunId(raw: string): RunRef | null {
  if (typeof raw !== "string" || raw.length > RUN_ID_MAX) return null;
  const at = raw.indexOf(":");
  if (at < 0) return null;
  const kind = raw.slice(0, at);
  const rest = raw.slice(at + 1);
  switch (kind) {
    case "command":
      return CMD_ID.test(rest) ? { source: "command", id: rest } : null;
    case "job":
      return JOB_ID.test(rest) ? { source: "job", id: rest } : null;
    case "script":
      return SCRIPT_ID.test(rest) ? { source: "script", id: rest } : null;
    case "agent":
      return AGENT_ID.test(rest) ? { source: "agent", id: rest } : null;
    case "workflow": {
      const colon = rest.indexOf(":");
      if (colon < 0) return null;
      const sessionId = rest.slice(0, colon);
      const runId = rest.slice(colon + 1);
      return SESSION_ID.test(sessionId) && WORKFLOW_RUN_ID.test(runId)
        ? { source: "workflow", sessionId, runId }
        : null;
    }
    case "pipeline":
      return PL_ID.test(rest) ? { source: "pipeline", id: rest } : null;
    case "plan":
      return PLAN_RUN_ID.test(rest) ? { source: "plan", id: rest } : null;
    case "automation":
      return AUTOMATION_RUN_ID.test(rest)
        ? { source: "automation", id: Number(rest) }
        : null;
    case "ask":
      return ASK_ID.test(rest) ? { source: "research", id: rest } : null;
    default:
      return null;
  }
}

// Summaries of runs that are over don't change: kept, a bounded few
const shared = globalThis as typeof globalThis & {
  __agentosRunSummaries?: Map<string, RunSummary | null>;
};
const memo = () => (shared.__agentosRunSummaries ??= new Map());

const empty = (run: RunView, graph: RunGraph): RunPageData => ({
  run,
  graph,
  summary: null,
  steps: {},
  notes: null,
  kept: null,
  changes: null,
  earlier: [],
  usual: null,
  tail: null,
  session: null,
  logKind: null,
});

function sessionRow(id: string): Session | null {
  return (
    (getDb().prepare(`SELECT * FROM sessions WHERE id = ?`).get(id) as
      | Session
      | undefined) ?? null
  );
}

const sessionOf = (run: RunView) =>
  run.startedBy
    ? {
        id: run.startedBy.sessionId,
        exists: sessionRow(run.startedBy.sessionId) !== null,
      }
    : null;

/** Only while it runs: it is about running time */
const usualIfLive = (run: RunView, rows: HistoryRow[]) =>
  run.state === "running" || run.state === "waiting" ? usualTime(rows) : null;

/** One run's page; null when there is no such run (or its source is off) */
export async function runPage(
  raw: string,
  now = Date.now()
): Promise<RunPageData | null> {
  if (isMachineMode()) return null;
  const ref = parseRunId(raw);
  if (!ref) return null;
  switch (ref.source) {
    case "command":
      return getFlag("runs") ? commandPage(ref.id, now) : null;
    case "job":
      return machinesOn() ? jobPage(ref.id, now) : null;
    case "script":
      return scriptPage(ref.id);
    case "agent":
      return agentPage(ref.id);
    case "workflow":
      return workflowPage(ref.sessionId, ref.runId, now);
    case "pipeline":
      return pipelinesOn() ? pipelinePage(ref.id, now, commandPage) : null;
    case "plan":
      return planPage(ref.id);
    case "automation":
      return automationPage(ref.id);
    case "research":
      return researchPage(ref.id, now);
  }
}

// ---- a research run (Labs' Research) or a comparison (Compare models) ----

function researchPage(id: string, now: number): RunPageData | null {
  const found = askRun(id, now);
  if (!found) return null;
  const { run, view, compare } = found;
  const page = empty(
    view,
    singleGraph({
      kind: "agent",
      title: view.title,
      state: view.state,
      startedAt: view.startedAt,
      endedAt: view.endedAt,
    })
  );
  page.graph.where = view.where;
  if (compare) page.compare = compare;
  else page.research = researchFacts(run, sessionThere, now);
  return page;
}

// ---- an automation's run (Labs' Automations) ----

function automationPage(id: number): RunPageData | null {
  const found = automationRun(id);
  if (!found) return null;
  const page = empty(found.view, automationGraph(found.view));
  page.steps = automationStepDetails(found.run);
  const chat = found.run.sessionId;
  if (chat && found.run.target === "hub")
    page.session = { id: chat, exists: sessionRow(chat) !== null };
  return page;
}

// ---- a coordinator's plan (Labs' Coordinator chats) ----

function planPage(id: string): RunPageData | null {
  const run = planRun(id);
  if (!run) return null;
  const page = empty(run.view, planGraph(run.plan));
  page.steps = planStepDetails(run.plan);
  page.session = sessionOf(run.view);
  return page;
}

// ---- commands ----

async function lastLines(run: CommandRun, n: number, chars: number) {
  if (run.log.size === 0 || run.log.gone) return [];
  const tail = await readTail(run.id, SUMMARY_BYTES);
  return tailLines(tail.bytes, {
    n,
    maxChars: chars,
    start: tail.from,
    cutAt: run.log.cutAt,
  }).lines;
}

async function commandPage(
  id: string,
  now: number
): Promise<RunPageData | null> {
  const command = commandView(id);
  if (!command) return null;
  const ctx = context();
  const run = commandToRun(command, ctx.projectNames, ctx.hub);
  const graph = commandGraph(commandStepInput(command), now);
  const page = empty(run, graph);
  page.kept = command.kept;
  page.logKind = "command";
  page.session = sessionOf(run);

  const over = isOver(command.state) && command.log.final;
  if (over) {
    const cache = memo();
    // What the summary says turns with what it kept and whether the log is
    // still there, so those are part of its key
    const key = `${id}|${command.kept.state}|${command.kept.items.length}|${command.log.gone ? 1 : 0}`;
    let summary = cache.get(key);
    let lines: string[] | null = null;
    if (summary === undefined) {
      lines = await lastLines(command, SUMMARY_LINES, SUMMARY_BYTES);
      summary = summarizeCommand({
        lines,
        state: command.state,
        endReason: command.endReason,
        exitCode: command.exitCode,
        error: command.error,
        startedAt: command.startedAt,
        endedAt: command.endedAt,
        limitMs: command.limitMs,
        machineName: command.machineName,
        logGone: command.log.gone,
        logSize: command.log.size,
        keptCount: command.kept.items.filter((i) => "n" in i).length,
        signal: command.signal,
      });
      if (cache.size >= MEMO_MAX) {
        const first = cache.keys().next().value;
        if (first !== undefined) cache.delete(first);
      }
      cache.set(key, summary);
    }
    page.summary = summary ?? null;
    if (command.state === "failed") {
      lines ??= await lastLines(command, SUMMARY_LINES, SUMMARY_BYTES);
      page.tail = lines.slice(-TAIL_LINES);
    }
  }

  // Each stage's own facts
  for (const step of flatSteps(graph)) {
    if (step.pick.kind !== "stage") continue;
    const stage = step.pick.stage;
    if (stage === "queue") {
      page.steps[step.id] = summarizeStep({
        kind: "queue",
        line: step.line,
        state: step.state,
      });
    } else if (stage === "send") {
      page.steps[step.id] = summarizeStep({
        kind: "send",
        code: command.code,
        error: step.state === "failed" ? command.error : null,
        state: step.state,
      });
    } else if (stage === "setup" || stage === "ready") {
      page.steps[step.id] = summarizeStep({
        kind: "setup",
        durationMs: stepDuration(step, now),
        error: step.state === "failed" ? command.error : null,
        state: step.state,
      });
    }
  }

  const rows = getDb()
    .prepare(
      `SELECT id, title, state, created_at, started_at, ended_at, end_reason, end_stage, machine_id
         FROM machine_jobs WHERE role = 'sent' AND kind = 'command'
         AND machine_id = ? AND command = ? AND id != ?
       ORDER BY created_at DESC LIMIT ?`
    )
    .all(
      command.machineId,
      command.command,
      id,
      HISTORY_ROWS
    ) as CommandHistorySource[];
  const history = rows.map((r) => commandHistoryRow(r, command.machineName));
  page.earlier = earlierRuns(history, run.id);
  page.usual = usualIfLive(run, history);
  // A step of a saved pipeline: its page links to the pipeline run
  if (pipelinesOn()) {
    const of = runOfCommand(id);
    page.partOf = of
      ? {
          runId: `pipeline:${of.run.id}`,
          title: `${of.run.name} #${of.run.number}`,
        }
      : null;
  }
  return page;
}

// ---- jobs ----

function jobPage(id: string, now: number): RunPageData | null {
  const job = jobView(id);
  if (!job) return null;
  const ctx = context();
  const run = jobToRun(job, ctx.projectNames);
  const graph = jobGraph({ ...job, sentAt: job.sentAt ?? null }, now);
  const page = empty(run, graph);
  page.session = sessionOf(run);
  page.jobChat = job.jobSession
    ? { machineId: job.machineId, sessionId: job.jobSession }
    : null;
  for (const step of flatSteps(graph)) {
    if (step.pick.kind !== "stage") continue;
    const stage = step.pick.stage;
    if (stage === "work") {
      page.steps[step.id] = summarizeStep({
        kind: "work",
        state: job.state,
        durationMs: stepDuration(step, now),
        result: job.result,
        error: job.error,
        question: job.question,
      });
    } else if (stage === "question") {
      page.steps[step.id] = summarizeStep({
        kind: "question",
        question: job.question,
      });
    } else if (stage === "send") {
      page.steps[step.id] = summarizeStep({
        kind: "send",
        code: job.code,
        error: step.state === "failed" ? job.error : null,
        state: step.state,
      });
    } else if (stage === "queue") {
      page.steps[step.id] = summarizeStep({
        kind: "queue",
        line: step.line,
        state: step.state,
      });
    }
  }
  if (job.changed) {
    page.changes = {
      files: job.changed.files.map((f) => ({
        path: f.path,
        added: f.added,
        removed: f.removed,
      })),
      more: job.changed.more,
      tooBig: job.changed.tooBig === true,
      patch: !!job.patch,
    };
  }
  const rows = getDb()
    .prepare(
      `SELECT id, state, created_at, started_at, ended_at, changed
         FROM machine_jobs WHERE role = 'sent' AND kind = 'agent'
         AND machine_id = ? AND title = ? AND id != ?
       ORDER BY created_at DESC LIMIT ?`
    )
    .all(job.machineId, job.title, id, HISTORY_ROWS) as JobHistorySource[];
  const history = rows.map((r) => jobHistoryRow(r, job.machineName));
  page.earlier = earlierRuns(history, run.id);
  page.usual = usualIfLive(run, history);
  return page;
}

// ---- a project's script run ----

function scriptName(projectDir: string | null, scriptId: string) {
  if (!projectDir) return null;
  try {
    return (
      readProjectConfigSync(projectDir).effective.scripts?.find(
        (s) => s?.id === scriptId
      )?.name ?? null
    );
  } catch {
    return null;
  }
}

function scriptPage(id: string): RunPageData | null {
  const row = getDb()
    .prepare(`SELECT * FROM script_runs WHERE id = ?`)
    .get(id) as ScriptRun | undefined;
  if (!row) return null;
  const ctx = context();
  const project = ctx.projects.find((p) => p.id === row.project_id) ?? null;
  const run = scriptToRun(
    row,
    scriptName(project?.working_directory ?? null, row.script_id),
    project?.name ?? null,
    ctx.hub
  );
  const graph = singleGraph({
    kind: "script",
    title: run.title,
    state: run.state,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    exitCode: row.exit_code,
    inTerminal: run.state === "running" && !row.log_path,
  });
  const page = empty(run, graph);
  page.logKind = row.log_path ? "script" : null;
  page.steps.run = summarizeStep({
    kind: "script",
    state: run.state,
    exitCode: run.state === "running" ? null : row.exit_code,
    durationMs: run.durationMs,
  });
  const rows = getDb()
    .prepare(
      `SELECT id, status, exit_code, started_at, finished_at FROM script_runs
         WHERE project_id = ? AND script_id = ? AND id != ?
       ORDER BY started_at DESC LIMIT ?`
    )
    .all(
      row.project_id,
      row.script_id,
      id,
      HISTORY_ROWS
    ) as ScriptHistorySource[];
  const history = rows.map(scriptHistoryRow);
  page.earlier = earlierRuns(history, run.id);
  page.usual = usualIfLive(run, history);
  return page;
}

// ---- a background agent ----

async function agentPage(id: string): Promise<RunPageData | null> {
  const agent = (await cachedBackgroundAgents()).find((a) => a.id === id);
  if (!agent) return null;
  const ctx = context();
  const run = agentToRun(
    agent,
    ctx.projects,
    ctx.hub,
    process.env.HOME || os.homedir()
  );
  if (!run) return null;
  const graph = singleGraph({
    kind: "agent",
    title: run.title,
    state: run.state,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
  });
  const page = empty(run, graph);
  page.steps.run = summarizeStep({
    kind: "agent",
    stateWord: `${stepStateWord(graph.columns[0].steps[0].state)}.`,
  });
  return page;
}

// ---- a workflow ----

/** A workflow run of a session here, read in full; null when there is none */
export async function workflowParts(
  sessionId: string,
  runId: string,
  now: number
): Promise<{
  session: Session;
  run: RunView;
  detail: WorkflowDetail;
  graph: RunGraph;
} | null> {
  if (!SESSION_ID.test(sessionId) || !WORKFLOW_RUN_ID.test(runId)) return null;
  const session = sessionRow(sessionId);
  if (!session) return null;
  const file = await transcriptOf(session);
  if (!file) return null;
  const info = listWorkflows(file).find((w) => w.runId === runId);
  if (!info) return null;
  const ctx = context();
  const run = workflowToRun(
    info,
    session,
    session.project_id
      ? (ctx.projectNames.get(session.project_id) ?? null)
      : null,
    ctx.hub
  );
  if (!run) return null;
  const detail = await readWorkflowDetail(file, runId);
  if (!detail) return null;
  const graph = workflowGraph(detail, session.id, now);
  run.where = graph.where;
  return { session, run, detail, graph };
}

async function workflowPage(
  sessionId: string,
  runId: string,
  now: number
): Promise<RunPageData | null> {
  const parts = await workflowParts(sessionId, runId, now);
  if (!parts) return null;
  const { run, detail, graph } = parts;
  const page = empty(run, graph);
  page.notes = detail.notes;
  page.logKind = detail.notes ? "notes" : null;
  page.session = sessionOf(run);
  page.steps = workflowStepDetails(detail);
  // Earlier runs of the same workflow, as far as the list's read holds them
  if (detail.name) {
    const list = await listRuns(
      {
        state: "all",
        sources: ["workflow"],
        project: null,
        machine: null,
        session: null,
        limit: 200,
        before: null,
      },
      { all: true }
    );
    const history: HistoryRow[] = list.runs
      .filter((r) => r.title === run.title && r.id !== run.id)
      .map((r) => ({
        runId: r.id,
        state: r.state,
        at: r.startedAt,
        ranFrom: r.startedAt,
        endedAt: r.endedAt,
        where: r.where,
      }));
    page.earlier = earlierRuns(history, run.id);
    page.usual = usualIfLive(run, history);
  }
  return page;
}

/** For tests: forget the kept summaries */
export function resetRunPage(): void {
  shared.__agentosRunSummaries = new Map();
}
