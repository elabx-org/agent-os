/**
 * The owner's marks on sessions, in SQLite (session_marks and
 * pinned_messages, migrations 55 and 56). Server only. Every statement is
 * prepared once per database. Callers check the newLook flag and the
 * owner's proof; this file only keeps the rows.
 *
 * A note is read only by GET /api/attention/note: nothing here hands it to
 * a session, a prompt, a summary or a handoff.
 */

import type Database from "better-sqlite3";
import { getDb, queries } from "../db";
import {
  DEFAULT_SNOOZE_TIMES,
  EXCERPT_MAX,
  MARKS_MAX,
  PINS_MAX,
  SNOOZE_TIMES_KEY,
  checkedTimes,
  type AttentionMark,
  type EventKind,
  type MarkMachine,
  type PinnedMessage,
  type SnoozeTimes,
} from "./types";

const cache = new WeakMap<Database.Database, Map<string, Database.Statement>>();

function stmt(sql: string): Database.Statement {
  const db = getDb();
  let map = cache.get(db);
  if (!map) {
    map = new Map();
    cache.set(db, map);
  }
  let s = map.get(sql);
  if (!s) {
    s = db.prepare(sql);
    map.set(sql, s);
  }
  return s;
}

interface MarkRow {
  machine_id: string;
  session_id: string;
  seen_at: number | null;
  unread_at: number | null;
  event_at: number | null;
  event_kind: string | null;
  asking: number;
  snoozed_at: number | null;
  snooze_until: number | null;
  pinned_at: number | null;
  has_note: number;
  pin_count: number;
}

const EVENT_KINDS = new Set(["needsYou", "finished", "limited"]);

function toMark(row: MarkRow): AttentionMark {
  return {
    machine: row.machine_id,
    id: row.session_id,
    seenAt: row.seen_at,
    unreadAt: row.unread_at,
    eventAt: row.event_at,
    eventKind: EVENT_KINDS.has(row.event_kind ?? "")
      ? (row.event_kind as EventKind)
      : null,
    asking: row.asking === 1,
    snoozedAt: row.snoozed_at,
    snoozeUntil: row.snooze_until,
    pinned: row.machine_id !== "" && row.pinned_at != null,
    hasNote: row.has_note === 1,
    pinCount: row.pin_count,
  };
}

const SELECT_MARK = `
  SELECT m.machine_id, m.session_id, m.seen_at, m.unread_at, m.event_at,
         m.event_kind, m.asking, m.snoozed_at, m.snooze_until, m.pinned_at,
         (m.note IS NOT NULL AND m.note != '') AS has_note,
         (SELECT COUNT(*) FROM pinned_messages p
            WHERE p.machine_id = m.machine_id AND p.session_id = m.session_id)
           AS pin_count
  FROM session_marks m`;

/**
 * Every mark, snoozed and pinned ones first (so a long list never drops a
 * snooze the server still keeps), then the most recently touched
 */
export function listMarks(limit = MARKS_MAX): AttentionMark[] {
  return (
    stmt(
      `${SELECT_MARK}
       ORDER BY (m.snoozed_at IS NOT NULL OR m.pinned_at IS NOT NULL) DESC,
                m.touched_at DESC
       LIMIT ?`
    ).all(limit) as MarkRow[]
  ).map(toMark);
}

export function getMark(
  machine: MarkMachine,
  id: string
): AttentionMark | null {
  const row = stmt(
    `${SELECT_MARK} WHERE m.machine_id = ? AND m.session_id = ?`
  ).get(machine, id) as MarkRow | undefined;
  return row ? toMark(row) : null;
}

/** The row, made when missing, touched now */
function ensure(machine: MarkMachine, id: string, now: number) {
  stmt(
    `INSERT INTO session_marks (machine_id, session_id, touched_at)
     VALUES (?, ?, ?)
     ON CONFLICT (machine_id, session_id) DO UPDATE SET touched_at = excluded.touched_at`
  ).run(machine, id, now);
}

/** Something worth knowing happened: needsYou also means a prompt is up */
export function stampEvent(
  machine: MarkMachine,
  id: string,
  kind: EventKind,
  now = Date.now()
): void {
  ensure(machine, id, now);
  stmt(
    `UPDATE session_marks SET event_at = ?, event_kind = ?, asking = ?
     WHERE machine_id = ? AND session_id = ?`
  ).run(now, kind, kind === "needsYou" ? 1 : 0, machine, id);
}

/** The session went back to work: its prompt, if any, was answered */
export function clearAsking(machine: MarkMachine, id: string): boolean {
  const result = stmt(
    `UPDATE session_marks SET asking = 0
     WHERE machine_id = ? AND session_id = ? AND asking = 1`
  ).run(machine, id);
  return result.changes > 0;
}

/** Its Chat or Terminal was on screen at `now` */
export function stampSeen(
  keys: readonly { machine: MarkMachine; id: string }[],
  now = Date.now()
): void {
  if (!keys.length) return;
  const db = getDb();
  db.transaction(() => {
    for (const { machine, id } of keys) {
      ensure(machine, id, now);
      stmt(
        `UPDATE session_marks SET seen_at = MAX(COALESCE(seen_at, 0), ?)
         WHERE machine_id = ? AND session_id = ?`
      ).run(now, machine, id);
    }
  })();
}

export function markRead(machine: MarkMachine, id: string, now = Date.now()) {
  ensure(machine, id, now);
  stmt(
    `UPDATE session_marks SET seen_at = ?, unread_at = NULL
     WHERE machine_id = ? AND session_id = ?`
  ).run(now, machine, id);
}

export function markUnread(machine: MarkMachine, id: string, now = Date.now()) {
  ensure(machine, id, now);
  stmt(
    `UPDATE session_marks SET unread_at = ?
     WHERE machine_id = ? AND session_id = ?`
  ).run(now, machine, id);
}

/** until: ms, or null for "until I end it" */
export function snooze(
  machine: MarkMachine,
  id: string,
  until: number | null,
  now = Date.now()
) {
  ensure(machine, id, now);
  stmt(
    `UPDATE session_marks SET snoozed_at = ?, snooze_until = ?
     WHERE machine_id = ? AND session_id = ?`
  ).run(now, until, machine, id);
}

export function unsnooze(machine: MarkMachine, id: string, now = Date.now()) {
  ensure(machine, id, now);
  stmt(
    `UPDATE session_marks SET snoozed_at = NULL, snooze_until = NULL
     WHERE machine_id = ? AND session_id = ?`
  ).run(machine, id);
}

/**
 * Pins a session. This server's own sessions use sessions.pinned_order
 * (the existing per-project pin); false when there is no such session.
 * Other machines' sessions keep it in their mark
 */
export function pinSession(
  machine: MarkMachine,
  id: string,
  on: boolean,
  now = Date.now()
): boolean {
  if (machine === "") {
    const db = getDb();
    const session = queries.getSession(db).get(id) as
      | { id: string; project_id: string | null; pinned_order: number | null }
      | undefined;
    if (!session) return false;
    if (on) {
      if (session.pinned_order == null)
        queries.pinSessionLast(db).run(session.project_id, id, id);
    } else queries.unpinSession(db).run(id);
    return true;
  }
  ensure(machine, id, now);
  stmt(
    `UPDATE session_marks SET pinned_at = ?
     WHERE machine_id = ? AND session_id = ?`
  ).run(on ? now : null, machine, id);
  return true;
}

/** Whether this server's own session is pinned (sessions.pinned_order) */
export function localPinned(id: string): boolean | null {
  const session = queries.getSession(getDb()).get(id) as
    | { pinned_order: number | null }
    | undefined;
  return session ? session.pinned_order != null : null;
}

// ── Note and pinned messages ───────────────────────────────────────────

export function getNote(
  machine: MarkMachine,
  id: string
): { text: string; updatedAt: number | null } {
  const row = stmt(
    `SELECT note, note_at FROM session_marks WHERE machine_id = ? AND session_id = ?`
  ).get(machine, id) as
    | { note: string | null; note_at: number | null }
    | undefined;
  return { text: row?.note ?? "", updatedAt: row?.note_at ?? null };
}

/** Saves the note; empty text clears it. Returns when it was saved */
export function setNote(
  machine: MarkMachine,
  id: string,
  text: string,
  now = Date.now()
): number {
  ensure(machine, id, now);
  stmt(
    `UPDATE session_marks SET note = ?, note_at = ?
     WHERE machine_id = ? AND session_id = ?`
  ).run(text ? text : null, text ? now : null, machine, id);
  return now;
}

interface PinRow {
  item_id: string;
  role: string;
  excerpt: string;
  item_ts: string | null;
  pinned_at: number;
}

/** Oldest first */
export function listPins(machine: MarkMachine, id: string): PinnedMessage[] {
  return (
    stmt(
      `SELECT item_id, role, excerpt, item_ts, pinned_at FROM pinned_messages
       WHERE machine_id = ? AND session_id = ? ORDER BY pinned_at ASC, item_id ASC`
    ).all(machine, id) as PinRow[]
  ).map((r) => ({
    itemId: r.item_id,
    role: r.role === "user" ? "user" : "assistant",
    excerpt: r.excerpt,
    ts: r.item_ts,
    pinnedAt: r.pinned_at,
  }));
}

/** One line of at most EXCERPT_MAX characters */
export function clipExcerpt(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > EXCERPT_MAX
    ? `${flat.slice(0, EXCERPT_MAX - 1)}…`
    : flat;
}

/** Pins a message; "limit" past PINS_MAX. Pinning it again keeps the first time */
export function addPin(
  machine: MarkMachine,
  id: string,
  pin: Omit<PinnedMessage, "pinnedAt">,
  now = Date.now()
): PinnedMessage | "limit" {
  const db = getDb();
  return db.transaction(() => {
    const existing = stmt(
      `SELECT pinned_at FROM pinned_messages
       WHERE machine_id = ? AND session_id = ? AND item_id = ?`
    ).get(machine, id, pin.itemId) as { pinned_at: number } | undefined;
    if (!existing) {
      const { n } = stmt(
        `SELECT COUNT(*) AS n FROM pinned_messages WHERE machine_id = ? AND session_id = ?`
      ).get(machine, id) as { n: number };
      if (n >= PINS_MAX) return "limit" as const;
    }
    ensure(machine, id, now);
    const excerpt = clipExcerpt(pin.excerpt);
    stmt(
      `INSERT INTO pinned_messages (machine_id, session_id, item_id, role, excerpt, item_ts, pinned_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (machine_id, session_id, item_id)
       DO UPDATE SET role = excluded.role, excerpt = excluded.excerpt, item_ts = excluded.item_ts`
    ).run(machine, id, pin.itemId, pin.role, excerpt, pin.ts, now);
    return {
      ...pin,
      excerpt,
      pinnedAt: existing?.pinned_at ?? now,
    };
  })();
}

export function removePin(
  machine: MarkMachine,
  id: string,
  itemId: string
): number {
  return stmt(
    `DELETE FROM pinned_messages WHERE machine_id = ? AND session_id = ? AND item_id = ?`
  ).run(machine, id, itemId).changes;
}

// ── Keeping the tables honest ──────────────────────────────────────────

/** A deleted session's marks, note and pins go with it */
export function forgetSession(machine: MarkMachine, id: string): void {
  const db = getDb();
  db.transaction(() => {
    stmt(
      `DELETE FROM session_marks WHERE machine_id = ? AND session_id = ?`
    ).run(machine, id);
    stmt(
      `DELETE FROM pinned_messages WHERE machine_id = ? AND session_id = ?`
    ).run(machine, id);
  })();
}

/**
 * A session moved to another machine goes on there under the same id: the
 * note and pinned messages come along to its key there (the old row keeps
 * its own, as a settled session does). A note already there is kept
 */
export function carryMarks(
  from: MarkMachine,
  to: MarkMachine,
  id: string,
  now = Date.now()
): void {
  if (from === to) return;
  const db = getDb();
  db.transaction(() => {
    const note = getNote(from, id);
    if (note.text && !getNote(to, id).text) {
      ensure(to, id, now);
      stmt(
        `UPDATE session_marks SET note = ?, note_at = ?
         WHERE machine_id = ? AND session_id = ?`
      ).run(note.text, note.updatedAt ?? now, to, id);
    }
    const pins = stmt(
      `INSERT OR IGNORE INTO pinned_messages
         (machine_id, session_id, item_id, role, excerpt, item_ts, pinned_at)
       SELECT ?, session_id, item_id, role, excerpt, item_ts, pinned_at
       FROM pinned_messages WHERE machine_id = ? AND session_id = ?`
    ).run(to, from, id);
    if (pins.changes) ensure(to, id, now);
  })();
}

/** This server's rows whose session no longer exists */
export function sweepLocal(): number {
  const db = getDb();
  return db.transaction(() => {
    const a = stmt(
      `DELETE FROM session_marks WHERE machine_id = ''
       AND session_id NOT IN (SELECT id FROM sessions)`
    ).run().changes;
    const b = stmt(
      `DELETE FROM pinned_messages WHERE machine_id = ''
       AND session_id NOT IN (SELECT id FROM sessions)`
    ).run().changes;
    return a + b;
  })();
}

/** Rows touched within this long are kept by a prune: a list can lag */
export const PRUNE_KEEP_MS = 10 * 60 * 1000;

/**
 * Another machine's rows whose session is no longer in its full list.
 * Rows touched lately stay: the list may predate them
 */
export function prune(
  machine: MarkMachine,
  present: readonly string[],
  now = Date.now()
): number {
  if (machine === "") return 0;
  const db = getDb();
  const list = JSON.stringify(present);
  const cutoff = now - PRUNE_KEEP_MS;
  return db.transaction(() => {
    const gone = stmt(
      `SELECT session_id FROM session_marks
       WHERE machine_id = ? AND touched_at < ?
       AND session_id NOT IN (SELECT value FROM json_each(?))`
    ).all(machine, cutoff, list) as { session_id: string }[];
    for (const { session_id } of gone) forgetSession(machine, session_id);
    return gone.length;
  })();
}

// ── Snooze times ───────────────────────────────────────────────────────

export function getTimes(): SnoozeTimes {
  const row = queries.getPreference(getDb()).get(SNOOZE_TIMES_KEY) as
    | { value: string }
    | undefined;
  if (!row) return { ...DEFAULT_SNOOZE_TIMES };
  try {
    return checkedTimes(JSON.parse(row.value)) ?? { ...DEFAULT_SNOOZE_TIMES };
  } catch {
    return { ...DEFAULT_SNOOZE_TIMES };
  }
}

export function setTimes(times: SnoozeTimes): SnoozeTimes {
  queries
    .upsertPreference(getDb())
    .run(SNOOZE_TIMES_KEY, JSON.stringify(times));
  return times;
}

// ── Snoozes a hub gave this machine (migration 62) ─────────────────────

/**
 * On the hub: the owner's snoozes of one machine's sessions, with the time
 * left (null: until the owner ends it), newest first. Sent to that machine
 * (lib/link/hub.ts); the caller checks the flag
 */
export function snoozesForMachine(
  machine: MarkMachine,
  now = Date.now()
): { sessionId: string; ms: number | null }[] {
  if (!machine.startsWith("m_")) return [];
  const rows = stmt(
    `SELECT session_id, snooze_until FROM session_marks
     WHERE machine_id = ? AND snoozed_at IS NOT NULL
       AND (snooze_until IS NULL OR snooze_until > ?)
     ORDER BY touched_at DESC LIMIT 1000`
  ).all(machine, now) as { session_id: string; snooze_until: number | null }[];
  return rows.map((r) => ({
    sessionId: r.session_id,
    ms: r.snooze_until == null ? null : r.snooze_until - now,
  }));
}

/**
 * On a linked machine: the hub's whole list replaces what was kept (from
 * any hub). Kept apart from the owner's own snoozes here
 */
export function replaceHubSnoozes(
  hubHost: string,
  list: readonly { sessionId: string; ms: number | null }[],
  now = Date.now()
): void {
  const db = getDb();
  db.transaction(() => {
    stmt(`DELETE FROM hub_snoozes`).run();
    const insert = stmt(
      `INSERT OR REPLACE INTO hub_snoozes (hub_host, session_id, until, received_at)
       VALUES (?, ?, ?, ?)`
    );
    for (const { sessionId, ms } of list)
      insert.run(hubHost, sessionId, ms == null ? null : now + ms, now);
  })();
}

export function clearHubSnoozes(): void {
  stmt(`DELETE FROM hub_snoozes`).run();
}

/** The hub at `hubHost` snoozed this session here, and it hasn't lapsed */
export function hubSnoozed(hubHost: string, id: string, now = Date.now()) {
  const row = stmt(
    `SELECT 1 AS on_ FROM hub_snoozes
     WHERE hub_host = ? AND session_id = ? AND (until IS NULL OR until > ?)`
  ).get(hubHost, id, now);
  return row !== undefined;
}
