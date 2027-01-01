/**
 * Runs (Labs' Runs): reads every source the hub already keeps and maps each
 * to a RunView (lib/runs/sources). No table of its own and no call to a
 * linked machine: jobs come from the hub's machine_jobs, script runs from
 * script_runs, workflows from this server's Claude transcripts and
 * background agents from the cached `claude agents` list. Server only.
 */

import os from "os";
import { cachedBackgroundAgents } from "../claude-background";
import { listWorkflows, type WorkflowInfo } from "../claude-workflows";
import { getDb, type Session } from "../db";
import { here } from "../backup/peer";
import { jobsView } from "../jobs/hub";
import { getFlag } from "../flags";
import { commandView, listCommands, targetsOn } from "../commands/hub";
import type { CommandRun } from "../commands/types";
import { pipelinesOn } from "../pipelines/on";
import { listPipelineRuns, plainCommandIds } from "../pipelines/hub";
import { isMachineMode } from "../link/machine";
import { machinesOn } from "../link/server";
import { HUB_TARGET } from "../machine-marker";
import { readProjectConfigSync } from "../project-config";
import type { ScriptRun } from "../project-config-types";
import { getAllProjects } from "../projects";
import { coordStore } from "../coordinator/store";
import type { Plan } from "../coordinator/types";
import { reconcileRuns } from "../script-runs";
import { serverNameOr } from "../server-name";
import { locateTranscript } from "../transcript-locate";
import {
  countRuns,
  filterRuns,
  pageRuns,
  scopeRuns,
  sqliteTime,
} from "./format";
import { automationStore } from "../automations/store";
import type { AutomationRun } from "../automations/types";
import { compareView, type CompareView } from "../asks/compare";
import { askStore } from "../asks/store";
import type { AskKind, AskRun } from "../asks/types";
import { agentToRun } from "./sources/agents";
import { askToRun, compareToRun } from "./sources/asks";
import { automationToRun } from "./sources/automations";
import { commandToRun } from "./sources/commands";
import { jobToRun } from "./sources/jobs";
import { planToRun } from "./sources/plans";
import { scriptToRun } from "./sources/scripts";
import { workflowToRun } from "./sources/workflows";
import { workflowGraph } from "./steps";
import { readWorkflowDetail } from "./workflow-detail";
import {
  RUN_SOURCES,
  type RunQuery,
  type RunSource,
  type RunsResponse,
  type RunView,
  type SourceStatus,
} from "./types";

/**
 * Who asks. The user's page sees every run; a session's tool only the runs
 * it started (its jobs and its workflows), which it can read today through
 * GET /api/jobs and its own /api/sessions/[id]/subagents
 */
export type RunScope = { all: true } | { agentSession: string };

const SCRIPT_ROWS = 500;
const WORKFLOW_SESSIONS = 30;
const WORKFLOW_WINDOW_MS = 48 * 3_600_000;
const TRANSCRIPT_TTL_MS = 60_000;
const WORKFLOWS_TTL_MS = 10_000;
/**
 * The user's whole read, shared by the list and the sidebar's counts and by
 * every open tab: each request would otherwise reconcile the script runs,
 * read every project's config and ask the background-agents cache again
 */
const READ_TTL_MS = 2_000;

// On globalThis: a live lookup asks tmux, and the page asks every few
// seconds while a run is going
const shared = globalThis as unknown as {
  __agentosRunTranscripts?: Map<string, { file: string | null; at: number }>;
  __agentosRunWorkflows?: Map<string, { runs: RunView[]; at: number }>;
  __agentosRunReads?: Map<string, { read: Read; at: number }>;
  __agentosRunWorkflowWhere?: Map<string, string>;
};

const WHERE_MEMO_MAX = 500;

/**
 * A workflow's where words from its files in full, as its page says them
 * (the list's own read doesn't know which agent failed). Kept per run
 * until it changes, so a finished run's files are read once
 */
async function workflowWhereOf(
  file: string,
  info: WorkflowInfo,
  sessionId: string,
  light: string
): Promise<string> {
  const memo = (shared.__agentosRunWorkflowWhere ??= new Map());
  const key = `${file}\n${info.runId}\n${info.status}\n${info.updatedAt}\n${info.agents.length}`;
  const hit = memo.get(key);
  if (hit !== undefined) return hit;
  let where = light;
  try {
    const detail = await readWorkflowDetail(file, info.runId);
    if (detail) where = workflowGraph(detail, sessionId, Date.now()).where;
  } catch {
    // Its files unreadable: the list's own words stand
  }
  if (memo.size >= WHERE_MEMO_MAX) memo.clear();
  memo.set(key, where);
  return where;
}

interface Read {
  runs: RunView[];
  sources: Record<RunSource, SourceStatus>;
}

export interface Context {
  hub: { id: string; name: string };
  projectNames: Map<string, string>;
  projects: { id: string; name: string; working_directory: string }[];
}

/** The server's own name; unset, "This server" (it starts a column) */
function hubName(): string {
  const name = here().name;
  return name === serverNameOr(null) ? "This server" : name;
}

export function context(): Context {
  const projects = getAllProjects()
    .filter((p) => !p.is_uncategorized)
    .map((p) => ({
      id: p.id,
      name: p.name,
      working_directory: p.working_directory,
    }));
  return {
    hub: { id: HUB_TARGET, name: hubName() },
    projectNames: new Map(projects.map((p) => [p.id, p.name])),
    projects,
  };
}

function jobRuns(ctx: Context, scope: RunScope): RunView[] | "off" {
  if (isMachineMode() || !machinesOn()) return "off";
  const session = "agentSession" in scope ? scope.agentSession : undefined;
  return jobsView({ limit: 200, session }).jobs.map((job) =>
    jobToRun(job, ctx.projectNames)
  );
}

/** Command runs (lib/commands): this server's and linked machines' */
function commandRuns(ctx: Context, scope: RunScope): RunView[] | "off" {
  if (isMachineMode() || !getFlag("runs")) return "off";
  const session = "agentSession" in scope ? scope.agentSession : undefined;
  const recent = listCommands({ session, limit: 200 });
  if (!pipelinesOn())
    return recent.map((run) => commandToRun(run, ctx.projectNames, ctx.hub));
  // A saved pipeline's steps are shown as that pipeline's run, not on their
  // own: left out before the limit, so steps never push a plain run off
  const read = new Map(recent.map((run) => [run.id, run]));
  return plainCommandIds({ session, limit: 200 })
    .map((id) => read.get(id) ?? commandView(id))
    .filter((run): run is CommandRun => run !== null)
    .map((run) => commandToRun(run, ctx.projectNames, ctx.hub));
}

/** Saved pipelines' runs (lib/pipelines): Labs' Pipelines only */
function pipelineRuns(ctx: Context, scope: RunScope): RunView[] | "off" {
  if (!pipelinesOn()) return "off";
  const session = "agentSession" in scope ? scope.agentSession : undefined;
  return listPipelineRuns(ctx, { session, limit: 200 });
}

async function scriptRuns(ctx: Context): Promise<RunView[]> {
  await reconcileRuns();
  const rows = getDb()
    .prepare(`SELECT * FROM script_runs ORDER BY started_at DESC LIMIT ?`)
    .all(SCRIPT_ROWS) as ScriptRun[];
  // Each project's scripts are read once for their names
  const names = new Map<string, Map<string, string>>();
  const nameOf = (projectId: string, scriptId: string): string | null => {
    let scripts = names.get(projectId);
    if (!scripts) {
      scripts = new Map();
      const dir = ctx.projects.find(
        (p) => p.id === projectId
      )?.working_directory;
      try {
        for (const s of dir
          ? (readProjectConfigSync(dir).effective.scripts ?? [])
          : []) {
          if (s?.id && s.name) scripts.set(s.id, s.name);
        }
      } catch {
        // No names: the script's id stands in
      }
      names.set(projectId, scripts);
    }
    return scripts.get(scriptId) ?? null;
  };
  return rows.map((row) =>
    scriptToRun(
      row,
      nameOf(row.project_id, row.script_id),
      ctx.projectNames.get(row.project_id) ?? null,
      ctx.hub
    )
  );
}

export async function transcriptOf(session: Session): Promise<string | null> {
  const cache = (shared.__agentosRunTranscripts ??= new Map());
  const hit = cache.get(session.id);
  if (hit && Date.now() - hit.at < TRANSCRIPT_TTL_MS) return hit.file;
  let file: string | null = null;
  try {
    file = (await locateTranscript(session))?.file ?? null;
  } catch {
    file = null;
  }
  cache.set(session.id, { file, at: Date.now() });
  return file;
}

async function workflowRuns(ctx: Context, scope: RunScope): Promise<RunView[]> {
  const key = "agentSession" in scope ? `s:${scope.agentSession}` : "all";
  const cache = (shared.__agentosRunWorkflows ??= new Map());
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < WORKFLOWS_TTL_MS) return hit.runs;

  const db = getDb();
  const sessions = (
    "agentSession" in scope
      ? db
          .prepare(
            `SELECT * FROM sessions WHERE id = ?
             AND COALESCE(agent_type, 'claude') = 'claude'`
          )
          .all(scope.agentSession)
      : db
          .prepare(
            `SELECT * FROM sessions WHERE COALESCE(agent_type, 'claude') = 'claude'
             ORDER BY updated_at DESC LIMIT ?`
          )
          .all(WORKFLOW_SESSIONS)
  ) as Session[];
  const since = Date.now() - WORKFLOW_WINDOW_MS;
  const runs: RunView[] = [];
  for (const session of sessions) {
    if (
      (sqliteTime(session.updated_at) ?? 0) < since &&
      !("agentSession" in scope)
    )
      continue;
    try {
      const file = await transcriptOf(session);
      if (!file) continue;
      for (const info of listWorkflows(file)) {
        const run = workflowToRun(
          info,
          session,
          session.project_id
            ? (ctx.projectNames.get(session.project_id) ?? null)
            : null,
          ctx.hub
        );
        if (!run) continue;
        run.where = await workflowWhereOf(file, info, session.id, run.where);
        runs.push(run);
      }
    } catch {
      // One unreadable transcript skips that session only
    }
  }
  cache.set(key, { runs, at: Date.now() });
  return runs;
}

/** Labs' Coordinator chats' plans, read as they are stored; off with the flag */
const plansOn = () => getFlag("coordinator") && !isMachineMode();

function chatName(id: string): string | null {
  const row = getDb()
    .prepare(`SELECT name FROM sessions WHERE id = ?`)
    .get(id) as { name: string } | undefined;
  return row?.name ?? null;
}

const planView = (plan: Plan, ctx: Context): RunView =>
  planToRun(
    plan,
    chatName(plan.sessionId),
    plan.projectId ? (ctx.projectNames.get(plan.projectId) ?? null) : null,
    ctx.hub
  );

function planRuns(ctx: Context, scope: RunScope): RunView[] | "off" {
  if (!plansOn()) return "off";
  const store = coordStore(getDb());
  const plans =
    "agentSession" in scope ? store.list(scope.agentSession) : store.list();
  return plans.map((p) => planView(p, ctx));
}

/** One plan as a run, for its page; null when there is none or it's off */
export function planRun(id: string): { plan: Plan; view: RunView } | null {
  if (!plansOn()) return null;
  const plan = coordStore(getDb()).get(id);
  return plan ? { plan, view: planView(plan, context()) } : null;
}

/** Labs' Automations' runs, read as they are stored; off with the flag */
const automationsOn = () => getFlag("automations") && !isMachineMode();

function machineNameOf(id: string): string {
  const row = getDb()
    .prepare(`SELECT name FROM machines WHERE id = ?`)
    .get(id) as { name: string } | undefined;
  return row?.name || "A linked machine";
}

function automationViews(ctx: Context, runs: AutomationRun[]): RunView[] {
  const store = automationStore(getDb());
  const autos = new Map(store.list().map((a) => [a.id, a]));
  const machines = new Map<string, { id: string; name: string }>();
  const machineOf = (target: string) => {
    if (target === "hub") return ctx.hub;
    let m = machines.get(target);
    if (!m)
      machines.set(target, (m = { id: target, name: machineNameOf(target) }));
    return m;
  };
  return runs.map((run) => {
    const a = autos.get(run.automationId) ?? null;
    return automationToRun(
      run,
      a && {
        name: a.name,
        projectId: a.projectId,
        projectName:
          (a.projectId && ctx.projectNames.get(a.projectId)) || a.projectName,
      },
      machineOf(run.target)
    );
  });
}

function automationRuns(ctx: Context): RunView[] | "off" {
  if (!automationsOn()) return "off";
  return automationViews(ctx, automationStore(getDb()).recentRuns(200));
}

/** One automation run, for its page; null when there is none or it's off */
export function automationRun(
  id: number
): { run: AutomationRun; view: RunView } | null {
  if (!automationsOn()) return null;
  const run = automationStore(getDb()).run(id);
  if (!run) return null;
  return { run, view: automationViews(context(), [run])[0] };
}

/** Labs' Research or Compare models, read as it is stored; off with its flag */
const asksOn = (kind: AskKind) => getFlag(kind) && !isMachineMode();

/** The chat is still in AgentOS's list */
export function sessionThere(id: string): boolean {
  return !!getDb().prepare(`SELECT 1 FROM sessions WHERE id = ?`).get(id);
}

/** A comparison's run comes from its blinded view only */
const compareRun = (run: AskRun, hub: Context["hub"], now: number) => {
  const compare = compareView(run, sessionThere, now);
  return { compare, view: compareToRun(compare, hub) };
};

function askRuns(ctx: Context, kind: AskKind): RunView[] | "off" {
  if (!asksOn(kind)) return "off";
  const now = Date.now();
  return askStore(getDb())
    .list(200)
    .filter((run) => run.kind === kind)
    .map((run) =>
      kind === "compare"
        ? compareRun(run, ctx.hub, now).view
        : askToRun(run, ctx.hub, sessionThere)
    );
}

/**
 * One research run or comparison, for its page; null when there is none
 * or its flag is off. A comparison comes with its blinded view
 */
export function askRun(
  id: string,
  now = Date.now()
): { run: AskRun; view: RunView; compare: CompareView | null } | null {
  const run = askStore(getDb()).get(id);
  if (!run || !asksOn(run.kind)) return null;
  if (run.kind === "compare")
    return { run, ...compareRun(run, context().hub, now) };
  return {
    run,
    view: askToRun(run, context().hub, sessionThere),
    compare: null,
  };
}

async function agentRuns(ctx: Context): Promise<RunView[]> {
  const agents = await cachedBackgroundAgents();
  const home = process.env.HOME || os.homedir();
  return agents
    .map((a) => agentToRun(a, ctx.projects, ctx.hub, home))
    .filter((r): r is RunView => r !== null);
}

/** Every run the scope may see from the sources asked for, unfiltered */
async function readSources(
  ctx: Context,
  scope: RunScope,
  wanted: (source: RunSource) => boolean
): Promise<Read> {
  const agent = "agentSession" in scope;
  const sources = Object.fromEntries(
    RUN_SOURCES.map((s) => [s, "off"])
  ) as Record<RunSource, SourceStatus>;
  const all: RunView[] = [];

  const take = async (
    source: RunSource,
    read: () => RunView[] | "off" | Promise<RunView[]>
  ) => {
    if (!wanted(source)) return;
    try {
      const runs = await read();
      if (runs === "off") return;
      sources[source] = "ok";
      all.push(...runs);
    } catch (error) {
      console.error(`[runs] ${source}:`, error);
      sources[source] = "error";
    }
  };

  await take("job", () => jobRuns(ctx, scope));
  // A session's tool sees no script runs or background agents: no chat is
  // stored with either, so none of them is its own
  if (!agent) await take("script", () => scriptRuns(ctx));
  await take("workflow", () => workflowRuns(ctx, scope));
  if (!agent) await take("agent", () => agentRuns(ctx));
  await take("command", () => commandRuns(ctx, scope));
  await take("pipeline", () => pipelineRuns(ctx, scope));
  await take("plan", () => planRuns(ctx, scope));
  // The owner's alone: no chat started an automation, so none is a chat's own
  if (!agent) await take("automation", () => automationRuns(ctx));
  // The owner's alone too: a chat can't start research
  if (!agent) await take("research", () => askRuns(ctx, "research"));
  if (!agent) await take("compare", () => askRuns(ctx, "compare"));
  return { runs: all, sources };
}

/**
 * The user's read, kept a moment so a burst of asks reads the sources once.
 * `fresh` (the page's ask right after it cancelled or started a run) reads
 * the sources now and drops every kept read, so none of them shows the run
 * as it was before
 */
async function sharedRead(
  ctx: Context,
  wanted: (source: RunSource) => boolean,
  fresh = false
): Promise<Read> {
  const key = RUN_SOURCES.filter(wanted).join(",");
  const cache = (shared.__agentosRunReads ??= new Map());
  if (fresh) cache.clear();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < READ_TTL_MS) return hit.read;
  const read = await readSources(ctx, { all: true }, wanted);
  cache.set(key, { read, at: Date.now() });
  return read;
}

/** The runs a query asks for, as the scope allows */
export async function listRuns(
  query: RunQuery,
  scope: RunScope
): Promise<RunsResponse> {
  const ctx = context();
  const wanted = (source: RunSource) =>
    !query.sources || query.sources.includes(source);
  // A session's own read is never shared: it is a different scope
  const { runs: all, sources } =
    "agentSession" in scope
      ? await readSources(ctx, scope, wanted)
      : await sharedRead(ctx, wanted, query.fresh === true);

  // The scope again, whatever a source returned: a session's own only
  const mine =
    "agentSession" in scope
      ? all.filter((r) => r.startedBy?.sessionId === scope.agentSession)
      : all;
  const scoped = scopeRuns(mine, { ...query, state: "all" });
  const page = pageRuns(filterRuns(scoped, query), query);
  return {
    runs: page.runs,
    next: page.next,
    counts: countRuns(scoped),
    sources: { ...sources },
    here: ctx.hub.name,
    ...(sources.command === "off" || "agentSession" in scope
      ? {}
      : { commands: { targetsOn: targetsOn() } }),
  };
}
