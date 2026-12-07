/**
 * Labs' To-dos: the shapes the routes, the MCP tools and the page share.
 * Pure: no server imports.
 */

/** What is stored. Working, Needs you and Review come from the chat */
export type TodoState = "todo" | "started" | "done";

/** The board's columns, in the board's order */
export type TodoColumn = "todo" | "working" | "needs" | "review" | "done";

export const TODO_COLUMNS: readonly TodoColumn[] = [
  "todo",
  "working",
  "needs",
  "review",
  "done",
];

export const COLUMN_LABEL: Record<TodoColumn, string> = {
  todo: "To do",
  working: "Working",
  needs: "Needs you",
  review: "Review",
  done: "Done",
};

/** How much it matters; "none" until the owner says */
export type TodoPriority = "none" | "low" | "medium" | "high" | "urgent";

export const TODO_PRIORITIES: readonly TodoPriority[] = [
  "none",
  "low",
  "medium",
  "high",
  "urgent",
];

export const PRIORITY_LABEL: Record<TodoPriority, string> = {
  none: "No priority",
  low: "Low",
  medium: "Medium",
  high: "High",
  urgent: "Urgent",
};

/** Where a to-do's chat runs: this server, or a linked machine's id */
export const HERE = "hub";

export const TITLE_MAX = 200;
export const NOTES_MAX = 4000;
/** What one appended note may add */
export const APPEND_MAX = 1000;
/** A chat's or a project's name as kept on the record */
export const NAME_MAX = 120;
/** The largest body any to-do route takes */
export const BODY_MAX = 16 * 1024;
/** How many to-dos one server keeps (done ones count) */
export const TODOS_MAX = 2000;

/** GET /api/todos: one to-do as the page and the tools read it */
export interface Todo {
  id: string;
  /** Short and stable within its project ("#12"); a new one if it moves */
  number: number;
  title: string;
  notes: string;
  projectId: string | null;
  projectName: string | null;
  /** Where it should run: "hub", a machine's id, or null (anywhere) */
  machine: string | null;
  state: TodoState;
  priority: TodoPriority;
  /** The day it is due, "YYYY-MM-DD" (the owner's calendar), or null */
  due: string | null;
  /** Who added it */
  createdBy:
    | { kind: "you" }
    | { kind: "chat"; sessionId: string | null; name: string };
  /** The last chat that changed it, until the owner edits it */
  editedBy: { sessionId: string | null; name: string; at: number } | null;
  /** The chat it was started as */
  chat: {
    sessionId: string;
    /** "hub" or the linked machine's id */
    target: string;
    name: string | null;
    startedAt: number;
  } | null;
  doneAt: number | null;
  /** The linked chat said it is finished; the owner decides */
  closeAsked: { at: number; by: string } | null;
  position: number;
  createdAt: number;
  updatedAt: number;
}

export interface TodosResponse {
  todos: Todo[];
}

/** What happened to a to-do, as its timeline keeps it */
export type TodoEventKind =
  | "created"
  | "edited"
  | "started"
  | "asked"
  | "answered"
  | "close_asked"
  | "done"
  | "reopened";

export interface TodoEvent {
  kind: TodoEventKind;
  at: number;
  /** Who: "you", or a chat's name */
  by: string;
  /** Plain words: the fields changed, the chat, the question, the answer */
  detail: string | null;
  /** Read off the record, not stored (older to-dos) */
  derived?: true;
}

/** GET /api/todos/[id] */
export interface TodoResponse {
  todo: Todo;
  timeline: TodoEvent[];
}

/** Who is asking: the owner's page, or a chat through the MCP tools */
export type TodoActor =
  | { kind: "owner" }
  | { kind: "agent"; sessionId: string | null; name: string };

/** A refusal the routes send as { error, code } */
export interface TodoRefusal {
  status: number;
  code: string;
  error: string;
}

export const TODO_REFUSALS = {
  ownerOnly:
    "Only you can start, finish, reopen or delete a to-do, in AgentOS.",
  agentField:
    "Chats can add to-dos and change their words, never their state or their chat. Only the user starts, finishes or deletes one.",
  started:
    "This to-do has started: a chat can only add a note to it (append_note).",
  notYours: "Only the chat this to-do was started as can ask to close it.",
  title: "A to-do needs a title.",
  tooLong: "That is too long for a to-do.",
  notesFull: "The to-do's notes are full.",
  notTodo: "It has started already.",
  gone: "There's no such to-do.",
  tooMany: "There are too many to-dos. Delete some done ones first.",
  badBody: "That isn't a to-do change this server understands.",
  ownerField: "Only you set a to-do's priority and due date.",
} as const;
