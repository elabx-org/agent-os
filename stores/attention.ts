import { proxy } from "valtio";
import type { EventKind } from "@/lib/attention/types";

/**
 * The page's own state for the owner's marks (the new look only): which
 * session's find bar or sheet is open, where each open session's new part
 * starts, sessions held out of "seen", and closed recaps. Nothing here is
 * kept: the marks themselves live on the server (data/attention.ts).
 */

/** What the owner had seen of a session when it came on screen */
export interface Boundary {
  /** The last look before this one; null: never looked (no hairline, no card) */
  seenAt: number | null;
  /** It was unread as it came on screen */
  unread: boolean;
  eventKind: EventKind | null;
  asking: boolean;
}

export type AttentionSheet = "notes" | "export" | "snooze";

export const attentionStore = proxy<{
  /** The session (mark key) whose chat has the find bar open */
  findOpen: string | null;
  /** A sheet or dialog over a session: Notes and pins, Export chat, Snooze */
  sheet: { kind: AttentionSheet; key: string; sessionId: string } | null;
  /** By mark key: snapshotted as the session comes on screen */
  openedWith: Record<string, Boundary>;
  /** Marked unread while on screen: not "seen" until it leaves the screen */
  suppressSeen: string[];
  /** By mark key: the boundary (seenAt) whose recap was closed */
  dismissed: Record<string, number>;
}>({
  findOpen: null,
  sheet: null,
  openedWith: {},
  suppressSeen: [],
  dismissed: {},
});

export function openFind(key: string) {
  attentionStore.findOpen = key;
}

export function closeFind() {
  attentionStore.findOpen = null;
}

export function openAttentionSheet(
  kind: AttentionSheet,
  key: string,
  sessionId: string
) {
  attentionStore.sheet = { kind, key, sessionId };
}

export function closeAttentionSheet() {
  attentionStore.sheet = null;
}

export function suppressSeen(key: string) {
  if (!attentionStore.suppressSeen.includes(key))
    attentionStore.suppressSeen.push(key);
}

/** The recap for this boundary was closed: it stays closed */
export function dismissRecap(key: string) {
  const b = attentionStore.openedWith[key];
  if (b?.seenAt != null) attentionStore.dismissed[key] = b.seenAt;
}

export function recapDismissed(key: string): boolean {
  const b = attentionStore.openedWith[key];
  return b?.seenAt != null && attentionStore.dismissed[key] === b.seenAt;
}
