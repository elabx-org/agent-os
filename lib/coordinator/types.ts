/**
 * Labs' Coordinator chats: the shapes the routes, the runner, the MCP
 * tools and the page share. Pure: no server imports.
 *
 * One chat (the coordinator) plans work as a list of tasks. The server
 * hands each task to a worker chat on this server or a linked machine, a
 * few at a time (slots), and the owner answers every worker's question:
 * workers and the coordinator never can.
 */

/** Where a task's worker runs: this server, or a linked machine's id */
export const HERE = "hub";

/**
 * A task's state. queued: waits for a slot (and the tasks it follows);
 * working: its worker chat is on it; needs_you: its worker is waiting for
 * the owner (a permission request or a question); done: its worker
 * finished its turn after the task; stopped: its worker went away, or it
 * couldn't start (why says which)
 */
export type TaskState = "queued" | "working" | "needs_you" | "done" | "stopped";

export const TASK_STATES: readonly TaskState[] = [
  "queued",
  "working",
  "needs_you",
  "done",
  "stopped",
];

/** The Work panel's groups, in its order */
export const TASK_GROUPS: readonly TaskState[] = [
  "needs_you",
  "working",
  "queued",
  "done",
  "stopped",
];

export const TASK_LABEL: Record<TaskState, string> = {
  queued: "Queued",
  working: "Working",
  needs_you: "Needs you",
  done: "Done",
  stopped: "Stopped",
};

/**
 * A plan's state. running: tasks start as slots free up (unless paused);
 * done: every task is done; stopped: the owner stopped it, or its
 * coordinator chat went away. Neither of the last two starts anything
 */
export type PlanState = "running" | "done" | "stopped";

export const PLAN_STATES: readonly PlanState[] = ["running", "done", "stopped"];

/** Tasks in one plan, done ones included */
export const TASKS_MAX = 20;
export const SLOTS_MIN = 1;
export const SLOTS_MAX = 4;
export const SLOTS_DEFAULT = 2;
/** Workers one plan may start in all, restarts included */
export const STARTS_MAX = 40;
/** Running plans on one server */
export const LIVE_PLANS_MAX = 10;
/** Worker chats working at once across every plan */
export const WORKERS_MAX = 8;

export const TITLE_MAX = 120;
export const TASK_TEXT_MAX = 4000;
export const LINE_MAX = 200;
export const RESULT_MAX = 600;
export const NAME_MAX = 120;
/** The largest body any coordinator route takes */
export const BODY_MAX = 64 * 1024;

/** A worker's first turn ending this soon after it started isn't trusted */
export const DONE_GRACE_MS = 15_000;
/** A claimed start that never named its chat is given up after this */
export const START_LOST_MS = 3 * 60_000;

/** One task as the page and the tools read it */
export interface PlanTask {
  id: string;
  planId: string;
  /** 0-based, the plan's order */
  position: number;
  title: string;
  /** What the worker chat is told to do */
  text: string;
  /** null: this server; else a linked machine's id */
  machine: string | null;
  /** The ids of the tasks that must be done before it starts */
  dependsOn: string[];
  state: TaskState;
  /** The worker chat, once started */
  worker: { sessionId: string; name: string | null } | null;
  /** What it is doing or waiting for, or why it stopped */
  line: string | null;
  /** What it delivered: its worker's last words, or the coordinator's */
  result: string | null;
  startedAt: number | null;
  endedAt: number | null;
  /** When it came into this state */
  stateAt: number;
  updatedAt: number;
}

export interface Plan {
  id: string;
  /** The coordinator chat (on this server) */
  sessionId: string;
  projectId: string | null;
  title: string;
  slots: number;
  paused: boolean;
  state: PlanState;
  /** Why it stopped, or why nothing starts */
  why: string | null;
  /** Workers started so far */
  starts: number;
  createdAt: number;
  updatedAt: number;
  tasks: PlanTask[];
}

/** A page a worker chat published (Mocks): the start of the Library */
export interface Delivered {
  url: string;
  title: string;
  versions: number;
  sessionId: string;
  taskId: string;
  updatedAt: number;
}

/** GET /api/coordinator */
export interface PlansResponse {
  plans: Plan[];
}

/** GET /api/coordinator/[id] */
export interface PlanResponse {
  plan: Plan;
  delivered: Delivered[];
}

/** Who is asking: the owner's page, or a chat through the MCP tools */
export type CoordActor =
  | { kind: "owner" }
  | { kind: "agent"; sessionId: string | null };

export interface CoordRefusal {
  status: number;
  code: string;
  error: string;
}

/** One task as plan_work and add_task send it */
export interface TaskInput {
  title: string;
  text: string;
  machine: string | null;
  /** Ids of tasks already in the plan, or 1-based places in this list */
  after: (string | number)[];
}

export const COORD_REFUSALS = {
  badBody: "That isn't a plan AgentOS can read.",
  gone: "There's no such plan.",
  taskGone: "There's no such task in this plan.",
  notYours: "Only the chat that made this plan, or the owner, can change it.",
  ownerOnly:
    "Only the owner can do that, in AgentOS. Chats can plan and change tasks, never pause, stop, delete or change slots.",
  noChat: "That chat isn't on this server.",
  tooManyTasks: `A plan holds at most ${TASKS_MAX} tasks.`,
  tooManyPlans: `At most ${LIVE_PLANS_MAX} plans can run at once. Stop or delete one first.`,
  inFlight:
    "Some tasks are still working or waiting for the owner. Change them with update_task and add_task, or wait until they finish.",
  ended: "This plan has ended. Make a new one.",
  machine:
    "Pick this server or a linked machine that lets chats here start sessions there (Settings, Machines).",
  notQueued: "Only a queued task can be changed that way.",
} as const;
