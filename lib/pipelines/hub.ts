/**
 * Saved pipelines on the hub: listing a project's (or a chat's own)
 * pipeline files, saving them (the owner's save approves that version; a
 * chat's save is recorded as that chat's own), the owner's approvals,
 * starting, running again and stopping, and the runner that takes each
 * live run one step at a time. Every command step is one ordinary command
 * run made through createCommand (lib/commands/hub.ts), under the starting
 * chat's identity (or the owner's), so every command-run guard applies to
 * every step; nothing here runs a program itself. The runner's ticker runs
 * only while a pipeline run is live and Pipelines is on. Nothing runs by
 * itself here: a trigger's run starts only through startTriggered, called
 * by lib/pipelines/triggers-hub.ts. Hub only. Server only.
 */

import { here } from "../backup/peer";
import {
  commandView,
  testsAwaited,
  CommandRefused,
  createCommand,
  findCommandTarget,
  stopCommandRun,
  whyNotCommand,
  type CommandTarget,
} from "../commands/hub";
import {
  COMMAND_REFUSALS,
  HERE,
  cleanTitle,
  type CodeFrom,
  type CommandRun,
} from "../commands/types";
import { getDb, queries, type Project, type Session } from "../db";
import { getFlag } from "../flags";
import { isOver } from "../jobs/types";
import { isMachineMode } from "../link/machine";
import { machineById } from "../link/store";
import { earlierRuns } from "../runs/history";
import {
  pipelineHistoryRow,
  runDefinition,
  type PipelineRunInput,
} from "../runs/pipeline-steps";
import { pipelineToRun } from "../runs/sources/pipelines";
import type { RunView } from "../runs/types";
import { parseStartedBy } from "../session-started-by";
import { expandHome, sessionCwd } from "../transcript-locate";
import { lineDiff } from "./diff";
import { listFiles, readOne, writeOne, type FileRead } from "./files";
import {
  cleanPipelineInput,
  hasCommandSteps,
  parsePipeline,
  serializePipeline,
  slugFromName,
  stepMinutes,
} from "./format";
import { pipelinesOn, PipelineRefused } from "./on";
import {
  againFromIndex,
  approvalState,
  mayChatStart,
  nextMove,
  outcomeOf,
  spaceAskMode,
  spaceModeFor,
} from "./rules";
import { endSpaceFor, keptUntil, tellUntold } from "./space-hub";
import {
  cleanLogLine,
  doingWords,
  emptyCounts,
  foldCounts,
  nextStepName,
  usualMs,
  type Counts,
} from "./progress";
import { readRange, readTail } from "../commands/log-store";
import { liveTailOf } from "../commands/hub";
import { CAP_PIPELINES } from "../link/protocol";
import { CAP_PIPE_SIM } from "../link/sim-word";
import { hubChatsOn, hubSimOn } from "../sim/hub-word";
import {
  SIM_COMMAND,
  SIM_MINUTES,
  SIM_WORDS,
  hasSimSteps,
  hubSimWhyNot,
  isPlaceholder,
  isSimStep,
  simDoingWords,
  simWireOf,
} from "./sim-steps";
import { linkHub } from "../link/server";
import { CAP_PIPE_AGENT } from "../link/protocol";
import { CAP_PIPE_POSE } from "../link/sim-word";
import {
  AGENT_COMMAND,
  AGENT_WORDS,
  APPROVE_WORDS,
  POSES_COMMAND,
  POSES_MINUTES,
  POSE_WORDS,
  agentWireOf,
  approveUntil,
  isAgentStep,
  isApproveStep,
  isPoseStep,
  poseWireOf,
  reportAskOf,
  unsettablePoses,
} from "./extra-steps";
import { createHash } from "crypto";
import * as store from "./store";
import { sourceText, TRIGGER_WORDS, type TriggerSource } from "./triggers";
import {
  LIVE_MAX,
  LIVE_PER_CHAT,
  PIPELINE_REFUSALS as R,
  PIPELINES_MAX,
  PL_ID,
  SLUG,
  TICK_MS,
  type AllowedBy,
  type Move,
  type PipelineDef,
  type PipelineFull,
  type PipelineList,
  type PipelineListItem,
  type PipelineRunRow,
  type StopReason,
  type SpaceAsk,
  type SpaceMode,
  type StepProgress,
  FILE_MAX,
  MACHINE_ID,
  PROGRESS_READ_MAX,
  PROGRESS_TAIL,
  PROJECT_ID,
  PROJECT_NAME_MAX,
} from "./types";

const ID = /^[\w-]{1,100}$/;
const HASH = /^[0-9a-f]{64}$/;

/** The Runs context the views need (lib/runs/server.ts context) */
export interface ViewContext {
  hub: { id: string; name: string };
  projectNames: ReadonlyMap<string, string>;
}

const shared = globalThis as typeof globalThis & {
  __agentosPipelines?: {
    timer: NodeJS.Timeout | null;
    working: Promise<void> | null;
    started: boolean;
    /** Over runs' views don't change: kept, a bounded few */
    views: Map<string, RunView>;
    /** A going step's progress, by its command run (the owner's page only) */
    progress?: Map<
      string,
      { counts: Counts; doing: string | null; seen: number }
    >;
    /** A step's usual time, by `${run}:${idx}`, computed once */
    usual?: Map<string, number | null>;
  };
};
const state = (): NonNullable<typeof shared.__agentosPipelines> =>
  (shared.__agentosPipelines ??= {
    timer: null,
    working: null,
    started: false,
    views: new Map(),
  });

const getSession = (id: string) =>
  (queries.getSession(getDb()).get(id) as Session | undefined) ?? null;
const getProject = (id: string) =>
  (queries.getProject(getDb()).get(id) as Project | undefined) ?? null;

// ---- who and where ----

/** The owner's project: one that exists and isn't "uncategorized" */
export function ownerProject(id: unknown): Project {
  const project = typeof id === "string" && ID.test(id) ? getProject(id) : null;
  if (!project || project.is_uncategorized)
    throw new PipelineRefused(R.no_project, 404);
  return project;
}

const projectFolder = (p: Project) =>
  p.working_directory ? expandHome(p.working_directory) : null;

/** A chat's own session and project; its folder is its own (worktree or directory) */
function chatOf(sessionId: string): { session: Session; project: Project } {
  const session = getSession(sessionId);
  if (!session) throw new PipelineRefused(COMMAND_REFUSALS.no_session, 403);
  const project = session.project_id ? getProject(session.project_id) : null;
  if (!project || project.is_uncategorized)
    throw new PipelineRefused(R.not_in_project, 409);
  return { session, project };
}

/** A session another machine's session (or a job) started gets no reach here */
function refuseStarted(session: Session): void {
  const by = parseStartedBy(session.started_by);
  if (by) {
    throw new PipelineRefused(
      by.job ? COMMAND_REFUSALS.from_job : COMMAND_REFUSALS.from_started,
      403
    );
  }
}

/** The machine a pipeline runs on; null when no machine has that name */
function targetOf(def: Pick<PipelineDef, "machine">): CommandTarget | null {
  return findCommandTarget(def.machine ?? HERE);
}

/**
 * Why a pipeline's simulator steps can't run on this target now; null when
 * they can. `chat`: a chat starts (or started) the run
 */
export function simWhyNot(target: CommandTarget, chat: boolean): string | null {
  const m = target.machine;
  return hubSimWhyNot({
    linked: !!m,
    machineName: target.name,
    simOn: hubSimOn(),
    canRun: !!m && linkHub().hasCap(m.id, CAP_PIPE_SIM) === true,
    chat,
    chatsAllowed: !!m && hubChatsOn(m.id),
  });
}

/** A pipeline with a step that needs the run's simulator */
const needsSim = (def: Pick<PipelineDef, "steps">) =>
  hasSimSteps(def) || def.steps.some(isPoseStep);

/**
 * Why a pipeline's agent steps can't run on this target now; null when
 * they can: a linked machine whose "agents" switch is on, on an AgentOS
 * that runs them
 */
export function agentWhyNot(target: CommandTarget): string | null {
  const m = target.machine;
  if (!m) return AGENT_WORDS.not_linked;
  if (m.agents !== 1) return AGENT_WORDS.agents_off(m.name);
  if (
    linkHub().hasCap(m.id, CAP_PIPE_AGENT) !== true ||
    linkHub().hasCap(m.id, CAP_PIPELINES) !== true
  )
    return AGENT_WORDS.old(m.name);
  return null;
}

/** Why a pipeline's screenshots in each pose can't be taken there; null when they can */
export function poseWhyNot(
  def: Pick<PipelineDef, "steps">,
  target: CommandTarget,
  chat: boolean
): string | null {
  const steps = def.steps.filter(isPoseStep);
  if (steps.length === 0) return null;
  for (const s of steps) {
    const cant = unsettablePoses(s.screenshots!);
    if (cant.length) return POSE_WORDS.cant_set(cant);
  }
  const sim = simWhyNot(target, chat);
  if (sim) return sim;
  const m = target.machine;
  if (!m || linkHub().hasCap(m.id, CAP_PIPE_POSE) !== true)
    return POSE_WORDS.old(target.name);
  return null;
}

/** Why the agent and pose steps of a pipeline can't run there; null when they can */
export function extraWhyNot(
  def: Pick<PipelineDef, "steps">,
  target: CommandTarget,
  chat: boolean
): string | null {
  if (def.steps.some(isAgentStep)) {
    const no = agentWhyNot(target);
    if (no) return no;
  }
  return poseWhyNot(def, target, chat);
}

const machineNameOf = (id: string) =>
  id === HERE
    ? here().name
    : (machineById(id)?.name ?? "a machine no longer linked");

// ---- reading ----

const RUN_STATE = {
  running: "running",
  passed: "passed",
  failed: "failed",
  cancelled: "cancelled",
} as const;

function itemOf(
  projectId: string,
  read: FileRead,
  { session, user }: { session?: string; user: boolean }
): PipelineListItem {
  const parsed =
    read.error === null && read.text !== null ? parsePipeline(read.text) : null;
  const def = parsed?.ok ? parsed.def : null;
  const error =
    read.error ?? (parsed && !parsed.ok ? parsed.error : null) ?? null;
  const target = def ? targetOf(def) : null;
  const machineName = def?.machine ?? here().name;
  const approved = read.hash
    ? store.isApproved(projectId, read.slug, read.hash)
    : false;
  const newest = store.newestApproval(projectId, read.slug);
  const writers = read.hash
    ? store.writersOf(projectId, read.slug, read.hash)
    : [];
  const writer = writers[0];
  const last = store.runsOf(projectId, read.slug, 1)[0];
  const item: PipelineListItem = {
    file: read.slug,
    name: def?.name ?? null,
    machine: {
      name: machineName,
      id: target?.id ?? null,
      why: def
        ? target
          ? (whyNotCommand(target, user) ??
            (hasSimSteps(def) ? simWhyNot(target, !user) : null) ??
            extraWhyNot(def, target, !user))
          : R.no_machine(machineName)
        : null,
      ...(target ? { copy: spaceOfTarget(target) } : {}),
    },
    steps: def?.steps ?? null,
    version: read.hash.slice(0, 8),
    hash: read.hash,
    approval: approvalState({
      approved,
      earlierApproved: !!newest && newest.hash !== read.hash,
      chatWrote: writers.length > 0,
    }),
    savedBy: writer
      ? {
          sessionId: writer.session_id,
          name: getSession(writer.session_id)?.name ?? "A chat",
        }
      : null,
    error,
    size: read.size,
    last: last
      ? {
          runId: `pipeline:${last.id}`,
          number: last.number,
          state: RUN_STATE[last.state],
          at: last.created_at,
        }
      : null,
  };
  if (session !== undefined) {
    const may = def
      ? mayChatStart({
          approved,
          writers: writers.map((w) => w.session_id),
          session,
        })
      : null;
    item.mayStart = may;
    item.why =
      error ??
      (def && !hasCommandSteps(def) ? R.no_commands : null) ??
      (may === null && def ? R.not_approved(def.name) : null) ??
      item.machine.why;
  }
  return item;
}

/** A project's pipelines (the owner) or a chat's own folder's (a chat) */
export function listFor(
  who: { user: true; project: unknown } | { session: string }
): PipelineList {
  let project: Project;
  let folder: string | null;
  let session: string | undefined;
  if ("session" in who) {
    const chat = chatOf(who.session);
    project = chat.project;
    folder = sessionCwd(chat.session);
    session = who.session;
  } else {
    project = ownerProject(who.project);
    folder = projectFolder(project);
  }
  const list = listFiles(folder);
  return {
    project: { id: project.id, name: project.name },
    folder: list.folder,
    pipelines: list.files.map((f) =>
      itemOf(project.id, f, { session, user: !("session" in who) })
    ),
    more: list.more,
  };
}

const slugOf = (file: unknown): string => {
  if (typeof file !== "string" || !SLUG.test(file))
    throw new PipelineRefused(R.bad_file, 400);
  return file;
};

/** One pipeline in full, for the owner: its text, the diff from the approved version, its runs */
export function fullFor(projectId: unknown, file: unknown): PipelineFull {
  const project = ownerProject(projectId);
  const slug = slugOf(file);
  const read = readOne(projectFolder(project), slug);
  if (read.folder !== "ok")
    throw new PipelineRefused(
      read.folder === "missing" ? R.folder_missing : R.folder_refused,
      409
    );
  if (!read.file) throw new PipelineRefused(R.no_pipeline, 404);
  const item = itemOf(project.id, read.file, { user: true });
  const text = read.file.text ?? "";
  const newest = store.newestApproval(project.id, slug);
  const history = store
    .runsOf(project.id, slug, 6)
    .map((r) => pipelineHistoryRow(r, machineNameOf(r.machine_id)));
  return {
    item,
    text,
    approvedText: newest?.text ?? null,
    diff:
      item.approval === "changed" && newest
        ? lineDiff(newest.text, text)
        : null,
    earlier: earlierRuns(history, ""),
  };
}

// ---- saving ----

export interface SaveInput {
  def: unknown;
  /** An edit: the file and the hash of the version the editor opened */
  file?: unknown;
  baseHash?: unknown;
  /** A new pipeline with a file name of the chat's choosing */
  newFile?: unknown;
}

export function save(
  folder: string | null,
  input: SaveInput,
  edit: boolean
): { slug: string; read: FileRead; hash: string } {
  // Triggers are never part of the file: the owner sets them on their own
  // (lib/pipelines/triggers-hub.ts), so any in a body are left out
  const clean = cleanPipelineInput(withoutTriggers(input.def));
  if (!clean.ok)
    throw new PipelineRefused(clean.error, 400, { field: clean.field });
  const text = serializePipeline(clean.def);
  const list = listFiles(folder);
  if (list.folder !== "ok")
    throw new PipelineRefused(
      list.folder === "missing" ? R.folder_missing : R.folder_refused,
      409
    );
  let slug: string;
  let baseHash: string | null = null;
  if (edit) {
    slug = slugOf(input.file);
    if (typeof input.baseHash !== "string" || !HASH.test(input.baseHash))
      throw new PipelineRefused(R.changed, 409, { conflict: "changed" });
    baseHash = input.baseHash;
  } else {
    if (list.slugs.length >= PIPELINES_MAX)
      throw new PipelineRefused(R.project_full, 409);
    slug =
      input.newFile !== undefined && input.newFile !== null
        ? slugOf(input.newFile)
        : slugFromName(clean.def.name, list.slugs);
  }
  const wrote = writeOne(folder, slug, text, { baseHash });
  if (!wrote.ok) {
    if ("conflict" in wrote)
      throw new PipelineRefused(
        wrote.conflict === "taken" ? R.taken : R.changed,
        409,
        { conflict: wrote.conflict }
      );
    throw new PipelineRefused(wrote.refused, 409);
  }
  const read = readOne(folder, slug).file;
  if (!read) throw new PipelineRefused(R.write_failed, 500);
  return { slug, read, hash: wrote.hash };
}

function withoutTriggers(def: unknown): unknown {
  if (!def || typeof def !== "object" || Array.isArray(def)) return def;
  if (!Object.prototype.hasOwnProperty.call(def, "triggers")) return def;
  const { triggers: _left, ...rest } = def as Record<string, unknown>;
  void _left;
  return rest;
}

/** The owner's save: written to the project's folder, and that version approved */
export function saveOwner(
  projectId: unknown,
  input: SaveInput,
  edit: boolean,
  now = Date.now()
): PipelineListItem {
  const project = ownerProject(projectId);
  const saved = save(projectFolder(project), input, edit);
  store.insertApproval(
    project.id,
    saved.slug,
    saved.hash,
    serializeOf(saved.read),
    now
  );
  return itemOf(project.id, saved.read, { user: true });
}

const serializeOf = (read: FileRead) => read.text ?? "";

/**
 * A chat's save: written to its own folder, and recorded as that chat's
 * own (the only way a chat may run a version the owner hasn't approved)
 */
export function saveChat(
  sessionId: string,
  input: SaveInput,
  edit: boolean,
  now = Date.now()
): PipelineListItem {
  const { session, project } = chatOf(sessionId);
  refuseStarted(session);
  const saved = save(sessionCwd(session), input, edit);
  store.insertWrite(project.id, saved.slug, saved.hash, session.id, now);
  return itemOf(project.id, saved.read, { session: session.id, user: false });
}

/** The owner approves the version they saw */
export function approve(
  projectId: unknown,
  file: unknown,
  hash: unknown,
  now = Date.now()
): PipelineListItem {
  const project = ownerProject(projectId);
  const slug = slugOf(file);
  const read = readOne(projectFolder(project), slug).file;
  if (!read) throw new PipelineRefused(R.no_pipeline, 404);
  if (typeof hash !== "string" || read.hash !== hash)
    throw new PipelineRefused(R.changed, 409, { conflict: "changed" });
  if (read.error || read.text === null)
    throw new PipelineRefused(read.error ?? R.unreadable, 409);
  const parsed = parsePipeline(read.text);
  if (!parsed.ok) throw new PipelineRefused(parsed.error, 409);
  store.insertApproval(project.id, slug, read.hash, read.text, now);
  return itemOf(project.id, read, { user: true });
}

// ---- starting ----

function liveTotal(): number {
  return store.liveRuns().length;
}

interface Begin {
  project: Pick<Project, "id">;
  slug: string;
  name: string;
  hash: string;
  text: string;
  def: PipelineDef;
  target: CommandTarget;
  codeFrom: CodeFrom;
  via: PipelineRunRow["via"];
  session: Session | null;
  allowedBy: AllowedBy;
  againOf: string | null;
  /** The second slice: decided here when left out */
  space?: SpaceMode;
  /** A machine project: its machine and its name */
  home?: string | null;
  projectName?: string | null;
  /** Run again from this step: the steps before it are carried */
  fromStep?: number | null;
  /** The earlier run's command runs, by step (carried steps) */
  carried?: readonly (string | null)[];
  /** The earlier run whose kept copy this run takes */
  takes?: string | null;
  /** A trigger's run: what started it, and the trigger */
  source?: TriggerSource | null;
}

/** One copy for all the steps where the machine can; else main's fresh copy per step */
function spaceOfTarget(target: CommandTarget): SpaceMode {
  return spaceModeFor({
    machineId: target.id,
    hasCap: target.machine ? linkHub().hasCap(target.id, CAP_PIPELINES) : null,
  });
}

function begin(b: Begin, ctx: ViewContext, now: number): RunView {
  if (liveTotal() >= LIVE_MAX) throw new PipelineRefused(R.all_live, 429);
  const from = b.fromStep ?? null;
  const id = store.newRunId();
  let row: PipelineRunRow;
  try {
    row = insertRunOf(b, id, from, now);
  } catch (error) {
    if (error instanceof store.CopyTaken) {
      const old = b.takes ? store.runRow(b.takes) : null;
      throw new PipelineRefused(R.copy_taken(old?.number ?? 0), 409, {
        conflict: "copy_taken",
      });
    }
    throw error;
  }
  // The first step starts now, in this same block: its refusal is seen at once
  advance(row, now);
  ensureTicker();
  return viewOf(row.id, ctx)!;
}

function insertRunOf(
  b: Begin,
  id: string,
  from: number | null,
  now: number
): PipelineRunRow {
  return store.insertRun(
    {
      id,
      project_id: b.project.id,
      file: b.slug,
      name: b.name,
      hash: b.hash,
      text: b.text,
      machine_id: b.target.id,
      code_from: JSON.stringify(b.codeFrom),
      via: b.via,
      origin_session: b.via === "chat" ? (b.session?.id ?? null) : null,
      origin_name: b.via === "chat" ? (b.session?.name ?? null) : null,
      allowed_by: b.allowedBy,
      created_at: now,
      again_of: b.againOf,
      home: b.home ?? null,
      project_name: b.projectName ?? null,
      space: b.space ?? spaceOfTarget(b.target),
      from_step: from,
      source: b.source ? JSON.stringify(b.source) : null,
      trigger_id: b.source?.triggerId || null,
    },
    b.def.steps.map((s, i) => ({
      // A step that names only its simulator kind runs nothing
      reserved: isPlaceholder(s),
      name: s.name,
      ...(from !== null && i < from && !isPlaceholder(s)
        ? { carried: b.carried?.[i] ?? null }
        : {}),
    })),
    { takes: b.takes ?? null }
  );
}

/** A file's bytes as the server reads them now, checked to be runnable */
function runnable(
  folder: string | null,
  slug: string
): { read: FileRead; def: PipelineDef; text: string } {
  const got = readOne(folder, slug);
  if (got.folder !== "ok")
    throw new PipelineRefused(
      got.folder === "missing" ? R.folder_missing : R.folder_refused,
      409
    );
  if (!got.file) throw new PipelineRefused(R.no_pipeline, 404);
  const read = got.file;
  if (read.error || read.text === null)
    throw new PipelineRefused(read.error ?? R.unreadable, 409);
  const parsed = parsePipeline(read.text);
  if (!parsed.ok) throw new PipelineRefused(parsed.error, 409);
  if (!hasCommandSteps(parsed.def))
    throw new PipelineRefused(R.no_commands, 409);
  return { read, def: parsed.def, text: read.text };
}

function machineFor(def: PipelineDef, user: boolean): CommandTarget {
  const target = targetOf(def);
  if (!target)
    throw new PipelineRefused(R.no_machine(def.machine ?? HERE), 409);
  const no = whyNotCommand(target, user);
  if (no) throw new PipelineRefused(no, 409);
  simCheck(def, target, !user);
  return target;
}

/** A pipeline with simulator steps: refused now, in words, when they couldn't run there */
function simCheck(
  def: PipelineDef,
  target: CommandTarget,
  chat: boolean
): void {
  const no =
    (hasSimSteps(def) ? simWhyNot(target, chat) : null) ??
    extraWhyNot(def, target, chat);
  if (no) throw new PipelineRefused(no, 409);
}

/**
 * The owner's start, after their confirmation showed every step: the hash
 * must be the bytes the server reads now, and running it approves it
 */
export function startOwner(
  body: { project: unknown; file: unknown; hash: unknown },
  ctx: ViewContext,
  now = Date.now()
): RunView {
  if (!getFlag("runs")) throw new PipelineRefused("not_found", 404);
  const project = ownerProject(body.project);
  const slug = slugOf(body.file);
  const { read, def, text } = runnable(projectFolder(project), slug);
  if (typeof body.hash !== "string" || body.hash !== read.hash)
    throw new PipelineRefused(R.changed, 409, { conflict: "changed" });
  const target = machineFor(def, true);
  if (liveTotal() >= LIVE_MAX) throw new PipelineRefused(R.all_live, 429);
  store.insertApproval(project.id, slug, read.hash, text, now);
  return begin(
    {
      project,
      slug,
      name: def.name,
      hash: read.hash,
      text,
      def,
      target,
      codeFrom: { kind: "project", id: project.id, name: project.name },
      via: "user",
      session: null,
      allowedBy: "confirmed",
      againOf: null,
    },
    ctx,
    now
  );
}

/** The same stored version once more, re-confirmed by the owner */
export function startAgain(
  body: { again: unknown; hash: unknown },
  ctx: ViewContext,
  now = Date.now()
): RunView {
  if (!getFlag("runs")) throw new PipelineRefused("not_found", 404);
  const id = body.again;
  const row =
    typeof id === "string" && PL_ID.test(id) ? store.runRow(id) : null;
  if (!row) throw new PipelineRefused(R.no_run, 404);
  if (typeof body.hash !== "string" || body.hash !== row.hash)
    throw new PipelineRefused(R.changed, 409, { conflict: "changed" });
  // A machine project's run: its machine checks the version again
  const project = row.home
    ? { id: row.project_id }
    : ownerProject(row.project_id);
  const def = runDefinition(row.text);
  if (!def) throw new PipelineRefused(R.unreadable, 409);
  const target = findCommandTarget(row.machine_id);
  if (!target)
    throw new PipelineRefused(R.no_machine(machineNameOf(row.machine_id)), 409);
  const no = whyNotCommand(target, true);
  if (no) throw new PipelineRefused(no, 409);
  simCheck(def, target, false);
  if (row.home && linkHub().hasCap(target.id, CAP_PIPELINES) !== true)
    throw new PipelineRefused(R.home_old(target.name), 409);
  const codeFrom = JSON.parse(row.code_from) as CodeFrom;
  if (liveTotal() >= LIVE_MAX) throw new PipelineRefused(R.all_live, 429);
  if (!row.home)
    store.insertApproval(row.project_id, row.file, row.hash, row.text, now);
  return begin(
    {
      project,
      slug: row.file,
      name: def.name,
      hash: row.hash,
      text: row.text,
      def,
      target,
      codeFrom,
      via: "again",
      session: null,
      allowedBy: "confirmed",
      againOf: row.id,
      home: row.home ?? null,
      projectName: row.project_name ?? null,
    },
    ctx,
    now
  );
}

// ---- the second slice: run again from a step, a machine's own project ----

/**
 * The owner runs a failed or stopped run again from the step it stopped
 * at: the same version, in the copy of the code it left behind (taken
 * once), the steps before it carried, not run again
 */
export async function startAgainFrom(
  body: { again: unknown; hash: unknown; from: unknown },
  ctx: ViewContext,
  now = Date.now()
): Promise<RunView> {
  if (!getFlag("runs")) throw new PipelineRefused("not_found", 404);
  const id = body.again;
  const row =
    typeof id === "string" && PL_ID.test(id) ? store.runRow(id) : null;
  if (!row) throw new PipelineRefused(R.no_run, 404);
  if (typeof body.hash !== "string" || body.hash !== row.hash)
    throw new PipelineRefused(R.changed, 409, { conflict: "changed" });
  if (row.state !== "failed" && row.state !== "cancelled")
    throw new PipelineRefused(R.again_from_state, 409);
  const def = runDefinition(row.text);
  if (!def) throw new PipelineRefused(R.unreadable, 409);
  const steps = store.stepRows(row.id);
  const index = againFromIndex({
    state: row.state,
    failedStep: row.failed_step,
    // A run with simulator steps never starts again part way: its
    // temporary simulator went with it
    steps: def.steps.map(() => ({ reserved: needsSim(def) })),
    outcomes: steps.map((s) =>
      outcomeOf(s, s.cmd_id ? commandView(s.cmd_id) : null)
    ),
  });
  if (
    typeof body.from !== "number" ||
    !Number.isInteger(body.from) ||
    index === null ||
    body.from !== index
  )
    throw new PipelineRefused(R.again_from_step, 400);
  if (row.space !== "shared") throw new PipelineRefused(R.copy_fresh, 409);
  if (row.space_taken)
    throw new PipelineRefused(R.copy_taken(row.number), 409, {
      conflict: "copy_taken",
    });
  // A stopped step's process may still be writing in the copy until it ends
  if (
    steps.some((s) => {
      const c = s.cmd_id ? commandView(s.cmd_id) : null;
      return !!c && c.startedAt !== null && !(isOver(c.state) && c.log.final);
    })
  )
    throw new PipelineRefused(R.step_ending, 409);
  const target = findCommandTarget(row.machine_id);
  if (!target)
    throw new PipelineRefused(R.no_machine(machineNameOf(row.machine_id)), 409);
  const no = whyNotCommand(target, true);
  if (no) throw new PipelineRefused(no, 409);
  simCheck(def, target, false);
  if (target.machine && linkHub().hasCap(target.id, CAP_PIPELINES) !== true)
    throw new PipelineRefused(R.space_old(target.name), 409);
  const until = await keptUntil(row, now);
  if (until === null || until <= now)
    throw new PipelineRefused(R.copy_gone(row.number), 409, {
      conflict: "copy_gone",
    });
  const project = row.home
    ? { id: row.project_id }
    : ownerProject(row.project_id);
  if (liveTotal() >= LIVE_MAX) throw new PipelineRefused(R.all_live, 429);
  if (!row.home)
    store.insertApproval(row.project_id, row.file, row.hash, row.text, now);
  return begin(
    {
      project,
      slug: row.file,
      name: def.name,
      hash: row.hash,
      text: row.text,
      def,
      target,
      codeFrom: JSON.parse(row.code_from) as CodeFrom,
      via: "again",
      session: null,
      allowedBy: "confirmed",
      againOf: row.id,
      home: row.home ?? null,
      projectName: row.project_name ?? null,
      space: "shared",
      fromStep: index,
      carried: steps.map((s) => s.carried_cmd ?? s.cmd_id),
      takes: row.id,
    },
    ctx,
    now
  );
}

const CONTROL_CHARS =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

const sha256 = (text: string) =>
  createHash("sha256").update(text, "utf8").digest("hex");

/**
 * The owner starts a pipeline of a project that lives only on a linked
 * machine, after their confirmation showed every step of this exact text:
 * the hub checks the text's hash and parses it itself, and never takes the
 * machine's word that it is approved (the machine checks its own approval
 * before every step). Chats can't
 */
export function startHome(
  body: {
    home: unknown;
    project: unknown;
    projectName: unknown;
    file: unknown;
    hash: unknown;
    text: unknown;
  },
  ctx: ViewContext,
  now = Date.now()
): RunView {
  if (!getFlag("runs")) throw new PipelineRefused("not_found", 404);
  const home = body.home;
  const machine =
    typeof home === "string" && MACHINE_ID.test(home)
      ? machineById(home)
      : null;
  if (!machine || machine.status !== "approved")
    throw new PipelineRefused(R.no_machine("that machine"), 409);
  if (typeof body.project !== "string" || !PROJECT_ID.test(body.project))
    throw new PipelineRefused(R.which_project, 400);
  const projectName =
    typeof body.projectName === "string"
      ? body.projectName
          .replace(CONTROL_CHARS, "")
          .trim()
          .slice(0, PROJECT_NAME_MAX)
      : "";
  if (!projectName) throw new PipelineRefused(R.which_project, 400);
  const slug = slugOf(body.file);
  if (
    typeof body.hash !== "string" ||
    !HASH.test(body.hash) ||
    typeof body.text !== "string" ||
    Buffer.byteLength(body.text, "utf8") > FILE_MAX ||
    sha256(body.text) !== body.hash
  )
    throw new PipelineRefused(R.changed, 409, { conflict: "changed" });
  const parsed = parsePipeline(body.text);
  if (!parsed.ok) throw new PipelineRefused(parsed.error, 409);
  const def = parsed.def;
  if (!hasCommandSteps(def)) throw new PipelineRefused(R.no_commands, 409);
  const target = findCommandTarget(machine.id);
  if (!target || target.id !== machine.id)
    throw new PipelineRefused(R.no_machine(machine.name), 409);
  if (
    def.machine !== undefined &&
    findCommandTarget(def.machine)?.id !== machine.id
  )
    throw new PipelineRefused(R.home_machine(def.machine, machine.name), 409);
  const no = whyNotCommand(target, true);
  if (no) throw new PipelineRefused(no, 409);
  simCheck(def, target, false);
  if (linkHub().hasCap(machine.id, CAP_PIPELINES) !== true)
    throw new PipelineRefused(R.home_old(machine.name), 409);
  if (liveTotal() >= LIVE_MAX) throw new PipelineRefused(R.all_live, 429);
  return begin(
    {
      project: { id: body.project },
      slug,
      name: def.name,
      hash: body.hash,
      text: body.text,
      def,
      target,
      codeFrom: { kind: "project", id: body.project, name: projectName },
      via: "user",
      session: null,
      allowedBy: "confirmed",
      againOf: null,
      home: machine.id,
      projectName,
      space: "shared",
    },
    ctx,
    now
  );
}

/**
 * A trigger's start (lib/pipelines/triggers-hub.ts), the owner's by their
 * trigger: only while Pipeline triggers is on, only a project on this
 * server, and only when the file as it is now is a version the owner
 * approved. `commit`: the pushed commit or the pull request's head, run as
 * it is (a clean checkout of it on the machine, never the folder's
 * unsaved files); null: the project's code as it is now (a schedule)
 */
export function startTriggered(
  t: {
    project: string;
    file: string;
    source: TriggerSource;
    commit: string | null;
  },
  ctx: ViewContext,
  now = Date.now()
): RunView {
  if (!pipelinesOn() || !getFlag("pipelineTriggers"))
    throw new PipelineRefused("not_found", 404);
  const project = ownerProject(t.project);
  const slug = slugOf(t.file);
  const { read, def, text } = runnable(projectFolder(project), slug);
  if (!store.isApproved(project.id, slug, read.hash))
    throw new PipelineRefused(TRIGGER_WORDS.notApproved, 409);
  if (t.commit !== null && !/^[0-9a-f]{40}$/.test(t.commit))
    throw new PipelineRefused(R.couldnt_start, 409);
  const target = machineFor(def, true);
  if (liveTotal() >= LIVE_MAX) throw new PipelineRefused(R.all_live, 429);
  return begin(
    {
      project,
      slug,
      name: def.name,
      hash: read.hash,
      text,
      def,
      target,
      codeFrom: {
        kind: "project",
        id: project.id,
        name: project.name,
        ...(t.commit ? { commit: t.commit } : {}),
      },
      via: "user",
      session: null,
      allowedBy: "approved",
      againOf: null,
      source: t.source,
    },
    ctx,
    now
  );
}

/**
 * "Run checks" on a pull request's page (lib/pulls/run-checks.ts), the
 * owner's: what a pull request trigger starts, by hand. Only while Runs
 * and Pipelines are on, only a project on this server, only a saved
 * version the owner approved, and only the bytes the owner was shown
 * (`hash`). `commit`: the pull request's head, fetched into the project's
 * repository, run as a clean checkout of it on the pipeline's machine
 */
export function startForPull(
  t: {
    project: string;
    file: string;
    hash: string;
    commit: string;
    pr: number;
  },
  ctx: ViewContext,
  now = Date.now()
): RunView {
  if (!pipelinesOn()) throw new PipelineRefused("not_found", 404);
  const project = ownerProject(t.project);
  const slug = slugOf(t.file);
  const { read, def, text } = runnable(projectFolder(project), slug);
  if (t.hash !== read.hash)
    throw new PipelineRefused(R.changed, 409, { conflict: "changed" });
  if (!store.isApproved(project.id, slug, read.hash))
    throw new PipelineRefused(
      `“${def.name}” isn't approved as it is now. Approve it on the project's Pipelines page first.`,
      409
    );
  if (!/^[0-9a-f]{40}$/.test(t.commit))
    throw new PipelineRefused(R.couldnt_start, 409);
  if (!Number.isInteger(t.pr) || t.pr < 1)
    throw new PipelineRefused(R.couldnt_start, 409);
  const target = machineFor(def, true);
  if (liveTotal() >= LIVE_MAX) throw new PipelineRefused(R.all_live, 429);
  const source: TriggerSource = {
    kind: "pull_request",
    text: "",
    // No trigger: it never counts towards a trigger's cap or failures
    triggerId: "",
    sha: t.commit,
    pr: t.pr,
    by: "owner",
  };
  source.text = sourceText(source);
  return begin(
    {
      project,
      slug,
      name: def.name,
      hash: read.hash,
      text,
      def,
      target,
      codeFrom: {
        kind: "project",
        id: project.id,
        name: project.name,
        commit: t.commit,
      },
      via: "user",
      session: null,
      allowedBy: "approved",
      againOf: null,
      source,
    },
    ctx,
    now
  );
}

/** A chat's start: only where it may already run commands, and only an approved version or its own */
export function startChat(
  sessionId: string,
  body: { file: unknown },
  ctx: ViewContext,
  now = Date.now()
): RunView {
  if (!getFlag("runs")) throw new PipelineRefused("not_found", 404);
  const { session, project } = chatOf(sessionId);
  refuseStarted(session);
  const folder = sessionCwd(session);
  const slug = findFile(folder, body.file);
  const { read, def, text } = runnable(folder, slug);
  const may = mayChatStart({
    approved: store.isApproved(project.id, slug, read.hash),
    writers: store
      .writersOf(project.id, slug, read.hash)
      .map((w) => w.session_id),
    session: session.id,
  });
  if (!may) throw new PipelineRefused(R.not_approved(def.name), 403);
  const target = machineFor(def, false);
  if (store.liveRunsOf(session.id) >= LIVE_PER_CHAT)
    throw new PipelineRefused(R.chat_live, 429);
  return begin(
    {
      project,
      slug,
      name: def.name,
      hash: read.hash,
      text,
      def,
      target,
      codeFrom: { kind: "session", id: session.id, name: session.name },
      via: "chat",
      session,
      allowedBy: may,
      againOf: null,
    },
    ctx,
    now
  );
}

/** A pipeline by its file name, or by its name as the file says it */
function findFile(folder: string | null, wanted: unknown): string {
  if (typeof wanted !== "string" || !wanted.trim() || wanted.length > 200)
    throw new PipelineRefused(R.which, 400);
  if (SLUG.test(wanted) && readOne(folder, wanted).file) return wanted;
  const list = listFiles(folder);
  const named = (exact: boolean) =>
    list.files.find((f) => {
      if (!f.text) return false;
      const p = parsePipeline(f.text);
      if (!p.ok) return false;
      return exact
        ? p.def.name === wanted.trim()
        : p.def.name.toLowerCase() === wanted.trim().toLowerCase();
    });
  const hit = named(true) ?? named(false);
  if (!hit) throw new PipelineRefused(R.no_pipeline, 404);
  return hit.slug;
}

/** Stops a run: its step in flight stops, the rest don't run. A chat only its own */
export async function stopRun(
  id: unknown,
  bySession: string | undefined,
  ctx: ViewContext,
  now = Date.now()
): Promise<RunView> {
  const row =
    typeof id === "string" && PL_ID.test(id) ? store.runRow(id) : null;
  if (!row) throw new PipelineRefused(R.no_run, 404);
  if (
    bySession !== undefined &&
    (row.via !== "chat" || row.origin_session !== bySession)
  )
    throw new PipelineRefused(R.other_chat, 403);
  if (row.state === "running") await stopWith(row, "cancelled", now);
  return viewOf(row.id, ctx)!;
}

/**
 * The owner answers an approve step on the run page: approved, the run
 * goes on; rejected, it fails with "You rejected it". The owner only (the
 * route refuses every chat), only a step that is asking now, and an
 * approval names the run's own pipeline and project (what phone approval
 * shows the owner, lib/owner-approval/actions.ts)
 */
export function answerApprove(
  id: unknown,
  body: { step: unknown; answer: unknown; file?: unknown; project?: unknown },
  ctx: ViewContext,
  now = Date.now()
): RunView {
  const row =
    typeof id === "string" && PL_ID.test(id) ? store.runRow(id) : null;
  if (!row) throw new PipelineRefused(R.no_run, 404);
  if (body.answer !== "approve" && body.answer !== "reject")
    throw new PipelineRefused(APPROVE_WORDS.which, 400);
  const idx = body.step;
  const step =
    typeof idx === "number" && Number.isInteger(idx)
      ? store.stepRows(row.id).find((s) => s.idx === idx)
      : undefined;
  if (row.state !== "running" || !step || step.state !== "asking")
    throw new PipelineRefused(APPROVE_WORDS.not_asking, 409, {
      conflict: "not_asking",
    });
  if (
    body.answer === "approve" &&
    (body.file !== row.file || body.project !== row.project_id)
  )
    throw new PipelineRefused(APPROVE_WORDS.changed, 409, {
      conflict: "changed",
    });
  const done = store.answerStep(
    row.id,
    step.idx,
    body.answer === "approve"
      ? { approved: true }
      : { approved: false, error: APPROVE_WORDS.rejected },
    now
  );
  if (!done)
    throw new PipelineRefused(APPROVE_WORDS.not_asking, 409, {
      conflict: "not_asking",
    });
  advance(row, now);
  ensureTicker();
  return viewOf(row.id, ctx)!;
}

/** The run ends first (no next step can be claimed), then its step in flight is stopped */
async function stopWith(
  row: PipelineRunRow,
  reason: StopReason,
  now: number
): Promise<void> {
  store.finishRun(row.id, {
    state: "cancelled",
    endReason: reason,
    failedStep: null,
    now,
  });
  for (const step of store.stepRows(row.id)) {
    if (step.state !== "started" || !step.cmd_id) continue;
    const cmd = commandView(step.cmd_id);
    if (cmd && !isOver(cmd.state)) {
      await stopCommandRun(step.cmd_id, undefined, "cancelled").catch((error) =>
        console.error("[pipelines] stop:", error)
      );
    }
  }
  // Its copy of the code is kept a while, to run again from its step
  await endSpaceFor(row, now).catch((error) =>
    console.error("[pipelines] copy:", error)
  );
}

// ---- views ----

/** A run as Runs shows it */
export function viewOf(id: string, ctx: ViewContext): RunView | null {
  const row = store.runRow(id);
  return row ? viewOfRow(row, ctx, store.stepRows(row.id), false) : null;
}

const VIEWS_MAX = 1000;

/**
 * `withProgress`: the going step's words read from its log, for the
 * owner's page only. A chat's view keeps AgentOS's own sentence, so no
 * log text reaches a chat this way
 */
function inputOf(
  row: PipelineRunRow,
  steps: ReturnType<typeof store.stepRows>,
  withProgress: boolean
): PipelineRunInput {
  const commands = new Map<string, CommandRun | null>();
  for (const s of steps)
    if (s.cmd_id) commands.set(s.cmd_id, commandView(s.cmd_id));
  const carriedFrom =
    row.from_step !== null && row.from_step !== undefined && row.again_of
      ? (store.runRow(row.again_of)?.number ?? null)
      : null;
  return {
    row,
    steps,
    commands,
    def: runDefinition(row.text),
    machineName: machineNameOf(row.machine_id),
    progress: withProgress ? progressFor(row, steps, commands) : undefined,
    carriedNumber: carriedFrom,
  };
}

function viewOfRow(
  row: PipelineRunRow,
  ctx: ViewContext,
  steps: ReturnType<typeof store.stepRows>,
  withProgress: boolean,
  now = Date.now()
): RunView {
  const views = state().views;
  // A kept copy's word and its time change what an ended run offers
  const copy =
    row.space === "shared"
      ? `|${row.space_until ?? ""}|${row.space_taken ?? ""}|${(row.space_until ?? 0) > now}`
      : "";
  const key = `${row.id}|${row.state}${copy}`;
  const hit = row.state !== "running" ? views.get(key) : undefined;
  if (hit && ctx.projectNames.get(row.project_id) === hit.project?.name)
    return hit;
  const view = pipelineToRun(
    inputOf(row, steps, withProgress),
    ctx.projectNames,
    ctx.hub,
    now
  );
  // Over and every step's output in: it won't change
  const settled =
    row.state !== "running" &&
    steps.every((s) => {
      if (!s.cmd_id) return true;
      const c = commandView(s.cmd_id);
      return (
        !c || (isOver(c.state) && c.log.final && !testsAwaited(s.cmd_id, now))
      );
    });
  if (settled) {
    if (views.size >= VIEWS_MAX) views.clear();
    views.set(key, view);
  }
  return view;
}

/** The input a run's page is built from */
export function pageInput(id: string): PipelineRunInput | null {
  const row = store.runRow(id);
  return row ? inputOf(row, store.stepRows(row.id), true) : null;
}

/** Pipeline runs for Runs, newest first; a chat's own only when `session` is given */
export function listPipelineRuns(
  ctx: ViewContext,
  { session, limit = 200 }: { session?: string; limit?: number } = {}
): RunView[] {
  if (!pipelinesOn()) return [];
  wake();
  return store
    .recentRuns(limit, session)
    .map((r) => viewOfRow(r, ctx, store.stepRows(r.id), session === undefined));
}

export const plainCommandIds = (filter: { session?: string; limit: number }) =>
  store.plainCommandIds(filter);
export const runOfCommand = (cmdId: string) => store.runOfCommand(cmdId);

// ---- the runner ----

/** The moves of one live run, from its steps and their command runs */
function moveOf(
  row: PipelineRunRow,
  stop: StopReason | null,
  now: number
): Move {
  const def = runDefinition(row.text);
  const steps = store.stepRows(row.id);
  if (!def || def.steps.length !== steps.length) {
    return {
      kind: "finish",
      state: "failed",
      endReason: "error",
      failedAt: null,
    };
  }
  let lastEndAt = row.created_at;
  // An approve step nobody answered in time fails the run
  for (const s of steps) {
    const step = def.steps[s.idx];
    if (
      s.state === "asking" &&
      step &&
      approveUntil(s.started_at ?? now, step) <= now &&
      store.answerStep(
        row.id,
        s.idx,
        { approved: false, error: APPROVE_WORDS.timeout },
        now
      )
    ) {
      s.state = "refused";
      s.error = APPROVE_WORDS.timeout;
      s.ended_at = now;
    }
  }
  const outcomes = steps.map((s) => {
    const cmd = s.cmd_id ? commandView(s.cmd_id) : null;
    if (cmd && isOver(cmd.state)) {
      const end = cmd.endedAt ?? now;
      store.setStepEnded(row.id, s.idx, end);
      lastEndAt = Math.max(lastEndAt, end);
    } else if (s.ended_at) {
      lastEndAt = Math.max(lastEndAt, s.ended_at);
    }
    const outcome = outcomeOf(s, cmd);
    // One copy for all the steps: the next step waits until this one's files
    // to keep are set aside, so they are what this step left (a while at most)
    if (
      row.space === "shared" &&
      cmd &&
      isOver(cmd.state) &&
      cmd.kept.state === "pending" &&
      (cmd.endedAt ?? now) > now - KEEP_WAIT_MS
    )
      return { at: "going" } as const;
    return outcome;
  });
  return nextMove({
    steps: def.steps.map((s, i) => ({
      // A run made before simulator steps ran: its rows say which ran nothing
      reserved: isPlaceholder(s) || steps[i].state === "reserved",
      keepGoing: s.keepGoing === true,
    })),
    outcomes,
    stop,
    lastEndAt,
    now,
  });
}

/** How long the next step of a shared run waits for this one's kept files */
const KEEP_WAIT_MS = 120_000;

/**
 * Starts step `index`: claimed, its command run made and recorded in one
 * synchronous block, so a Stop can't fall between them
 */
function startStep(row: PipelineRunRow, index: number, now: number): void {
  const def = runDefinition(row.text);
  const step = def?.steps[index];
  if (!def || !step) return;
  if (isSimStep(step)) return startSimStep(row, def, index, now);
  if (isApproveStep(step)) {
    store.askStep(row.id, index, now);
    return;
  }
  if (isAgentStep(step)) return startAgentStep(row, def, index, now);
  if (isPoseStep(step)) return startPoseStep(row, def, index, now);
  if (step.run === undefined) return;
  if (!store.claimStep(row.id, index, now)) return;
  let codeFrom: CodeFrom | null = null;
  try {
    codeFrom = JSON.parse(row.code_from) as CodeFrom;
  } catch {
    codeFrom = null;
  }
  try {
    const run = createCommand({
      chat: row.via === "chat" ? (row.origin_session ?? "") : undefined,
      machine: row.machine_id,
      command: step.run,
      title: cleanTitle(`${def.name} · ${step.name}`),
      limitMinutes: stepMinutes(step),
      keep: step.keep,
      code:
        row.via === "chat"
          ? null
          : codeFrom?.kind === "project"
            ? { project: codeFrom.id, commit: codeFrom.commit }
            : { session: codeFrom?.id },
      via: row.via,
      ...(row.space === "shared"
        ? { space: spaceAskOf(row, def, index), report: reportAskOf(step) }
        : {}),
    });
    store.setStepCmd(row.id, index, run.id);
  } catch (error) {
    store.refuseStep(
      row.id,
      index,
      error instanceof CommandRefused
        ? error.message === "not_found"
          ? "Runs is off."
          : error.message
        : "It couldn't start.",
      now
    );
    if (!(error instanceof CommandRefused))
      console.error("[pipelines] step:", error);
  }
}

/**
 * Starts a simulator step: one command run in the run's one copy of the
 * code, which the Mac does itself (lib/pipelines/sim-run.ts). Checked again
 * here first: the switches may have changed since the run started
 */
function startSimStep(
  row: PipelineRunRow,
  def: PipelineDef,
  index: number,
  now: number
): void {
  const step = def.steps[index];
  if (!store.claimStep(row.id, index, now)) return;
  const target = findCommandTarget(row.machine_id);
  const chat = row.via === "chat";
  const why = !target
    ? R.no_machine(machineNameOf(row.machine_id))
    : row.space !== "shared"
      ? SIM_WORDS.no_sim(target.name)
      : simWhyNot(target, chat);
  const wire = simWireOf(step, {
    id: row.id,
    idx: index,
    chat,
    title: `${def.name} #${row.number}`,
  });
  if (why || !wire || !step.uses) {
    store.refuseStep(row.id, index, why ?? R.couldnt_start, now);
    return;
  }
  try {
    const run = createCommand({
      chat: chat ? (row.origin_session ?? "") : undefined,
      machine: row.machine_id,
      command: SIM_COMMAND[step.uses],
      title: cleanTitle(`${def.name} · ${step.name}`),
      limitMinutes: SIM_MINUTES[step.uses],
      code: chat ? null : codeOf(row),
      via: row.via,
      space: spaceAskOf(row, def, index),
      sim: wire,
    });
    store.setStepCmd(row.id, index, run.id);
  } catch (error) {
    store.refuseStep(
      row.id,
      index,
      error instanceof CommandRefused
        ? error.message === "not_found"
          ? "Runs is off."
          : error.message
        : "It couldn't start.",
      now
    );
    if (!(error instanceof CommandRefused))
      console.error("[pipelines] simulator step:", error);
  }
}

/**
 * Starts an agent step: one command run in the run's one copy of the code,
 * which the machine does itself (lib/pipelines/agent-run.ts), as a job-like
 * Claude session. Checked again here first
 */
function startAgentStep(
  row: PipelineRunRow,
  def: PipelineDef,
  index: number,
  now: number
): void {
  const step = def.steps[index];
  if (!store.claimStep(row.id, index, now)) return;
  const target = findCommandTarget(row.machine_id);
  const chat = row.via === "chat";
  const why = !target
    ? R.no_machine(machineNameOf(row.machine_id))
    : (agentWhyNot(target) ??
      (row.space !== "shared" ? AGENT_WORDS.old(target.name) : null));
  const wire = agentWireOf(step, {
    id: row.id,
    idx: index,
    chat,
    title: `${def.name} #${row.number} · ${step.name}`,
  });
  if (why || !wire) {
    store.refuseStep(row.id, index, why ?? R.couldnt_start, now);
    return;
  }
  makeStepRun(row, index, now, {
    chat: chat ? (row.origin_session ?? "") : undefined,
    machine: row.machine_id,
    command: AGENT_COMMAND,
    title: cleanTitle(`${def.name} · ${step.name}`),
    limitMinutes: stepMinutes(step),
    keep: step.keep,
    code: chat ? null : codeOf(row),
    via: row.via,
    space: spaceAskOf(row, def, index),
    agent: wire,
    report: reportAskOf(step),
  });
}

/** Starts a screenshots step in each pose, the way a simulator step starts */
function startPoseStep(
  row: PipelineRunRow,
  def: PipelineDef,
  index: number,
  now: number
): void {
  const step = def.steps[index];
  if (!store.claimStep(row.id, index, now)) return;
  const target = findCommandTarget(row.machine_id);
  const chat = row.via === "chat";
  const why = !target
    ? R.no_machine(machineNameOf(row.machine_id))
    : row.space !== "shared"
      ? SIM_WORDS.no_sim(target.name)
      : poseWhyNot({ steps: [step] }, target, chat);
  const wire = poseWireOf(step, {
    id: row.id,
    idx: index,
    chat,
    title: `${def.name} #${row.number}`,
  });
  if (why || !wire) {
    store.refuseStep(row.id, index, why ?? R.couldnt_start, now);
    return;
  }
  makeStepRun(row, index, now, {
    chat: chat ? (row.origin_session ?? "") : undefined,
    machine: row.machine_id,
    command: POSES_COMMAND,
    title: cleanTitle(`${def.name} · ${step.name}`),
    limitMinutes: POSES_MINUTES,
    code: chat ? null : codeOf(row),
    via: row.via,
    space: spaceAskOf(row, def, index),
    poses: wire,
  });
}

/** A claimed step's command run, made and recorded; its refusal recorded on the step */
function makeStepRun(
  row: PipelineRunRow,
  index: number,
  now: number,
  input: Parameters<typeof createCommand>[0]
): void {
  try {
    const run = createCommand(input);
    store.setStepCmd(row.id, index, run.id);
  } catch (error) {
    store.refuseStep(
      row.id,
      index,
      error instanceof CommandRefused
        ? error.message === "not_found"
          ? "Runs is off."
          : error.message
        : "It couldn't start.",
      now
    );
    if (!(error instanceof CommandRefused))
      console.error("[pipelines] step:", error);
  }
}

/** Whose code a step of an owner's run gets */
function codeOf(
  row: PipelineRunRow
): { project: string; commit?: string } | { session: unknown } {
  let codeFrom: CodeFrom | null = null;
  try {
    codeFrom = JSON.parse(row.code_from) as CodeFrom;
  } catch {
    codeFrom = null;
  }
  return codeFrom?.kind === "project"
    ? { project: codeFrom.id, commit: codeFrom.commit }
    : { session: codeFrom?.id };
}

/** A step's copy of the code: made by the first command step, used by the rest */
function spaceAskOf(
  row: PipelineRunRow,
  def: PipelineDef,
  index: number
): SpaceAsk {
  const mode = spaceAskMode({
    idx: index,
    fromStep: row.from_step ?? null,
    againOf: row.again_of,
    // An approve step makes no copy: the next step that runs does
    reserved: def.steps.map((s) => isPlaceholder(s) || isApproveStep(s)),
  });
  return {
    run: row.id,
    idx: index,
    mode,
    from: mode === "adopt" ? row.again_of : null,
    key: { project: row.project_id, file: row.file, hash: row.hash },
    home: row.home ? { projectName: row.project_name ?? "Project" } : false,
  };
}

/** Acts on one run's move; a start or a finish may lead straight to the next */
function act(
  row: PipelineRunRow,
  move: Move,
  now: number
): Promise<void> | void {
  switch (move.kind) {
    case "wait":
      return;
    case "start":
      return startStep(row, move.index, now);
    case "stop":
      return stopWith(row, move.reason, now);
    case "finish":
      store.finishRun(row.id, {
        state: move.state,
        endReason: move.endReason,
        failedStep: move.failedAt,
        now,
      });
      // Passed: its copy goes; else it is kept a while
      void endSpaceFor(row, now).catch((error) =>
        console.error("[pipelines] copy:", error)
      );
      return;
  }
}

/** One synchronous step forward for a run: what the request that made it sees */
function advance(row: PipelineRunRow, now: number): void {
  for (let i = 0; i < 4; i++) {
    const fresh = store.runRow(row.id);
    if (!fresh || fresh.state !== "running") return;
    const move = moveOf(fresh, null, now);
    if (move.kind === "wait" || move.kind === "stop") return;
    void act(fresh, move, now);
    // A refused or reserved step leads to the next move at once
  }
}

/** One round: every live run moves on; with Pipelines or Runs off, each stops */
export async function tick(): Promise<void> {
  const s = state();
  while (s.working) await s.working;
  s.working = round().finally(() => {
    s.working = null;
  });
  return s.working;
}

async function round(): Promise<void> {
  const s = state();
  try {
    if (isMachineMode()) return;
    const on = pipelinesOn();
    const stop: StopReason | null = on
      ? null
      : !getFlag("runs")
        ? "runs_off"
        : "pipelines_off";
    for (const row of store.liveRuns()) {
      const now = Date.now();
      try {
        const move = moveOf(row, stop, now);
        await act(row, move, now);
        if (move.kind === "finish" || move.kind === "start") advance(row, now);
      } catch (error) {
        console.error("[pipelines] run", row.id, error);
      }
    }
    let untold = 0;
    if (on) {
      untold = await tellUntold().catch(() => 0);
      await refreshProgress().catch((error) =>
        console.error("[pipelines] progress:", error)
      );
    }
    if ((!on || (store.liveRuns().length === 0 && untold === 0)) && s.timer) {
      clearInterval(s.timer);
      s.timer = null;
    }
  } catch (error) {
    console.error("[pipelines] tick:", error);
  }
}

/** The ticker, only while a run is live and Pipelines is on */
export function ensureTicker(): void {
  const s = state();
  if (s.timer || !pipelinesOn()) return;
  if (store.liveRuns().length === 0 && !hasUntold()) return;
  s.timer = setInterval(() => {
    if (!state().working) void tick();
  }, TICK_MS);
  s.timer.unref();
  void tick();
}

/** A live run whose ticker isn't going (Pipelines was off at the start): it is followed again */
export function wake(): void {
  if (!state().timer && pipelinesOn() && store.liveRuns().length > 0)
    ensureTicker();
}

/** At the hub's start: nothing with Pipelines off; else live runs are followed again */
export async function startPipelines(): Promise<void> {
  const s = state();
  if (s.started || !pipelinesOn()) return;
  s.started = true;
  ensureTicker();
}

/** Ended shared runs whose holder (on line or this server) is still to be told */
function hasUntold(): boolean {
  return store
    .untoldEnds(Date.now() - 24 * 60 * 60 * 1000)
    .some(
      (r) =>
        r.machine_id === HERE || linkHub().presence(r.machine_id) === "online"
    );
}

// ---- a going step's progress, for the owner's page ----

const progressOf = () => (state().progress ??= new Map());
const usualOf = () => (state().usual ??= new Map());

/**
 * Each live run's going step: the new bytes of its log (the hub's own
 * copy) folded into its counts, and what its newest lines say it is
 * doing. One read per step per round, at most PROGRESS_READ_MAX
 */
async function refreshProgress(): Promise<void> {
  const progress = progressOf();
  const live = new Set<string>();
  for (const row of store.liveRuns()) {
    const def = runDefinition(row.text);
    for (const step of store.stepRows(row.id)) {
      const sim = !!def?.steps[step.idx] && isSimStep(def.steps[step.idx]);
      if (step.state !== "started" || !step.cmd_id) continue;
      const cmd = commandView(step.cmd_id);
      if (!cmd || isOver(cmd.state) || !cmd.startedAt) continue;
      live.add(cmd.id);
      const was = progress.get(cmd.id) ?? {
        counts: emptyCounts(),
        doing: null,
        seen: -1,
      };
      if (was.seen === cmd.log.size) continue;
      let counts = was.counts;
      const range = await readRange(cmd.id, counts.offset, PROGRESS_READ_MAX);
      if (range.ok) {
        counts = foldCounts(
          counts,
          range.bytes.toString("utf8"),
          range.from,
          range.bytes.length,
          { dropped: cmd.log.dropped, held: cmd.log.held }
        );
      } else {
        counts = { ...counts, reliable: false };
      }
      const tailText = cmd.log.held
        ? (liveTailOf(cmd) ?? "")
        : (await readTail(cmd.id, PROGRESS_TAIL)).bytes.toString("utf8");
      const lines = tailText.split("\n").map(cleanLogLine);
      progress.set(cmd.id, {
        counts,
        // A simulator step's output is AgentOS's own progress lines
        doing: sim ? simDoingWords(lines) : doingWords(lines, counts),
        seen: cmd.log.size,
      });
    }
  }
  for (const id of progress.keys()) if (!live.has(id)) progress.delete(id);
  const runs = new Set(store.liveRuns().map((r) => r.id));
  for (const k of usualOf().keys())
    if (!runs.has(k.split(":")[0])) usualOf().delete(k);
}

/** The going steps' progress of one run, by index (the owner's page only) */
function progressFor(
  row: PipelineRunRow,
  steps: ReturnType<typeof store.stepRows>,
  commands: Map<string, CommandRun | null>
): Map<number, StepProgress> {
  const out = new Map<number, StepProgress>();
  if (row.state !== "running") return out;
  const def = runDefinition(row.text);
  if (!def) return out;
  const names = def.steps.map((s) => ({
    name: s.name,
    reserved: isPlaceholder(s),
  }));
  for (const s of steps) {
    if (s.state !== "started" || !s.cmd_id) continue;
    const cmd = commands.get(s.cmd_id);
    if (!cmd || isOver(cmd.state)) continue;
    const key = `${row.id}:${s.idx}`;
    let usual = usualOf().get(key);
    if (usual === undefined) {
      const times = store
        .stepTimes(row, s.name ?? def.steps[s.idx]?.name ?? "", 10)
        .map((t) => t.ended_at - t.started_at);
      usual = usualMs(times);
      usualOf().set(key, usual);
    }
    out.set(s.idx, {
      doing: progressOf().get(s.cmd_id)?.doing ?? null,
      since: cmd.startedAt,
      usualMs: usual,
      machine: machineNameOf(row.machine_id),
      next: nextStepName(names, s.idx),
    });
  }
  return out;
}

/** For tests: the ticker's state */
export const tickerRunning = () => state().timer !== null;
export function stopTicker(): void {
  const s = state();
  if (s.timer) clearInterval(s.timer);
  s.timer = null;
}
