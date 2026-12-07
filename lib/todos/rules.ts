/**
 * Labs' To-dos, the rules: what a to-do's text may be, what a chat may
 * change, how To do is ordered, the first message a started to-do sends and
 * which board column a to-do shows in. Pure and client-safe: the routes,
 * the page and the tests share it.
 *
 * The safety rule it carries: chats may add to-dos and change their words;
 * only the owner starts, finishes, reopens, reorders or deletes one, so a
 * note an agent wrote never runs before the owner has read it.
 */

import { stripHidden } from "@/lib/pulls/text";
import {
  APPEND_MAX,
  NAME_MAX,
  NOTES_MAX,
  TITLE_MAX,
  TODO_PRIORITIES,
  TODO_REFUSALS,
  type Todo,
  type TodoActor,
  type TodoColumn,
  type TodoPriority,
  type TodoRefusal,
} from "./types";

// Controls other than tab and new line
// eslint-disable-next-line no-control-regex
const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/**
 * Text as a to-do keeps it: no hidden or control characters, Windows line
 * ends made plain, trimmed. One line (a title, a name) also loses its line
 * breaks and runs of spaces
 */
export function cleanText(value: string, multiline: boolean): string {
  let text = stripHidden(value.replace(/\r\n?/g, "\n")).replace(CONTROLS, "");
  if (!multiline) text = text.replace(/\s+/g, " ");
  else text = text.replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n");
  return text.trim();
}

/** A name kept on the record (a chat's, a project's): one line, capped */
export function cleanName(value: string): string {
  const text = cleanText(value, false);
  return text.length > NAME_MAX ? `${text.slice(0, NAME_MAX - 1)}…` : text;
}

const refuse = (
  status: number,
  code: string,
  error: string
): { ok: false; refusal: TodoRefusal } => ({
  ok: false,
  refusal: { status, code, error },
});

/** What a create or an update may carry; anything else is refused */
const CREATE_FIELDS = new Set([
  "title",
  "notes",
  "projectId",
  "projectName",
  "machine",
  "priority",
  "due",
]);
const UPDATE_FIELDS = new Set([
  "title",
  "notes",
  "appendNote",
  "projectId",
  "projectName",
  "machine",
  "position",
  "askToClose",
  "priority",
  "due",
]);
/** The owner's own say: how much it matters and when it is due */
const PLANNING_FIELDS = new Set(["priority", "due"]);
/** Fields no chat may ever send: the state and the chat link */
const OWNER_FIELDS = new Set([
  "state",
  "done",
  "sessionId",
  "sessionTarget",
  "sessionName",
  "chat",
  "position",
  "createdBy",
  "startedAt",
  "doneAt",
]);

/** A machine as a to-do names it: "hub" or a linked machine's id */
export const isTarget = (value: unknown): value is string =>
  typeof value === "string" && /^(hub|m_[0-9a-f]{12})$/.test(value);

export interface TodoFields {
  title: string;
  notes: string;
  projectId: string | null;
  projectName: string | null;
  machine: string | null;
  priority: TodoPriority;
  due: string | null;
}

/** A calendar day as a to-do keeps it: "YYYY-MM-DD", a real date */
export function isDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false;
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return (
    y >= 2000 &&
    y <= 2200 &&
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === m - 1 &&
    date.getUTCDate() === d
  );
}

/** priority and due from a body: undefined when absent */
function planningFields(
  body: Record<string, unknown>
):
  | { ok: true; priority?: TodoPriority; due?: string | null }
  | { ok: false; refusal: TodoRefusal } {
  const out: { priority?: TodoPriority; due?: string | null } = {};
  if (body.priority !== undefined) {
    if (!TODO_PRIORITIES.includes(body.priority as TodoPriority))
      return refuse(400, "bad_body", TODO_REFUSALS.badBody);
    out.priority = body.priority as TodoPriority;
  }
  if (body.due !== undefined) {
    if (body.due === null || body.due === "") out.due = null;
    else if (isDay(body.due)) out.due = body.due;
    else return refuse(400, "bad_body", TODO_REFUSALS.badBody);
  }
  return { ok: true, ...out };
}

function textField(
  body: Record<string, unknown>,
  key: string,
  max: number,
  multiline: boolean
):
  | { ok: true; value: string | undefined }
  | { ok: false; refusal: TodoRefusal } {
  const raw = body[key];
  if (raw === undefined) return { ok: true, value: undefined };
  if (typeof raw !== "string")
    return refuse(400, "bad_body", TODO_REFUSALS.badBody);
  // Long input is refused, never cut: a cut note could change its meaning
  if (raw.length > max * 2)
    return refuse(400, "too_long", TODO_REFUSALS.tooLong);
  const value = cleanText(raw, multiline);
  if (value.length > max) return refuse(400, "too_long", TODO_REFUSALS.tooLong);
  return { ok: true, value };
}

function projectFields(body: Record<string, unknown>):
  | {
      ok: true;
      projectId?: string | null;
      projectName?: string | null;
      machine?: string | null;
    }
  | { ok: false; refusal: TodoRefusal } {
  const out: {
    projectId?: string | null;
    projectName?: string | null;
    machine?: string | null;
  } = {};
  if (body.projectId !== undefined) {
    if (body.projectId === null || body.projectId === "") out.projectId = null;
    else if (
      typeof body.projectId === "string" &&
      /^[\w.:-]{1,128}$/.test(body.projectId)
    )
      out.projectId = body.projectId;
    else return refuse(400, "bad_body", TODO_REFUSALS.badBody);
  }
  if (body.projectName !== undefined) {
    if (body.projectName === null || body.projectName === "")
      out.projectName = null;
    else if (
      typeof body.projectName === "string" &&
      body.projectName.length <= NAME_MAX * 2
    )
      out.projectName = cleanName(body.projectName) || null;
    else return refuse(400, "bad_body", TODO_REFUSALS.badBody);
  }
  if (body.machine !== undefined) {
    if (body.machine === null || body.machine === "") out.machine = null;
    else if (isTarget(body.machine)) out.machine = body.machine;
    else return refuse(400, "bad_body", TODO_REFUSALS.badBody);
  }
  return { ok: true, ...out };
}

function isPlain(body: unknown): body is Record<string, unknown> {
  return !!body && typeof body === "object" && !Array.isArray(body);
}

/** A new to-do from a request body, or why not */
export function planCreate(
  body: unknown,
  actor: TodoActor
): { ok: true; fields: TodoFields } | { ok: false; refusal: TodoRefusal } {
  if (!isPlain(body)) return refuse(400, "bad_body", TODO_REFUSALS.badBody);
  for (const key of Object.keys(body)) {
    if (actor.kind === "agent" && OWNER_FIELDS.has(key))
      return refuse(403, "agent_not_allowed", TODO_REFUSALS.agentField);
    if (actor.kind === "agent" && PLANNING_FIELDS.has(key))
      return refuse(403, "agent_not_allowed", TODO_REFUSALS.ownerField);
    if (!CREATE_FIELDS.has(key))
      return refuse(400, "bad_body", TODO_REFUSALS.badBody);
  }
  const title = textField(body, "title", TITLE_MAX, false);
  if (!title.ok) return title;
  if (!title.value) return refuse(400, "title", TODO_REFUSALS.title);
  const notes = textField(body, "notes", NOTES_MAX, true);
  if (!notes.ok) return notes;
  const where = projectFields(body);
  if (!where.ok) return where;
  const planning = planningFields(body);
  if (!planning.ok) return planning;
  return {
    ok: true,
    fields: {
      title: title.value,
      notes: notes.value ?? "",
      projectId: where.projectId ?? null,
      projectName: where.projectName ?? null,
      machine: where.machine ?? null,
      priority: planning.priority ?? "none",
      due: planning.due ?? null,
    },
  };
}

/** What an update changes on the record */
export interface TodoChanges {
  title?: string;
  notes?: string;
  projectId?: string | null;
  projectName?: string | null;
  machine?: string | null;
  priority?: TodoPriority;
  due?: string | null;
  /** To do's new order: the index the to-do moves to */
  position?: number;
  /** The linked chat asks to close it */
  askToClose?: true;
  /** A chat changed it (shown as "Edited by"); null: the owner did, clear it */
  editedBy: { sessionId: string | null; name: string } | null;
}

/**
 * An update from a request body, or why not. A chat may change the words,
 * the project and the machine of a to-do that hasn't started, add a note to
 * any to-do, and ask to close the one it was started as. It may never set
 * the state, link a chat, or reorder; the owner may do anything but those
 * through here (start, done and reopen have their own routes)
 */
export function planUpdate(
  todo: Pick<Todo, "state" | "notes" | "chat">,
  body: unknown,
  actor: TodoActor
): { ok: true; changes: TodoChanges } | { ok: false; refusal: TodoRefusal } {
  if (!isPlain(body)) return refuse(400, "bad_body", TODO_REFUSALS.badBody);
  const keys = Object.keys(body);
  if (!keys.length) return refuse(400, "bad_body", TODO_REFUSALS.badBody);
  for (const key of keys) {
    if (actor.kind === "agent" && OWNER_FIELDS.has(key))
      return refuse(403, "agent_not_allowed", TODO_REFUSALS.agentField);
    if (actor.kind === "agent" && PLANNING_FIELDS.has(key))
      return refuse(403, "agent_not_allowed", TODO_REFUSALS.ownerField);
    if (!UPDATE_FIELDS.has(key))
      return refuse(400, "bad_body", TODO_REFUSALS.badBody);
  }
  const agent = actor.kind === "agent";
  if (agent && todo.state !== "todo") {
    const allowed = new Set(["appendNote", "askToClose"]);
    if (keys.some((k) => !allowed.has(k)))
      return refuse(403, "started", TODO_REFUSALS.started);
  }
  const changes: TodoChanges = {
    editedBy: agent ? { sessionId: actor.sessionId, name: actor.name } : null,
  };

  if (body.askToClose !== undefined) {
    if (body.askToClose !== true)
      return refuse(400, "bad_body", TODO_REFUSALS.badBody);
    if (
      !agent ||
      todo.state !== "started" ||
      !actor.sessionId ||
      todo.chat?.sessionId !== actor.sessionId
    )
      return refuse(403, "not_yours", TODO_REFUSALS.notYours);
    changes.askToClose = true;
  }

  const title = textField(body, "title", TITLE_MAX, false);
  if (!title.ok) return title;
  if (title.value !== undefined) {
    if (!title.value) return refuse(400, "title", TODO_REFUSALS.title);
    changes.title = title.value;
  }
  const notes = textField(body, "notes", NOTES_MAX, true);
  if (!notes.ok) return notes;
  if (notes.value !== undefined) changes.notes = notes.value;

  const append = textField(body, "appendNote", APPEND_MAX, true);
  if (!append.ok) return append;
  if (append.value !== undefined) {
    if (!append.value) return refuse(400, "bad_body", TODO_REFUSALS.badBody);
    if (notes.value !== undefined)
      return refuse(400, "bad_body", TODO_REFUSALS.badBody);
    const next = appendNote(
      todo.notes,
      append.value,
      agent ? actor.name : null
    );
    if (next.length > NOTES_MAX)
      return refuse(400, "notes_full", TODO_REFUSALS.notesFull);
    changes.notes = next;
  }

  const where = projectFields(body);
  if (!where.ok) return where;
  if (where.projectId !== undefined) changes.projectId = where.projectId;
  if (where.projectName !== undefined) changes.projectName = where.projectName;
  if (where.machine !== undefined) changes.machine = where.machine;

  const planning = planningFields(body);
  if (!planning.ok) return planning;
  if (planning.priority !== undefined) changes.priority = planning.priority;
  if (planning.due !== undefined) changes.due = planning.due;

  if (body.position !== undefined) {
    if (
      typeof body.position !== "number" ||
      !Number.isInteger(body.position) ||
      body.position < 0 ||
      body.position > 100_000
    )
      return refuse(400, "bad_body", TODO_REFUSALS.badBody);
    if (todo.state !== "todo")
      return refuse(
        409,
        "not_todo",
        "Only to-dos waiting in To do are ordered."
      );
    changes.position = body.position;
  }
  return { ok: true, changes };
}

/** A note added under the notes, said to be the chat's when a chat adds it */
export function appendNote(
  notes: string,
  text: string,
  chat: string | null
): string {
  const line = chat ? `${chat}: ${text}` : text;
  return notes ? `${notes}\n\n${line}` : line;
}

/** Why a route only the owner may call refuses an agent or a machine */
export const ownerOnlyRefusal = (): TodoRefusal => ({
  status: 403,
  code: "user_only",
  error: TODO_REFUSALS.ownerOnly,
});

/** Ids in their new order: `id` taken out and put back at `index` */
export function reorder(
  ids: readonly string[],
  id: string,
  index: number
): string[] {
  const rest = ids.filter((x) => x !== id);
  if (rest.length === ids.length) return [...ids];
  const at = Math.max(0, Math.min(rest.length, Math.floor(index)));
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}

/** To do's order: by position, then the oldest first */
export function byPosition<
  T extends Pick<Todo, "position" | "createdAt" | "id">,
>(list: readonly T[]): T[] {
  return [...list].sort(
    (a, b) =>
      a.position - b.position ||
      a.createdAt - b.createdAt ||
      a.id.localeCompare(b.id)
  );
}

/**
 * The exact text a started to-do sends as its chat's first message: the
 * title, then the notes. The project's own first message, when it has one,
 * goes before it, as app/api/sessions does for every new chat
 */
export function firstMessage(
  todo: Pick<Todo, "title" | "notes">,
  projectPrompt?: string | null
): string {
  const own = todo.notes.trim()
    ? `${todo.title.trim()}\n\n${todo.notes.trim()}`
    : todo.title.trim();
  const project = projectPrompt?.trim();
  return project ? `${project}\n\n${own}` : own;
}

/** "Added by you" / "Added by <chat>" */
export function addedLine(todo: Pick<Todo, "createdBy">): string {
  return todo.createdBy.kind === "you"
    ? "Added by you"
    : `Added by ${todo.createdBy.name || "a chat"}`;
}

/** "Edited by <chat>" while a chat's change hasn't been looked over */
export function editedLine(todo: Pick<Todo, "editedBy">): string | null {
  return todo.editedBy ? `Edited by ${todo.editedBy.name || "a chat"}` : null;
}

/** What the board reads of the linked chat */
export interface ChatLook {
  /** False while its machine can't be read (offline, not loaded) */
  known: boolean;
  /** Known, and no longer there */
  gone?: boolean;
  status?: "idle" | "running" | "waiting" | "error" | "dead" | string;
  /** Held by a usage limit */
  limited?: boolean;
  /** The pane's last line, for Working */
  lastLine?: string | null;
  name?: string | null;
  /** Its pull request, from the chat's own record or the Pull requests page */
  pull?: {
    number: number;
    state: "open" | "merged" | "closed";
    failed?: number;
    running?: number;
  } | null;
}

export type TodoTone = "quiet" | "work" | "warn" | "bad" | "ok" | "accent";

export interface TodoLook {
  column: TodoColumn;
  /** The card's state line, plain words */
  line: string;
  tone: TodoTone;
  /** Its chat is stopped at a prompt on screen (a question or a permission) */
  asking?: true;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * Where a to-do shows and what its card says. Stored: To do and Done.
 * Started, it follows its chat: asking or stopped is Needs you, busy is
 * Working, failing checks are Needs you, and a chat that has finished its
 * turn is Review (with its pull request's word when it has one). Done is
 * only ever the owner's: a merged pull request asks, it never closes
 */
export function todoLook(
  todo: Pick<Todo, "state" | "chat" | "closeAsked" | "doneAt">,
  chat: ChatLook | null
): TodoLook {
  if (todo.state === "done")
    return { column: "done", line: "Done by you", tone: "ok" };
  if (todo.state === "todo" || !todo.chat)
    return { column: "todo", line: "No chat yet", tone: "quiet" };
  if (!chat || !chat.known)
    return {
      column: "working",
      line: "Can't see the chat right now",
      tone: "quiet",
    };
  if (chat.gone)
    return { column: "review", line: "The chat was deleted", tone: "quiet" };
  if (chat.status === "waiting")
    return {
      column: "needs",
      line: "Waiting for your answer",
      tone: "warn",
      asking: true,
    };
  if (chat.status === "error")
    return { column: "needs", line: "Stopped with an error", tone: "bad" };
  if (chat.limited)
    return { column: "needs", line: "Hit a usage limit", tone: "warn" };
  if (chat.status === "running")
    return {
      column: "working",
      line: chat.lastLine?.trim() ? cleanText(chat.lastLine, false) : "Working",
      tone: "work",
    };
  const pull = chat.pull;
  if (pull?.state === "open" && (pull.failed ?? 0) > 0)
    return {
      column: "needs",
      line: `PR #${pull.number}: ${plural(pull.failed!, "check")} failed`,
      tone: "bad",
    };
  if (pull?.state === "merged")
    return {
      column: "review",
      line: `PR #${pull.number} merged. Mark done?`,
      tone: "ok",
    };
  if (todo.closeAsked)
    return {
      column: "review",
      line: `${todo.closeAsked.by || "The chat"} asks to close`,
      tone: "accent",
    };
  if (pull?.state === "open")
    return {
      column: "review",
      line:
        (pull.running ?? 0) > 0
          ? `PR #${pull.number}, checks running`
          : `PR #${pull.number} ready`,
      tone: (pull.running ?? 0) > 0 ? "quiet" : "ok",
    };
  return { column: "review", line: "Finished its turn", tone: "accent" };
}

/** The page's subline: "2 need you · 2 working" */
export function todosSubline(counts: Record<TodoColumn, number>): string {
  const parts: string[] = [];
  if (counts.needs)
    parts.push(`${counts.needs} need${counts.needs === 1 ? "s" : ""} you`);
  if (counts.working) parts.push(`${counts.working} working`);
  if (counts.review) parts.push(`${counts.review} to review`);
  if (counts.todo) parts.push(`${counts.todo} to do`);
  return parts.length ? parts.join(" · ") : "Nothing open";
}

/** The sidebar's number: every to-do that isn't done */
export const openCount = (todos: readonly Pick<Todo, "state">[]): number =>
  todos.filter((t) => t.state !== "done").length;

/**
 * The board's columns: To do in its order, the started ones newest first,
 * Done most recently finished first
 */
export function groupByColumn<T extends { todo: Todo; look: TodoLook }>(
  items: readonly T[]
): Record<TodoColumn, T[]> {
  const out: Record<TodoColumn, T[]> = {
    todo: [],
    working: [],
    needs: [],
    review: [],
    done: [],
  };
  for (const item of items) out[item.look.column].push(item);
  const todoOrder = new Map(
    byPosition(out.todo.map((i) => i.todo)).map((t, i) => [t.id, i])
  );
  out.todo.sort(
    (a, b) => todoOrder.get(a.todo.id)! - todoOrder.get(b.todo.id)!
  );
  const started = (i: T) => i.todo.chat?.startedAt ?? i.todo.updatedAt;
  for (const c of ["working", "needs", "review"] as const)
    out[c].sort((a, b) => started(b) - started(a));
  out.done.sort(
    (a, b) =>
      (b.todo.doneAt ?? b.todo.updatedAt) - (a.todo.doneAt ?? a.todo.updatedAt)
  );
  return out;
}

/** Move up or down in To do: the index to send, or null at an end */
export function stepIndex(
  ids: readonly string[],
  id: string,
  step: -1 | 1
): number | null {
  const at = ids.indexOf(id);
  if (at < 0) return null;
  const next = at + step;
  return next < 0 || next >= ids.length ? null : next;
}
