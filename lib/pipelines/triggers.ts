/**
 * Pipeline triggers (Labs' "Pipeline triggers", needs Pipelines): a saved
 * pipeline runs by itself on a schedule, on a push to a branch, or when an
 * open pull request gets a new head commit. The shapes, limits, words and
 * rules the server, the page and the tests share. Pure and client-safe.
 *
 * The safety rules it carries: only the owner adds, changes or turns on a
 * trigger (never a chat, never the pipeline file); a trigger fires only
 * while the pipeline's file as it is now is a version the owner approved;
 * the first look after a trigger is turned on only records what is there;
 * each commit fires once; a pass never runs a burst (one late schedule
 * slot at most, a per-pipeline hourly cap); three failed runs in a row
 * pause the trigger. The schedule's rules are the automations' own
 * (lib/automations/rules.ts), not a copy.
 */

import {
  FAILURES_TO_PAUSE,
  GRACE_MS,
  type Schedule,
} from "../automations/types";
import {
  clockText,
  nextRunAfter,
  parseSchedule,
  scheduleText,
} from "../automations/rules";

export { FAILURES_TO_PAUSE, GRACE_MS };

export type TriggerKind = "schedule" | "push" | "pull_request";

export const TRIGGER_KINDS: readonly TriggerKind[] = [
  "schedule",
  "push",
  "pull_request",
];

export type TriggerSpec =
  | { kind: "schedule"; when: Schedule; timezone: string }
  /** branch: a name or a pattern ("release/*"); null: the default branch */
  | { kind: "push"; branch: string | null }
  /** base: only pull requests into this branch; null: any */
  | { kind: "pull_request"; base: string | null };

/** Triggers one pipeline may have */
export const TRIGGERS_MAX = 10;
/** Triggered runs a pipeline may make in an hour, by default */
export const PER_HOUR_DEFAULT = 6;
export const PER_HOUR_MAX = 60;
/** Branches or pull requests remembered per trigger */
export const SEEN_MAX = 200;
/** Commits waiting to run per trigger */
export const PENDING_MAX = 20;
export const BRANCH_MAX = 100;
export const TIMEZONE_MAX = 64;
/** A trigger's id */
export const TRIGGER_ID = /^tr_[0-9a-f]{12}$/;
export const SHA = /^[0-9a-f]{40}$/;

/** A branch name or pattern: letters, digits, . _ - / and *, no ".." */
const BRANCH = /^[A-Za-z0-9._/*-]{1,100}$/;

export function cleanBranch(raw: unknown): string | null | undefined {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw !== "string") return undefined;
  const b = raw.trim();
  if (!b) return null;
  if (
    !BRANCH.test(b) ||
    b.startsWith("-") ||
    b.startsWith("/") ||
    b.endsWith("/") ||
    b.includes("..") ||
    b.includes("//") ||
    b.endsWith(".lock")
  )
    return undefined;
  return b;
}

/** A timezone the runtime knows, or null */
export function cleanTimeZone(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw || raw.length > TIMEZONE_MAX) return null;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: raw });
    return raw;
  } catch {
    return null;
  }
}

export const TRIGGER_WORDS = {
  bad: "That isn't a trigger AgentOS understands.",
  kind: "Pick when it runs: on a schedule, on a push or on a pull request.",
  schedule: "That schedule isn't one AgentOS understands.",
  timezone: "That timezone isn't one this server knows.",
  branch:
    "That branch name isn't one AgentOS can watch. Use letters, digits, . _ - / and * for any part.",
  tooMany: `A pipeline can have ${TRIGGERS_MAX} triggers at most.`,
  gone: "There's no such trigger.",
  perHour: `Pick between 1 and ${PER_HOUR_MAX} runs an hour.`,
  ownerOnly: "Only you can add, change or turn on a pipeline's triggers.",
  notApproved:
    "This pipeline changed since you approved it. Approve it again and its triggers run again.",
  homeProject:
    "Triggers work for this server's projects. A linked machine's own project can't have them yet.",
} as const;

/** A trigger from a body, strictly; a refusal's words when it isn't one */
export function cleanTriggerSpec(
  raw: unknown,
  serverTz: string
): { ok: true; spec: TriggerSpec } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return { ok: false, error: TRIGGER_WORDS.bad };
  const o = raw as Record<string, unknown>;
  const keys = Object.keys(o);
  switch (o.kind) {
    case "schedule": {
      if (keys.some((k) => !["kind", "when", "timezone"].includes(k)))
        return { ok: false, error: TRIGGER_WORDS.bad };
      const when = parseSchedule(o.when);
      if (!when || when.kind === "manual")
        return { ok: false, error: TRIGGER_WORDS.schedule };
      const timezone =
        o.timezone === undefined || o.timezone === null || o.timezone === ""
          ? serverTz
          : cleanTimeZone(o.timezone);
      if (!timezone) return { ok: false, error: TRIGGER_WORDS.timezone };
      return { ok: true, spec: { kind: "schedule", when, timezone } };
    }
    case "push": {
      if (keys.some((k) => !["kind", "branch"].includes(k)))
        return { ok: false, error: TRIGGER_WORDS.bad };
      const branch = cleanBranch(o.branch);
      if (branch === undefined)
        return { ok: false, error: TRIGGER_WORDS.branch };
      return { ok: true, spec: { kind: "push", branch } };
    }
    case "pull_request": {
      if (keys.some((k) => !["kind", "base"].includes(k)))
        return { ok: false, error: TRIGGER_WORDS.bad };
      const base = cleanBranch(o.base);
      if (base === undefined) return { ok: false, error: TRIGGER_WORDS.branch };
      if (base?.includes("*"))
        return { ok: false, error: TRIGGER_WORDS.branch };
      return { ok: true, spec: { kind: "pull_request", base } };
    }
    default:
      return { ok: false, error: TRIGGER_WORDS.kind };
  }
}

/** A stored spec, or null when it can't be read */
export function readSpec(kind: string, text: string): TriggerSpec | null {
  try {
    const v = JSON.parse(text) as Record<string, unknown>;
    const got = cleanTriggerSpec({ ...v, kind }, "UTC");
    return got.ok ? got.spec : null;
  } catch {
    return null;
  }
}

/** The spec as stored: everything but its kind */
export function specText(spec: TriggerSpec): string {
  const { kind: _kind, ...rest } = spec;
  void _kind;
  return JSON.stringify(rest);
}

/** "release/*" matches "release/1.2"; "**" crosses slashes; else exact */
export function branchMatches(pattern: string, branch: string): boolean {
  if (!pattern.includes("*")) return pattern === branch;
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "*") {
      if (pattern[i + 1] === "*") {
        re += ".*";
        i++;
      } else re += "[^/]*";
    } else re += c.replace(/[.+?^${}()|[\]\\/-]/g, "\\$&");
  }
  return new RegExp(`^${re}$`).test(branch);
}

/** "Weekdays at 08:00 (Europe/London)", "When main is pushed", … */
export function triggerText(
  spec: TriggerSpec,
  defaultBranch: string | null = null
): string {
  switch (spec.kind) {
    case "schedule":
      return `${scheduleText(spec.when)} (${spec.timezone})`;
    case "push": {
      const b = spec.branch ?? defaultBranch;
      if (!b) return "When the default branch is pushed";
      return b.includes("*")
        ? `When a branch matching ${b} is pushed`
        : `When ${b} is pushed`;
    }
    case "pull_request":
      return spec.base
        ? `When a pull request into ${spec.base} changes`
        : "When a pull request changes";
  }
}

/** What started a triggered run, kept on the run */
export interface TriggerSource {
  kind: TriggerKind;
  /** "schedule", "push to main abc1234", "pull request #12" */
  text: string;
  triggerId: string;
  sha?: string;
  branch?: string;
  pr?: number;
  /** A schedule's slot */
  due?: number;
  /** The owner pressed "Run checks" on the pull request's page (no trigger) */
  by?: "owner";
}

export const sha7 = (sha: string) => sha.slice(0, 7);

export function sourceText(
  s: Pick<TriggerSource, "kind" | "sha" | "branch" | "pr" | "by">
): string {
  if (s.by === "owner" && s.kind === "pull_request")
    return `you, for pull request #${s.pr ?? "?"}`;
  switch (s.kind) {
    case "schedule":
      return "schedule";
    case "push":
      return `push to ${s.branch ?? "a branch"}${s.sha ? ` ${sha7(s.sha)}` : ""}`;
    case "pull_request":
      return `pull request #${s.pr ?? "?"}`;
  }
}

/** A run's source from its stored JSON, or null */
export function readSource(
  raw: string | null | undefined
): TriggerSource | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<TriggerSource>;
    if (!v || !TRIGGER_KINDS.includes(v.kind as TriggerKind)) return null;
    const out: TriggerSource = {
      kind: v.kind as TriggerKind,
      text: "",
      triggerId: typeof v.triggerId === "string" ? v.triggerId : "",
    };
    if (typeof v.sha === "string" && SHA.test(v.sha)) out.sha = v.sha;
    if (typeof v.branch === "string") out.branch = v.branch.slice(0, 200);
    if (typeof v.pr === "number" && Number.isInteger(v.pr) && v.pr > 0)
      out.pr = v.pr;
    if (typeof v.due === "number") out.due = v.due;
    if (v.by === "owner") out.by = "owner";
    out.text = sourceText(out);
    return out;
  } catch {
    return null;
  }
}

// ---- watching heads ----

/** One commit seen and not run yet: a branch's or a pull request's */
export interface PendingEvent {
  /** "b:<branch>" or "pr:<number>" */
  key: string;
  sha: string;
  /** When it was seen */
  at: number;
  branch?: string;
  pr?: number;
}

export const branchKey = (branch: string) => `b:${branch}`;
export const pullKey = (n: number) => `pr:${n}`;

export interface Observed {
  key: string;
  sha: string;
  branch?: string;
  pr?: number;
}

/**
 * What a look at the heads does: the first look after turning on records
 * every head and fires nothing; later, each head not seen before (a new
 * commit, a new branch or pull request) is one event. Heads seen before are
 * remembered (the newest SEEN_MAX), so a commit never fires twice
 */
export function observe(
  seen: Readonly<Record<string, string>>,
  primed: boolean,
  now: readonly Observed[],
  at: number
): { seen: Record<string, string>; events: PendingEvent[] } {
  const next: Record<string, string> = {};
  const events: PendingEvent[] = [];
  for (const o of now) {
    if (!SHA.test(o.sha)) continue;
    if (primed && seen[o.key] !== o.sha) {
      events.push({
        key: o.key,
        sha: o.sha,
        at,
        ...(o.branch !== undefined ? { branch: o.branch } : {}),
        ...(o.pr !== undefined ? { pr: o.pr } : {}),
      });
    }
    next[o.key] = o.sha;
  }
  // Ones not there now (a deleted branch, a closed pull request) are kept
  // a while: back with the same commit, it doesn't fire again
  for (const [k, v] of Object.entries(seen)) {
    if (Object.keys(next).length >= SEEN_MAX) break;
    if (!(k in next)) next[k] = v;
  }
  return { seen: next, events };
}

/** New events join the waiting ones: one per branch or pull request, its newest commit */
export function mergePending(
  pending: readonly PendingEvent[],
  events: readonly PendingEvent[]
): PendingEvent[] {
  const byKey = new Map<string, PendingEvent>();
  for (const e of [...pending, ...events]) byKey.set(e.key, e);
  return [...byKey.values()].sort((a, b) => a.at - b.at).slice(-PENDING_MAX);
}

// ---- when it fires ----

/** What the first waiting commit does now */
export type EventStep =
  | { do: "wait"; why: string }
  | { do: "skip"; line: string }
  | { do: "run" };

/**
 * A waiting commit runs now, waits (up to GRACE_MS) while something blocks
 * it, or is skipped once, saying why
 */
export function decideEvent(
  e: Pick<PendingEvent, "at">,
  now: number,
  block: string | null,
  waitWhy: string | null
): EventStep {
  if (now - e.at > GRACE_MS)
    return {
      do: "skip",
      line: waitWhy
        ? `Skipped after waiting 2 hours: ${lowerFirst(waitWhy)}`
        : "Skipped: it waited over 2 hours",
    };
  if (block) return { do: "wait", why: block };
  return { do: "run" };
}

const lowerFirst = (s: string) =>
  s && /^[A-Z][a-z]/.test(s) && !/^(AgentOS|Mac|Unraid)/.test(s)
    ? s.charAt(0).toLowerCase() + s.slice(1)
    : s;

/** Runs left under the pipeline's hourly cap */
export const capLeft = (firedInHour: number, perHour: number) =>
  Math.max(0, perHour - firedInHour);

export const capLine = (perHour: number) =>
  `Its triggers started ${perHour} run${perHour === 1 ? "" : "s"} in the last hour, the most you allow`;

export function cleanPerHour(raw: unknown): number | null {
  return typeof raw === "number" &&
    Number.isInteger(raw) &&
    raw >= 1 &&
    raw <= PER_HOUR_MAX
    ? raw
    : null;
}

/** A schedule trigger's next slot after `after` */
export const nextSlot = (
  spec: Extract<TriggerSpec, { kind: "schedule" }>,
  after: number
) => nextRunAfter(spec.when, after, spec.timezone);

/** The history line for a schedule slot that ran late */
export function lateLine(due: number, at: number, tz: string): string {
  return `Missed ${clockText(due, tz)}, ran at ${clockText(at, tz)}`;
}

// ---- what the page shows ----

export type TriggerState =
  /** Turned on and allowed to fire */
  | "on"
  /** Turned off by the owner */
  | "off"
  /** It turned itself off after failures in a row */
  | "paused"
  /** The pipeline changed since the owner approved it */
  | "needs_approval";

export interface TriggerView {
  id: string;
  spec: TriggerSpec;
  /** "When main is pushed", "Weekdays at 08:00 (Europe/London)" */
  text: string;
  on: boolean;
  state: TriggerState;
  pausedWhy: string | null;
  /** Why it is holding back a run now */
  waitWhy: string | null;
  /** A schedule's next slot */
  nextAt: number | null;
  firedAt: number | null;
  lastRun: { id: string; number: number; state: string } | null;
  /** The last thing that happened, in words */
  lastLine: string | null;
  /** Why the last look at the remote failed */
  pollError: string | null;
  /** Commits seen and waiting to run */
  waiting: number;
  failures: number;
}

/** GET /api/pipelines/[file]/triggers */
export interface TriggersResponse {
  triggers: TriggerView[];
  perHour: number;
  perHourDefault: number;
  firedLastHour: number;
  /** The file as it is now is a version the owner approved */
  approved: boolean;
  /** The server's timezone (a new schedule's default) */
  timeZone: string;
  /** The project's remote's default branch, when known */
  defaultBranch: string | null;
}

export function stateOf(t: {
  enabled: boolean;
  pausedWhy: string | null;
  approved: boolean;
}): TriggerState {
  if (!t.enabled) return t.pausedWhy ? "paused" : "off";
  return t.approved ? "on" : "needs_approval";
}

/** The plain line under a trigger on the pipeline's page */
export function stateLine(
  v: Pick<
    TriggerView,
    "state" | "pausedWhy" | "waitWhy" | "pollError" | "waiting"
  >
): string | null {
  switch (v.state) {
    case "off":
      return "Off";
    case "paused":
      return v.pausedWhy
        ? `${v.pausedWhy}. Turn it on again when it's fixed.`
        : "Paused";
    case "needs_approval":
      return "Needs your approval again: the pipeline changed since you approved it";
    case "on":
      if (v.waitWhy) return `Waiting: ${lowerFirst(v.waitWhy)}`;
      if (v.pollError) return v.pollError;
      if (v.waiting > 0)
        return `${v.waiting} commit${v.waiting === 1 ? "" : "s"} waiting to run`;
      return null;
  }
}
