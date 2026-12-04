/**
 * Labs' goals, driving them: one look at every active or paused goal's
 * chat (the server loop, lib/automations/loop.ts). The chat's screen,
 * transcript and the usage window are read only when a turn could follow;
 * the turn goes in through the server's send queue (sendOrQueue, sendNow),
 * which sends only while the chat is idle and never ahead of a message
 * already waiting. Nothing else is typed, no prompt is answered, the
 * permission mode is never changed. Server only.
 */

import type { Session } from "@/lib/db";
import {
  decideGoal,
  goalNotice,
  inFullAccess,
  nudgeText,
  stopWhy,
  type GoalChat,
  type GoalTranscript,
} from "./rules";
import type { GoalStore } from "./store";
import type { Goal } from "./types";

export interface GoalDeps {
  store: GoalStore;
  now(): number;
  getSession(id: string): Session | null;
  /** The chat's terminal is there */
  running(session: Session): Promise<boolean>;
  /** Ready for a message now (lib/session-ready.ts); its hold reason when not */
  ready(
    session: Session
  ): Promise<{ ready: boolean; holdReason: string | null }>;
  /** The live permission mode its agent reports, when known */
  liveMode(session: Session): string | null;
  transcript(session: Session): Promise<GoalTranscript | null>;
  /** The usage window's percent; null when it can't be read (or is stale) */
  usage(): Promise<number | null>;
  /** "sent", or "not_ready" when nothing went; throws when typing failed */
  send(session: Session, text: string): Promise<"sent" | "not_ready">;
  tell(
    notice: { title: string; body: string },
    sessionId: string,
    push: boolean
  ): void;
}

/** The chat's facts. Its screen is read only for a goal that is active */
export async function goalChat(
  session: Session | null,
  g: Goal,
  deps: Pick<GoalDeps, "running" | "ready" | "liveMode">
): Promise<GoalChat> {
  if (!session || session.moved_to) return "gone";
  if (g.state !== "active") return "busy";
  if (session.settled_at || session.paused_at) return "not_running";
  if (inFullAccess(session, deps.liveMode(session))) return "full_access";
  if (!(await deps.running(session))) return "not_running";
  // A mode change waiting for the next idle goes first, by itself
  if (session.permission_pending) return "busy";
  const r = await deps.ready(session);
  if (r.ready) return "idle";
  switch (r.holdReason) {
    case "asking":
    case "permission":
      return "asking";
    case "limited":
      return "limited";
    case "paused":
    case "settled":
      return "not_running";
    default:
      return "busy";
  }
}

export interface GoalReport {
  sent: number;
  stopped: number;
  paused: number;
}

const nameOf = (s: Session | null) => s?.name?.trim() || "a chat";

export async function goalsPass(deps: GoalDeps): Promise<GoalReport> {
  const report: GoalReport = { sent: 0, stopped: 0, paused: 0 };
  for (const g of deps.store.listLive()) {
    try {
      await one(g, deps, report);
    } catch (error) {
      console.error("[goals]", error);
    }
  }
  return report;
}

async function one(g: Goal, deps: GoalDeps, report: GoalReport): Promise<void> {
  const session = deps.getSession(g.sessionId);
  const chat = await goalChat(session, g, deps);
  // The transcript, then usage, only when the chat is idle
  const transcript =
    chat === "idle" && session && g.turnsSent > 0
      ? await deps.transcript(session).catch(() => null)
      : undefined;
  let step = decideGoal(g, chat, transcript, undefined, deps.now());
  if (step.do === "nothing" && chat === "idle" && g.state === "active") {
    // Only usage is missing: read it, then decide again
    const usage = await deps.usage().catch(() => null);
    step = decideGoal(g, chat, transcript, usage, deps.now());
  }
  const now = deps.now();
  const name = nameOf(session);
  if (step.do === "nothing") return;
  if (step.do === "pause") {
    if (deps.store.pause(g, step.why, now)) {
      // The owner just wrote to the chat: kept in the list, not pushed
      deps.tell(
        goalNotice(g, name, { kind: "paused", why: step.why }, now),
        g.sessionId,
        false
      );
      report.paused++;
    }
    return;
  }
  if (step.do === "stop") {
    const state = step.kind === "done" ? "done" : "stopped";
    if (deps.store.end(g, state, step.kind, step.why, now)) {
      deps.tell(goalNotice(g, name, step, now), g.sessionId, true);
      report.stopped++;
    }
    return;
  }
  // A turn: written as sent before anything is typed
  if (!session || !deps.store.claimTurn(g, step.turn, now)) return;
  const text = nudgeText(g, step.turn);
  let result: "sent" | "not_ready";
  try {
    result = await deps.send(session, text);
  } catch (error) {
    console.error("[goals] send:", error);
    const claimed = { ...g, turnsSent: step.turn, lastSentAt: now };
    const why = stopWhy("send_failed", claimed);
    if (deps.store.end(claimed, "stopped", "send_failed", why, deps.now())) {
      deps.tell(
        goalNotice(claimed, name, { kind: "send_failed", why }, deps.now()),
        g.sessionId,
        true
      );
      report.stopped++;
    }
    return;
  }
  if (result === "not_ready") {
    // Nothing went: the turn is given back, and it waits for the next look
    deps.store.giveBack(g, step.turn);
    return;
  }
  report.sent++;
}

// The owner's actions (PATCH /api/goals/[id])

export type GoalAction = "pause" | "resume" | "end" | "dismiss";

/** Applies the owner's action; false when it doesn't fit the goal now */
export function ownerAction(
  store: GoalStore,
  g: Goal,
  action: GoalAction,
  now: number
): boolean {
  switch (action) {
    case "pause":
      return g.state === "active" && store.pause(g, "you paused it", now);
    case "resume":
      return g.state === "paused" && store.resume(g, now);
    case "end":
      return (
        (g.state === "active" || g.state === "paused") &&
        store.end(g, "stopped", "owner", stopWhy("owner", g), now)
      );
    case "dismiss":
      return (g.state === "done" || g.state === "stopped") && store.dismiss(g);
  }
}
