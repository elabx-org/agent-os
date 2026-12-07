/**
 * One phone notice per usage limit event (Labs' limitCard): chats that hit
 * the same limit within NOTICE_GATHER_MS of the first are told together
 * ("4 chats reached the usage limit"), and a chat that hits a limit
 * already told about (same kind, same reset) adds nothing. In memory: a
 * restart forgets what was told, at worst one notice more.
 */

import { UNKNOWN_RESET_MS, type LimitKind } from "./types";
import { NOTICE_GATHER_MS, groupTitle, resetLine } from "./card";

export interface LimitNoticeMessage {
  kind: "limited";
  title: string;
  body: string;
  /** Set when the notice is about one chat: it opens that chat */
  sessionId?: string;
}

export interface LimitNoticeDeps {
  send(message: LimitNoticeMessage): void;
  now(): number;
  /** setTimeout, injectable for the tests */
  later(fn: () => void, ms: number): void;
}

interface Gathering {
  kind: LimitKind;
  until: number | null;
  chats: { sessionId: string; title: string }[];
}

/** A limit event told about is remembered this long past its reset */
const REMEMBER_MS = 60 * 60_000;

/**
 * The event's key: its kind and its reset to the minute, and the AI
 * account when it isn't the default (Labs' accounts: two sign-ins' limits
 * are two events)
 */
export function noticeKey(
  kind: LimitKind,
  until: number | null,
  account?: string | null
): string {
  const key = `${kind}|${until === null ? "unknown" : Math.round(until / 60_000)}`;
  return account ? `${key}|${account}` : key;
}

export function createLimitNotices(deps: LimitNoticeDeps) {
  const told = new Map<string, number>();
  const gathering = new Map<string, Gathering>();

  function flush(key: string): void {
    const g = gathering.get(key);
    gathering.delete(key);
    if (!g || !g.chats.length) return;
    const now = deps.now();
    told.set(key, (g.until ?? now + UNKNOWN_RESET_MS) + REMEMBER_MS);
    const one = g.chats.length === 1 ? g.chats[0] : null;
    deps.send({
      kind: "limited",
      title: groupTitle(g.chats.length, one?.title ?? "", g.until, now),
      body: resetLine(g.until, now),
      ...(one && { sessionId: one.sessionId }),
    });
  }

  /**
   * A chat reached a limit: gathered with the others at the same reset,
   * told once when the gathering ends
   */
  function add(
    chat: { sessionId: string; title: string },
    kind: LimitKind,
    until: number | null,
    account?: string | null
  ): void {
    const now = deps.now();
    for (const [key, expires] of told) if (expires <= now) told.delete(key);
    const key = noticeKey(kind, until, account);
    if (told.has(key)) return;
    const g = gathering.get(key);
    if (g) {
      if (!g.chats.some((c) => c.sessionId === chat.sessionId))
        g.chats.push(chat);
      return;
    }
    gathering.set(key, { kind, until, chats: [chat] });
    deps.later(() => flush(key), NOTICE_GATHER_MS);
  }

  return { add, flush };
}

export type LimitNotices = ReturnType<typeof createLimitNotices>;
