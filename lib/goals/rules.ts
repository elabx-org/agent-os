/**
 * Labs' Automations and goals, the goal rules: what a goal may be, the
 * turn AgentOS sends (the nudge) and the line a chat ends with when the
 * goal is met, and on each look at the chat whether to send the next turn,
 * wait, pause or stop, with the reason in plain words. Pure and
 * client-safe: the routes, the server loop, the chat's strip and the tests
 * share it.
 *
 * The safety rules it carries: every goal has hard limits (turns, time, a
 * ceiling on the usage window, and usage it can't read stops it); a
 * message from the owner always goes first and pauses the goal; it never
 * answers a question or a permission prompt (it stops), never drives a
 * chat in Full access, and never changes a chat's permissions.
 */

import { cleanText } from "@/lib/todos/rules";
import {
  CEILING_MAX,
  CEILING_MIN,
  GOAL_REFUSALS,
  GOAL_TEXT_MAX,
  MINUTES_MAX,
  MINUTES_MIN,
  TURNS_MAX,
  TURNS_MIN,
  type Goal,
  type GoalRefusal,
  type GoalStop,
} from "./types";

const refuse = (
  status: number,
  code: string,
  error: string
): { ok: false; refusal: GoalRefusal } => ({
  ok: false,
  refusal: { status, code, error },
});

export interface GoalFields {
  sessionId: string;
  text: string;
  maxTurns: number;
  maxMs: number;
  usageCeiling: number;
}

const FIELDS = new Set([
  "sessionId",
  "text",
  "maxTurns",
  "maxMinutes",
  "usageCeiling",
]);

const whole = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

/** POST /api/goals: { sessionId, text, maxTurns, maxMinutes, usageCeiling } */
export function planGoal(
  body: unknown
): { ok: true; fields: GoalFields } | { ok: false; refusal: GoalRefusal } {
  if (!body || typeof body !== "object" || Array.isArray(body))
    return refuse(400, "bad_body", GOAL_REFUSALS.badBody);
  const b = body as Record<string, unknown>;
  if (Object.keys(b).some((k) => !FIELDS.has(k)))
    return refuse(400, "bad_body", GOAL_REFUSALS.badBody);
  if (typeof b.sessionId !== "string" || !/^[\w-]{1,64}$/.test(b.sessionId))
    return refuse(400, "bad_body", GOAL_REFUSALS.badBody);
  if (typeof b.text !== "string")
    return refuse(400, "text", GOAL_REFUSALS.text);
  if (b.text.length > GOAL_TEXT_MAX * 2)
    return refuse(400, "too_long", GOAL_REFUSALS.tooLong);
  const text = cleanText(b.text, true);
  if (!text) return refuse(400, "text", GOAL_REFUSALS.text);
  if (text.length > GOAL_TEXT_MAX)
    return refuse(400, "too_long", GOAL_REFUSALS.tooLong);
  if (!whole(b.maxTurns, TURNS_MIN, TURNS_MAX))
    return refuse(400, "turns", GOAL_REFUSALS.turns);
  if (!whole(b.maxMinutes, MINUTES_MIN, MINUTES_MAX))
    return refuse(400, "minutes", GOAL_REFUSALS.minutes);
  if (!whole(b.usageCeiling, CEILING_MIN, CEILING_MAX))
    return refuse(400, "ceiling", GOAL_REFUSALS.ceiling);
  return {
    ok: true,
    fields: {
      sessionId: b.sessionId,
      text,
      maxTurns: b.maxTurns,
      maxMs: b.maxMinutes * 60_000,
      usageCeiling: b.usageCeiling,
    },
  };
}

/** The chat as the server sees it when a goal is set */
export interface SetFacts {
  exists: boolean;
  claude: boolean;
  fullAccess: boolean;
  /** Settled, paused (handed off) or moved away */
  ended: boolean;
  /** It has an active or paused goal already */
  hasGoal: boolean;
}

/** Why a goal can't be set on this chat, or null */
export function setRefusal(f: SetFacts): GoalRefusal | null {
  if (!f.exists)
    return { status: 404, code: "no_chat", error: GOAL_REFUSALS.noChat };
  if (!f.claude)
    return { status: 400, code: "not_claude", error: GOAL_REFUSALS.notClaude };
  if (f.fullAccess)
    return {
      status: 409,
      code: "full_access",
      error: GOAL_REFUSALS.fullAccess,
    };
  if (f.ended)
    return { status: 409, code: "ended", error: GOAL_REFUSALS.ended };
  if (f.hasGoal)
    return { status: 409, code: "has_goal", error: GOAL_REFUSALS.hasGoal };
  return null;
}

/** Full access now, or waiting to apply: a goal never drives it */
export function inFullAccess(
  s: {
    permission_mode?: string | null;
    permission_pending?: string | null;
    auto_approve?: boolean | number | null;
  },
  live: string | null
): boolean {
  const FULL = "bypassPermissions";
  return (
    s.permission_mode === FULL ||
    s.permission_pending === FULL ||
    !!s.auto_approve ||
    live === FULL
  );
}

// The turn AgentOS sends, and the lines a chat ends with

/** The last line of a reply when the goal is met, on its own */
export const DONE_MARKER = "AGENTOS-GOAL-DONE";
/** The last line of a reply when it can't go on without the owner */
export const BLOCKED_MARKER = "AGENTOS-GOAL-BLOCKED";

/** "2 h", "30 min", "1 h 30 min" */
export function durationText(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** The first line every nudge starts with: how the transcript finds it */
export const nudgeFirstLine = (turn: number, max: number) =>
  `AgentOS goal, turn ${turn} of ${max}.`;

const NUDGE_LINE = /(?:^|\n)AgentOS goal, turn (\d+) of (\d+)\./;

/** The turn a message was, when it is one of AgentOS's nudges */
export function nudgeTurn(text: string): number | null {
  const m = NUDGE_LINE.exec(text);
  return m ? Number(m[1]) : null;
}

/** A fence longer than any run of backticks in the text */
function fenced(text: string): string {
  const longest = Math.max(
    0,
    ...[...text.matchAll(/`+/g)].map((m) => m[0].length)
  );
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}text\n${text}\n${fence}`;
}

/**
 * The message a turn sends. The goal goes in as the owner wrote it, fenced
 * as text; the two lines the chat may end with are spelled out exactly
 */
export function nudgeText(
  g: Pick<Goal, "text" | "maxTurns" | "maxMs">,
  turn: number
): string {
  return [
    nudgeFirstLine(turn, g.maxTurns),
    "The owner set this goal for this chat:",
    fenced(g.text),
    turn === 1
      ? "Work toward it now."
      : "Carry on toward it from where you stopped.",
    `AgentOS sends the next turn each time you finish, at most ${g.maxTurns} turns within ${durationText(g.maxMs)}.`,
    `When the goal is fully met and you have checked it, end your reply with this line on its own: ${DONE_MARKER}`,
    `If you can't go on without the owner, say why and end your reply with this line on its own: ${BLOCKED_MARKER}`,
  ].join("\n");
}

/**
 * The marker a reply ends with, only as its last non-empty line, alone
 * (spaces and Markdown emphasis around it allowed). Anywhere else (quoted,
 * mid-reply, with other words on the line) it doesn't count
 */
export function replyMarker(reply: string | null): "done" | "blocked" | null {
  if (!reply) return null;
  const lines = reply
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const last = (lines.at(-1) ?? "").replace(/^[*_`]+|[*_`]+$/g, "").trim();
  if (last === DONE_MARKER) return "done";
  if (last === BLOCKED_MARKER) return "blocked";
  return null;
}

// A look at the chat

/**
 * idle: it may take a message. busy: working, half-typed, or a screen it
 * can't read (waits). asking: a question or a permission prompt is up.
 * limited: a usage limit. not_running: its terminal isn't there, or it is
 * settled or paused. full_access: Full access now or waiting. gone:
 * deleted or moved away
 */
export type GoalChat =
  | "idle"
  | "busy"
  | "asking"
  | "limited"
  | "not_running"
  | "full_access"
  | "gone";

/** What the transcript says since the last owner or AgentOS message */
export interface GoalTranscript {
  /** The newest message to the chat, and when (ms) */
  lastUser: { text: string; at: number } | null;
  /** The chat's last words after it, or null when it hasn't answered */
  reply: string | null;
}

export type GoalStep =
  | { do: "nothing" }
  | { do: "send"; turn: number }
  | { do: "pause"; why: string }
  | { do: "stop"; kind: GoalStop; why: string };

/** A nudge is found up to this much before it was written as sent */
const SLACK_MS = 60_000;
/** A sent turn not in the transcript after this long stops the goal */
export const LOST_MS = 10 * 60_000;

export const deadlineOf = (g: Pick<Goal, "startedAt" | "maxMs">) =>
  g.startedAt + g.maxMs;

/** The words for why it stopped */
export function stopWhy(
  kind: GoalStop,
  g: Pick<Goal, "maxTurns" | "maxMs" | "usageCeiling" | "turnsSent">,
  usage?: number | null
): string {
  switch (kind) {
    case "done":
      return "the chat said the goal is met";
    case "blocked":
      return "the chat said it can't go on without you";
    case "turns":
      return `it used all ${g.maxTurns} turns`;
    case "time":
      return `it reached its time limit of ${durationText(g.maxMs)}`;
    case "usage":
      return `your usage window reached ${Math.round(usage ?? g.usageCeiling)}%, the ceiling you set was ${g.usageCeiling}%`;
    case "usage_unknown":
      return "AgentOS couldn't read your usage, so it stopped rather than guess";
    case "limited":
      return "the chat hit a usage limit";
    case "asking":
      return "the chat is asking you something or needs a permission";
    case "full_access":
      return "the chat is in Full access, which a goal never drives";
    case "not_running":
      return "the chat isn't running";
    case "gone":
      return "the chat is gone";
    case "owner":
      return "you ended it";
    case "lost":
      return `AgentOS couldn't confirm the chat got turn ${g.turnsSent}`;
    case "no_transcript":
      return "AgentOS couldn't read the chat's replies";
    case "send_failed":
      return "AgentOS couldn't type the next turn into the chat";
  }
}

/** Why it paused when a message other than the goal's went to the chat */
export const PAUSED_BY_MESSAGE =
  "you sent the chat a message, so it went first";
export const PAUSED_BY_OWNER = "you paused it";

const stop = (
  kind: GoalStop,
  g: Pick<Goal, "maxTurns" | "maxMs" | "usageCeiling" | "turnsSent">,
  usage?: number | null
): GoalStep => ({ do: "stop", kind, why: stopWhy(kind, g, usage) });

/**
 * What to do on this look. `transcript`: undefined when not read (only
 * read when the chat is idle), null when it couldn't be. `usage`: the
 * usage window's percent, null when it couldn't be read (undefined: not
 * read). The send itself is the caller's: it claims the turn first
 */
export function decideGoal(
  g: Goal,
  chat: GoalChat,
  transcript: GoalTranscript | null | undefined,
  usage: number | null | undefined,
  now: number
): GoalStep {
  if (g.state !== "active" && g.state !== "paused") return { do: "nothing" };
  if (chat === "gone") return stop("gone", g);
  if (now >= deadlineOf(g)) return stop("time", g);
  if (g.state === "paused") return { do: "nothing" };
  if (chat === "full_access") return stop("full_access", g);
  if (chat === "not_running") return stop("not_running", g);
  if (chat === "limited") return stop("limited", g);
  if (chat === "asking") return stop("asking", g);
  if (chat === "busy") return { do: "nothing" };

  // Idle. After a turn went: did the chat take it and answer?
  if (g.turnsSent > 0) {
    if (transcript === undefined) return { do: "nothing" };
    if (transcript === null) return stop("no_transcript", g);
    const sentAt = g.lastSentAt ?? g.startedAt;
    const watermark = Math.max(sentAt, g.resumedAt ?? 0);
    const last = transcript.lastUser;
    const turn = last ? nudgeTurn(last.text) : null;
    const lost = now - sentAt > LOST_MS;
    if (last && turn === g.turnsSent && last.at >= sentAt - SLACK_MS) {
      // Our turn is the newest message: wait for its answer
      if (transcript.reply === null)
        return lost ? stop("lost", g) : { do: "nothing" };
      const marker = replyMarker(transcript.reply);
      if (marker === "done") return stop("done", g);
      if (marker === "blocked") return stop("blocked", g);
    } else if (last && turn === null && last.at > watermark) {
      // Someone else's message after our turn: it went first, the goal waits
      return { do: "pause", why: PAUSED_BY_MESSAGE };
    } else if (
      last &&
      turn === null &&
      g.resumedAt !== null &&
      last.at > sentAt
    ) {
      // The message that paused it, before the owner resumed: answered?
      if (transcript.reply === null) return { do: "nothing" };
    } else {
      // Our turn isn't in the transcript yet
      return lost ? stop("lost", g) : { do: "nothing" };
    }
  }

  if (g.turnsSent >= g.maxTurns) return stop("turns", g);
  if (usage === undefined) return { do: "nothing" };
  if (usage === null) return stop("usage_unknown", g);
  if (usage >= g.usageCeiling) return stop("usage", g, usage);
  return { do: "send", turn: g.turnsSent + 1 };
}

/** The owner's notice when a goal ends or pauses by itself */
export function goalNotice(
  g: Pick<Goal, "turnsSent" | "startedAt">,
  chatName: string,
  step: { kind: GoalStop | "paused"; why: string },
  now: number
): { title: string; body: string } {
  const took = `${durationText(now - g.startedAt)}, ${g.turnsSent} turn${g.turnsSent === 1 ? "" : "s"}`;
  if (step.kind === "done")
    return { title: `Goal reached: ${chatName}`, body: `Done in ${took}.` };
  if (step.kind === "paused")
    return {
      title: `Goal paused: ${chatName}`,
      body: `${capital(step.why)}. Resume it when you want it to carry on.`,
    };
  return {
    title: `Goal stopped: ${chatName}`,
    body: `${capital(step.why)}. After ${took}.`,
  };
}

const capital = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** The strip's line: "Goal · turn 6 of 20 · stops at 14:30 or 80% usage" */
export function stripLine(
  g: Pick<
    Goal,
    "state" | "turnsSent" | "maxTurns" | "usageCeiling" | "startedAt" | "maxMs"
  >,
  clock: (t: number) => string
): string {
  const at = `stops at ${clock(deadlineOf(g))} or ${g.usageCeiling}% usage`;
  if (g.state === "paused")
    return `Goal paused · turn ${g.turnsSent} of ${g.maxTurns} · ${at}`;
  const turn =
    g.turnsSent === 0
      ? "starts when the chat is idle"
      : `turn ${g.turnsSent} of ${g.maxTurns}`;
  return `Goal · ${turn} · ${at}`;
}

/** The line after it ended: "Goal reached · 18 min · 3 turns" */
export function endLine(
  g: Pick<Goal, "state" | "turnsSent" | "startedAt" | "endedAt" | "updatedAt">
): string {
  const took = `${durationText((g.endedAt ?? g.updatedAt) - g.startedAt)} · ${g.turnsSent} turn${g.turnsSent === 1 ? "" : "s"}`;
  return g.state === "done"
    ? `Goal reached · ${took}`
    : `Goal stopped · ${took}`;
}

export { capital };
