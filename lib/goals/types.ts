/**
 * Labs' Automations and goals, the goal half: the shapes the routes, the
 * server loop and the chat's strip share. Pure: no server imports.
 */

export const GOAL_TEXT_MAX = 1000;
/** Turns AgentOS may send, each one a nudge */
export const TURNS_MIN = 1;
export const TURNS_MAX = 50;
export const TURNS_DEFAULT = 20;
/** Minutes from when it is set */
export const MINUTES_MIN = 5;
export const MINUTES_MAX = 8 * 60;
export const MINUTES_DEFAULT = 120;
/** The usage window's ceiling, in percent */
export const CEILING_MIN = 10;
export const CEILING_MAX = 95;
export const CEILING_DEFAULT = 80;

/** The time choices the sheet offers, in minutes */
export const MINUTE_CHOICES = [30, 60, 120, 240, 480] as const;
/** The ceiling choices the sheet offers, in percent */
export const CEILING_CHOICES = [50, 60, 70, 80, 90, 95] as const;

/**
 * active: AgentOS sends the next turn when the chat is idle. paused: the
 * owner paused it, or sent a message (which went first). done: the chat
 * said the goal is met. stopped: a limit, a safety stop or the owner
 */
export type GoalState = "active" | "paused" | "done" | "stopped";

export type GoalStop =
  | "done"
  | "blocked"
  | "turns"
  | "time"
  | "usage"
  | "usage_unknown"
  | "limited"
  | "asking"
  | "full_access"
  | "not_running"
  | "gone"
  | "owner"
  | "lost"
  | "no_transcript"
  | "send_failed";

export interface Goal {
  id: string;
  sessionId: string;
  text: string;
  maxTurns: number;
  /** Its time limit, ms from startedAt */
  maxMs: number;
  /** Stop once the usage window is at this percent */
  usageCeiling: number;
  state: GoalState;
  /** Turns AgentOS has sent (written before each is typed) */
  turnsSent: number;
  lastSentAt: number | null;
  /** When the owner last resumed it */
  resumedAt: number | null;
  startedAt: number;
  endedAt: number | null;
  stopKind: GoalStop | null;
  /** Why it stopped or paused, in plain words */
  why: string | null;
  /** The owner closed its result on the chat */
  dismissed: boolean;
  updatedAt: number;
}

/** GET /api/goals?sessionId= */
export interface GoalResponse {
  goal: Goal | null;
  /** The server's timezone, for "stops at HH:MM" */
  timeZone: string;
}

export interface GoalRefusal {
  status: number;
  code: string;
  error: string;
}

export const GOAL_REFUSALS = {
  text: "A goal needs words: what the chat should get done.",
  tooLong: "That goal is too long.",
  turns: `Turns must be a whole number from ${TURNS_MIN} to ${TURNS_MAX}.`,
  minutes: `Time must be from ${MINUTES_MIN} minutes to ${MINUTES_MAX / 60} hours.`,
  ceiling: `The usage ceiling must be from ${CEILING_MIN}% to ${CEILING_MAX}%.`,
  badBody: "That isn't a goal this server understands.",
  noChat: "There's no such chat on this server.",
  notClaude: "Goals work with Claude chats only, for now.",
  fullAccess:
    "This chat is in Full access. A goal never drives a chat in Full access.",
  ended: "This chat isn't running. Open it first.",
  hasGoal: "This chat has a goal already. End it first.",
  gone: "There's no such goal.",
  notNow: "That can't be done to this goal now.",
} as const;
