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
 * itself: no triggers, no schedules. Hub only. Server only.
 */

import { here } from "../backup/peer";
import {
  commandView,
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
import { pipelinesOn, PipelineRefused } from "./guard";
import { approvalState, mayChatStart, nextMove, outcomeOf } from "./rules";
import * as store from "./store";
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
  };
};
const state = () =>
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
          ? whyNotCommand(target, user)
          : R.no_machine(machineName)
        : null,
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

interface SaveInput {
  def: unknown;
  /** An edit: the file and the hash of the version the editor opened */
  file?: unknown;
  baseHash?: unknown;
  /** A new pipeline with a file name of the chat's choosing */
  newFile?: unknown;
}

function save(
  folder: string | null,
  input: SaveInput,
  edit: boolean
): { slug: string; read: FileRead; hash: string } {
  const clean = cleanPipelineInput(input.def);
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
  project: Project;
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
}

function begin(b: Begin, ctx: ViewContext, now: number): RunView {
  if (liveTotal() >= LIVE_MAX) throw new PipelineRefused(R.all_live, 429);
  const row = store.insertRun(
    {
      id: store.newRunId(),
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
    },
    b.def.steps.map((s) => ({ reserved: s.uses !== undefined }))
  );
  // The first step starts now, in this same block: its refusal is seen at once
  advance(row, now);
  ensureTicker();
  return viewOf(row.id, ctx)!;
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
  return target;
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
  const project = ownerProject(row.project_id);
  const def = runDefinition(row.text);
  if (!def) throw new PipelineRefused(R.unreadable, 409);
  const target = findCommandTarget(row.machine_id);
  if (!target)
    throw new PipelineRefused(R.no_machine(machineNameOf(row.machine_id)), 409);
  const no = whyNotCommand(target, true);
  if (no) throw new PipelineRefused(no, 409);
  const codeFrom = JSON.parse(row.code_from) as CodeFrom;
  if (liveTotal() >= LIVE_MAX) throw new PipelineRefused(R.all_live, 429);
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
}

// ---- views ----

/** A run as Runs shows it */
export function viewOf(id: string, ctx: ViewContext): RunView | null {
  const row = store.runRow(id);
  return row ? viewOfRow(row, ctx, store.stepRows(row.id)) : null;
}

const VIEWS_MAX = 1000;

function inputOf(
  row: PipelineRunRow,
  steps: ReturnType<typeof store.stepRows>
): PipelineRunInput {
  const commands = new Map<string, CommandRun | null>();
  for (const s of steps)
    if (s.cmd_id) commands.set(s.cmd_id, commandView(s.cmd_id));
  return {
    row,
    steps,
    commands,
    def: runDefinition(row.text),
    machineName: machineNameOf(row.machine_id),
  };
}

function viewOfRow(
  row: PipelineRunRow,
  ctx: ViewContext,
  steps: ReturnType<typeof store.stepRows>,
  now = Date.now()
): RunView {
  const views = state().views;
  const key = `${row.id}|${row.state}`;
  const hit = row.state !== "running" ? views.get(key) : undefined;
  if (hit && ctx.projectNames.get(row.project_id) === hit.project?.name)
    return hit;
  const view = pipelineToRun(
    inputOf(row, steps),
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
      return !c || (isOver(c.state) && c.log.final);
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
  return row ? inputOf(row, store.stepRows(row.id)) : null;
}

/** Pipeline runs for Runs, newest first; a chat's own only when `session` is given */
export function listPipelineRuns(
  ctx: ViewContext,
  { session, limit = 200 }: { session?: string; limit?: number } = {}
): RunView[] {
  if (!pipelinesOn()) return [];
  wake();
  return store
    .recentRuns(limit)
    .filter(
      (r) =>
        session === undefined ||
        (r.via === "chat" && r.origin_session === session)
    )
    .map((r) => viewOfRow(r, ctx, store.stepRows(r.id)));
}

export const pipelineCommandIds = () => store.pipelineCommandIds();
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
  const outcomes = steps.map((s) => {
    const cmd = s.cmd_id ? commandView(s.cmd_id) : null;
    if (cmd && isOver(cmd.state)) {
      const end = cmd.endedAt ?? now;
      store.setStepEnded(row.id, s.idx, end);
      lastEndAt = Math.max(lastEndAt, end);
    } else if (s.ended_at) {
      lastEndAt = Math.max(lastEndAt, s.ended_at);
    }
    return outcomeOf(s, cmd);
  });
  return nextMove({
    steps: def.steps.map((s) => ({
      reserved: s.uses !== undefined,
      keepGoing: s.keepGoing === true,
    })),
    outcomes,
    stop,
    lastEndAt,
    now,
  });
}

/**
 * Starts step `index`: claimed, its command run made and recorded in one
 * synchronous block, so a Stop can't fall between them
 */
function startStep(row: PipelineRunRow, index: number, now: number): void {
  const def = runDefinition(row.text);
  const step = def?.steps[index];
  if (!def || !step || step.run === undefined) return;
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
            ? { project: codeFrom.id }
            : { session: codeFrom?.id },
      via: row.via,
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
    if ((!on || store.liveRuns().length === 0) && s.timer) {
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
  if (store.liveRuns().length === 0) return;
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

/** For tests: the ticker's state */
export const tickerRunning = () => state().timer !== null;
export function stopTicker(): void {
  const s = state();
  if (s.timer) clearInterval(s.timer);
  s.timer = null;
}
