/**
 * Labs' To-dos, the todos table (migration 83; numbers, priority, due and
 * todo_events from 98). Server only.
 */

import { randomBytes } from "crypto";
import type Database from "better-sqlite3";
import { getDb } from "@/lib/db";
import {
  byPosition,
  reorder,
  type TodoChanges,
  type TodoFields,
} from "./rules";
import { changedWords, numberScope } from "./view";
import {
  TODO_PRIORITIES,
  type Todo,
  type TodoActor,
  type TodoEvent,
  type TodoEventKind,
  type TodoPriority,
  type TodoState,
} from "./types";

interface TodoRow {
  id: string;
  number: number;
  priority: string;
  due: string | null;
  title: string;
  notes: string;
  project_id: string | null;
  project_name: string | null;
  machine: string | null;
  state: string;
  created_by: string;
  created_by_session: string | null;
  created_by_name: string | null;
  edited_by_session: string | null;
  edited_by_name: string | null;
  edited_at: number | null;
  session_id: string | null;
  session_target: string | null;
  session_name: string | null;
  started_at: number | null;
  done_at: number | null;
  close_asked_at: number | null;
  close_asked_by: string | null;
  position: number;
  created_at: number;
  updated_at: number;
}

const STATES: TodoState[] = ["todo", "started", "done"];

export function todoFromRow(row: TodoRow): Todo {
  const state = STATES.includes(row.state as TodoState)
    ? (row.state as TodoState)
    : "todo";
  return {
    id: row.id,
    number: row.number ?? 0,
    title: row.title,
    notes: row.notes,
    projectId: row.project_id,
    projectName: row.project_name,
    machine: row.machine,
    state,
    priority: TODO_PRIORITIES.includes(row.priority as TodoPriority)
      ? (row.priority as TodoPriority)
      : "none",
    due: row.due ?? null,
    createdBy:
      row.created_by === "chat"
        ? {
            kind: "chat",
            sessionId: row.created_by_session,
            name: row.created_by_name ?? "a chat",
          }
        : { kind: "you" },
    editedBy:
      row.edited_by_name !== null
        ? {
            sessionId: row.edited_by_session,
            name: row.edited_by_name,
            at: row.edited_at ?? row.updated_at,
          }
        : null,
    chat:
      row.session_id && row.session_target
        ? {
            sessionId: row.session_id,
            target: row.session_target,
            name: row.session_name,
            startedAt: row.started_at ?? row.updated_at,
          }
        : null,
    doneAt: row.done_at,
    closeAsked:
      row.close_asked_at !== null
        ? { at: row.close_asked_at, by: row.close_asked_by ?? "The chat" }
        : null,
    position: row.position,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const newId = () => `todo_${randomBytes(6).toString("hex")}`;

/** The next number in a project: never one given there before */
function nextNumber(scope: string, db: Database.Database): number {
  const row = db
    .prepare(
      `INSERT INTO todo_counters (scope, last) VALUES (?, 1)
       ON CONFLICT(scope) DO UPDATE SET last = last + 1
       RETURNING last`
    )
    .get(scope) as { last: number };
  return row.last;
}

/** Who did it, as the timeline names them */
export const actorName = (actor: TodoActor): string =>
  actor.kind === "agent" ? actor.name || "a chat" : "you";

const EVENT_DETAIL_MAX = 300;

/** One line of a to-do's timeline */
export function recordEvent(
  todoId: string,
  kind: TodoEventKind,
  by: string,
  detail: string | null,
  db: Database.Database = getDb(),
  now = Date.now()
): void {
  const text =
    detail && detail.length > EVENT_DETAIL_MAX
      ? `${detail.slice(0, EVENT_DETAIL_MAX - 1)}…`
      : detail;
  db.prepare(
    `INSERT INTO todo_events (todo_id, kind, at, by, detail) VALUES (?, ?, ?, ?, ?)`
  ).run(todoId, kind, now, by, text || null);
}

/** A to-do's stored events, oldest first */
export function listEvents(
  todoId: string,
  db: Database.Database = getDb()
): TodoEvent[] {
  return (
    db
      .prepare(
        `SELECT kind, at, by, detail FROM todo_events WHERE todo_id = ?
         ORDER BY at ASC, id ASC`
      )
      .all(todoId) as TodoEvent[]
  ).map((e) => ({ kind: e.kind, at: e.at, by: e.by, detail: e.detail }));
}

/** The latest event of a kind, to keep one prompt from being logged twice */
export function lastEvent(
  todoId: string,
  db: Database.Database = getDb()
): TodoEvent | null {
  const row = db
    .prepare(
      `SELECT kind, at, by, detail FROM todo_events WHERE todo_id = ?
       ORDER BY at DESC, id DESC LIMIT 1`
    )
    .get(todoId) as TodoEvent | undefined;
  return row ?? null;
}

/** The started, not done, to-do a chat on this server was started as */
export function todoOfChat(
  sessionId: string,
  db: Database.Database = getDb()
): Todo | null {
  const row = db
    .prepare(
      `SELECT * FROM todos WHERE session_id = ? AND session_target = 'hub'
         AND state = 'started' ORDER BY started_at DESC LIMIT 1`
    )
    .get(sessionId) as TodoRow | undefined;
  return row ? todoFromRow(row) : null;
}

export function listTodos(db: Database.Database = getDb()): Todo[] {
  const rows = db
    .prepare(`SELECT * FROM todos ORDER BY created_at ASC`)
    .all() as TodoRow[];
  return rows.map(todoFromRow);
}

export function getTodo(
  id: string,
  db: Database.Database = getDb()
): Todo | null {
  const row = db.prepare(`SELECT * FROM todos WHERE id = ?`).get(id) as
    | TodoRow
    | undefined;
  return row ? todoFromRow(row) : null;
}

export function countTodos(db: Database.Database = getDb()): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM todos`).get() as { n: number })
    .n;
}

/** A new to-do at the end of To do */
export function insertTodo(
  fields: TodoFields,
  actor: TodoActor,
  db: Database.Database = getDb(),
  now = Date.now()
): Todo {
  const id = newId();
  return db.transaction(() => {
    const last = db
      .prepare(`SELECT MAX(position) AS p FROM todos WHERE state = 'todo'`)
      .get() as { p: number | null };
    db.prepare(
      `INSERT INTO todos (id, number, title, notes, project_id, project_name,
       machine, state, priority, due, created_by, created_by_session,
       created_by_name, position, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'todo', ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      nextNumber(numberScope(fields), db),
      fields.title,
      fields.notes,
      fields.projectId,
      fields.projectName,
      fields.machine,
      fields.priority,
      fields.due,
      actor.kind === "agent" ? "chat" : "you",
      actor.kind === "agent" ? actor.sessionId : null,
      actor.kind === "agent" ? actor.name : null,
      (last.p ?? 0) + 1,
      now,
      now
    );
    recordEvent(id, "created", actorName(actor), null, db, now);
    return getTodo(id, db)!;
  })();
}

/** Applies planUpdate's changes; To do's order is rewritten 1..n on a move */
export function updateTodo(
  id: string,
  changes: TodoChanges,
  db: Database.Database = getDb(),
  now = Date.now()
): Todo | null {
  return db.transaction(() => {
    const before = getTodo(id, db);
    if (!before) return null;
    const sets: string[] = ["updated_at = ?"];
    const values: unknown[] = [now];
    const put = (column: string, value: unknown) => {
      sets.push(`${column} = ?`);
      values.push(value);
    };
    if (changes.title !== undefined) put("title", changes.title);
    if (changes.notes !== undefined) put("notes", changes.notes);
    if (changes.projectId !== undefined) put("project_id", changes.projectId);
    if (changes.projectName !== undefined)
      put("project_name", changes.projectName);
    if (changes.machine !== undefined) put("machine", changes.machine);
    if (changes.priority !== undefined) put("priority", changes.priority);
    if (changes.due !== undefined) put("due", changes.due);
    // A move to another project: its number there
    const scope =
      changes.projectName !== undefined
        ? numberScope({ projectName: changes.projectName })
        : null;
    if (scope !== null && scope !== numberScope(before))
      put("number", nextNumber(scope, db));
    if (changes.askToClose && changes.editedBy) {
      put("close_asked_at", now);
      put("close_asked_by", changes.editedBy.name);
    }
    if (changes.editedBy) {
      put("edited_by_session", changes.editedBy.sessionId);
      put("edited_by_name", changes.editedBy.name);
      put("edited_at", now);
    } else {
      // The owner changed it: what a chat changed has been looked over
      put("edited_by_session", null);
      put("edited_by_name", null);
      put("edited_at", null);
    }
    values.push(id);
    db.prepare(`UPDATE todos SET ${sets.join(", ")} WHERE id = ?`).run(
      ...values
    );
    const by = changes.editedBy ? changes.editedBy.name || "a chat" : "you";
    const fields = editedFields(before, changes);
    if (fields.length)
      recordEvent(id, "edited", by, changedWords(fields), db, now);
    if (changes.askToClose && changes.editedBy)
      recordEvent(id, "close_asked", by, null, db, now);
    if (changes.position !== undefined) {
      const ids = byPosition(
        listTodos(db).filter((t) => t.state === "todo")
      ).map((t) => t.id);
      const order = reorder(ids, id, changes.position);
      const set = db.prepare(`UPDATE todos SET position = ? WHERE id = ?`);
      order.forEach((todoId, i) => set.run(i + 1, todoId));
    }
    return getTodo(id, db);
  })();
}

/** The fields an update really changes, as the timeline words them */
export function editedFields(before: Todo, changes: TodoChanges): string[] {
  const out: string[] = [];
  if (changes.title !== undefined && changes.title !== before.title)
    out.push("title");
  if (changes.notes !== undefined && changes.notes !== before.notes)
    out.push("notes");
  if (
    (changes.projectId !== undefined &&
      changes.projectId !== before.projectId) ||
    (changes.projectName !== undefined &&
      changes.projectName !== before.projectName)
  )
    out.push("project");
  if (changes.machine !== undefined && changes.machine !== before.machine)
    out.push("machine");
  if (changes.priority !== undefined && changes.priority !== before.priority)
    out.push("priority");
  if (changes.due !== undefined && changes.due !== before.due) out.push("due");
  return out;
}

/** Links the chat it was started as; only from To do */
export function startTodo(
  id: string,
  chat: { sessionId: string; target: string; name: string | null },
  db: Database.Database = getDb(),
  now = Date.now()
): Todo | null {
  const result = db
    .prepare(
      `UPDATE todos SET state = 'started', session_id = ?, session_target = ?,
         session_name = ?, started_at = ?, done_at = NULL,
         close_asked_at = NULL, close_asked_by = NULL,
         edited_by_session = NULL, edited_by_name = NULL, edited_at = NULL,
         updated_at = ?
       WHERE id = ? AND state = 'todo'`
    )
    .run(chat.sessionId, chat.target, chat.name, now, now, id);
  if (!result.changes) return null;
  recordEvent(id, "started", "you", chat.name, db, now);
  return getTodo(id, db);
}

export function markDone(
  id: string,
  db: Database.Database = getDb(),
  now = Date.now()
): Todo | null {
  const result = db
    .prepare(
      `UPDATE todos SET state = 'done', done_at = ?, updated_at = ?
       WHERE id = ? AND state != 'done'`
    )
    .run(now, now, id);
  if (result.changes) recordEvent(id, "done", "you", null, db, now);
  return getTodo(id, db);
}

/** Back to following its chat, or to the end of To do if it never started */
export function reopenTodo(
  id: string,
  db: Database.Database = getDb(),
  now = Date.now()
): Todo | null {
  return db.transaction(() => {
    const todo = getTodo(id, db);
    if (!todo) return null;
    if (todo.state !== "done") return todo;
    recordEvent(id, "reopened", "you", null, db, now);
    if (todo.chat) {
      db.prepare(
        `UPDATE todos SET state = 'started', done_at = NULL,
           close_asked_at = NULL, close_asked_by = NULL, updated_at = ?
         WHERE id = ?`
      ).run(now, id);
    } else {
      const last = db
        .prepare(`SELECT MAX(position) AS p FROM todos WHERE state = 'todo'`)
        .get() as { p: number | null };
      db.prepare(
        `UPDATE todos SET state = 'todo', done_at = NULL, position = ?,
           updated_at = ?
         WHERE id = ?`
      ).run((last.p ?? 0) + 1, now, id);
    }
    return getTodo(id, db);
  })();
}

export function deleteTodo(
  id: string,
  db: Database.Database = getDb()
): boolean {
  return db.transaction(() => {
    db.prepare(`DELETE FROM todo_events WHERE todo_id = ?`).run(id);
    return db.prepare(`DELETE FROM todos WHERE id = ?`).run(id).changes > 0;
  })();
}
