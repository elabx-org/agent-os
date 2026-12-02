/**
 * The owner's marks on a session (seen, unread, snooze, pins, a note), as
 * the server keeps them and the page reads them. Client-safe: no server
 * imports. Keyed (machine, id) on the server that served the page:
 * machine "" is that server's own session, "hub" is the hub's session as
 * seen from a linked machine's own page, "m_…" a linked machine's session.
 */

/** "" (this server), "hub", or a linked machine's id */
export type MarkMachine = string;

export type EventKind = "needsYou" | "finished" | "limited";

export interface AttentionMark {
  machine: MarkMachine;
  id: string;
  /** ms: last time its Chat or Terminal was on screen, or Mark as read */
  seenAt: number | null;
  /** ms: Mark as unread; stands until a later seenAt */
  unreadAt: number | null;
  /** ms: the last thing worth knowing */
  eventAt: number | null;
  eventKind: EventKind | null;
  /** A prompt is up, as far as this server knows */
  asking: boolean;
  /** ms; null: not snoozed */
  snoozedAt: number | null;
  /** ms; null with snoozedAt set: until the owner ends it */
  snoozeUntil: number | null;
  /** Machine keys only: this server's own pins live in sessions.pinned_order */
  pinned: boolean;
  hasNote: boolean;
  pinCount: number;
}

export interface PinnedMessage {
  itemId: string;
  role: "user" | "assistant";
  excerpt: string;
  ts: string | null;
  pinnedAt: number;
}

export interface SnoozeTimes {
  /** "HH:MM", 15:00 to 23:00 */
  evening: string;
  /** "HH:MM", 05:00 to 11:00 */
  morning: string;
}

export const DEFAULT_SNOOZE_TIMES: SnoozeTimes = {
  evening: "18:00",
  morning: "08:00",
};

/** The preference the snooze times are kept under */
export const SNOOZE_TIMES_KEY = "attentionSnoozeTimes";

export const NOTE_MAX = 10_000;
export const PINS_MAX = 50;
export const EXCERPT_MAX = 280;
export const SEEN_MAX = 8;
export const PRUNE_MAX = 5_000;
export const MARKS_MAX = 2_000;
export const BODY_MAX = 16_384;
export const NOTE_BODY_MAX = 65_536;
/** A snooze ends at least this far ahead… */
export const SNOOZE_MIN_MS = 60_000;
/** …and at most this far */
export const SNOOZE_MAX_MS = 8 * 24 * 60 * 60 * 1000;

export const MARK_ID = /^[A-Za-z0-9_-]{1,80}$/;
export const MACHINE_RE = /^(|hub|m_[0-9a-f]{12})$/;

export function isMarkId(value: unknown): value is string {
  return typeof value === "string" && MARK_ID.test(value);
}

export function isMarkMachine(value: unknown): value is MarkMachine {
  return typeof value === "string" && MACHINE_RE.test(value);
}

/** One string per (machine, id): "id" for this server, "m_…:id" otherwise */
export function markKey(machine: MarkMachine, id: string): string {
  return machine ? `${machine}:${id}` : id;
}

export function splitMarkKey(key: string): {
  machine: MarkMachine;
  id: string;
} {
  const at = key.indexOf(":");
  return at < 0
    ? { machine: "", id: key }
    : { machine: key.slice(0, at), id: key.slice(at + 1) };
}

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Minutes after midnight for "HH:MM", or null */
export function hhmmMinutes(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const m = HHMM.exec(value);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** The times, each inside its range, else null */
export function checkedTimes(value: unknown): SnoozeTimes | null {
  if (!value || typeof value !== "object") return null;
  const { evening, morning } = value as Record<string, unknown>;
  const e = hhmmMinutes(evening);
  const m = hhmmMinutes(morning);
  if (e === null || e < 15 * 60 || e > 23 * 60) return null;
  if (m === null || m < 5 * 60 || m > 11 * 60) return null;
  return { evening: evening as string, morning: morning as string };
}
