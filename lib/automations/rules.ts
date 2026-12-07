/**
 * Labs' Automations, the rules: who may call the routes, what an
 * automation may be, when its schedule runs next (in the server's
 * timezone, through daylight saving), what a due run does (run, wait or
 * skip), the hourly cap and the failure limit. Pure and client-safe: the
 * routes, the server loop, the page and the tests share it.
 *
 * The safety rules it carries: only the owner creates, changes, turns on,
 * runs or deletes an automation (a chat or a linked machine is refused
 * everywhere, reading too); a run's chat never gets Full access; a missed
 * run happens at most once, never as a burst.
 */

import { cleanName, cleanText } from "@/lib/todos/rules";
import {
  AUTO_PERMISSIONS,
  AUTO_REFUSALS,
  FAILURES_TO_PAUSE,
  GRACE_MS,
  HERE,
  INTERVAL_MAX,
  INTERVAL_MIN,
  NAME_MAX,
  NOTIFY_CHOICES,
  PROJECT_NAME_MAX,
  PROMPT_MAX,
  SCHEDULE_KINDS,
  STARTS_PER_HOUR,
  type AutoPermission,
  type AutoRefusal,
  type Automation,
  type AutomationRun,
  type NotifyChoice,
  type Schedule,
} from "./types";

export { cleanText };

const refuse = (
  status: number,
  code: string,
  error: string
): { ok: false; refusal: AutoRefusal } => ({
  ok: false,
  refusal: { status, code, error },
});

// Who may call

/** What the guard read off a request */
export interface CallerFacts {
  /** Labs' Automations and goals is on */
  flagOn: boolean;
  /** This AgentOS is a linked machine, not the hub */
  machineMode: boolean;
  /** Any of the link's headers */
  overLink: boolean;
  /** A linked machine's own call */
  fromMachine: boolean;
  /** A chat's call (x-agentos-origin: agent) */
  agent: boolean;
  /** The owner's page with its proof (requireUser) */
  owner: boolean;
  /** The owner's page reading (a same-origin GET's proof cookie) */
  ownerRead: boolean;
}

/**
 * Null when the call may go on. Flag off or on a linked machine: 404, as
 * for any path. A machine or anything over the link, then a chat: 403,
 * reading included. Anyone else without the owner's proof: user_only
 */
export function callerRefusal(
  c: CallerFacts,
  need: "read" | "write"
): AutoRefusal | null {
  if (!c.flagOn || c.machineMode)
    return { status: 404, code: "not_found", error: "not_found" };
  if (c.overLink || c.fromMachine)
    return { status: 403, code: "machine", error: AUTO_REFUSALS.machine };
  if (c.agent)
    return { status: 403, code: "owner_only", error: AUTO_REFUSALS.ownerOnly };
  if (need === "read" ? !c.ownerRead : !c.owner)
    return { status: 403, code: "user_only", error: "user_only" };
  return null;
}

// What an automation may be

/** A machine as an automation names it: "hub" or a linked machine's id */
export const isTarget = (value: unknown): value is string =>
  typeof value === "string" && /^(hub|m_[0-9a-f]{12})$/.test(value);

const isProjectId = (value: unknown): value is string =>
  typeof value === "string" && /^[\w-]{1,64}$/.test(value);

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** A schedule from a body, or null when it isn't one */
export function parseSchedule(raw: unknown): Schedule | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const s = raw as Record<string, unknown>;
  const keys = Object.keys(s);
  if (
    keys.some(
      (k) => k !== "kind" && k !== "time" && k !== "day" && k !== "every"
    )
  )
    return null;
  if (!(SCHEDULE_KINDS as readonly unknown[]).includes(s.kind)) return null;
  const kind = s.kind as Schedule["kind"];
  if (kind === "manual") return { kind, time: "00:00" };
  if (kind === "interval") {
    const every = s.every;
    if (
      typeof every !== "number" ||
      !Number.isInteger(every) ||
      every < INTERVAL_MIN ||
      every > INTERVAL_MAX ||
      every % 5 !== 0
    )
      return null;
    if (s.day !== undefined) return null;
    return { kind, time: "00:00", every };
  }
  if (s.every !== undefined) return null;
  if (typeof s.time !== "string" || !TIME.test(s.time)) return null;
  const day = s.day;
  if (kind === "weekly") {
    if (typeof day !== "number" || !Number.isInteger(day) || day < 0 || day > 6)
      return null;
    return { kind, time: s.time, day };
  }
  if (kind === "monthly") {
    if (
      typeof day !== "number" ||
      !Number.isInteger(day) ||
      day < 1 ||
      day > 28
    )
      return null;
    return { kind, time: s.time, day };
  }
  if (day !== undefined) return null;
  return { kind, time: s.time };
}

/** Keys that ask for Full access in any spelling: refused as such */
const FULL_KEYS = [
  "autoApprove",
  "fullAccess",
  "bypassPermissions",
  "dangerouslySkipPermissions",
];

/** The permission from a body: a refusal for Full access or anything unknown */
function permissionOf(
  raw: unknown
): { ok: true; value: AutoPermission } | { ok: false; refusal: AutoRefusal } {
  if ((AUTO_PERMISSIONS as readonly unknown[]).includes(raw))
    return { ok: true, value: raw as AutoPermission };
  if (
    typeof raw === "string" &&
    /bypass|full|dangerous|skip|yolo/i.test(raw.replace(/[\s_-]/g, ""))
  )
    return refuse(400, "full_access", AUTO_REFUSALS.fullAccess);
  return refuse(400, "permission", AUTO_REFUSALS.permission);
}

function textOf(
  raw: unknown,
  max: number,
  multiline: boolean,
  empty: string
): { ok: true; value: string } | { ok: false; refusal: AutoRefusal } {
  if (typeof raw !== "string")
    return refuse(400, "bad_body", AUTO_REFUSALS.badBody);
  // Long input is refused, never cut: a cut instruction could change meaning
  if (raw.length > max * 2)
    return refuse(400, "too_long", AUTO_REFUSALS.tooLong);
  const value = cleanText(raw, multiline);
  if (value.length > max) return refuse(400, "too_long", AUTO_REFUSALS.tooLong);
  if (!value)
    return refuse(
      400,
      empty === "name" ? "name" : "prompt",
      empty === "name" ? AUTO_REFUSALS.name : AUTO_REFUSALS.prompt
    );
  return { ok: true, value };
}

export interface AutomationFields {
  name: string;
  prompt: string;
  target: string;
  projectId: string;
  projectName: string | null;
  schedule: Schedule;
  permission: AutoPermission;
  notify: NotifyChoice;
  enabled: boolean;
}

export type AutomationChanges = Partial<AutomationFields>;

const FIELDS = new Set([
  "name",
  "prompt",
  "target",
  "projectId",
  "projectName",
  "schedule",
  "permission",
  "notify",
  "enabled",
]);

export const isNotifyChoice = (value: unknown): value is NotifyChoice =>
  (NOTIFY_CHOICES as readonly unknown[]).includes(value);

/** The fields a body carries, each checked; absent ones stay undefined */
function readFields(
  body: unknown
):
  | { ok: true; fields: AutomationChanges }
  | { ok: false; refusal: AutoRefusal } {
  if (!body || typeof body !== "object" || Array.isArray(body))
    return refuse(400, "bad_body", AUTO_REFUSALS.badBody);
  const b = body as Record<string, unknown>;
  if (FULL_KEYS.some((k) => k in b && b[k] !== false && b[k] !== null))
    return refuse(400, "full_access", AUTO_REFUSALS.fullAccess);
  if (Object.keys(b).some((k) => !FIELDS.has(k) && !FULL_KEYS.includes(k)))
    return refuse(400, "bad_body", AUTO_REFUSALS.badBody);
  const out: AutomationChanges = {};
  if (b.permission !== undefined) {
    const p = permissionOf(b.permission);
    if (!p.ok) return p;
    out.permission = p.value;
  }
  if (b.name !== undefined) {
    const t = textOf(b.name, NAME_MAX, false, "name");
    if (!t.ok) return t;
    out.name = t.value;
  }
  if (b.prompt !== undefined) {
    const t = textOf(b.prompt, PROMPT_MAX, true, "prompt");
    if (!t.ok) return t;
    out.prompt = t.value;
  }
  if (b.target !== undefined) {
    if (!isTarget(b.target)) return refuse(400, "target", AUTO_REFUSALS.target);
    out.target = b.target;
  }
  if (b.projectId !== undefined) {
    if (!isProjectId(b.projectId) || b.projectId === "uncategorized")
      return refuse(400, "project", AUTO_REFUSALS.project);
    out.projectId = b.projectId;
  }
  if (b.projectName !== undefined) {
    if (b.projectName !== null && typeof b.projectName !== "string")
      return refuse(400, "bad_body", AUTO_REFUSALS.badBody);
    if (
      typeof b.projectName === "string" &&
      b.projectName.length > PROJECT_NAME_MAX * 2
    )
      return refuse(400, "too_long", AUTO_REFUSALS.tooLong);
    out.projectName =
      typeof b.projectName === "string"
        ? cleanName(b.projectName).slice(0, PROJECT_NAME_MAX) || null
        : null;
  }
  if (b.schedule !== undefined) {
    const s = parseSchedule(b.schedule);
    if (!s) return refuse(400, "schedule", AUTO_REFUSALS.schedule);
    out.schedule = s;
  }
  if (b.notify !== undefined) {
    if (!isNotifyChoice(b.notify))
      return refuse(400, "notify", AUTO_REFUSALS.notify);
    out.notify = b.notify;
  }
  if (b.enabled !== undefined) {
    if (typeof b.enabled !== "boolean")
      return refuse(400, "bad_body", AUTO_REFUSALS.badBody);
    out.enabled = b.enabled;
  }
  return { ok: true, fields: out };
}

/** A run on a linked machine asks first: the machine caps it anyway */
function placeRefusal(
  target: string,
  permission: AutoPermission
): { ok: false; refusal: AutoRefusal } | null {
  if (target !== HERE && permission !== "manual")
    return refuse(400, "machine_permission", AUTO_REFUSALS.machinePermission);
  return null;
}

/** POST /api/automations: every field, checked */
export function planCreate(
  body: unknown
):
  | { ok: true; fields: AutomationFields }
  | { ok: false; refusal: AutoRefusal } {
  const read = readFields(body);
  if (!read.ok) return read;
  const f = read.fields;
  if (f.name === undefined) return refuse(400, "name", AUTO_REFUSALS.name);
  if (f.prompt === undefined)
    return refuse(400, "prompt", AUTO_REFUSALS.prompt);
  if (f.projectId === undefined)
    return refuse(400, "project", AUTO_REFUSALS.project);
  if (f.schedule === undefined)
    return refuse(400, "schedule", AUTO_REFUSALS.schedule);
  const fields: AutomationFields = {
    name: f.name,
    prompt: f.prompt,
    target: f.target ?? HERE,
    projectId: f.projectId,
    projectName: f.projectName ?? null,
    schedule: f.schedule,
    permission: f.permission ?? "manual",
    // As before the choice existed: a failure tells the owner
    notify: f.notify ?? "failed",
    // Saving turns it on, as the plan's sheet says; the owner may save it off
    enabled: f.enabled ?? true,
  };
  const place = placeRefusal(fields.target, fields.permission);
  if (place) return place;
  return { ok: true, fields };
}

/** PATCH /api/automations/[id]: what changes, checked against the rest */
export function planUpdate(
  current: Pick<Automation, "target" | "permission">,
  body: unknown
):
  | { ok: true; changes: AutomationChanges }
  | { ok: false; refusal: AutoRefusal } {
  const read = readFields(body);
  if (!read.ok) return read;
  const changes = read.fields;
  if (Object.keys(changes).length === 0)
    return refuse(400, "bad_body", AUTO_REFUSALS.badBody);
  const place = placeRefusal(
    changes.target ?? current.target,
    changes.permission ?? current.permission
  );
  if (place) return place;
  return { ok: true, changes };
}

// Time in the server's timezone

/** The server's timezone; UTC when the runtime can't say */
export function serverTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

const formats = new Map<string, Intl.DateTimeFormat>();
function format(tz: string): Intl.DateTimeFormat {
  let f = formats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formats.set(tz, f);
  }
  return f;
}

export interface ZonedParts {
  year: number;
  /** 1 … 12 */
  month: number;
  day: number;
  hour: number;
  minute: number;
  /** 0 Sunday … 6 Saturday */
  weekday: number;
}

/** The wall clock in `tz` at instant `t` */
export function zonedParts(t: number, tz: string): ZonedParts {
  const parts: Record<string, number> = {};
  for (const p of format(tz).formatToParts(new Date(t)))
    if (p.type !== "literal") parts[p.type] = Number(p.value);
  const year = parts.year;
  const month = parts.month;
  const day = parts.day;
  return {
    year,
    month,
    day,
    hour: parts.hour % 24,
    minute: parts.minute,
    weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay(),
  };
}

/** How far `tz` is ahead of UTC at instant `t` (ms) */
function offsetAt(t: number, tz: string): number {
  const p = zonedParts(t, tz);
  const seconds = Math.floor(t / 1000) % 60;
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, seconds);
  return wall - Math.floor(t / 1000) * 1000;
}

/**
 * The instant a wall-clock time happens in `tz`. Twice (the clocks go
 * back): the first. Never (the clocks go forward over it): as far past the
 * gap as it was into it, so 01:30 on a night 01:00 jumps to 02:00 runs at
 * 02:30
 */
export function zonedInstant(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  tz: string
): number {
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  const before = offsetAt(wall - 12 * 3600_000, tz);
  const after = offsetAt(wall + 12 * 3600_000, tz);
  const fits = [wall - before, wall - after].filter((t) => {
    const p = zonedParts(t, tz);
    return (
      p.year === year &&
      p.month === month &&
      p.day === day &&
      p.hour === hour &&
      p.minute === minute
    );
  });
  if (fits.length) return Math.min(...fits);
  return wall - before;
}

const hm = (time: string) => {
  const m = TIME.exec(time);
  return m ? { hour: Number(m[1]), minute: Number(m[2]) } : null;
};

function dayMatches(s: Schedule, weekday: number, day: number): boolean {
  switch (s.kind) {
    case "daily":
      return true;
    case "weekdays":
      return weekday >= 1 && weekday <= 5;
    case "weekly":
      return weekday === s.day;
    case "monthly":
      return day === s.day;
    case "hourly":
    case "interval":
      return true;
    case "manual":
      return false;
  }
}

/** A day's wall-clock slots ([hour, minute]) for hourly and interval */
function daySlots(s: Schedule, minute: number): [number, number][] {
  const out: [number, number][] = [];
  if (s.kind === "hourly") {
    for (let h = 0; h < 24; h++) out.push([h, minute]);
    return out;
  }
  const every = s.every ?? 60;
  for (let m = 0; m < 1440; m += every) out.push([Math.floor(m / 60), m % 60]);
  return out;
}

/** The first slot strictly after `after`, or null for manual */
export function nextRunAfter(
  s: Schedule,
  after: number,
  tz: string
): number | null {
  if (s.kind === "manual") return null;
  const time = hm(s.time);
  if (!time) return null;
  const start = zonedParts(after, tz);
  const many = s.kind === "hourly" || s.kind === "interval";
  // 62 days covers a monthly slot from any day
  for (let i = 0; i < (many ? 3 : 62); i++) {
    const d = new Date(Date.UTC(start.year, start.month - 1, start.day + i));
    const year = d.getUTCFullYear();
    const month = d.getUTCMonth() + 1;
    const day = d.getUTCDate();
    if (!dayMatches(s, d.getUTCDay(), day)) continue;
    if (many) {
      for (const [h, m] of daySlots(s, time.minute)) {
        const t = zonedInstant(year, month, day, h, m, tz);
        if (t > after) return t;
      }
      continue;
    }
    const t = zonedInstant(year, month, day, time.hour, time.minute, tz);
    if (t > after) return t;
  }
  return null;
}

/** The next `count` slots after `after` */
export function nextRuns(
  s: Schedule,
  after: number,
  tz: string,
  count: number
): number[] {
  const out: number[] = [];
  let from = after;
  for (let i = 0; i < count; i++) {
    const t = nextRunAfter(s, from, tz);
    if (t === null) break;
    out.push(t);
    from = t;
  }
  return out;
}

export const DAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const SHORT_DAYS = DAY_NAMES.map((d) => d.slice(0, 3));
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}

/** "Weekdays at 08:00", "Mondays at 09:00", "1st of each month at 09:00" */
export function scheduleText(s: Schedule): string {
  switch (s.kind) {
    case "daily":
      return `Every day at ${s.time}`;
    case "weekdays":
      return `Weekdays at ${s.time}`;
    case "weekly":
      return `${DAY_NAMES[s.day ?? 1]}s at ${s.time}`;
    case "monthly":
      return `${ordinal(s.day ?? 1)} of each month at ${s.time}`;
    case "hourly":
      return `Every hour at ${s.time.slice(3)} past`;
    case "interval":
      return `Every ${everyText(s.every ?? 60)}`;
    case "manual":
      return "Only when you run it";
  }
}

/** The short form for a row: "weekdays", "Mondays", "1st of the month" */
export function scheduleShort(s: Schedule): string {
  switch (s.kind) {
    case "daily":
      return "every day";
    case "weekdays":
      return "weekdays";
    case "weekly":
      return `${DAY_NAMES[s.day ?? 1]}s`;
    case "monthly":
      return `${ordinal(s.day ?? 1)} of the month`;
    case "hourly":
      return "every hour";
    case "interval":
      return `every ${everyText(s.every ?? 60)}`;
    case "manual":
      return "when you run it";
  }
}

/** "15 minutes", "hour", "2 hours", "1 hour 30 minutes" */
export function everyText(minutes: number): string {
  if (minutes < 60) return `${minutes} minutes`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const hours = h === 1 ? (m ? "1 hour" : "hour") : `${h} hours`;
  return m ? `${hours} ${m} minutes` : hours;
}

const two = (n: number) => String(n).padStart(2, "0");

/** "08:00" in `tz` */
export function clockText(t: number, tz: string): string {
  const p = zonedParts(t, tz);
  return `${two(p.hour)}:${two(p.minute)}`;
}

/** "Today 14:00", "Tomorrow 08:00", "Thu 08:00", "1 Jan 09:00" */
export function whenText(t: number, now: number, tz: string): string {
  const p = zonedParts(t, tz);
  const n = zonedParts(now, tz);
  const dayOf = (x: ZonedParts) => Date.UTC(x.year, x.month - 1, x.day);
  const days = Math.round((dayOf(p) - dayOf(n)) / 86_400_000);
  const clock = `${two(p.hour)}:${two(p.minute)}`;
  if (days === 0) return `Today ${clock}`;
  if (days === 1) return `Tomorrow ${clock}`;
  if (days > 1 && days < 7) return `${SHORT_DAYS[p.weekday]} ${clock}`;
  return `${p.day} ${MONTHS[p.month - 1]} ${clock}`;
}

/** "Wed 2 Dec · 08:00": a run's day in the history */
export function runDayText(t: number, tz: string): string {
  const p = zonedParts(t, tz);
  return `${SHORT_DAYS[p.weekday]} ${p.day} ${MONTHS[p.month - 1]} · ${two(p.hour)}:${two(p.minute)}`;
}

// A due run

/** What a due run does now */
export type DueStep =
  | { do: "nothing" }
  | { do: "wait"; why: string }
  | { do: "skip"; line: string; next: number | null }
  | { do: "run"; late: boolean; next: number | null };

export interface DueFacts {
  /** A start of it is in flight already */
  starting: boolean;
  /** Why it can't start now (machine offline, the cap, the last run), or null */
  block: string | null;
}

/** Late by more than this, the history says when it ran */
const LATE_MS = 5 * 60 * 1000;

/**
 * A slot that has come: run it once, wait (up to GRACE_MS) while something
 * blocks it, or skip it once, saying why. Either way the next slot is the
 * first after now, so slots missed while the server was down never run as
 * a burst: one runs late if it is still within the wait, the rest are gone
 */
export function decideDue(
  a: Pick<Automation, "enabled" | "nextRunAt" | "schedule" | "waitWhy">,
  now: number,
  facts: DueFacts,
  tz: string
): DueStep {
  if (!a.enabled || a.nextRunAt === null || now < a.nextRunAt)
    return { do: "nothing" };
  const next = nextRunAfter(a.schedule, now, tz);
  if (now - a.nextRunAt > GRACE_MS) {
    const at = clockText(a.nextRunAt, tz);
    return {
      do: "skip",
      next,
      line: a.waitWhy
        ? `Skipped after waiting 2 hours: ${lowerFirst(a.waitWhy)}`
        : `Skipped: AgentOS wasn't running at ${at}`,
    };
  }
  if (facts.starting)
    return { do: "wait", why: "The last run is still starting" };
  if (facts.block) return { do: "wait", why: facts.block };
  return { do: "run", late: now - a.nextRunAt > LATE_MS, next };
}

const lowerFirst = (s: string) =>
  s && /^[A-Z][a-z]/.test(s) && !/^(AgentOS|Mac|Unraid)/.test(s)
    ? s.charAt(0).toLowerCase() + s.slice(1)
    : s;

/** Starts left in the hour, counted over the runs that started a chat or tried */
export function startsLeft(
  runs: readonly Pick<AutomationRun, "startedAt" | "state">[],
  now: number
): number {
  const used = runs.filter(
    (r) => r.state !== "skipped" && r.startedAt > now - 3600_000
  ).length;
  return Math.max(0, STARTS_PER_HOUR - used);
}

/** The cap's words while it holds a run back */
export const CAP_LINE = `Automations started ${STARTS_PER_HOUR} chats in the last hour`;

/** The history's line for a run that started its chat */
export function startedLine(
  name: string | null,
  late: { due: number; at: number; tz: string } | null
): string {
  const chat = name ? `Chat started: ${name}` : "Chat started";
  return late
    ? `${chat}. Missed ${clockText(late.due, late.tz)}, ran at ${clockText(late.at, late.tz)}`
    : chat;
}

/** The history's line for a run that couldn't start */
export const failedLine = (why: string) => `Failed: ${why}`;

/** After a run: the failure count, and whether it pauses itself */
export function afterRun(
  a: Pick<Automation, "failures" | "enabled" | "pausedWhy">,
  ok: boolean,
  why: string | null
): {
  failures: number;
  enabled: boolean;
  pausedWhy: string | null;
  paused: boolean;
} {
  if (ok)
    return {
      failures: 0,
      enabled: a.enabled,
      pausedWhy: a.pausedWhy,
      paused: false,
    };
  const failures = a.failures + 1;
  if (failures >= FAILURES_TO_PAUSE && a.enabled)
    return {
      failures,
      enabled: false,
      pausedWhy: `Paused after ${FAILURES_TO_PAUSE} failures in a row${why ? `: ${why}` : ""}`,
      paused: true,
    };
  return {
    failures,
    enabled: a.enabled,
    pausedWhy: a.pausedWhy,
    paused: false,
  };
}

/** The owner's notice for a run that didn't start a chat, or paused it */
export function runNotice(
  name: string,
  kind: "failed" | "skipped" | "paused",
  line: string
): { title: string; body: string } {
  switch (kind) {
    case "failed":
      return { title: `Automation failed: ${name}`, body: line };
    case "skipped":
      return { title: `Automation skipped: ${name}`, body: line };
    case "paused":
      return {
        title: `Automation paused: ${name}`,
        body: `${line}. Turn it on again when it's fixed.`,
      };
  }
}

// What the page shows

/** "Needs you" (it paused itself), "Paused" (the owner's), else on schedule */
export type AutoGroup = "needs" | "paused" | "on";

export function groupOf(
  a: Pick<Automation, "enabled" | "pausedWhy">
): AutoGroup {
  if (!a.enabled && a.pausedWhy) return "needs";
  if (!a.enabled) return "paused";
  return "on";
}

/** The next-run cell: "Paused", "Waiting: Mac Studio is offline", "Thu 08:00" */
export function nextText(
  a: Pick<
    Automation,
    "enabled" | "nextRunAt" | "waitWhy" | "running" | "schedule" | "pausedWhy"
  >,
  now: number,
  tz: string
): string {
  if (a.running) return "Starting now";
  if (!a.enabled) return "Paused";
  if (a.waitWhy) return `Waiting: ${lowerFirst(a.waitWhy)}`;
  if (a.nextRunAt === null)
    return a.schedule.kind === "manual" ? "When you run it" : "Not scheduled";
  return whenText(a.nextRunAt, now, tz);
}

/** The page's line under its title */
export function automationsSubline(
  list: readonly Pick<Automation, "enabled" | "pausedWhy" | "nextRunAt">[],
  now: number,
  tz: string
): string {
  if (!list.length) return "";
  const parts = [`${list.length} automation${list.length === 1 ? "" : "s"}`];
  const paused = list.filter((a) => !a.enabled).length;
  if (paused) parts.push(`${paused} paused`);
  const next = list
    .filter((a) => a.enabled && a.nextRunAt !== null)
    .map((a) => a.nextRunAt as number)
    .sort((x, y) => x - y)[0];
  if (next !== undefined)
    parts.push(`next ${whenText(next, now, tz).replace(/^Today /, "at ")}`);
  return parts.join(" · ");
}

/** A run's state as a word */
export function runWord(r: Pick<AutomationRun, "state">): string {
  switch (r.state) {
    case "starting":
      return "Starting";
    case "started":
      return "Working";
    case "done":
      return "Finished";
    case "failed":
      return "Failed";
    case "skipped":
      return "Skipped";
  }
}
