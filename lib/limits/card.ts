/**
 * The "reached its limit" card (Labs' limitCard): which limited chats go
 * on one card, the card's words, when "continue" may be typed and why it
 * is not. Pure and client-safe: the server (lib/limits/watch.ts, resume.ts,
 * the dispatcher) and the page (components/Limits/LimitCards.tsx) share it.
 */

import { formatReset } from "../usage-reset";
import type { Session } from "../db/types";
import {
  DEFAULT_RESUME_TEXT,
  RESUME_GRACE_MS,
  isLimitShown,
  limitStateOf,
  type LimitKind,
} from "./types";

/** The one message the card's switch types: never anything else */
export const CONTINUE_TEXT = DEFAULT_RESUME_TEXT;

/**
 * "continue" goes no later than this past the reset. Past it, the chat was
 * not ready in time (a prompt, text in the box, still busy) and nothing is
 * typed: the owner deals with it
 */
export const CONTINUE_WINDOW_MS = 2 * 60_000;

/** Chats on one card go at least this far apart… */
export const CONTINUE_STAGGER_MS = 10_000;

/** …but all inside the window, with room for the two readiness reads */
export const CONTINUE_LAST_MS = CONTINUE_WINDOW_MS - 15_000;

/** Limits marked within this of the first one share one phone notice */
export const NOTICE_GATHER_MS = 15_000;

type LimitColumns = Pick<
  Session,
  | "limited_at"
  | "limited_until"
  | "limit_kind"
  | "resume_policy"
  | "resume_text"
  | "ai_account"
>;

/**
 * Which card a limit goes on: the same machine, the same AI account (Labs'
 * accounts: a chat on another sign-in has its own limits), the same kind of
 * limit and the same reset to the minute (one account's window). An
 * unknown reset only shares a card with others of the same kind. A chat on
 * the default account keeps the key it always had
 */
export function limitGroupKey(
  session: Partial<LimitColumns>,
  machine = "",
  now: number = Date.now()
): string {
  const state = limitStateOf(session, now);
  const minute =
    state.limitedUntil === null
      ? "unknown"
      : String(Math.round(state.limitedUntil / 60_000));
  const key = `${machine}|${state.kind ?? "unknown"}|${minute}`;
  return session.ai_account ? `${key}|${session.ai_account}` : key;
}

/** Another account a limited chat could carry on under (Labs' accounts) */
export interface OtherAccountChoice {
  id: string;
  label: string;
  /** A chat on it shows a limit, or its own figures say one is full */
  limited: boolean;
}

/**
 * The card's "Carry on with …" choices for a chat on `own`: every other
 * account, the ones not at a limit first
 */
export function otherAccountsFor(
  own: string,
  accounts: readonly { id: string; label: string }[],
  limited: ReadonlySet<string>
): OtherAccountChoice[] {
  return accounts
    .filter((a) => a.id !== own)
    .map((a) => ({ id: a.id, label: a.label, limited: limited.has(a.id) }))
    .sort((a, b) => Number(a.limited) - Number(b.limited));
}

export interface LimitItem<S extends Partial<LimitColumns>> {
  session: S;
  /** "" for this server, else the machine the chat runs on */
  machine?: string;
}

export interface LimitGroup<S extends Partial<LimitColumns>> {
  key: string;
  machine: string;
  /** The AI account its chats are on; null: the default */
  account: string | null;
  kind: LimitKind;
  /** ms; null when no source said */
  until: number | null;
  /** Oldest limit first */
  items: LimitItem<S>[];
}

/**
 * Limited chats as cards: one per group key, the soonest reset first (an
 * unknown one last). Chats not shown as limited are left out
 */
export function groupLimits<S extends Partial<LimitColumns>>(
  items: readonly LimitItem<S>[],
  now: number = Date.now()
): LimitGroup<S>[] {
  const groups = new Map<string, LimitGroup<S>>();
  for (const item of items) {
    if (!isLimitShown(item.session, now)) continue;
    const machine = item.machine ?? "";
    const key = limitGroupKey(item.session, machine, now);
    let group = groups.get(key);
    if (!group) {
      const state = limitStateOf(item.session, now);
      group = {
        key,
        machine,
        account: item.session.ai_account ?? null,
        kind: state.kind ?? "unknown",
        until: state.limitedUntil,
        items: [],
      };
      groups.set(key, group);
    }
    group.items.push({ ...item, machine });
  }
  const out = [...groups.values()];
  for (const g of out)
    g.items.sort(
      (a, b) => (a.session.limited_at ?? 0) - (b.session.limited_at ?? 0)
    );
  return out.sort(
    (a, b) =>
      (a.until ?? Infinity) - (b.until ?? Infinity) ||
      a.key.localeCompare(b.key)
  );
}

/** "in 2 h 10 min", "in 5 min", "in 1 d 3 h"; empty when past or unknown */
export function resetInWords(until: number | null, now: number): string {
  if (until === null || !Number.isFinite(until)) return "";
  const ms = until - now;
  if (ms <= 0) return "";
  const mins = Math.ceil(ms / 60_000);
  if (mins < 60) return `in ${mins} min`;
  const hours = Math.floor(mins / 60);
  if (hours < 24)
    return mins % 60 ? `in ${hours} h ${mins % 60} min` : `in ${hours} h`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `in ${days} d ${hours % 24} h` : `in ${days} d`;
}

/** "Resets 6:00 pm (in 2 h 10 min)", "Reset at 6:00 pm", "Reset time unknown" */
export function resetLine(until: number | null, now: number): string {
  if (until === null || !Number.isFinite(until)) return "Reset time unknown";
  const at = formatReset(new Date(until).toISOString(), {
    style: "long",
    now: new Date(now),
  });
  if (until <= now) return `Reset at ${at}`;
  return `Resets ${at} (${resetInWords(until, now)})`;
}

/**
 * The card's heading: "<chat> reached the usage limit", or "4 chats
 * reached the usage limit · resets 6:00 pm"
 */
export function groupTitle(
  count: number,
  firstTitle: string,
  until: number | null,
  now: number
): string {
  if (count <= 1) return `${firstTitle} reached the usage limit`;
  const head = `${count} chats reached the usage limit`;
  if (until === null || until <= now) return head;
  const at = formatReset(new Date(until).toISOString(), {
    style: "long",
    now: new Date(now),
  });
  return `${head} · resets ${at}`;
}

/** The switch's state for a card: on when every chat on it will continue */
export function continueAllOn(
  sessions: readonly Partial<LimitColumns>[]
): boolean {
  return (
    sessions.length > 0 && sessions.every((s) => s.resume_policy === "at_reset")
  );
}

/**
 * When a chat's "continue" is due: the reset plus the grace, then
 * CONTINUE_STAGGER_MS from every other one due (`taken`), never later than
 * CONTINUE_LAST_MS past the reset (several may then share a moment: each
 * chat is still sent to on its own)
 */
export function continueAt(until: number, taken: readonly number[]): number {
  const last = until + CONTINUE_LAST_MS;
  let at = until + RESUME_GRACE_MS;
  for (;;) {
    if (at >= last) return last;
    const close = taken.filter((t) => Math.abs(at - t) < CONTINUE_STAGGER_MS);
    if (!close.length) return at;
    at = Math.max(...close) + CONTINUE_STAGGER_MS;
  }
}

/** Why a "continue" was not typed, as the chat's activity says it */
export type ContinueStop =
  /** The window passed with the chat not ready (or the server down) */
  | "late"
  /** The owner typed in the chat after the limit */
  | "went_on"
  /** The chat is no longer at a limit */
  | "not_limited"
  /** The reset never became known */
  | "no_reset";

export type ContinueVerdict = "go" | "wait" | { stop: ContinueStop };

/**
 * May the chat's scheduled "continue" be typed now? Read right before the
 * readiness check (which still has the last word: an idle prompt with an
 * empty box, no permission or question up). Not before the reset, not
 * past the window, not after the owner went on
 */
export function continueVerdict(input: {
  now: number;
  limitedAt: number | null;
  until: number | null;
  /** The chat's hooks recorded activity after limitedAt */
  wentOn: boolean;
}): ContinueVerdict {
  const { now, limitedAt, until } = input;
  if (limitedAt === null) return { stop: "not_limited" };
  if (input.wentOn) return { stop: "went_on" };
  if (until === null) return { stop: "no_reset" };
  if (now < until) return "wait";
  if (now > until + CONTINUE_WINDOW_MS) return { stop: "late" };
  return "go";
}

/** The chat's activity line for a stop */
export function continueStopWords(stop: ContinueStop): string {
  switch (stop) {
    case "late":
      return "Didn't send continue: the chat wasn't ready within 2 minutes of the reset";
    case "went_on":
      return "Didn't send continue: you typed in the chat first";
    case "not_limited":
      return "Didn't send continue: the chat is no longer at the limit";
    case "no_reset":
      return "Didn't send continue: the reset time never became known";
  }
}
