/**
 * Labs' Research: who may call /api/asks, what a new run may be, and a
 * run's state from its legs'. Pure.
 */

import {
  ASK_DEPTHS,
  ASK_WORDS,
  QUESTION_MAX,
  isLiveAsk,
  type AskDepth,
  type AskLeg,
  type AskState,
  type NewAsk,
} from "./types";

export interface AskRefusal {
  status: number;
  code: string;
  error: string;
}

export interface AskCaller {
  /** Labs' Research is on */
  flagOn: boolean;
  /** This AgentOS is a linked machine, not the hub */
  machineMode: boolean;
  /** A linked machine's call, or anything over the link */
  machine: boolean;
  /** A chat's call (x-agentos-origin: agent) */
  agent: boolean;
  /** The owner's page with its proof (requireUser), for a change */
  owner: boolean;
  /** The owner's page (isUserPageRequest), for a read */
  ownerRead: boolean;
}

/** Null when the owner's page may go on, else the refusal */
export function askCallerRefusal(
  c: AskCaller,
  need: "read" | "write"
): AskRefusal | null {
  if (!c.flagOn || c.machineMode)
    return { status: 404, code: "not_found", error: "not_found" };
  if (c.machine)
    return { status: 403, code: "machine", error: ASK_WORDS.machine };
  if (c.agent)
    return { status: 403, code: "owner_only", error: ASK_WORDS.ownerOnly };
  if (need === "read" ? !c.ownerRead : !c.owner)
    return { status: 403, code: "user_only", error: "user_only" };
  return null;
}

const bad = (code: string, error: string): AskRefusal => ({
  status: 400,
  code,
  error,
});

/** A new run from POST /api/asks's body */
export function parseNewAsk(
  body: unknown
): { ok: true; ask: NewAsk } | { ok: false; refusal: AskRefusal } {
  if (!body || typeof body !== "object" || Array.isArray(body))
    return { ok: false, refusal: bad("question", ASK_WORDS.question) };
  const b = body as Record<string, unknown>;
  if (b.kind !== "research")
    return { ok: false, refusal: bad("kind", ASK_WORDS.kind) };
  if (typeof b.question !== "string" || !b.question.trim())
    return { ok: false, refusal: bad("question", ASK_WORDS.question) };
  const question = b.question.trim();
  if (question.length > QUESTION_MAX)
    return { ok: false, refusal: bad("too_long", ASK_WORDS.tooLong) };
  const depth = b.depth ?? "quick";
  if (!(ASK_DEPTHS as readonly unknown[]).includes(depth))
    return { ok: false, refusal: bad("depth", ASK_WORDS.depth) };
  return {
    ok: true,
    ask: { kind: "research", question, depth: depth as AskDepth },
  };
}

/**
 * A run's state from its legs': waiting when one waits on the owner,
 * running while one goes, else done when one finished, stopped when the
 * owner stopped them, failed otherwise
 */
export function runStateOf(legs: Pick<AskLeg, "state">[]): AskState {
  if (legs.length === 0) return "failed";
  if (legs.some((l) => l.state === "waiting")) return "waiting";
  if (legs.some((l) => l.state === "running")) return "running";
  if (legs.some((l) => l.state === "queued")) return "queued";
  if (legs.some((l) => l.state === "done")) return "done";
  if (legs.every((l) => l.state === "stopped")) return "stopped";
  return "failed";
}

/** A run's error from its legs', once it is over and none finished */
export function runErrorOf(
  legs: Pick<AskLeg, "state" | "error">[]
): string | null {
  if (legs.some((l) => l.state === "done" || isLiveAsk(l.state))) return null;
  return legs.find((l) => l.error)?.error ?? null;
}

/** "Working, 2 min"; "Working, under a minute" */
export function workingText(ms: number): string {
  const min = Math.floor(Math.max(0, ms) / 60_000);
  return min < 1 ? "Working, under a minute" : `Working, ${min} min`;
}
