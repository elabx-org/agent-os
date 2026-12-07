/**
 * Command runs: one shell command a machine (a linked machine, or this
 * server) runs by itself, with no Claude, in a throwaway copy of a chat's
 * exact code. A kind of machine_jobs row (lib/jobs/store.ts kind
 * 'command') riding the jobs' transport. Client-safe: the words, limits
 * and checks both sides and the page share. No imports but types.
 */

import type { JobCode, JobReport, JobState } from "../jobs/types";
import type { KeptReport, KeptView } from "./keep";
import type { TestSummary } from "../pipelines/types";

/** A command run's id; disjoint from a job's (job_…), which an older machine expects */
export const CMD_ID = /^cmd_[0-9a-f]{12}$/;
/** The machine id of a run on this server itself */
export const HERE = "hub";

export const COMMAND_MAX = 8000;
export const COMMAND_TITLE_MAX = 120;
const MINUTE = 60_000;
export const LIMIT_DEFAULT_MS = 30 * MINUTE;
export const LIMIT_MIN_MS = MINUTE;
export const LIMIT_MAX_MS = 180 * MINUTE;
/** From the polite stop (TERM) to the forced one (KILL) */
export const GRACE_MS = 10_000;
/** Command runs going at once on one machine; the rest wait their turn */
export const SLOTS = 2;
/** Open command runs one chat may have */
export const OPEN_PER_CHAT = 10;
/** The longest one ask waits for a run to end (GET /api/commands/<id>?wait) */
export const WAIT_MAX_S = 25;
/** The seconds an ask may wait: a whole number from 0 to WAIT_MAX_S */
export function waitSeconds(value: unknown): number {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? Math.min(n, WAIT_MAX_S) : 0;
}
/** A run waiting for a machine that stays off fails after this long */
export const QUEUE_OFFLINE_MS = 60 * MINUTE;

const MiB = 1024 * 1024;
/** What of a run's output is kept: its start and its end, around a cut */
export const LOG_HEAD = 4 * MiB;
export const LOG_TAIL = 4 * MiB;
/** The most a run's log on the hub grows to: head, tail and the cut line */
export const HUB_LOG_MAX = LOG_HEAD + LOG_TAIL + 4096;
/** All logs on the hub; the oldest ended ones go first */
export const HUB_LOGS_TOTAL = 2048 * MiB;
/** All run folders on a machine */
export const RUNS_TOTAL = 1024 * MiB;
/** The most of the end of the output a report or a chat gets */
export const TAIL_BYTES = 16 * 1024;
/** One fetch of a log over the link */
export const CHUNK_MAX = 256 * 1024;

/** Why a run ended */
export const END_REASONS = [
  "exit",
  "timeout",
  "cancelled",
  "switch_off",
  "signal",
  "lost",
  "error",
  // The hub's own word: Labs' Runs was turned off. Its machine is told
  // switch_off (the word every build knows)
  "runs_off",
] as const;
export type EndReason = (typeof END_REASONS)[number];

/** The reason a machine is told when a run is stopped from the hub */
export const stopWord = (
  reason: string | null | undefined
): "cancelled" | "switch_off" =>
  reason === "switch_off" || reason === "runs_off" ? "switch_off" : "cancelled";

export const isEndReason = (value: unknown): value is EndReason =>
  END_REASONS.includes(value as EndReason);

/** How a run was started */
export type CommandVia = "chat" | "user" | "again";

/** Whose code a run got */
export interface CodeFrom {
  kind: "session" | "project";
  id: string;
  name: string;
  /**
   * A project's run at this exact commit (a pipeline trigger's push or pull
   * request): a clean checkout of it, never the folder's unsaved files
   */
  commit?: string;
}

/** What is known of a run's output (machine_jobs.log_meta) */
export interface CommandLogMeta {
  /** Bytes of output left out at the cut */
  dropped: number;
  /** Where the cut line starts in the log; null: nothing was cut */
  cutAt: number | null;
  /** All of it is here: nothing more will come */
  final: boolean;
  /** The log was removed to save space */
  gone?: boolean;
  /** The machine sent more than any run may: the rest was not taken */
  over?: boolean;
}

/** One command run, as the page and the chat see it */
export interface CommandRun {
  id: string;
  /** "hub" or a linked machine's m_ id */
  machineId: string;
  machineName: string;
  title: string;
  command: string;
  state: JobState;
  endReason: EndReason | null;
  exitCode: number | null;
  step: string | null;
  error: string | null;
  via: CommandVia;
  /** The chat that started it; null when the user did */
  sessionId: string | null;
  sessionName: string | null;
  codeFrom: CodeFrom | null;
  projectId: string | null;
  code: JobCode | null;
  limitMs: number;
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
  /** Runs before it on the same machine while it waits */
  ahead: number;
  /** Its machine can't be reached right now */
  offline: boolean;
  /** When its code set off, and when its machine began to set it up; null: not stored */
  sentAt: number | null;
  setupAt: number | null;
  /** queue | send | setup | run: where it ended; null while going or on an older row */
  endStage: "queue" | "send" | "setup" | "run" | null;
  /** The signal that ended it ("SIGKILL"); null when not one or not stored */
  signal: string | null;
  /** What it was asked to keep when it ends */
  keep: string[];
  /** What it kept: names, sizes and why not (never contents) */
  kept: KeptView;
  log: {
    size: number;
    final: boolean;
    dropped: number;
    cutAt: number | null;
    gone: boolean;
    /**
     * It runs and its output is past the kept start: the newest output is
     * held back (and shown apart) until it ends
     */
    held: boolean;
  };
  /** A pipeline step's test report, read from its JUnit file; null: none */
  tests?: TestSummary | null;
}

/**
 * What the machine that runs it says (GET /api/link/inbox/job/<cmd id>). A
 * superset of a job's report, so an older hub still reads it
 */
export interface CommandReport extends JobReport {
  exitCode: number | null;
  endReason: EndReason | null;
  log: { size: number; dropped: number; cutAt: number | null; final: boolean };
  /** The newest output while the middle is being cut; null otherwise */
  tail: string | null;
  /** The signal that ended it, when its end reason is signal (this build on) */
  signal?: string | null;
  /**
   * What it kept (a machine on this build always says; an older one never
   * does). Checked against what was asked by the hub (lib/commands/keep.ts)
   */
  kept?: unknown;
  /**
   * A pipeline step's test report (lib/pipelines/junit.ts), once looked
   * for: its summary, or "none". Absent: not looked for yet, or an older
   * machine. Checked by the hub
   */
  tests?: unknown;
}

export const COMMAND_REFUSALS = {
  empty: "A command needs some text.",
  bad_chars: "That command has characters that can't be run.",
  too_long: `That command is too long (${COMMAND_MAX} characters at most).`,
  no_machine: "No machine by that name is linked to this server.",
  commands_off: (name: string) =>
    `Chats can't run commands on ${name}. The user can allow it in AgentOS: Settings, Machines.`,
  /** The same, said to the user on their own page */
  commands_off_user: (name: string) =>
    `Commands are off for ${name}. Turn them on in Settings, Machines.`,
  agents_off: (name: string) =>
    `${name} doesn't take work from sessions on other machines. The user can allow it in AgentOS: Settings, Machines.`,
  agents_off_user: (name: string) =>
    `${name} doesn't take work from this server's sessions. Turn on "Let sessions on this server use it" in Settings, Machines.`,
  offline: (name: string) =>
    `${name} is off or can't be reached right now. Nothing ran.`,
  old: (name: string) =>
    `${name} runs an AgentOS that can't run commands yet. It updates itself within a few minutes of this server.`,
  too_many: `This chat already has ${OPEN_PER_CHAT} commands waiting or running.`,
  no_code: "That chat or project is gone.",
  no_session: "Only a chat can run a command.",
  from_job: "A job can't run commands.",
  sim_step:
    "This is a pipeline's simulator step. It runs only as part of its pipeline: run the pipeline again.",
  from_started:
    "A session that another machine's session started can't run commands.",
  not_here:
    "Command runs are started from the server's chats. A chat on a linked machine can't start one.",
  gone: "That run is gone.",
} as const;

export type CommandTextCheck =
  | { ok: true; text: string }
  | { ok: false; error: string };

/**
 * Characters a command may not hold: NUL and the other controls but tab and
 * newline (a lone carriage return too), the C1 controls, and the
 * direction overrides that make text read other than it runs
 */
// eslint-disable-next-line no-control-regex
const BAD_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f‪-‮⁦-⁩]/;

/** The command as it will run, or why it can't */
export function cleanCommandText(value: unknown): CommandTextCheck {
  if (typeof value !== "string" || !value.trim()) {
    return { ok: false, error: COMMAND_REFUSALS.empty };
  }
  const text = value.replace(/\r\n/g, "\n");
  if (BAD_CHARS.test(text)) {
    return { ok: false, error: COMMAND_REFUSALS.bad_chars };
  }
  if (text.length > COMMAND_MAX) {
    return { ok: false, error: COMMAND_REFUSALS.too_long };
  }
  return { ok: true, text };
}

/** A time limit in ms, within the limits; the default when none is given */
export function clampLimitMs(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return LIMIT_DEFAULT_MS;
  }
  return Math.min(LIMIT_MAX_MS, Math.max(LIMIT_MIN_MS, Math.round(value)));
}

/** The same from minutes, as a chat or the page gives it */
export const clampLimitMinutes = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value)
    ? clampLimitMs(value * MINUTE)
    : LIMIT_DEFAULT_MS;

/** Display text: no controls, one line, clipped */
export function cleanTitle(value: unknown, max = COMMAND_TITLE_MAX): string {
  if (typeof value !== "string") return "";
  return (
    value
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, max)
  );
}

/** The first line of the command, as a title when none was given */
export function defaultTitle(command: string): string {
  const line =
    command
      .split("\n")
      .map((l) => l.trim())
      .find(Boolean) ?? "Command";
  return cleanTitle(line.length > 80 ? `${line.slice(0, 79)}…` : line, 80);
}

const COUNT_MAX = 2 ** 40;
const count = (value: unknown): number | null =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= 0 &&
  value < COUNT_MAX
    ? value
    : null;

const STATES: JobState[] = [
  "queued",
  "sending",
  "running",
  "waiting",
  "done",
  "failed",
  "stopped",
];

const text = (value: unknown, max: number): string | null =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;

/** A machine's report on a command run, field by field: it is that machine's word */
export function cleanCommandReport(value: unknown): CommandReport | null {
  const v = value as Partial<CommandReport> | null;
  if (!v || typeof v !== "object") return null;
  // A command run never waits for anyone, and "queued" is the hub's own word
  if (!STATES.includes(v.state as JobState)) return null;
  if (v.state === "queued" || v.state === "waiting") return null;
  const log = v.log as Partial<CommandReport["log"]> | undefined;
  const size = count(log?.size);
  const dropped = count(log?.dropped);
  if (!log || size === null || dropped === null) return null;
  let cutAt: number | null = null;
  if (log.cutAt !== null && log.cutAt !== undefined) {
    cutAt = count(log.cutAt);
    if (cutAt === null || cutAt > size) return null;
  }
  const exit = v.exitCode;
  const exitCode =
    typeof exit === "number" &&
    Number.isInteger(exit) &&
    exit >= 0 &&
    exit <= 255
      ? exit
      : null;
  if (exit !== null && exit !== undefined && exitCode === null) return null;
  const at = (n: unknown) =>
    typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
  const tail =
    typeof v.tail === "string" && v.tail.length > 0
      ? v.tail.slice(-TAIL_BYTES)
      : null;
  return {
    state: v.state as JobState,
    step: text(v.step, 200),
    question: null,
    jobSession: null,
    result: text(v.result, 600),
    changed: null,
    patch: false,
    error: text(v.error, 600),
    startedAt: at(v.startedAt),
    endedAt: at(v.endedAt),
    exitCode,
    endReason: isEndReason(v.endReason) ? v.endReason : null,
    log: { size, dropped, cutAt, final: log.final === true },
    tail,
    signal: signalName(v.signal),
    // Checked against what was asked where that is known (lib/commands/hub.ts)
    ...(v.kept !== undefined ? { kept: v.kept } : {}),
    ...(v.tests !== undefined ? { tests: v.tests } : {}),
  };
}

/** A signal's name as the wrapper records it ("SIGKILL"), or null */
export function signalName(v: unknown): string | null {
  return typeof v === "string" && /^SIG[A-Z0-9]{1,10}$/.test(v) ? v : null;
}

/** "2m 14s", "48s", "1h 3m" */
function took(ms: number): string {
  if (ms < 1000) return "less than a second";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** "30 minute", "1 hour", "3 hour", "90 minute": before "limit" */
export function limitText(ms: number): string {
  const minutes = Math.round(ms / MINUTE);
  if (minutes >= 60 && minutes % 60 === 0) return `${minutes / 60} hour`;
  return `${minutes} minute`;
}

/** "30 minutes", "1 hour", "3 hours" */
export function limitWords(ms: number): string {
  const minutes = Math.round(ms / MINUTE);
  if (minutes >= 60 && minutes % 60 === 0) {
    const h = minutes / 60;
    return `${h} ${h === 1 ? "hour" : "hours"}`;
  }
  return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
}

/** The run's state in plain words, first thing on its page */
export function commandResultText(
  run: Pick<
    CommandRun,
    | "state"
    | "endReason"
    | "exitCode"
    | "error"
    | "step"
    | "machineName"
    | "machineId"
    | "ahead"
    | "offline"
    | "limitMs"
    | "createdAt"
    | "startedAt"
    | "endedAt"
  >,
  now: number
): string {
  const on = run.machineName;
  const ran = took(
    (run.endedAt ?? now) - (run.startedAt ?? run.endedAt ?? run.createdAt)
  );
  switch (run.state) {
    case "queued":
      if (run.offline)
        return `${on} is offline. It starts if the machine is back within the hour.`;
      if (run.ahead <= 0) return `Waiting its turn on ${on}`;
      return run.ahead === 1
        ? `Waiting its turn on ${on}. It starts when a run there ends.`
        : `Waiting its turn on ${on}. It starts when ${run.ahead} runs there end.`;
    case "sending":
      if (run.offline)
        return `${on} is offline. It starts if the machine is back within the hour.`;
      return (
        run.step ??
        (run.machineId === HERE
          ? "Getting the code ready"
          : `Copying the code to ${on}`)
      );
    case "running":
    case "waiting":
      if (run.offline) {
        return `${on} went offline. The command carries on there.`;
      }
      return `Running on ${on} for ${ran}`;
    case "done":
      return `Finished in ${ran}`;
    case "stopped":
      if (run.endReason === "switch_off") {
        return `Cancelled when commands were turned off for ${on}`;
      }
      if (run.endReason === "runs_off")
        return "Cancelled when Runs was turned off";
      return run.startedAt
        ? `Cancelled after ${ran}`
        : "Cancelled before it started";
    case "failed":
      switch (run.endReason) {
        case "exit":
          return `Exited with code ${run.exitCode ?? "unknown"} after ${ran}`;
        case "timeout":
          return `Stopped after the ${limitText(run.limitMs)} limit`;
        case "signal":
          return `Stopped from outside AgentOS after ${ran}`;
        case "lost":
          return "AgentOS lost track of it. The machine may have restarted.";
        case "error":
          return run.error
            ? `It couldn't start: ${run.error}`
            : "It couldn't start.";
        default:
          return run.error ?? "It didn't run.";
      }
  }
}

/** The state a run ends in, from why it ended */
export function endState(
  reason: EndReason,
  exitCode: number | null
): "done" | "failed" | "stopped" {
  if (
    reason === "cancelled" ||
    reason === "switch_off" ||
    reason === "runs_off"
  )
    return "stopped";
  return reason === "exit" && exitCode === 0 ? "done" : "failed";
}

/** The line a command's log carries where its middle was cut */
export const cutLine = (dropped: number) =>
  `\n[AgentOS] ${dropped} bytes of output were cut here. The start and the end are kept.\n`;
/** The same, matched at the start of the bytes that follow the cut */
export const CUT_LINE =
  /^\n\[AgentOS\] (\d{1,15}) bytes of output were cut here\. The start and the end are kept\.\n/;
