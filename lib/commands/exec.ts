/**
 * Starts, reads and stops command runs on the machine that runs them (a
 * linked machine, or this server for its own). Each run has a folder,
 * ${AGENT_OS_HOME}/command-runs/<id> (0700):
 *
 *   spec.json    what to run, written here (0600) and read by the wrapper
 *   state.json   how it stands, written only by the wrapper
 *   log.out      its output, append-only (a run on this server writes the
 *                hub's own log file instead: lib/commands/log-store.ts)
 *   tail.out     the newest output while the middle is being held back
 *   cancel.json  why it is being stopped
 *
 * The wrapper (scripts/agentos-command.mjs) runs detached, in a session of
 * its own, so the command outlives an AgentOS restart. No pid is ever
 * signalled without first checking it is still the same process. Server
 * only.
 */

import { execFileSync, spawn } from "child_process";
import fs from "fs";
import fsp from "fs/promises";
import os from "os";
import path from "path";
import { commandEnv, shellFor } from "./env";
import {
  CMD_ID,
  GRACE_MS,
  LOG_HEAD,
  LOG_TAIL,
  isEndReason,
  type EndReason,
} from "./types";

export const agentosHome = () =>
  process.env.AGENT_OS_HOME || path.join(os.homedir(), ".agent-os");

export const runsRoot = () => path.join(agentosHome(), "command-runs");

export interface RunPaths {
  dir: string;
  spec: string;
  state: string;
  log: string;
  tail: string;
  cancel: string;
}

/** A run's files; throws for anything but a command run's id */
export function runPaths(id: string): RunPaths {
  if (!CMD_ID.test(id)) throw new Error("Not a command run");
  const dir = path.join(runsRoot(), id);
  return {
    dir,
    spec: path.join(dir, "spec.json"),
    state: path.join(dir, "state.json"),
    log: path.join(dir, "log.out"),
    tail: path.join(dir, "tail.out"),
    cancel: path.join(dir, "cancel.json"),
  };
}

/** The wrapper, from this AgentOS's own copy */
export const wrapperScript = () =>
  path.join(process.cwd(), "scripts", "agentos-command.mjs");

/**
 * How much output is kept: the start and the end. AGENTOS_COMMAND_LOG_MAX
 * (bytes, at least 4096, split in half) is for tests, on the side that runs
 */
export function logLimits(): { headMax: number; tailMax: number } {
  const max = Number(process.env.AGENTOS_COMMAND_LOG_MAX);
  if (Number.isInteger(max) && max >= 4096 && max < LOG_HEAD + LOG_TAIL) {
    return { headMax: Math.floor(max / 2), tailMax: Math.ceil(max / 2) };
  }
  return { headMax: LOG_HEAD, tailMax: LOG_TAIL };
}

export interface StartInput {
  id: string;
  command: string;
  cwd: string;
  /** The project's kept build output, as $AGENTOS_CACHE */
  cache: string;
  limitMs: number;
  /** Where the output goes; the run's own log.out unless given */
  logPath?: string;
}

/** Starts a run's wrapper; answers its pid */
export async function startWrapper(input: StartInput): Promise<number> {
  const paths = runPaths(input.id);
  await fsp.mkdir(runsRoot(), { recursive: true, mode: 0o700 });
  // A new run's folder: never one that is there already
  await fsp.mkdir(paths.dir, { mode: 0o700 });
  const { shell, args } = shellFor();
  const spec = {
    v: 1,
    id: input.id,
    shell,
    args,
    command: input.command,
    cwd: input.cwd,
    env: commandEnv(input.cache),
    limitMs: input.limitMs,
    graceMs: GRACE_MS,
    logPath: input.logPath ?? paths.log,
    tailPath: paths.tail,
    statePath: paths.state,
    cancelPath: paths.cancel,
    ...logLimits(),
  };
  await fsp.writeFile(paths.spec, JSON.stringify(spec), {
    mode: 0o600,
    flag: "wx",
  });
  // The wrapper itself gets next to nothing of AgentOS's environment
  const env: Record<string, string> = {};
  for (const name of ["PATH", "HOME", "LANG"]) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  const child = spawn(process.execPath, [wrapperScript(), paths.spec], {
    cwd: paths.dir,
    env: env as NodeJS.ProcessEnv,
    detached: true,
    stdio: "ignore",
  });
  const pid = await new Promise<number>((resolve, reject) => {
    child.once("spawn", () => resolve(child.pid!));
    child.once("error", reject);
  });
  child.unref();
  return pid;
}

/** What the wrapper says of its run */
export interface RunState {
  wrapperPid: number | null;
  pid: number | null;
  pgid: number | null;
  pidStart: string | null;
  startedAt: number;
  final: boolean;
  endedAt: number | null;
  exitCode: number | null;
  signal: string | null;
  reason: EndReason | null;
  error: string | null;
  bytes: number;
  dropped: number;
  cutAt: number | null;
}

const posInt = (v: unknown): number | null =>
  typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null;
const count = (v: unknown): number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : 0;

export function readState(id: string): RunState | null {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(fs.readFileSync(runPaths(id).state, "utf8"));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const exit = raw.exitCode;
  return {
    wrapperPid: posInt(raw.wrapperPid),
    pid: posInt(raw.pid),
    pgid: posInt(raw.pgid),
    pidStart: typeof raw.pidStart === "string" ? raw.pidStart : null,
    startedAt: count(raw.startedAt),
    final: raw.final === true,
    endedAt: posInt(raw.endedAt),
    exitCode:
      typeof exit === "number" &&
      Number.isInteger(exit) &&
      exit >= 0 &&
      exit <= 255
        ? exit
        : null,
    signal: typeof raw.signal === "string" ? raw.signal.slice(0, 20) : null,
    reason: isEndReason(raw.reason) ? raw.reason : null,
    error: typeof raw.error === "string" ? raw.error.slice(0, 300) : null,
    bytes: count(raw.bytes),
    dropped: count(raw.dropped),
    cutAt: posInt(raw.cutAt),
  };
}

/**
 * ps as AgentOS reads it (macOS): words in one fixed language, so a start
 * time reads the same each time, and lines never cut (with no terminal, as
 * under launchd, macOS cuts them at 80 columns; lib/proc-darwin.ts)
 */
function ps(format: string, pid: number): string | null {
  return (
    execFileSync("ps", ["-ww", "-o", format, "-p", String(pid)], {
      encoding: "utf8",
      timeout: 5000,
      env: { ...process.env, LC_ALL: "C" },
    }).trim() || null
  );
}

/** When a process started, to tell it from a later one with its pid */
export function processStart(pid: number): string | null {
  try {
    if (process.platform === "linux") {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? null;
    }
    return ps("lstart=", pid);
  } catch {
    return null;
  }
}

/** A process's command line; null when it is gone */
function commandLine(pid: number): string | null {
  try {
    if (process.platform === "linux") {
      return fs
        .readFileSync(`/proc/${pid}/cmdline`, "utf8")
        .split("\0")
        .join(" ");
    }
    return ps("args=", pid);
  } catch {
    return null;
  }
}

/** The run's wrapper is still running: that pid runs the wrapper with this run's spec */
export function wrapperAlive(id: string, state: RunState | null): boolean {
  const pid = state?.wrapperPid;
  if (!pid) return false;
  const line = commandLine(pid);
  return (
    !!line &&
    line.includes("agentos-command.mjs") &&
    line.includes(runPaths(id).spec)
  );
}

/** The command's own first process is still the one the wrapper started */
export function childAlive(state: RunState | null): boolean {
  if (!state?.pid || !state.pidStart) return false;
  return processStart(state.pid) === state.pidStart;
}

/** Anything is left in the run's process group */
export function groupAlive(pgid: number | null): boolean {
  if (!pgid) return false;
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Signals the command's group, only while its first process is still the
 * one the wrapper started (its pid could belong to another by now)
 */
function signalGroup(state: RunState, signal: NodeJS.Signals): boolean {
  if (!state.pgid || !childAlive(state)) return false;
  try {
    process.kill(-state.pgid, signal);
    return true;
  } catch {
    return false;
  }
}

/** Stops a run: through its wrapper, or by itself when the wrapper is gone */
export async function cancelRun(
  id: string,
  reason: "cancelled" | "switch_off" | "timeout"
): Promise<void> {
  const paths = runPaths(id);
  await fsp
    .writeFile(paths.cancel, JSON.stringify({ reason }), { mode: 0o600 })
    .catch(() => {});
  const state = readState(id);
  if (!state || state.final) return;
  if (wrapperAlive(id, state) && state.wrapperPid) {
    try {
      process.kill(state.wrapperPid, "SIGTERM");
      return;
    } catch {
      // Gone meanwhile: below
    }
  }
  if (signalGroup(state, "SIGTERM")) {
    setTimeout(() => {
      const now = readState(id);
      if (now && !now.final) signalGroup(now, "SIGKILL");
    }, GRACE_MS).unref();
  }
}

/** Kills what is left of a run whose wrapper is gone (after its time limit) */
export function killOrphan(state: RunState): boolean {
  return signalGroup(state, "SIGKILL");
}

/** A run's folder goes once nothing of it runs */
export async function removeRunDir(id: string): Promise<void> {
  await fsp.rm(runPaths(id).dir, { recursive: true, force: true });
}

/** The newest output held back while it runs, as the wrapper last saved it */
export function readTailSnapshot(id: string, max: number): string | null {
  try {
    const buf = fs.readFileSync(runPaths(id).tail);
    if (buf.length === 0) return null;
    return buf.subarray(Math.max(0, buf.length - max)).toString("utf8");
  } catch {
    return null;
  }
}
