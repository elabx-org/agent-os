/**
 * Labs' Automations: the shapes the routes, the server loop and the page
 * share. Pure: no server imports.
 */

/** Where a run's chat starts: this server, or a linked machine's id */
export const HERE = "hub";

/**
 * When it runs, in the server's timezone. daily: every day; weekdays:
 * Monday to Friday; weekly: one day of the week (day 0 Sunday … 6
 * Saturday); monthly: one day of the month (day 1 … 28, so every month
 * has it); manual: only when the owner runs it
 */
export type ScheduleKind =
  | "daily"
  | "weekdays"
  | "weekly"
  | "monthly"
  | "manual";

export const SCHEDULE_KINDS: readonly ScheduleKind[] = [
  "daily",
  "weekdays",
  "weekly",
  "monthly",
  "manual",
];

export interface Schedule {
  kind: ScheduleKind;
  /** "HH:MM", 24 hours; ignored for manual */
  time: string;
  /** weekly: 0 (Sunday) … 6; monthly: 1 … 28; otherwise absent */
  day?: number;
}

/** The permission a run's chat gets. Full access is never one of them */
export type AutoPermission = "manual" | "acceptEdits";

export const AUTO_PERMISSIONS: readonly AutoPermission[] = [
  "manual",
  "acceptEdits",
];

export const PERMISSION_LABEL: Record<AutoPermission, string> = {
  manual: "Ask first",
  acceptEdits: "Accept edits",
};

export const NAME_MAX = 80;
export const PROMPT_MAX = 4000;
/** A project's name as kept on the record */
export const PROJECT_NAME_MAX = 120;
/** The largest body any automation route takes */
export const BODY_MAX = 16 * 1024;
/** How many automations one server keeps */
export const AUTOMATIONS_MAX = 50;
/** Chats every automation together may start in an hour, run now included */
export const STARTS_PER_HOUR = 6;
/** A due run waits this long (machine offline, the cap, the last run) */
export const GRACE_MS = 2 * 60 * 60 * 1000;
/** Failed runs in a row before it pauses itself */
export const FAILURES_TO_PAUSE = 3;
/** A start that hasn't answered in this long was cut off (a restart) */
export const STALE_START_MS = 10 * 60 * 1000;
/** Runs kept per automation, newest first */
export const RUNS_KEPT = 50;

export type RunState = "starting" | "started" | "failed" | "skipped";

/** One run: on its schedule, or run now by the owner */
export interface AutomationRun {
  id: number;
  automationId: string;
  via: "schedule" | "now";
  /** The slot it was due at; null for run now */
  dueAt: number | null;
  startedAt: number;
  endedAt: number | null;
  state: RunState;
  /** "hub" or the linked machine's id */
  target: string;
  sessionId: string | null;
  sessionName: string | null;
  /** What happened, in plain words */
  line: string;
}

export interface Automation {
  id: string;
  name: string;
  /** What each run's new chat is sent first, as written */
  prompt: string;
  target: string;
  projectId: string | null;
  projectName: string | null;
  schedule: Schedule;
  permission: AutoPermission;
  /** On: its schedule runs. Off: only Run now */
  enabled: boolean;
  /** The next slot it will run at; null when off or manual */
  nextRunAt: number | null;
  /** A start is in flight */
  running: boolean;
  /** Why a due run is waiting, while it waits */
  waitWhy: string | null;
  /** Failed runs in a row */
  failures: number;
  /** Why it turned itself off (3 failures in a row) */
  pausedWhy: string | null;
  createdAt: number;
  updatedAt: number;
  lastRun: AutomationRun | null;
}

/** GET /api/automations */
export interface AutomationsResponse {
  automations: Automation[];
  /** The server's timezone: every time is in it */
  timeZone: string;
  /** Runs in the last 7 days */
  week: { started: number; failed: number; skipped: number };
  /** Starts left under the hourly cap */
  startsLeft: number;
}

/** GET /api/automations/[id] */
export interface AutomationResponse {
  automation: Automation;
  runs: AutomationRun[];
  timeZone: string;
}

/** A refusal the routes send as { error, code } */
export interface AutoRefusal {
  status: number;
  code: string;
  error: string;
}

export const AUTO_REFUSALS = {
  ownerOnly:
    "Only you can see, create, change, run or delete automations, in AgentOS.",
  machine: "Automations live on this server. A linked machine can't use them.",
  fullAccess:
    "An automation can never have Full access. Pick Ask first or Accept edits.",
  permission: "That permission isn't one an automation can have.",
  machinePermission:
    "A run on a linked machine always asks first: that machine decides.",
  name: "An automation needs a name.",
  prompt: "An automation needs what to send.",
  tooLong: "That is too long for an automation.",
  schedule: "That schedule isn't one AgentOS understands.",
  project: "Pick a project for its chats.",
  target: "Pick this server or a linked machine that lets chats use it.",
  gone: "There's no such automation.",
  tooMany: "There are too many automations. Delete some first.",
  badBody: "That isn't an automation change this server understands.",
  busy: "It is starting a run already.",
  cap: `Automations started ${STARTS_PER_HOUR} chats in the last hour, the most they may. Try again later.`,
} as const;
