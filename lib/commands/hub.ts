/**
 * The hub's side of command runs: a chat here (or the user) asks for one
 * command on a machine; it waits its turn (two at once per machine), its
 * code goes the way a job's does (lib/jobs/hub.ts), and this side follows
 * it: its state from the machine's report, its output by offset into the
 * hub's own log (lib/commands/log-store.ts), each byte once. A run on this
 * server itself goes to lib/commands/local.ts. Refused unless the user's
 * switch for that machine is on. The ticker runs only while a run is
 * waiting, going, or still has output to collect. Hub only. Server only.
 */

import fs from "fs";
import fsp from "fs/promises";
import { randomBytes } from "crypto";
import { here } from "../backup/peer";
import { getDb, queries, type Project, type Session } from "../db";
import { getFlag } from "../flags";
import {
  bundlePath,
  caller,
  dropRefs,
  findMachine,
  packCode,
  shipCode,
} from "../jobs/hub";
import {
  insertJob,
  jobRow,
  jobsIn,
  parseJson,
  recentJobs,
  updateJob,
  type JobRow,
} from "../jobs/store";
import { isOver, type JobCode } from "../jobs/types";
import { isMachineMode } from "../link/machine";
import { CAP_COMMANDS } from "../link/protocol";
import { linkHub, machinesOn } from "../link/server";
import {
  commandsOn,
  listMachines,
  machineById,
  type MachineRow,
} from "../link/store";
import { parseStartedBy } from "../session-started-by";
import { isCommandStage, stageOf, type CommandStage } from "../runs/steps";
import { readTailSnapshot, runPaths, runsRoot } from "./exec";
import { noticeRunEnds } from "../runs/notify";
import {
  cleanKeepList,
  cleanKeptReport,
  keptView,
  parseKept,
  parseKeep,
  type KeptRecord,
} from "./keep";
import { codeFolder, commitOf, startHere } from "./local";
import { appendAt, logSize, logsRoot, readTail, sweepLogs } from "./log-store";
import { tailLines } from "./log-text";
import { logMetaOf, resumeRuns, stopRun, sweepRuns } from "./runner";
import { commandsHere } from "./switch";
import { CAP_PIPELINES } from "../link/protocol";
import { prepareSpace, SpaceRefused } from "../pipelines/space";
import { bindStep, spaceStepOf } from "../pipelines/space-store";
import { holderWords } from "../pipelines/space-wire";
import {
  SIM_COMMAND,
  simKeep,
  simOfTask,
  turnsSimulator,
  simTask,
  SIM_WORDS,
  type SimWire,
} from "../pipelines/sim-steps";
import { CAP_PIPE_POSE, CAP_PIPE_SIM, CAP_PIPE_TURN } from "../link/sim-word";
import { CAP_PIPE_AGENT, CAP_PIPE_REPORT } from "../link/protocol";
import {
  AGENT_COMMAND,
  AGENT_WORDS,
  POSES_COMMAND,
  POSE_WORDS,
  agentOfTask,
  poseKeep,
  posesOfTask,
  reportOfTask,
  stepTask,
  type AgentWire,
  type PoseWire,
  type ReportAsk,
} from "../pipelines/extra-steps";
import { cleanTestSummary, parseTests } from "../pipelines/junit";
import { liveRunFor, runRow as pipelineRunRow } from "../pipelines/store";
import {
  PIPELINE_REFUSALS,
  type SpaceAsk,
  type SpaceWire,
} from "../pipelines/types";
import {
  CHUNK_MAX,
  CMD_ID,
  COMMAND_REFUSALS,
  HERE,
  HUB_LOG_MAX,
  OPEN_PER_CHAT,
  QUEUE_OFFLINE_MS,
  SLOTS,
  TAIL_BYTES,
  WAIT_MAX_S,
  clampLimitMinutes,
  cleanCommandReport,
  cleanCommandText,
  cleanTitle,
  defaultTitle,
  signalName,
  stopWord,
  type CodeFrom,
  type CommandLogMeta,
  type CommandReport,
  type CommandRun,
  type CommandVia,
  type EndReason,
} from "./types";

export class CommandRefused extends Error {
  constructor(
    message: string,
    readonly status = 400
  ) {
    super(message);
  }
}

export const newCommandId = () => `cmd_${randomBytes(6).toString("hex")}`;

const TICK_MS = 1500;
/** Output still to collect from a run that ended this long ago is given up */
const COLLECT_MS = 7 * 24 * 60 * 60 * 1000;
const PER_TICK = 1024 * 1024;
const PER_TICK_FINAL = 4 * 1024 * 1024;
const LOG_SWEEP_MS = 6 * 60 * 60 * 1000;
/** Its code reached the machine, which is setting it up */
const SETTING_UP = "Setting up on ";
const ID = /^[\w-]{1,100}$/;

const shared = globalThis as typeof globalThis & {
  __agentosCommands?: {
    sending: Set<string>;
    /** The round going now: one at a time */
    working: Promise<void> | null;
    timer: NodeJS.Timeout | null;
    started: boolean;
    /** The newest output of runs whose middle is held back, owner only */
    live: Map<string, { text: string; at: number }>;
    swept: number;
  };
};
const state = () =>
  (shared.__agentosCommands ??= {
    sending: new Set(),
    working: null,
    timer: null,
    started: false,
    live: new Map(),
    swept: 0,
  });

const getSession = (id: string) =>
  (queries.getSession(getDb()).get(id) as Session | undefined) ?? null;
const getProject = (id: string) =>
  (queries.getProject(getDb()).get(id) as Project | undefined) ?? null;

const online = (machineId: string) =>
  linkHub().presence(machineId) === "online";

/** Where a run can go: this server, or a linked machine */
export interface CommandTarget {
  id: string;
  name: string;
  machine: MachineRow | null;
}

const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** "this server", "hub", the server's name, a machine's id or name */
export function findCommandTarget(wanted: string): CommandTarget | null {
  const w = squash(wanted.replace(/^@/, ""));
  if (!w) return null;
  const name = here().name;
  if (
    ["hub", "thisserver", "server", "here"].includes(w) ||
    w === squash(name)
  ) {
    return { id: HERE, name, machine: null };
  }
  if (!machinesOn()) return null;
  const machine = findMachine(wanted);
  return machine ? { id: machine.id, name: machine.name, machine } : null;
}

/**
 * Why a run can't go there now; null when it can. `user`: said to the user
 * on their own page, not to a chat
 */
export function whyNotCommand(
  target: CommandTarget,
  user = false
): string | null {
  const off = user
    ? COMMAND_REFUSALS.commands_off_user
    : COMMAND_REFUSALS.commands_off;
  if (!target.machine) {
    return commandsHere() ? null : off(target.name);
  }
  const m = target.machine;
  if (!commandsOn(m)) {
    if (m.agents !== 1 && m.commands === 1) {
      return user
        ? COMMAND_REFUSALS.agents_off_user(m.name)
        : COMMAND_REFUSALS.agents_off(m.name);
    }
    return off(m.name);
  }
  if (!online(m.id)) return COMMAND_REFUSALS.offline(m.name);
  if (linkHub().hasCap(m.id, CAP_COMMANDS) !== true) {
    return COMMAND_REFUSALS.old(m.name);
  }
  return null;
}

const machineName = (row: Pick<JobRow, "machine_id">) =>
  row.machine_id === HERE
    ? here().name
    : (machineById(row.machine_id)?.name ?? "a machine no longer linked");

function toCommand(row: JobRow, ahead = 0): CommandRun {
  const meta = logMetaOf(row);
  const over = isOver(row.state);
  return {
    id: row.id,
    machineId: row.machine_id,
    machineName: machineName(row),
    title: row.title,
    command: row.command ?? "",
    state: row.state,
    endReason: (row.end_reason as EndReason | null) ?? null,
    exitCode: row.exit_code,
    step: row.step,
    error: row.error,
    via: (row.via as CommandVia | null) ?? "user",
    sessionId: row.origin_session,
    sessionName: row.origin_name,
    codeFrom: parseJson<CodeFrom>(row.code_from),
    projectId: row.project_id,
    code: parseJson<JobCode>(row.code),
    limitMs: row.limit_ms ?? 0,
    createdAt: row.created_at,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    ahead,
    offline:
      !over &&
      row.machine_id !== HERE &&
      (!machinesOn() || !online(row.machine_id)),
    sentAt: row.sent_at ?? null,
    setupAt: row.setup_at ?? null,
    endStage: isCommandStage(row.end_stage) ? row.end_stage : null,
    signal: signalName(row.end_signal),
    keep: parseKeep(row.keep),
    kept: keptView(
      parseKeep(row.keep),
      parseKept(row.kept),
      machineName(row),
      Date.now()
    ),
    log: {
      size: logSize(row.id),
      final: meta.final,
      dropped: meta.dropped,
      cutAt: meta.cutAt,
      gone: meta.gone === true,
      held: !over && heldBack(row),
    },
    tests: parseTests(row.tests),
  };
}

/** Its newest output is held back past the kept start (lib/commands/exec.ts) */
function heldBack(row: JobRow): boolean {
  if (row.machine_id !== HERE) return state().live.has(row.id);
  try {
    return fs.existsSync(runPaths(row.id).tail);
  } catch {
    return false;
  }
}

const commandRows = (states: JobRow["state"][]) =>
  jobsIn("sent", states, undefined, "command");

/** Runs before each waiting one on its machine */
function aheadOf(): Map<string, number> {
  const out = new Map<string, number>();
  const count = new Map<string, number>();
  for (const row of commandRows(["sending", "running"])) {
    count.set(row.machine_id, (count.get(row.machine_id) ?? 0) + 1);
  }
  for (const row of commandRows(["queued"])) {
    const n = count.get(row.machine_id) ?? 0;
    out.set(row.id, Math.max(0, n - SLOTS + 1));
    count.set(row.machine_id, n + 1);
  }
  return out;
}

function commandRow(id: string): JobRow | null {
  if (!CMD_ID.test(id)) return null;
  const row = jobRow(id, "sent");
  return row && row.kind === "command" ? row : null;
}

export function commandView(id: string): CommandRun | null {
  const row = commandRow(id);
  return row ? toCommand(row, aheadOf().get(row.id) ?? 0) : null;
}

/** Whether this chat started it (a chat sees and controls only its own) */
export const startedBy = (
  run: Pick<CommandRun, "sessionId" | "via">,
  session: string
) => run.via === "chat" && run.sessionId === session;

/** Newest first; a chat's own only when `session` is given */
export function listCommands(
  filter: { session?: string; limit?: number } = {}
): CommandRun[] {
  if (isMachineMode()) return [];
  const ahead = aheadOf();
  return recentJobs("sent", {
    kind: "command",
    session: filter.session,
    limit: filter.limit ?? 200,
  })
    .filter((row) => !filter.session || row.via === "chat")
    .map((row) => toCommand(row, ahead.get(row.id) ?? 0));
}

export interface NewCommand {
  /** The asking chat's session; absent when the user asks */
  chat?: string;
  machine: unknown;
  command: unknown;
  title?: unknown;
  /** Minutes; 30 by default, 1 to 180 */
  limitMinutes?: unknown;
  /**
   * The user's: whose code, a chat's or a project's; a project's at a fixed
   * commit (a pipeline trigger's run, already in its repository)
   */
  code?: { session?: unknown; project?: unknown; commit?: unknown } | null;
  /** Files or folders to keep when it ends (lib/commands/keep.ts) */
  keep?: unknown;
  via: CommandVia;
  /**
   * A pipeline step in its run's one copy of the code: set only by the
   * pipelines runner (lib/pipelines/hub.ts startStep), never from a request
   */
  space?: SpaceAsk;
  /**
   * A pipeline's simulator step, in that copy: set only by the pipelines
   * runner. Its command is the fixed one for its kind, and what it keeps
   * its own screenshots
   */
  sim?: SimWire;
  /** A pipeline's agent step, in that copy: set only by the pipelines runner */
  agent?: AgentWire;
  /** A pipeline's screenshots in each pose, in that copy: the same */
  poses?: PoseWire;
  /** A pipeline step's test report: where its machine looks when it ends */
  report?: ReportAsk | null;
}

/** Whose code a run gets */
function codeFrom(input: NewCommand, chat: Session | null): CodeFrom {
  // A machine project's step: its code is that machine's own folder
  if (input.space?.home) {
    return {
      kind: "project",
      id: input.space.key.project,
      name: input.space.home.projectName,
    };
  }
  if (chat) return { kind: "session", id: chat.id, name: chat.name };
  const session = input.code?.session;
  const project = input.code?.project;
  if (typeof session === "string" && ID.test(session)) {
    const s = getSession(session);
    if (s) return { kind: "session", id: s.id, name: s.name };
  }
  if (typeof project === "string" && ID.test(project)) {
    const p = getProject(project);
    if (p && !p.is_uncategorized) {
      const commit = input.code?.commit;
      return {
        kind: "project",
        id: p.id,
        name: p.name,
        ...(typeof commit === "string" && /^[0-9a-f]{40}$/.test(commit)
          ? { commit }
          : {}),
      };
    }
  }
  throw new CommandRefused(COMMAND_REFUSALS.no_code, 404);
}

export function createCommand(input: NewCommand): CommandRun {
  if (isMachineMode()) throw new CommandRefused(COMMAND_REFUSALS.not_here, 409);
  // Runs is off: as if this weren't here (lib/commands/guard.ts)
  if (!getFlag("runs")) throw new CommandRefused("not_found", 404);
  let chat: Session | null = null;
  if (input.chat !== undefined) {
    chat = getSession(input.chat);
    if (!chat) throw new CommandRefused(COMMAND_REFUSALS.no_session, 403);
    // A session another machine's session started: were it to run
    // commands, sessions could reach machines through each other
    const by = parseStartedBy(chat.started_by);
    if (by) {
      throw new CommandRefused(
        by.job ? COMMAND_REFUSALS.from_job : COMMAND_REFUSALS.from_started,
        403
      );
    }
  }
  const text = cleanCommandText(input.command);
  if (!text.ok) throw new CommandRefused(text.error, 400);
  const sim = input.sim;
  if (sim && (!input.space || text.text !== SIM_COMMAND[sim.kind]))
    throw new CommandRefused(PIPELINE_REFUSALS.couldnt_start, 409);
  // A pipeline's agent or pose step: only in its run's copy, its command
  // the fixed one, what a pose step keeps its own pictures
  if (input.agent && (!input.space || text.text !== AGENT_COMMAND))
    throw new CommandRefused(PIPELINE_REFUSALS.couldnt_start, 409);
  if (input.poses && (!input.space || text.text !== POSES_COMMAND))
    throw new CommandRefused(PIPELINE_REFUSALS.couldnt_start, 409);
  if (input.report && !input.space)
    throw new CommandRefused(PIPELINE_REFUSALS.couldnt_start, 409);
  const keep = sim
    ? { ok: true as const, paths: simKeep(sim) }
    : input.poses
      ? { ok: true as const, paths: poseKeep(input.poses) }
      : cleanKeepList(input.keep);
  if (!keep.ok) throw new CommandRefused(keep.error, 400);
  const target =
    typeof input.machine === "string" ? findCommandTarget(input.machine) : null;
  if (!target) throw new CommandRefused(COMMAND_REFUSALS.no_machine, 404);
  const no = whyNotCommand(target, !chat);
  if (no) throw new CommandRefused(no, 409);
  const from = codeFrom(input, chat);
  if (chat) {
    const open = recentJobs("sent", {
      kind: "command",
      session: chat.id,
      limit: 200,
    }).filter((row) => !isOver(row.state));
    if (open.length >= OPEN_PER_CHAT) {
      throw new CommandRefused(COMMAND_REFUSALS.too_many, 429);
    }
  }
  if (input.space) spaceAskOk(input.space, target);
  const project = input.space?.home
    ? null
    : from.kind === "project"
      ? from.id
      : (getSession(from.id)?.project_id ?? null);
  const id = newCommandId();
  getDb().transaction(() => {
    if (input.space) bindSpace(id, input.space, target);
    newCommandRow(
      id,
      input,
      chat,
      target,
      from,
      project,
      text.text,
      keep.paths
    );
  })();
  ensureTicker();
  void tick();
  return commandView(id)!;
}

/**
 * A pipeline step's copy, checked again here: its run is live on this
 * target, shares one copy, is the same pipeline and version, and has this
 * step claimed and not yet given a command run
 */
function spaceAskOk(ask: SpaceAsk, target: CommandTarget): void {
  const run = liveRunFor(ask.run, ask.idx, target.id);
  if (
    !run ||
    run.space !== "shared" ||
    run.project_id !== ask.key.project ||
    run.file !== ask.key.file ||
    run.hash !== ask.key.hash ||
    !!run.home !== !!ask.home ||
    (ask.home && (!target.machine || run.home !== target.id)) ||
    (ask.mode === "adopt" && (!ask.from || run.again_of !== ask.from))
  )
    throw new CommandRefused(PIPELINE_REFUSALS.couldnt_start, 409);
  if (target.machine && linkHub().hasCap(target.id, CAP_PIPELINES) !== true)
    throw new CommandRefused(PIPELINE_REFUSALS.space_old(target.name), 409);
}

/** The step's copy: this server holds it (checked here), or the machine will */
function bindSpace(id: string, ask: SpaceAsk, target: CommandTarget): void {
  const wire = {
    id: ask.run,
    mode: ask.mode,
    ...(ask.mode === "adopt" && ask.from ? { from: ask.from } : {}),
    key: ask.key,
    idx: ask.idx,
    ...(ask.home ? { home: true as const } : {}),
  };
  if (target.id === HERE) {
    try {
      prepareSpace(id, wire, "sent");
    } catch (error) {
      if (error instanceof SpaceRefused)
        throw new CommandRefused(error.message, error.status);
      throw error;
    }
    return;
  }
  bindStep({
    cmd_id: id,
    space_id: ask.run,
    mode: ask.mode,
    idx: ask.idx,
    from_space: wire.from ?? null,
    home: ask.home ? 1 : 0,
  });
}

/** The space part of a step's prepare body, from its binding and its run */
function spaceWireOf(id: string): SpaceWire | null {
  const bound = spaceStepOf(id);
  if (!bound) return null;
  const run = pipelineRunRow(bound.space_id);
  if (!run) return null;
  return {
    v: 1,
    id: bound.space_id,
    mode: bound.mode,
    ...(bound.from_space ? { from: bound.from_space } : {}),
    key: { project: run.project_id, file: run.file, hash: run.hash },
    idx: bound.idx,
    ...(bound.home ? { home: true as const } : {}),
  };
}

function newCommandRow(
  id: string,
  input: NewCommand,
  chat: Session | null,
  target: CommandTarget,
  from: CodeFrom,
  project: string | null,
  command: string,
  keepPaths: string[]
): void {
  insertJob({
    id,
    role: "sent",
    kind: "command",
    machine_id: target.id,
    origin_session: chat?.id ?? null,
    origin_name: chat?.name ?? null,
    project_id: project,
    title: cleanTitle(input.title) || defaultTitle(command),
    task:
      input.agent || input.poses || input.report
        ? stepTask({
            sim: input.sim,
            agent: input.agent,
            poses: input.poses,
            report: input.report ?? undefined,
          })
        : input.sim
          ? simTask(input.sim)
          : "",
    command,
    code_from: JSON.stringify(from),
    limit_ms: clampLimitMinutes(input.limitMinutes),
    keep: keepPaths.length ? JSON.stringify(keepPaths) : null,
    state: "queued",
    via: input.via as JobRow["via"],
  });
}

/** The same command once more, on the same machine with the code as it is now */
export function runCommandAgain(id: string): CommandRun {
  const row = commandRow(id);
  if (!row) throw new CommandRefused(COMMAND_REFUSALS.gone, 404);
  // A simulator, agent or pose step runs only as a step of its pipeline run
  if (simOfTask(row.task) || agentOfTask(row.task) || posesOfTask(row.task))
    throw new CommandRefused(COMMAND_REFUSALS.sim_step, 409);
  const from = parseJson<CodeFrom>(row.code_from);
  return createCommand({
    machine: row.machine_id,
    command: row.command,
    title: row.title,
    limitMinutes: (row.limit_ms ?? 0) / 60_000,
    code:
      from?.kind === "project"
        ? { project: from.id, commit: from.commit }
        : { session: from?.id },
    keep: parseKeep(row.keep),
    via: "again",
  });
}

const finalMeta = (row: JobRow, extra: Partial<CommandLogMeta> = {}) =>
  JSON.stringify({ ...logMetaOf(row), final: true, ...extra });

/** The stage a run is at right now (for where it ended) */
export function stageNow(row: JobRow): CommandStage {
  return (
    stageOf({
      state: row.state,
      setupAt: row.setup_at ?? null,
      step: row.step,
      startedAt: row.started_at,
      endStage: isCommandStage(row.end_stage) ? row.end_stage : null,
      machineId: row.machine_id,
    }) ?? "send"
  );
}

/** Ends a run that never got to run, with what to say */
function failRow(
  row: JobRow,
  error: string,
  reason: EndReason | null = null
): void {
  updateJob(
    row.id,
    "sent",
    {
      state: "failed",
      step: null,
      error: error.slice(0, 500),
      end_reason: reason,
      ended_at: Date.now(),
      log_meta: finalMeta(row),
      end_stage: stageNow(row),
    },
    ["queued", "sending"]
  );
}

function stopQueued(row: JobRow, reason: "cancelled" | "switch_off"): boolean {
  return updateJob(
    row.id,
    "sent",
    {
      state: "stopped",
      step: null,
      end_reason: reason,
      ended_at: Date.now(),
      log_meta: finalMeta(row),
      end_stage: "queue",
    },
    ["queued"]
  );
}

async function tellStop(row: JobRow): Promise<void> {
  if (!machinesOn() || !online(row.machine_id)) return;
  const reason = stopWord(row.end_reason);
  const told = await caller(row.machine_id)
    .raw("DELETE", `/${row.id}?reason=${reason}`)
    .catch(() => null);
  if (told && (told.status === 200 || told.status === 404)) {
    updateJob(row.id, "sent", { remove_at: null });
  }
}

/**
 * Stops a run. `bySession`: a chat's call, only for a run it started
 * itself. Its output still comes in to the end
 */
export async function stopCommandRun(
  id: string,
  bySession?: string,
  reason: "cancelled" | "switch_off" = "cancelled",
  /** false: its machine is told by the next round, not waited on here */
  { tell = true }: { tell?: boolean } = {}
): Promise<CommandRun | null> {
  const row = commandRow(id);
  if (!row) return null;
  if (bySession !== undefined && !startedBy(toCommand(row), bySession)) {
    throw new CommandRefused("That run belongs to another chat.", 403);
  }
  if (isOver(row.state)) return commandView(id);
  if (row.state === "queued") {
    if (stopQueued(row, reason)) {
      void tick();
      return commandView(id);
    }
  }
  const now = commandRow(id);
  if (!now || isOver(now.state)) return commandView(id);
  if (now.machine_id === HERE) {
    await stopRun(now, reason);
    return commandView(id);
  }
  updateJob(
    id,
    "sent",
    {
      state: "stopped",
      step: null,
      end_reason: reason,
      ended_at: Date.now(),
      // 1: its machine still has to be told
      remove_at: 1,
      end_stage: stageNow(now),
    },
    ["sending", "running"]
  );
  // One being sent takes itself back when its send notices
  if (tell && !state().sending.has(id)) {
    const stopped = commandRow(id);
    if (stopped) await tellStop(stopped);
  }
  ensureTicker();
  return commandView(id);
}

/** The switch went off for a machine ("hub": this server): all of it stops */
export async function cancelCommandsOn(
  machineId: string,
  reason: "cancelled" | "switch_off" = "switch_off",
  /**
   * false: marked stopped at once and the machine told by the ticker, so a
   * switch answers without waiting on a slow machine
   */
  { tell = true }: { tell?: boolean } = {}
): Promise<number> {
  let n = 0;
  for (const row of commandRows(["queued", "sending", "running"])) {
    if (row.machine_id !== machineId) continue;
    await stopCommandRun(row.id, undefined, reason, { tell }).catch(() => null);
    n++;
  }
  if (!tell && n > 0) {
    ensureTicker();
    void tick();
  }
  return n;
}

/** Answers when the run is over (and its output all here), or after `ms` */
export async function waitForCommand(
  id: string,
  ms: number
): Promise<CommandRun | null> {
  const until = Date.now() + Math.min(Math.max(ms, 0), WAIT_MAX_S * 1000);
  // After it ends, its last output is waited for a moment more
  let overSince: number | null = null;
  for (;;) {
    const run = commandView(id);
    if (!run) return null;
    if (isOver(run.state)) {
      overSince ??= Date.now();
      if (run.log.final || Date.now() - overSince > 5000) return run;
    }
    if (Date.now() >= until) return run;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/** The last lines of its output as plain text, bounded, for a chat */
export async function commandTail(
  run: CommandRun,
  lines: number
): Promise<{ lines: string[]; cut: boolean; bytes: number }> {
  const n = Math.min(Math.max(Math.floor(lines) || 60, 1), 200);
  const tail = await readTail(run.id, 64 * 1024);
  const out = tailLines(tail.bytes, {
    n,
    maxChars: TAIL_BYTES,
    start: tail.from,
    cutAt: run.log.cutAt,
  });
  return { lines: out.lines, cut: run.log.dropped > 0, bytes: tail.size };
}

/** The newest output while its middle is held back: the user's page only */
export function liveTailOf(run: CommandRun): string | null {
  if (run.log.final) return null;
  if (run.machineId === HERE) return readTailSnapshot(run.id, TAIL_BYTES);
  return state().live.get(run.id)?.text ?? null;
}

/** Where a run can go, for the user's Run a command sheet */
export interface CommandTargetView {
  id: string;
  name: string;
  /** The switch is on for it */
  on: boolean;
  online: boolean;
  /** It runs an AgentOS that can run commands; null while offline */
  ready: boolean | null;
  /** Why it can't take one now; null when it can */
  blocked: string | null;
  running: number;
  queued: number;
}

export function commandTargets(): CommandTargetView[] {
  const going = commandRows(["queued", "sending", "running"]);
  const counts = (id: string) => ({
    running: going.filter((r) => r.machine_id === id && r.state !== "queued")
      .length,
    queued: going.filter((r) => r.machine_id === id && r.state === "queued")
      .length,
  });
  const name = here().name;
  const out: CommandTargetView[] = [
    {
      id: HERE,
      name,
      on: commandsHere(),
      online: true,
      ready: true,
      blocked: whyNotCommand({ id: HERE, name, machine: null }, true),
      ...counts(HERE),
    },
  ];
  if (!machinesOn()) return out;
  for (const m of listMachines()) {
    if (m.status !== "approved") continue;
    const up = online(m.id);
    out.push({
      id: m.id,
      name: m.name,
      on: commandsOn(m),
      online: up,
      ready: up ? linkHub().hasCap(m.id, CAP_COMMANDS) === true : null,
      blocked: whyNotCommand({ id: m.id, name: m.name, machine: m }, true),
      ...counts(m.id),
    });
  }
  return out;
}

/** Whose code the user can pick for a run: this server's chats and projects */
export interface CodeChoices {
  sessions: { id: string; name: string; projectId: string | null }[];
  projects: { id: string; name: string }[];
}

export function codeChoices(): CodeChoices {
  const db = getDb();
  const sessions = (
    db
      .prepare(
        "SELECT id, name, project_id, started_by FROM sessions ORDER BY updated_at DESC LIMIT 200"
      )
      .all() as {
      id: string;
      name: string;
      project_id: string | null;
      started_by: string | null;
    }[]
  )
    // The same rule as a chat's own runs: not a session another started
    .filter((s) => !parseStartedBy(s.started_by))
    .map((s) => ({ id: s.id, name: s.name, projectId: s.project_id }));
  const projects = (
    db
      .prepare(
        "SELECT id, name FROM projects WHERE is_uncategorized = 0 ORDER BY sort_order, name"
      )
      .all() as { id: string; name: string }[]
  ).map((p) => ({ id: p.id, name: p.name }));
  return { sessions, projects };
}

/** How many places have the switch on (the Runs page shows its button then) */
export function targetsOn(): number {
  if (isMachineMode()) return 0;
  let n = commandsHere() ? 1 : 0;
  if (machinesOn()) {
    n += listMachines().filter(
      (m) => m.status === "approved" && commandsOn(m)
    ).length;
  }
  return n;
}

// ---- the ticker: queue, send, follow ----

async function send(row: JobRow, machine: MachineRow): Promise<void> {
  const call = caller(machine.id);
  const id = row.id;
  let top: string | null = null;
  let spaceStep = false;
  const wanted = () => {
    if (jobRow(id, "sent")?.state !== "sending") throw new Error("Stopped");
  };
  try {
    const began = updateJob(
      id,
      "sent",
      {
        state: "sending",
        step: `Copying the code to ${machine.name}`,
        sent_at: Date.now(),
      },
      ["queued"]
    );
    if (!began) return;
    // A pipeline step in its run's one copy: only the step that makes it
    // from the hub's code sends code; the others (and a machine project's)
    // bring none. Never to a machine that stopped naming pipe1
    const space = spaceWireOf(id);
    spaceStep = !!space;
    if (space && linkHub().hasCap(machine.id, CAP_PIPELINES) !== true) {
      throw new Error(PIPELINE_REFUSALS.space_old(machine.name));
    }
    // A simulator step: never to a machine that can't do it (an older one
    // would run its command in a shell instead)
    const sim = simOfTask(row.task);
    if (sim && (!space || linkHub().hasCap(machine.id, CAP_PIPE_SIM) !== true))
      throw new Error(SIM_WORDS.no_sim(machine.name));
    // One that turns the simulator: never to a Mac that would refuse the field
    if (
      sim &&
      turnsSimulator(sim) &&
      linkHub().hasCap(machine.id, CAP_PIPE_TURN) !== true
    )
      throw new Error(SIM_WORDS.no_turn(machine.name));
    // An agent or pose step: never to a machine that can't do it itself
    const agent = agentOfTask(row.task);
    if (
      agent &&
      (!space || linkHub().hasCap(machine.id, CAP_PIPE_AGENT) !== true)
    )
      throw new Error(AGENT_WORDS.old(machine.name));
    const poses = posesOfTask(row.task);
    if (
      poses &&
      (!space ||
        linkHub().hasCap(machine.id, CAP_PIPE_SIM) !== true ||
        linkHub().hasCap(machine.id, CAP_PIPE_POSE) !== true)
    )
      throw new Error(POSE_WORDS.old(machine.name));
    // A report to look for: only a machine that knows to (an older one
    // would drop the field all the same, and simply say nothing)
    const report =
      space && linkHub().hasCap(machine.id, CAP_PIPE_REPORT) === true
        ? reportOfTask(row.task)
        : null;
    const noCode = !!space && (space.mode !== "make" || space.home === true);
    const from = parseJson<CodeFrom>(row.code_from);
    const cwd = noCode ? null : codeFolder(from);
    if (!noCode && (!cwd || !fs.existsSync(cwd))) {
      throw new Error("That chat or project's folder is gone.");
    }
    const packed = noCode
      ? { top: null, code: null, wire: { repo: null }, refs: [] as string[] }
      : await packCode(cwd, id, { commit: commitOf(from) });
    top = packed.top;
    updateJob(id, "sent", {
      code: packed.code ? JSON.stringify(packed.code) : null,
    });
    wanted();
    const { have } = await call.json<{ have: string[] }>(
      "POST",
      `/${id}/prepare`,
      {
        kind: "command",
        title: row.title,
        origin: {
          session: row.origin_session,
          name: row.origin_name,
          from: here().name,
        },
        ...packed.wire,
        // keep: an older machine's check drops it (it then keeps nothing)
        run: {
          command: row.command,
          limitMs: row.limit_ms,
          ...(row.keep ? { keep: parseKeep(row.keep) } : {}),
          ...(report ? { report } : {}),
        },
        ...(space ? { space } : {}),
        ...(sim ? { sim } : {}),
        ...(agent ? { agent } : {}),
        ...(poses ? { poses } : {}),
      }
    );
    wanted();
    await shipCode(call, id, top, packed.refs, have, machine.name);
    wanted();
    await call.json("POST", `/${id}/start`, {});
    updateJob(
      id,
      "sent",
      { step: `${SETTING_UP}${machine.name}`, setup_at: Date.now() },
      ["sending"]
    );
  } catch (error) {
    const now = jobRow(id, "sent");
    if (now?.state === "sending") {
      const message =
        error instanceof Error ? error.message : "It couldn't be sent";
      failRow(
        now,
        // A pipeline step: a machine's own refusal names it, a dropped
        // connection is said in plain words
        spaceStep ? holderWords(message, machine.name) : message,
        "error"
      );
    }
    // What it may have made there so far
    const reason = stopWord(now?.end_reason);
    const told = await call
      .raw("DELETE", `/${id}?reason=${reason}`)
      .catch(() => null);
    if (told && (told.status === 200 || told.status === 404)) {
      updateJob(id, "sent", { remove_at: null });
    }
  } finally {
    await fsp.rm(bundlePath(id), { force: true }).catch(() => {});
    if (top) await dropRefs(top, id);
  }
}

/** Starts waiting runs where there is room */
function pump(now = Date.now()): void {
  if (isMachineMode() || !getFlag("runs")) return;
  const s = state();
  const busy = new Map<string, number>();
  for (const row of commandRows(["sending", "running"])) {
    busy.set(row.machine_id, (busy.get(row.machine_id) ?? 0) + 1);
  }
  for (const row of commandRows(["queued"])) {
    const n = busy.get(row.machine_id) ?? 0;
    if (n >= SLOTS) continue;
    if (row.machine_id === HERE) {
      if (!commandsHere()) {
        stopQueued(row, "switch_off");
        continue;
      }
      startHere(row);
      busy.set(HERE, n + 1);
      continue;
    }
    if (!machinesOn()) continue;
    const machine = machineById(row.machine_id);
    if (!machine || machine.status !== "approved") {
      failRow(row, COMMAND_REFUSALS.no_machine);
      continue;
    }
    if (!commandsOn(machine)) {
      stopQueued(row, "switch_off");
      continue;
    }
    if (!online(machine.id)) {
      if (now - row.created_at > QUEUE_OFFLINE_MS) {
        failRow(row, `${machine.name} stayed off for an hour. Nothing ran.`);
      }
      continue;
    }
    if (linkHub().hasCap(machine.id, CAP_COMMANDS) !== true) {
      failRow(row, COMMAND_REFUSALS.old(machine.name));
      continue;
    }
    busy.set(machine.id, n + 1);
    s.sending.add(row.id);
    void send(row, machine).finally(() => s.sending.delete(row.id));
  }
}

/** Waiting for its machine to say what it kept: within a day of its end */
const KEPT_WAIT_MS = 24 * 60 * 60 * 1000;

/** It asked to keep files, ran, and its machine hasn't said what it kept */
export function keptPending(
  row: Pick<JobRow, "keep" | "kept" | "started_at">
): boolean {
  if (!row.keep || !row.started_at) return false;
  const kept = parseKept(row.kept);
  return !kept || kept.state === "pending";
}

/** Runs on linked machines to ask about: going, with output to collect, or with kept files to hear of */
function toFollow(now = Date.now()): JobRow[] {
  return getDb()
    .prepare(
      `SELECT * FROM machine_jobs WHERE role = 'sent' AND kind = 'command'
         AND machine_id != ? AND (state IN ('sending', 'running')
           OR (state IN ('done', 'failed', 'stopped') AND ended_at > ?))
       ORDER BY created_at`
    )
    .all(HERE, now - COLLECT_MS)
    .filter(
      (row) =>
        !isOver((row as JobRow).state) ||
        (row as JobRow).remove_at === 1 ||
        !logMetaOf(row as JobRow).final ||
        (keptPending(row as JobRow) &&
          ((row as JobRow).ended_at ?? now) > now - KEPT_WAIT_MS) ||
        testsPending(row as JobRow, now)
    ) as JobRow[];
}

/** How long after its end a step's test report is waited for */
const TESTS_WAIT_MS = 120_000;

/** A pipeline step asked for a test report its machine hasn't said yet */
export const testsPending = (
  row: Pick<JobRow, "task" | "tests" | "ended_at" | "started_at">,
  now = Date.now()
) =>
  !!row.started_at &&
  (row.tests ?? null) === null &&
  reportOfTask(row.task) !== null &&
  (row.ended_at ?? now) > now - TESTS_WAIT_MS;

/** A run whose test report may still come: a view of it isn't final yet */
export function testsAwaited(id: string, now = Date.now()): boolean {
  const row = commandRow(id);
  return !!row && testsPending(row, now);
}

/** What a machine said of a step's test report, as the row keeps it */
function testsField(report: CommandReport): Partial<JobRow> {
  if (report.tests === undefined) return {};
  if (report.tests === "none") return { tests: "none" };
  const clean = cleanTestSummary(report.tests);
  return { tests: clean ? JSON.stringify(clean) : "none" };
}

/**
 * Kept files the hub settles itself: a run that never ran kept nothing,
 * and a machine that never said what it kept within a day won't now
 */
function settleKept(now = Date.now()): void {
  const rows = getDb()
    .prepare(
      `SELECT id, keep, kept, started_at, ended_at FROM machine_jobs
         WHERE role = 'sent' AND kind = 'command' AND keep IS NOT NULL
           AND state IN ('done', 'failed', 'stopped')
           AND (kept IS NULL OR kept LIKE '{"state":"pending"%')`
    )
    .all() as Pick<
    JobRow,
    "id" | "keep" | "kept" | "started_at" | "ended_at"
  >[];
  for (const row of rows) {
    let kept: KeptRecord | null = null;
    if (!row.started_at && !row.kept) {
      kept = {
        state: "done",
        items: parseKeep(row.keep).map((p) => ({ path: p, why: "never_ran" })),
        expiresAt: null,
      };
    } else if ((row.ended_at ?? now) <= now - KEPT_WAIT_MS) {
      kept = { state: "failed", items: [], expiresAt: null, why: "no_answer" };
    }
    if (kept) updateJob(row.id, "sent", { kept: JSON.stringify(kept) });
  }
}

/** Its output from where the hub has it, as far as the machine has it */
async function collect(
  row: JobRow,
  call: ReturnType<typeof caller>,
  have: number,
  final: boolean
): Promise<{ size: number; over: boolean }> {
  let size = logSize(row.id);
  let over = logMetaOf(row).over === true;
  const budget = final ? PER_TICK_FINAL : PER_TICK;
  let got = 0;
  while (!over && size < have && got < budget) {
    const max = Math.min(CHUNK_MAX, have - size, HUB_LOG_MAX - size);
    if (max <= 0) {
      // More than any run may send: the rest stays there
      over = true;
      break;
    }
    const answer = await call
      .raw(
        "GET",
        `/${row.id}/log?from=${size}&max=${max}`,
        undefined,
        undefined,
        max + 1024
      )
      .catch(() => null);
    if (!answer || answer.status !== 200) break;
    if (answer.body.length === 0 || answer.body.length > max) break;
    // Only where the hub's copy ends: a late or repeated answer adds nothing
    if (!appendAt(row.id, size, answer.body)) break;
    size += answer.body.length;
    got += answer.body.length;
  }
  return { size, over };
}

async function followOne(row: JobRow): Promise<void> {
  const machine = machineById(row.machine_id);
  if (!machine || machine.status !== "approved") {
    if (!isOver(row.state)) failRow(row, "Its machine is no longer linked.");
    else
      updateJob(row.id, "sent", { log_meta: finalMeta(row), remove_at: null });
    return;
  }
  if (!online(machine.id)) return;
  if (row.remove_at === 1) await tellStop(row);
  const call = caller(machine.id);
  let raw: unknown;
  try {
    raw = await call.json("GET", `/${row.id}`);
  } catch (error) {
    if ((error as { status?: number }).status === 404) {
      if (!isOver(row.state)) {
        failRow(
          row,
          `${machine.name} never got this run (AgentOS restarted while its code was being copied). Run it again.`
        );
      } else {
        updateJob(row.id, "sent", {
          log_meta: finalMeta(row),
          remove_at: null,
          // Its machine no longer knows it: it won't say what it kept
          ...(keptPending(row)
            ? {
                kept: JSON.stringify({
                  state: "failed",
                  items: [],
                  expiresAt: null,
                  why: "no_answer",
                } satisfies KeptRecord),
              }
            : {}),
        });
      }
    }
    return;
  }
  const report = cleanCommandReport(raw);
  if (!report) return;
  // The machine keeps its own limit; this only if it somehow didn't (a
  // machine on an older build lost track of it): it stops here, and the
  // machine is told
  if (
    row.state === "running" &&
    report.state === "running" &&
    row.started_at &&
    Date.now() > row.started_at + (row.limit_ms ?? 0) + BACKSTOP_MS
  ) {
    const now = Date.now();
    updateJob(
      row.id,
      "sent",
      {
        state: "failed",
        step: null,
        end_reason: "timeout",
        ended_at: now,
        remove_at: 1,
        end_stage: "run",
      },
      ["running"]
    );
    const stopped = commandRow(row.id);
    if (stopped) await tellStop(stopped);
    return;
  }
  const { size, over } = await collect(
    row,
    call,
    report.log.size,
    report.log.final
  );
  const final = report.log.final && (size === report.log.size || over);
  const live = state().live;
  if (report.tail && !final)
    live.set(row.id, { text: report.tail, at: Date.now() });
  else live.delete(row.id);
  const meta = logMetaOf(row);
  const fields: Partial<JobRow> = {
    ...keptFields(row, report, final),
    ...testsField(report),
    log_meta: JSON.stringify({
      dropped: report.log.dropped,
      cutAt: report.log.cutAt,
      final,
      ...(over ? { over: true } : {}),
      ...(meta.gone ? { gone: true } : {}),
    } satisfies CommandLogMeta),
  };
  const now = Date.now();
  if (!isOver(row.state)) {
    if (isOver(report.state) && final) {
      const startedAt = row.started_at ?? (report.startedAt ? now : null);
      Object.assign(fields, {
        state: report.state,
        step: null,
        exit_code: report.exitCode,
        end_reason: report.endReason,
        end_signal: report.signal ?? null,
        error: report.error,
        started_at: startedAt,
        ended_at: now,
        // Over before it ran there: it ended being set up
        end_stage: startedAt ? "run" : "setup",
      });
    } else if (report.state === "running" || isOver(report.state)) {
      Object.assign(fields, {
        state: "running",
        step: null,
        started_at: row.started_at ?? now,
      });
    } else if (report.state === "sending" && row.step?.startsWith(SETTING_UP)) {
      // Still being set up there
    }
    updateJob(row.id, "sent", fields, ["sending", "running"]);
  } else {
    // Ended here first (a cancel): what the machine says fills in the rest
    if (final && isOver(report.state)) {
      Object.assign(fields, { exit_code: report.exitCode });
      // It had ended there by itself before the cancel reached it: it ended
      // as it ended there, not as cancelled
      if (endedByItself(row, report)) {
        Object.assign(fields, {
          state: report.state,
          end_reason: report.endReason,
          end_signal: report.signal ?? null,
          error: report.error,
          ended_at: endedHere(row, report),
        });
      }
    }
    updateJob(row.id, "sent", fields);
  }
}

/** What its machine says it kept, checked against what was asked */
function keptFields(
  row: JobRow,
  report: CommandReport,
  final: boolean
): Partial<JobRow> {
  if (!row.keep) return {};
  const now = parseKept(row.kept);
  // The user removed them here: that stands
  if (now && now.state !== "pending") {
    if (now.state === "removed" || now.state === "unsupported") return {};
  }
  if (report.kept === undefined) {
    // A machine on an older build never says: it kept nothing
    return final && isOver(report.state)
      ? {
          kept: JSON.stringify({
            state: "unsupported",
            items: [],
            expiresAt: null,
          } satisfies KeptRecord),
        }
      : {};
  }
  const clean = cleanKeptReport(report.kept, parseKeep(row.keep));
  if (!clean) return {};
  return { kept: JSON.stringify(clean satisfies KeptRecord) };
}

/** The hub marked it cancelled, but the machine's run had already ended its own way */
function endedByItself(row: JobRow, report: CommandReport): boolean {
  return (
    row.state === "stopped" &&
    row.end_reason === "cancelled" &&
    report.state !== "stopped" &&
    isOver(report.state) &&
    report.endReason !== null &&
    report.endReason !== "cancelled" &&
    report.endReason !== "switch_off"
  );
}

/** When it ended, on this server's clock: as long after its start as there */
function endedHere(row: JobRow, report: CommandReport): number | null {
  if (row.started_at && report.startedAt && report.endedAt) {
    return row.started_at + Math.max(0, report.endedAt - report.startedAt);
  }
  return row.ended_at;
}

/** Past its limit by this much and the machine still says it runs: it is stopped here */
const BACKSTOP_MS = 10 * 60_000;

async function follow(): Promise<void> {
  if (!machinesOn()) return;
  const s = state();
  for (const row of toFollow()) {
    if (s.sending.has(row.id)) continue;
    try {
      await followOne(row);
    } catch (error) {
      console.error("[commands] follow", row.id, error);
    }
  }
}

/** Anything for the ticker to do */
function busy(): boolean {
  return (
    commandRows(["queued", "sending", "running"]).length > 0 ||
    (machinesOn() && toFollow().length > 0)
  );
}

/**
 * Runs turned off in Labs: nothing waits and nothing goes on, as when a
 * machine's own switch goes off. The pages that could stop a run are gone
 * with the flag, so this side stops them; their machines are told by
 * follow()
 */
async function stopAllWhenOff(): Promise<void> {
  if (getFlag("runs")) return;
  for (const row of commandRows(["queued", "sending", "running"])) {
    await stopCommandRun(row.id, undefined, "switch_off", {
      tell: false,
    }).catch((error) => console.error("[commands] runs off:", error));
    // Its machine's switch wasn't touched: the run says what was turned off
    updateJob(row.id, "sent", { end_reason: "runs_off" }, ["stopped"]);
  }
}

/**
 * One round: follow, then start what can start. Waits for a round already
 * going, then makes its own, so what was just asked is seen
 */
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
    await stopAllWhenOff();
    await follow();
    pump();
    settleKept();
    // Before the busy check: an end recorded by now is told in this round
    noticeRunEnds();
    if (Date.now() - s.swept > LOG_SWEEP_MS) await sweepCommandLogs();
    if (!busy() && s.sending.size === 0 && s.timer) {
      clearInterval(s.timer);
      s.timer = null;
    }
  } catch (error) {
    console.error("[commands] tick:", error);
  }
}

export function ensureTicker(): void {
  const s = state();
  if (s.timer) return;
  // A slow round is not queued behind
  s.timer = setInterval(() => {
    if (!state().working) void tick();
  }, TICK_MS);
  s.timer.unref();
}

/**
 * Logs of runs that are gone go, then the oldest ended ones past the total;
 * a run whose log went says so
 */
export async function sweepCommandLogs(): Promise<void> {
  const s = state();
  s.swept = Date.now();
  if (!fs.existsSync(logsRoot())) return;
  const rows = getDb()
    .prepare(
      `SELECT id, ended_at, log_meta FROM machine_jobs WHERE role = 'sent' AND kind = 'command'`
    )
    .all() as Pick<JobRow, "id" | "ended_at" | "log_meta">[];
  const gone = await sweepLogs(
    new Map(
      rows.map((r) => [
        r.id,
        { endedAt: r.ended_at, final: logMetaOf(r).final },
      ])
    )
  );
  for (const id of gone) {
    const row = rows.find((r) => r.id === id);
    if (!row) continue;
    updateJob(id, "sent", {
      log_meta: JSON.stringify({ ...logMetaOf(row), gone: true }),
    });
    s.live.delete(id);
  }
}

/** What a restart cut off while a run here was getting ready */
const RESTARTED_HERE =
  "AgentOS restarted while it was being set up. Run it again.";

/**
 * A run on this server cut off by a restart while its code was being got
 * ready: nothing of it runs (its wrapper starts last), so it fails, and the
 * refs its code was packed into go. One whose folder was made is cleared
 * by resumeRuns
 */
async function settleHere(row: JobRow): Promise<void> {
  const cwd = codeFolder(parseJson<CodeFrom>(row.code_from));
  if (cwd && fs.existsSync(cwd)) {
    const { toplevel } = await import("../turns-git");
    const top = await toplevel(cwd).catch(() => null);
    if (top) await dropRefs(top, row.id).catch(() => {});
  }
  if (!row.folder) failRow(row, RESTARTED_HERE, "error");
}

/**
 * Often, on this server: the folders and worktrees of its own ended runs
 * go at their time, and run folders past the space (lib/commands/runner.ts
 * sweepRuns). Nothing when no command ever ran here
 */
export async function sweepCommandsHere(now = Date.now()): Promise<void> {
  if (isMachineMode() || !fs.existsSync(runsRoot())) return;
  await sweepRuns(now);
}

/**
 * At the hub's start: a send cut off by the restart fails (the machine is
 * told when it is back), runs here carry on, and the ticker starts only if
 * there is something to do
 */
export async function startCommands(): Promise<void> {
  const s = state();
  if (s.started || isMachineMode()) return;
  s.started = true;
  for (const row of commandRows(["sending"])) {
    if (row.machine_id === HERE) {
      await settleHere(row);
      continue;
    }
    if (row.step?.startsWith(SETTING_UP)) continue;
    await fsp.rm(bundlePath(row.id), { force: true }).catch(() => {});
    const cwd = codeFolder(parseJson<CodeFrom>(row.code_from));
    if (cwd && fs.existsSync(cwd)) {
      const { toplevel } = await import("../turns-git");
      const top = await toplevel(cwd).catch(() => null);
      if (top) await dropRefs(top, row.id);
    }
    updateJob(
      row.id,
      "sent",
      {
        state: "failed",
        step: null,
        error:
          "AgentOS on this server restarted while sending it. Run it again.",
        end_reason: "error",
        ended_at: Date.now(),
        log_meta: finalMeta(row),
        end_stage: "send",
        // The machine is told to drop what it got
        remove_at: 1,
      },
      ["sending"]
    );
  }
  await resumeRuns();
  if (busy()) ensureTicker();
  if (fs.existsSync(logsRoot())) void sweepCommandLogs().catch(() => {});
}
