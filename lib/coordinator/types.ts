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
/**
 * A worker on a linked machine that is online but whose chat can't be
 * read stops after this (deleted there, or gone some other way). An
 * offline machine's workers wait for it
 */
export const WORKER_LOST_MS = 10 * 60_000;
/** How often a worker's last good read is written down */
export const SEEN_EVERY_MS = 60_000;

/** What a worker can deliver: a page (a link), a note, or a file */
export type DeliverKind = "page" | "file" | "note";
export const DELIVER_KINDS: readonly DeliverKind[] = ["page", "file", "note"];
/** Delivered items one plan holds, every version counted */
export const DELIVERED_MAX = 200;
/** Versions of one item (the same title from the same task) */
export const VERSIONS_MAX = 20;
export const NOTE_MAX = 4000;
export const URL_MAX = 2000;
/** One delivered file */
export const FILE_MAX = 25 * 1024 * 1024;
/** Files (every version counted) one task may deliver */
export const FILES_PER_TASK = 20;
/** A delivered file's copy is kept this long, then swept */
export const FILE_KEEP_MS = 14 * 24 * 60 * 60 * 1000;
export const FILE_PATH_MAX = 1000;
/** Answers shown under Needs you: the last day's */
export const ANSWERED_MS = 24 * 60 * 60 * 1000;
/** Answers are forgotten after this */
export const ANSWERS_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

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
  /** The last time its worker chat could be read (written once a minute) */
  seenAt: number | null;
  /**
   * Its own git worktree: true always, false never, null decided when it
   * starts (yes on this server when the project is a git repository and it
   * can run beside another task)
   */
  isolate: boolean | null;
  /** The worktree and branch its worker was given, once it started */
  worktree: { branch: string; path: string } | null;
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

/** How a delivered file is shown: a picture, text, or only downloaded */
export type FileShow = "image" | "text" | "other";

/** A delivered file, as the page sees it */
export interface DeliveredFile {
  /** The name it downloads as */
  name: string;
  /** Where it was in the worker's folder */
  path: string;
  size: number;
  show: FileShow;
  /** Its copy is gone (swept after 14 days) */
  gone: boolean;
}

/** One version a worker sent with the deliver tool */
export interface DeliveredVersion {
  id: string;
  version: number;
  /** A page's link */
  url: string | null;
  /** A note's text */
  note: string | null;
  /** A file */
  file: DeliveredFile | null;
  createdAt: number;
}

/**
 * What the plan's workers delivered (the Library): a page they published
 * (Mocks, from: "mock"), or an item they sent with the deliver tool (from:
 * "worker"), the same title from the same task being its next version
 */
export interface Delivered {
  /** Unique in the plan: "mock:<url>" or "item:<task id>:<title key>" */
  key: string;
  from: "mock" | "worker";
  kind: DeliverKind;
  /** The newest version's link (a page) */
  url: string | null;
  /** The newest version's text (a note) */
  note: string | null;
  /** The newest version's file */
  file: DeliveredFile | null;
  title: string;
  versions: number;
  sessionId: string;
  taskId: string;
  updatedAt: number;
  /** A worker's item: its newest version's id (what Remove names) */
  itemId: string | null;
  /** A worker's item: the versions before the newest, newest first */
  earlier: DeliveredVersion[];
}

/** GET /api/coordinator */
export interface PlansResponse {
  plans: Plan[];
}

/** One answer the owner gave a worker from the Work panel */
export interface Answered {
  id: string;
  taskId: string;
  /** What was asked, in one line */
  question: string;
  /** The option chosen */
  choice: string;
  at: number;
}

/** GET /api/coordinator/[id] */
export interface PlanResponse {
  plan: Plan;
  delivered: Delivered[];
  /** The last day's answers, newest first */
  answered: Answered[];
}

/** A worktree kept after its plan was deleted, because it held work */
export interface KeptWorktree {
  id: string;
  planTitle: string;
  taskTitle: string;
  branch: string;
  path: string;
  /** Why it was kept */
  why: string | null;
  createdAt: number;
}

/** GET /api/coordinator/worktrees */
export interface KeptWorktreesResponse {
  worktrees: KeptWorktree[];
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
  /** Its own git worktree: true, false, or null to decide when it starts */
  isolate: boolean | null;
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
  workersOnly:
    "Only a plan's worker chat delivers, for its own task, with the deliver tool.",
  notStarted: "This task hasn't started, so there's nothing to deliver yet.",
  fileOutside:
    "Deliver a file from your own working folder: a path inside it, not a link out of it.",
  fileMissing: "There's no such file in your working folder.",
  fileTooBig: `A delivered file is at most ${FILE_MAX / (1024 * 1024)} MB.`,
  tooManyFiles: `One task delivers at most ${FILES_PER_TASK} files, every version counted.`,
  fileGone: "That file's copy was removed after 14 days.",
  worktreeGone: "There's no such kept worktree.",
  tooManyDelivered: `A plan holds at most ${DELIVERED_MAX} delivered items. Ask the owner to remove some.`,
  tooManyVersions: `One item keeps at most ${VERSIONS_MAX} versions. Give the new one another title.`,
  itemGone: "There's no such delivered item in this plan.",
} as const;
