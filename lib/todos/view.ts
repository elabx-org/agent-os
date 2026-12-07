/**
 * Labs' To-dos, how the page reads them: numbers, due days in plain words,
 * the page's filters and orders, a to-do's timeline and what Now shows.
 * Pure and client-safe: the page, Now, Find and the tests share it.
 */

import {
  PRIORITY_LABEL,
  TODO_COLUMNS,
  TODO_PRIORITIES,
  type Todo,
  type TodoColumn,
  type TodoEvent,
  type TodoPriority,
} from "./types";
import type { TodoLook } from "./rules";

/**
 * The project a number counts in: the project's name, any case (a chat
 * names a project by name, the owner's page by id with its name), or none
 */
export function numberScope(todo: Pick<Todo, "projectName">): string {
  return (todo.projectName ?? "").trim().toLowerCase();
}

/** "#12" */
export const todoRef = (todo: Pick<Todo, "number">): string =>
  todo.number > 0 ? `#${todo.number}` : "";

/** "#12" or "12" as Find takes it; null when the query isn't a number */
export function refNumber(query: string): number | null {
  const m = /^#?(\d{1,6})$/.exec(query.trim());
  return m ? Number(m[1]) : null;
}

// ---------------------------------------------------------------- due days

/** A local calendar day, "YYYY-MM-DD" */
export function dayOf(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const dayNumber = (day: string): number => {
  const [y, m, d] = day.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
};

/** Days from `today` to `due`: -1 yesterday, 0 today, 1 tomorrow */
export function daysUntil(due: string, today: string): number {
  return dayNumber(due) - dayNumber(today);
}

const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** A done to-do's due day is history: never overdue */
export function isOverdue(
  todo: Pick<Todo, "due" | "state">,
  today: string
): boolean {
  return !!todo.due && todo.state !== "done" && daysUntil(todo.due, today) < 0;
}

/**
 * The due day in plain words: "Due today", "Due tomorrow", "Due
 * yesterday", "Due 3 days ago", "Due Friday" (this week), "Due 12 Mar"
 * (with the year when it isn't this one)
 */
export function dueWords(due: string, today: string): string {
  const n = daysUntil(due, today);
  if (n === 0) return "Due today";
  if (n === 1) return "Due tomorrow";
  if (n === -1) return "Due yesterday";
  if (n < 0) return `Due ${-n} days ago`;
  const [y, m, d] = due.split("-").map(Number);
  if (n < 7)
    return `Due ${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}`;
  const year = Number(today.slice(0, 4));
  return `Due ${d} ${MONTHS[m - 1]}${y !== year ? ` ${y}` : ""}`;
}

export type DueTone = "bad" | "warn" | "quiet";

/** Overdue red, due today amber, the rest quiet */
export function dueTone(
  todo: Pick<Todo, "due" | "state">,
  today: string
): DueTone {
  if (!todo.due || todo.state === "done") return "quiet";
  const n = daysUntil(todo.due, today);
  return n < 0 ? "bad" : n === 0 ? "warn" : "quiet";
}

// ------------------------------------------------------- filters and sorts

export type DueFilter = "any" | "overdue" | "week" | "none";
export type TodoSort = "order" | "priority" | "due" | "newest" | "number";

export interface TodoFilters {
  /** A project's name ("" every project, NO_PROJECT none) */
  project: string;
  /** A board column, or "all" */
  state: TodoColumn | "all";
  /** "any", or one priority */
  priority: TodoPriority | "any";
  due: DueFilter;
  text: string;
  sort: TodoSort;
}

export const NO_PROJECT = "\u0000none";

export const DEFAULT_FILTERS: TodoFilters = {
  project: "",
  state: "all",
  priority: "any",
  due: "any",
  text: "",
  sort: "order",
};

export const SORT_LABEL: Record<TodoSort, string> = {
  order: "Your order",
  priority: "Priority",
  due: "Due date",
  newest: "Newest",
  number: "Number",
};

export const DUE_LABEL: Record<DueFilter, string> = {
  any: "Any due date",
  overdue: "Overdue",
  week: "Due this week",
  none: "No due date",
};

const SORTS = Object.keys(SORT_LABEL) as TodoSort[];
const DUES = Object.keys(DUE_LABEL) as DueFilter[];

/** Filters read back from storage: anything unknown falls back */
export function parseFilters(raw: unknown): TodoFilters {
  const o =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const str = (v: unknown, max: number) =>
    typeof v === "string" ? v.slice(0, max) : "";
  return {
    project: str(o.project, 200),
    state:
      o.state === "all" || TODO_COLUMNS.includes(o.state as TodoColumn)
        ? (o.state as TodoColumn | "all")
        : "all",
    priority:
      o.priority === "any" ||
      TODO_PRIORITIES.includes(o.priority as TodoPriority)
        ? (o.priority as TodoPriority | "any")
        : "any",
    due: DUES.includes(o.due as DueFilter) ? (o.due as DueFilter) : "any",
    text: str(o.text, 200),
    sort: SORTS.includes(o.sort as TodoSort) ? (o.sort as TodoSort) : "order",
  };
}

/** How many filters narrow the list (the sort and "every" don't count) */
export function activeFilters(f: TodoFilters): number {
  return (
    (f.project ? 1 : 0) +
    (f.state !== "all" ? 1 : 0) +
    (f.priority !== "any" ? 1 : 0) +
    (f.due !== "any" ? 1 : 0) +
    (f.text.trim() ? 1 : 0)
  );
}

const fold = (s: string) =>
  s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Due within the next seven days, today included (not overdue) */
function dueThisWeek(due: string | null, today: string): boolean {
  if (!due) return false;
  const n = daysUntil(due, today);
  return n >= 0 && n < 7;
}

/** Does a to-do pass the filters (the sort aside)? */
export function passes(
  item: { todo: Todo; look: Pick<TodoLook, "column"> },
  f: TodoFilters,
  today: string
): boolean {
  const t = item.todo;
  if (f.project === NO_PROJECT) {
    if (t.projectName) return false;
  } else if (f.project && numberScope(t) !== f.project.trim().toLowerCase())
    return false;
  if (f.state !== "all" && item.look.column !== f.state) return false;
  if (f.priority !== "any" && t.priority !== f.priority) return false;
  if (f.due === "overdue" && !isOverdue(t, today)) return false;
  if (f.due === "week" && !dueThisWeek(t.due, today)) return false;
  if (f.due === "none" && t.due) return false;
  const q = f.text.trim();
  if (q) {
    const n = refNumber(q);
    if (n !== null) {
      if (t.number !== n) return false;
    } else {
      const hay = fold([t.title, t.notes, t.projectName ?? ""].join("\n"));
      if (
        !fold(q)
          .split(/\s+/)
          .every((w) => hay.includes(w))
      )
        return false;
    }
  }
  return true;
}

export function filterTodos<
  T extends { todo: Todo; look: Pick<TodoLook, "column"> },
>(items: readonly T[], f: TodoFilters, today: string): T[] {
  return items.filter((i) => passes(i, f, today));
}

const RANK: Record<TodoPriority, number> = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
  none: 4,
};

/** No due date sorts after every date */
const dueKey = (due: string | null) => (due ? dayNumber(due) : Infinity);

/**
 * The list in the chosen order; "order" keeps the order given (the board's
 * own). Priority: urgent first, then the sooner due. Due: the soonest
 * (overdue first), none last, then priority. Ties: the newest first
 */
export function sortTodos<T extends { todo: Todo }>(
  items: readonly T[],
  sort: TodoSort
): T[] {
  if (sort === "order") return [...items];
  const out = items.map((item, at) => ({ item, at }));
  const newer = (a: Todo, b: Todo) => b.createdAt - a.createdAt;
  out.sort((x, y) => {
    const a = x.item.todo;
    const b = y.item.todo;
    let d = 0;
    if (sort === "priority")
      d = RANK[a.priority] - RANK[b.priority] || dueKey(a.due) - dueKey(b.due);
    else if (sort === "due")
      d = dueKey(a.due) - dueKey(b.due) || RANK[a.priority] - RANK[b.priority];
    else if (sort === "number")
      d = numberScope(a).localeCompare(numberScope(b)) || a.number - b.number;
    if (Number.isNaN(d)) d = 0;
    return d || newer(a, b) || x.at - y.at;
  });
  return out.map((x) => x.item);
}

// ----------------------------------------------------------------- timeline

const FIELD_WORDS: Record<string, string> = {
  title: "the title",
  notes: "the notes",
  project: "the project",
  machine: "the machine",
  priority: "the priority",
  due: "the due date",
};

/** "the title and the notes" from the fields an edit changed */
export function changedWords(fields: readonly string[]): string {
  const words = fields.map((f) => FIELD_WORDS[f] ?? f);
  if (words.length <= 1) return words[0] ?? "it";
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** One timeline line in plain words */
export function eventWords(e: TodoEvent): string {
  const who = e.by === "you" ? "You" : e.by || "A chat";
  switch (e.kind) {
    case "created":
      return e.by === "you" ? "You added it" : `${who} added it`;
    case "edited":
      return `${who} changed ${e.detail || "it"}`;
    case "started":
      return e.detail ? `You started it as ${e.detail}` : "You started it";
    case "asked":
      return e.detail ? `The chat asked: ${e.detail}` : "The chat asked you";
    case "answered":
      return e.detail ? `${who} answered: ${e.detail}` : `${who} answered`;
    case "close_asked":
      return `${who} asked to close it`;
    case "done":
      return "You marked it done";
    case "reopened":
      return "You reopened it";
  }
}

/**
 * The timeline, oldest first: the stored events, and for a to-do from
 * before they were kept, what its record still says (added, the last
 * chat's edit, started, asked to close, done)
 */
export function timeline(
  todo: Todo,
  events: readonly TodoEvent[]
): TodoEvent[] {
  const has = new Set(events.map((e) => e.kind));
  const derived: TodoEvent[] = [];
  const add = (e: Omit<TodoEvent, "derived">) =>
    derived.push({ ...e, derived: true });
  if (!has.has("created"))
    add({
      kind: "created",
      at: todo.createdAt,
      by: todo.createdBy.kind === "you" ? "you" : todo.createdBy.name,
      detail: null,
    });
  if (todo.editedBy && !has.has("edited"))
    add({
      kind: "edited",
      at: todo.editedBy.at,
      by: todo.editedBy.name,
      detail: null,
    });
  if (todo.chat && !has.has("started"))
    add({
      kind: "started",
      at: todo.chat.startedAt,
      by: "you",
      detail: todo.chat.name,
    });
  if (todo.closeAsked && !has.has("close_asked"))
    add({
      kind: "close_asked",
      at: todo.closeAsked.at,
      by: todo.closeAsked.by,
      detail: null,
    });
  if (todo.doneAt && todo.state === "done" && !has.has("done"))
    add({ kind: "done", at: todo.doneAt, by: "you", detail: null });
  return [...events, ...derived]
    .map((e, i) => ({ e, i }))
    .sort((a, b) => a.e.at - b.e.at || a.i - b.i)
    .map((x) => x.e);
}

// ---------------------------------------------------------------------- Now

export type NowTodoReason = "needs" | "overdue" | "working";

export interface NowTodo<T> {
  item: T;
  reason: NowTodoReason;
}

/**
 * What Now lists of the to-dos: those waiting for the owner (Needs you),
 * then the overdue ones, then those in progress (Working). Each once,
 * under its first reason; done ones never
 */
export function nowTodos<T extends { todo: Todo; look: TodoLook }>(
  items: readonly T[],
  today: string
): NowTodo<T>[] {
  const needs: NowTodo<T>[] = [];
  const overdue: NowTodo<T>[] = [];
  const working: NowTodo<T>[] = [];
  for (const item of items) {
    if (item.todo.state === "done") continue;
    if (item.look.column === "needs") needs.push({ item, reason: "needs" });
    else if (isOverdue(item.todo, today))
      overdue.push({ item, reason: "overdue" });
    else if (item.look.column === "working")
      working.push({ item, reason: "working" });
  }
  const started = (t: Todo) => t.chat?.startedAt ?? t.updatedAt;
  needs.sort((a, b) => started(b.item.todo) - started(a.item.todo));
  overdue.sort(
    (a, b) =>
      dueKey(a.item.todo.due) - dueKey(b.item.todo.due) ||
      RANK[a.item.todo.priority] - RANK[b.item.todo.priority]
  );
  working.sort((a, b) => started(b.item.todo) - started(a.item.todo));
  return [...needs, ...overdue, ...working];
}

/** A Now row's second line */
export function nowTodoLine(
  row: NowTodo<{ todo: Todo; look: TodoLook }>,
  today: string
): string {
  const { todo, look } = row.item;
  const parts: string[] = [];
  if (row.reason === "overdue" && todo.due)
    parts.push(dueWords(todo.due, today));
  else parts.push(look.line);
  if (todo.projectName) parts.push(todo.projectName);
  return parts.join(" · ");
}

/** The words for a priority chip; null for none */
export const priorityWord = (p: TodoPriority): string | null =>
  p === "none" ? null : PRIORITY_LABEL[p];
