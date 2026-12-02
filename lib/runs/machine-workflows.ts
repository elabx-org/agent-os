/**
 * A linked machine's workflow runs on the hub's Runs page. The owner's page
 * reads them through its own relay (POST /m/<id>/api/runs/workflows); the
 * hub's server asks nothing. What a machine answers is data from a less
 * trusted party: every field is checked and clipped here, and the parts
 * that act (the run's id, its machine, what Open does) are rebuilt from
 * what the page already knows, never taken from the answer. Drawn as text
 * only. Pure and client-safe: type imports and pure helpers only.
 */

import { clip, compareRuns, DETAIL_MAX, TITLE_MAX } from "./format";
import type { RunPageData } from "./page";
import {
  workflowGraph,
  workflowStepDetails,
  type AgentStepState,
  type WorkflowAgentDetail,
  type WorkflowDetail,
} from "./steps";
import {
  RUN_STATES,
  WORKFLOW_RUN_ID,
  type RunState,
  type RunView,
} from "./types";

/** The answer's version: anything else is an older (or unknown) AgentOS */
export const WORKFLOWS_V = 1;
export const MACHINE_ID = /^m_[0-9a-f]{12}$/;
export const MACHINE_SESSION_ID = /^[\w-]{1,100}$/;
/** RUN_ID_MAX in lib/runs/page.ts */
const RUN_ID_MAX = 300;
const PREFIX = "mworkflow";

/** The most a page reads of one answer, in bytes */
export const ANSWER_MAX = 2_000_000;
export const MACHINE_RUNS_MAX = 100;
const WHERE_MAX = 200;
const PROJECT_NAME_MAX = 80;
const PROJECT_ID_MAX = 100;
const NAME_MAX = 120;
const PHASE_MAX = 80;
const PHASES_MAX = 50;
const AGENTS_MAX = 300;
const MODEL_MAX = 80;
const PROMPT_MAX = 4000;
const RESULT_MAX = 4000;
const ERROR_MAX = 2000;
const NOTES_MAX = 200;
const NOTE_MAX = 500;
const AGENT_ID = /^[\w-]{1,100}$/;

export interface MachineRef {
  machineId: string;
  sessionId: string;
  runId: string;
}

/** "mworkflow:<machine id>:<session id>:<wf_ run id>" */
export function machineRunId(
  machineId: string,
  sessionId: string,
  runId: string
): string {
  return `${PREFIX}:${machineId}:${sessionId}:${runId}`;
}

export function parseMachineRunId(raw: unknown): MachineRef | null {
  if (typeof raw !== "string" || raw.length > RUN_ID_MAX) return null;
  const parts = raw.split(":");
  if (parts.length !== 4 || parts[0] !== PREFIX) return null;
  const [, machineId, sessionId, runId] = parts;
  return MACHINE_ID.test(machineId) &&
    MACHINE_SESSION_ID.test(sessionId) &&
    WORKFLOW_RUN_ID.test(runId)
    ? { machineId, sessionId, runId }
    : null;
}

// ---- the machine's side: what it sends, clipped before it goes ----

const clipOr = (v: string | null, max: number) =>
  v === null ? null : clip(v, max);

/** A run as the machine sends it: its own text clipped, nothing else changed */
export function clipRunForHub(run: RunView): RunView {
  return {
    ...run,
    title: clip(run.title, TITLE_MAX),
    detail: clipOr(run.detail, DETAIL_MAX),
    where: clip(run.where, WHERE_MAX),
  };
}

export function clipDetailForHub(d: WorkflowDetail): WorkflowDetail {
  return {
    ...d,
    agents: d.agents.slice(0, AGENTS_MAX).map((a) => ({
      ...a,
      prompt: clipOr(a.prompt, PROMPT_MAX),
      result: clipOr(a.result, RESULT_MAX),
      error: clipOr(a.error, ERROR_MAX),
    })),
    notes: d.notes ? d.notes.slice(-NOTES_MAX) : null,
  };
}

// ---- the hub page's side: checking what came back ----

// Control characters and the marks that turn text around: never drawn
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f‪-‮⁦-⁩]/g;

/** One line of text, or null when it isn't a string */
function line(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  return clip(
    v
      .replace(CONTROL, "")
      .replace(/[\n\t]/g, " ")
      .trim(),
    max
  );
}

/** Text that may run over lines, or null */
function body(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const text = v.replace(CONTROL, "").trim();
  return text ? clip(text, max) : null;
}

const time = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/**
 * One run from a machine's list, rebuilt: its id, source, machine and
 * actions are the page's own; only checked, clipped text and times are
 * taken. null: not a run this page can show
 */
export function checkMachineRun(
  raw: unknown,
  machine: { id: string; name: string }
): RunView | null {
  if (!isObject(raw) || !MACHINE_ID.test(machine.id)) return null;
  const runId = raw.sourceId;
  if (typeof runId !== "string" || !WORKFLOW_RUN_ID.test(runId)) return null;
  const by = raw.startedBy;
  if (!isObject(by)) return null;
  const sessionId = by.sessionId;
  if (typeof sessionId !== "string" || !MACHINE_SESSION_ID.test(sessionId))
    return null;
  const state = raw.state as RunState;
  if (!RUN_STATES.includes(state)) return null;
  const startedAt = time(raw.startedAt);
  if (startedAt === null) return null;
  const endedAt = raw.endedAt === null ? null : time(raw.endedAt);
  const duration =
    typeof raw.durationMs === "number" &&
    Number.isFinite(raw.durationMs) &&
    raw.durationMs >= 0
      ? raw.durationMs
      : null;
  let project: RunView["project"] = null;
  if (isObject(raw.project)) {
    const id = line(raw.project.id, PROJECT_ID_MAX);
    const name = line(raw.project.name, PROJECT_NAME_MAX);
    // Its own key: never the same as a project on this server, or a filter
    if (id && name) project = { id: `m:${machine.id}:${id}`, name };
  }
  return {
    id: machineRunId(machine.id, sessionId, runId),
    source: "workflow",
    sourceId: runId,
    title: line(raw.title, TITLE_MAX) || "Workflow",
    detail: line(raw.detail, DETAIL_MAX) || null,
    where: line(raw.where, WHERE_MAX) || "",
    state,
    startedAt,
    endedAt,
    durationMs: duration,
    machine: { id: machine.id, name: machine.name },
    project,
    startedBy: {
      sessionId,
      name: line(by.name, TITLE_MAX) || "A chat",
    },
    actions: {
      open: { kind: "session", sessionId, machineId: machine.id },
      cancel: null,
      again: null,
    },
  };
}

/** A machine's list answer, checked; null when it can't be used at all */
export function checkMachineRuns(
  answer: unknown,
  machine: { id: string; name: string }
): RunView[] | null {
  if (!isObject(answer) || !Array.isArray(answer.runs)) return null;
  const seen = new Set<string>();
  const runs: RunView[] = [];
  for (const raw of answer.runs.slice(0, MACHINE_RUNS_MAX)) {
    const run = checkMachineRun(raw, machine);
    if (!run || seen.has(run.id)) continue;
    seen.add(run.id);
    runs.push(run);
  }
  return runs;
}

const AGENT_STATES: readonly AgentStepState[] = [
  "going",
  "passed",
  "failed",
  "cancelled",
];
const STATUSES: readonly WorkflowDetail["status"][] = [
  "running",
  "done",
  "failed",
  "stopped",
];

function checkAgent(raw: unknown): WorkflowAgentDetail | null {
  if (!isObject(raw)) return null;
  const agentId = raw.agentId;
  if (typeof agentId !== "string" || !AGENT_ID.test(agentId)) return null;
  const state = raw.state as AgentStepState;
  if (!AGENT_STATES.includes(state)) return null;
  const tokens =
    typeof raw.tokens === "number" &&
    Number.isFinite(raw.tokens) &&
    raw.tokens >= 0
      ? Math.round(raw.tokens)
      : null;
  return {
    agentId,
    label: line(raw.label, NAME_MAX) || "Agent",
    phase: line(raw.phase, PHASE_MAX) || null,
    state,
    startedAt: time(raw.startedAt),
    endedAt: time(raw.endedAt),
    tokens,
    model: line(raw.model, MODEL_MAX) || null,
    prompt: body(raw.prompt, PROMPT_MAX),
    result: body(raw.result, RESULT_MAX),
    error: body(raw.error, ERROR_MAX),
  };
}

/** A workflow's detail from a machine, checked; null when it can't be used */
export function checkMachineDetail(
  raw: unknown,
  runId: string
): WorkflowDetail | null {
  if (!isObject(raw) || raw.runId !== runId) return null;
  const status = raw.status as WorkflowDetail["status"];
  if (!STATUSES.includes(status)) return null;
  if (!Array.isArray(raw.agents) || raw.agents.length > AGENTS_MAX) return null;
  const phases: string[] = [];
  if (Array.isArray(raw.phases)) {
    for (const p of raw.phases.slice(0, PHASES_MAX)) {
      const name = line(p, PHASE_MAX);
      if (name && !phases.includes(name)) phases.push(name);
    }
  }
  const agents: WorkflowAgentDetail[] = [];
  const ids = new Set<string>();
  for (const a of raw.agents) {
    const agent = checkAgent(a);
    if (!agent || ids.has(agent.agentId)) continue;
    ids.add(agent.agentId);
    agents.push(agent);
  }
  let notes: string[] | null = null;
  if (Array.isArray(raw.notes)) {
    notes = raw.notes
      .slice(-NOTES_MAX)
      .map((n) => (typeof n === "string" ? n.replace(CONTROL, "") : ""))
      .map((n) => clip(n, NOTE_MAX));
    if (notes.length === 0) notes = null;
  }
  return {
    runId,
    name: line(raw.name, NAME_MAX) || "Workflow",
    status,
    phases,
    agents,
    notes,
    startedAt: time(raw.startedAt),
    endedAt: time(raw.endedAt),
    durationMs:
      typeof raw.durationMs === "number" &&
      Number.isFinite(raw.durationMs) &&
      raw.durationMs >= 0
        ? raw.durationMs
        : null,
  };
}

/**
 * A machine's page answer, checked and built into the same page a workflow
 * here has: the step graph from the checked detail (phases as columns,
 * agents as steps), each agent's facts, the narrator's lines. No earlier
 * runs or usual time
 */
export function checkMachineWorkflowPage(
  answer: unknown,
  ref: MachineRef,
  machine: { id: string; name: string },
  now: number
): RunPageData | null {
  if (!isObject(answer) || machine.id !== ref.machineId) return null;
  const run = checkMachineRun(answer.run, machine);
  if (!run || run.id !== machineRunId(ref.machineId, ref.sessionId, ref.runId))
    return null;
  const detail = checkMachineDetail(answer.detail, ref.runId);
  if (!detail) return null;
  const graph = workflowGraph(detail, ref.sessionId, now);
  run.where = graph.where;
  const session = isObject(answer.session) ? answer.session : null;
  return {
    run,
    graph,
    summary: null,
    steps: workflowStepDetails(detail),
    notes: detail.notes,
    kept: null,
    changes: null,
    earlier: [],
    usual: null,
    tail: null,
    session: { id: ref.sessionId, exists: session?.exists === true },
    logKind: detail.notes ? "notes" : null,
  };
}

// ---- how a machine answered, and the one line the page says ----

/**
 * A machine's answer as text, read no further than `max` bytes: a longer
 * one (by its stated length, or by what has arrived) is cancelled where it
 * stands and gives null, so a huge answer never lands in the page
 */
export async function readCapped(
  res: Response,
  max: number = ANSWER_MAX
): Promise<string | null> {
  const stated = Number(res.headers.get("content-length"));
  if (Number.isFinite(stated) && stated > max) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

export type MachineReadState = "ok" | "offline" | "older" | "refused" | "error";

/** Errors the hub gives when a machine can't be reached (lib/machine-marker.ts) */
const GONE = new Set([
  "machine_unknown",
  "machine_offline",
  "machine_unreachable",
]);

/**
 * What an answer through the relay means, before its body is checked.
 * `body` is the parsed JSON, or null when it wasn't JSON
 */
export function answerState(status: number, body: unknown): MachineReadState {
  const code = isObject(body) ? body.code : undefined;
  if (typeof code === "string" && GONE.has(code)) return "offline";
  if (status === 403) return "refused";
  if (status === 404 || status === 405) return "older";
  if (status >= 200 && status < 300)
    return isObject(body) && body.v === WORKFLOWS_V ? "ok" : "older";
  return "error";
}

/** The one plain line the Runs list shows for a machine whose workflows are missing */
export function machineNote(
  state: Exclude<MachineReadState, "ok">,
  name: string
): string {
  const who = name.trim() || "A linked machine";
  const on = name.trim() || "the linked machine";
  switch (state) {
    case "offline":
      return `${who} is offline, so its workflows aren't shown.`;
    case "older":
      return `Update AgentOS on ${on} to see its workflows here.`;
    case "refused":
      return `${who} couldn't confirm it's you, so its workflows aren't shown. Reload the page to try again.`;
    case "error":
      return `Couldn't read the workflows on ${on}. The list tries again in a moment.`;
  }
}

/** The same for one run's page */
export function machinePageNote(
  state: Exclude<MachineReadState, "ok">,
  name: string,
  /** The workflow as last read is still on screen */
  shown = false
): string {
  const who = name.trim() || "That machine";
  const on = name.trim() || "that machine";
  switch (state) {
    case "offline":
      return shown
        ? `${who} is offline. This updates again when it's back.`
        : `${who} is offline. This workflow shows again when it's back.`;
    case "older":
      return `Update AgentOS on ${on} to open its workflows here.`;
    case "refused":
      return `${who} couldn't confirm it's you. Reload the page to try again.`;
    case "error":
      return shown
        ? `Couldn't read this workflow on ${on} just now. This updates again when it can be read.`
        : `Couldn't read this workflow on ${on}. Try again in a moment.`;
  }
}

/**
 * A machine's workflow that can't be read now, as last read: it no longer
 * claims to be going on. A live run's "Running: ..." becomes "Last seen
 * running: ...", so the page never shows a run as live that it can't see
 */
export function lastSeenWhere(where: string, live: boolean): string {
  if (!live) return where;
  return /^(Running|Waiting|Queued)\b/.test(where)
    ? `Last seen ${where[0].toLowerCase()}${where.slice(1)}`
    : `Last seen: ${where}`;
}

/**
 * Machine runs merged into the hub's page of runs: when the hub has more
 * runs after its page, only the machine runs that fall within that page
 * are shown, so "Load more" stays in order
 */
export function mergeRuns(
  hub: readonly RunView[],
  machine: readonly RunView[],
  hubHasMore: boolean
): RunView[] {
  const oldest = hub.length ? hub[hub.length - 1].startedAt : -Infinity;
  const extra = hubHasMore
    ? machine.filter((r) => r.startedAt >= oldest)
    : machine;
  return [...hub, ...extra].sort(compareRuns);
}
