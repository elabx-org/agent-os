/**
 * Labs' limitCard, in the dispatcher (lib/queue/dispatcher.ts
 * dropStaleResume): a scheduled "continue" goes only inside its window
 * after the reset, while the chat is still at the limit and the owner
 * hasn't gone on in it. Otherwise it is dropped and recorded in the chat's
 * history. The readiness reads that follow still have the last word: an
 * idle prompt with an empty box, no permission request or question up.
 */

import type { Session } from "../db";
import type { QueueItem } from "../queue/types";
import { queueStore } from "../queue/store";
import { limitStore } from "./store";
import { wentOnSince } from "./went-on";
import { logContinue, type ContinueLogHead } from "./continue-log";
import { continueStopWords, continueVerdict } from "./card";

export interface ContinueGateIo {
  now(): number;
  /** The chat's hooks recorded activity after `since` */
  wentOn(sessionId: string, since: number): boolean;
  cancel(sessionId: string, itemId: number): void;
  /** The limit is over: its columns and policy go */
  clearLimited(sessionId: string): void;
  /** The limit stays, the switch goes off */
  dropPolicy(sessionId: string): void;
  log(sessionId: string, head: ContinueLogHead, body: string): void;
}

const liveIo = (): ContinueGateIo => ({
  now: Date.now,
  wentOn: wentOnSince,
  cancel: (sessionId, itemId) => queueStore().cancelItem(sessionId, itemId),
  clearLimited: (sessionId) => limitStore().clearLimited(sessionId),
  dropPolicy: (sessionId) => limitStore().setPolicy(sessionId, null, null),
  log: logContinue,
});

/**
 * True when nothing may be typed now: dropped (with its record), or not
 * yet the reset. False: it may go, if the chat reads ready
 */
export function continueGate(
  session: Session,
  item: QueueItem,
  io: ContinueGateIo = liveIo()
): boolean {
  const verdict = continueVerdict({
    now: io.now(),
    limitedAt: session.limited_at,
    until: session.limited_until,
    wentOn:
      session.limited_at !== null && io.wentOn(session.id, session.limited_at),
  });
  if (verdict === "go") return false;
  if (verdict === "wait") return true;
  io.cancel(session.id, item.id);
  if (verdict.stop === "went_on" || verdict.stop === "not_limited")
    io.clearLimited(session.id);
  else io.dropPolicy(session.id);
  io.log(session.id, "Not continued", continueStopWords(verdict.stop));
  return true;
}
