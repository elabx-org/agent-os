/**
 * Labs' Coordinator chats: the rules, pure. What a plan and its tasks may
 * hold, what a chat and the owner may change, a task's state from its
 * worker chat's live state, and which queued tasks start next given the
 * slots, the order, the tasks each one follows, pause and the limits.
 */

import { cleanText } from "@/lib/todos/rules";
import type { MachineCheck } from "@/lib/automations/runner";
import { sentences } from "@/lib/reply-context";
import {
  COORD_REFUSALS,
  DELIVERED_MAX,
  FILE_PATH_MAX,
  DONE_GRACE_MS,
  HERE,
  LINE_MAX,
  NAME_MAX,
  NOTE_MAX,
  RESULT_MAX,
  SLOTS_DEFAULT,
  SLOTS_MAX,
  SLOTS_MIN,
  START_LOST_MS,
  STARTS_MAX,
  TASK_TEXT_MAX,
  TASKS_MAX,
  TITLE_MAX,
  URL_MAX,
  VERSIONS_MAX,
  WORKER_LOST_MS,
  WORKERS_MAX,
  type CoordActor,
  type CoordRefusal,
  type Delivered,
  type DeliveredFile,
  type DeliverKind,
  type FileShow,
  type Plan,
  type PlanTask,
  type TaskInput,
  type TaskState,
} from "./types";

export type { MachineCheck };

type Result<T> = { ok: true; value: T } | { ok: false; refusal: CoordRefusal };

const refuse = <T>(status: number, code: string, error: string): Result<T> => ({
  ok: false,
  refusal: { status, code, error },
});

const bad = <T>(error: string = COORD_REFUSALS.badBody): Result<T> =>
  refuse<T>(400, "bad_body", error);

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** One line, capped with an ellipsis */
export function clip(value: string, max: number): string {
  const text = cleanText(value, false);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** A title: one line, 1 to TITLE_MAX characters */
function titleOf(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const text = cleanText(v, false);
  return text && text.length <= TITLE_MAX ? text : null;
}

/** A task's text: many lines, 1 to TASK_TEXT_MAX characters */
function taskTextOf(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const text = cleanText(v, true);
  return text && text.length <= TASK_TEXT_MAX ? text : null;
}

/** null or "hub" is this server; else a linked machine's id */
function machineOf(v: unknown): { ok: true; value: string | null } | null {
  if (v === undefined || v === null || v === "" || v === HERE)
    return { ok: true, value: null };
  if (typeof v === "string" && /^m_[0-9a-f]{12}$/.test(v))
    return { ok: true, value: v };
  return null;
}

export function slotsOf(v: unknown): number | null {
  return typeof v === "number" &&
    Number.isInteger(v) &&
    v >= SLOTS_MIN &&
    v <= SLOTS_MAX
    ? v
    : null;
}

/** One task as sent: title, text, machine, after */
export function taskInputOf(v: unknown): Result<TaskInput> {
  if (!isObject(v)) return bad();
  const title = titleOf(v.title);
  if (!title)
    return bad(`Each task needs a title of 1 to ${TITLE_MAX} characters.`);
  const text = v.text === undefined ? title : taskTextOf(v.text);
  if (!text)
    return bad(
      `A task's text is what its worker is told: 1 to ${TASK_TEXT_MAX} characters.`
    );
  const machine = machineOf(v.machine);
  if (!machine) return bad(COORD_REFUSALS.machine);
  let after: (string | number)[] = [];
  if (v.after !== undefined && v.after !== null) {
    if (!Array.isArray(v.after) || v.after.length > TASKS_MAX) return bad();
    for (const a of v.after) {
      if (typeof a === "number" && Number.isInteger(a) && a >= 1) after.push(a);
      else if (typeof a === "string" && /^task_[0-9a-f]{12}$/.test(a))
        after.push(a);
      else return bad("after lists the tasks it follows: ids or numbers.");
    }
    after = [...new Set(after)];
  }
  if (
    v.isolate !== undefined &&
    v.isolate !== null &&
    typeof v.isolate !== "boolean"
  )
    return bad("isolate is true or false.");
  const isolate = typeof v.isolate === "boolean" ? v.isolate : null;
  return {
    ok: true,
    value: { title, text, machine: machine.value, after, isolate },
  };
}

/** A task ready to be stored: its place and the places it follows */
export interface NewTask {
  title: string;
  text: string;
  machine: string | null;
  /** Ids of tasks already in the plan */
  dependsOnIds: string[];
  /** 0-based places in the same new list */
  dependsOnNew: number[];
  /** Its own git worktree: true, false, or null (decided when it starts) */
  isolate: boolean | null;
}

/**
 * A list of tasks: plan_work's whole plan, or add_task's new ones after
 * `existing`. A task follows only tasks above it, so there is never a loop:
 * a number is a 1-based place in the whole plan (existing tasks first), an
 * id one of the plan's tasks
 */
export function tasksOf(
  list: unknown,
  existing: readonly Pick<PlanTask, "id">[] = []
): Result<NewTask[]> {
  if (!Array.isArray(list) || list.length === 0)
    return bad("A plan needs at least one task.");
  if (existing.length + list.length > TASKS_MAX)
    return refuse(409, "too_many", COORD_REFUSALS.tooManyTasks);
  const out: NewTask[] = [];
  for (let i = 0; i < list.length; i++) {
    const read = taskInputOf(list[i]);
    if (!read.ok) return read;
    const place = existing.length + i; // 0-based in the whole plan
    const ids: string[] = [];
    const fresh: number[] = [];
    for (const a of read.value.after) {
      if (typeof a === "number") {
        const at = a - 1;
        if (at >= place)
          return bad(
            `Task ${place + 1} can only follow tasks above it in the plan.`
          );
        if (at < existing.length) ids.push(existing[at].id);
        else fresh.push(at - existing.length);
      } else {
        if (!existing.some((t) => t.id === a))
          return bad(COORD_REFUSALS.taskGone);
        ids.push(a);
      }
    }
    out.push({
      title: read.value.title,
      text: read.value.text,
      machine: read.value.machine,
      dependsOnIds: [...new Set(ids)],
      dependsOnNew: [...new Set(fresh)],
      isolate: read.value.isolate,
    });
  }
  return { ok: true, value: out };
}

export interface PlanCreate {
  /** The coordinator chat */
  sessionId: string;
  title: string;
  slots: number;
  tasks: NewTask[];
}

/**
 * POST /api/coordinator: { title, tasks, sessionId? (the owner's), slots?
 * (the owner's) }. A chat plans for itself only, at the usual slots
 */
export function planCreate(
  body: unknown,
  actor: CoordActor
): Result<PlanCreate> {
  if (!isObject(body)) return bad();
  const title = titleOf(body.title);
  if (!title)
    return bad(`A plan needs a title of 1 to ${TITLE_MAX} characters.`);
  let sessionId: string | null;
  let slots = SLOTS_DEFAULT;
  if (actor.kind === "agent") {
    if (!actor.sessionId) return refuse(403, "no_chat", COORD_REFUSALS.noChat);
    if (body.sessionId !== undefined && body.sessionId !== actor.sessionId)
      return refuse(403, "not_yours", COORD_REFUSALS.notYours);
    if (body.slots !== undefined)
      return refuse(403, "owner_only", COORD_REFUSALS.ownerOnly);
    sessionId = actor.sessionId;
  } else {
    sessionId =
      typeof body.sessionId === "string" && /^[\w-]{1,64}$/.test(body.sessionId)
        ? body.sessionId
        : null;
    if (!sessionId) return bad("Name the coordinator chat (sessionId).");
    if (body.slots !== undefined) {
      const s = slotsOf(body.slots);
      if (s === null)
        return bad(`Slots are ${SLOTS_MIN} to ${SLOTS_MAX} at a time.`);
      slots = s;
    }
  }
  const tasks = tasksOf(body.tasks);
  if (!tasks.ok) return tasks;
  return { ok: true, value: { sessionId, title, slots, tasks: tasks.value } };
}

/** Whether the caller may change this plan at all */
export function mayChange(plan: Pick<Plan, "sessionId">, actor: CoordActor) {
  return actor.kind === "owner" || actor.sessionId === plan.sessionId;
}

export type PlanAction = "pause" | "resume" | "stop";

export interface PlanPatch {
  title?: string;
  slots?: number;
  action?: PlanAction;
}

/**
 * PATCH /api/coordinator/[id]: { title?, slots?, action? }. Pause, resume,
 * stop and slots are the owner's alone; the plan's own chat may retitle it
 */
export function planPatch(body: unknown, actor: CoordActor): Result<PlanPatch> {
  if (!isObject(body)) return bad();
  const out: PlanPatch = {};
  if (body.title !== undefined) {
    const title = titleOf(body.title);
    if (!title) return bad(`A title is 1 to ${TITLE_MAX} characters.`);
    out.title = title;
  }
  if (body.slots !== undefined || body.action !== undefined) {
    if (actor.kind !== "owner")
      return refuse(403, "owner_only", COORD_REFUSALS.ownerOnly);
  }
  if (body.slots !== undefined) {
    const s = slotsOf(body.slots);
    if (s === null)
      return bad(`Slots are ${SLOTS_MIN} to ${SLOTS_MAX} at a time.`);
    out.slots = s;
  }
  if (body.action !== undefined) {
    if (
      body.action !== "pause" &&
      body.action !== "resume" &&
      body.action !== "stop"
    )
      return bad();
    out.action = body.action;
  }
  if (Object.keys(out).length === 0) return bad();
  return { ok: true, value: out };
}

export interface TaskPatch {
  title?: string;
  text?: string;
  machine?: string | null;
  dependsOn?: string[];
  isolate?: boolean | null;
  /** queued: try it again; done: the coordinator (or owner) says it is */
  state?: "queued" | "done";
  result?: string;
  remove?: true;
}

/**
 * PATCH .../tasks/[taskId]: what a chat or the owner may change. Its
 * title, text, machine and the tasks it follows only while it is queued;
 * done for one that started (with a result); queued again for one that
 * stopped; removed while queued or stopped
 */
export function taskPatch(
  body: unknown,
  task: PlanTask,
  tasks: readonly PlanTask[]
): Result<TaskPatch> {
  if (!isObject(body)) return bad();
  const out: TaskPatch = {};
  const editing =
    body.title !== undefined ||
    body.text !== undefined ||
    body.machine !== undefined ||
    body.after !== undefined ||
    body.isolate !== undefined;
  if (editing && task.state !== "queued")
    return refuse(409, "not_queued", COORD_REFUSALS.notQueued);
  if (body.title !== undefined) {
    const title = titleOf(body.title);
    if (!title) return bad(`A title is 1 to ${TITLE_MAX} characters.`);
    out.title = title;
  }
  if (body.text !== undefined) {
    const text = taskTextOf(body.text);
    if (!text) return bad(`A task's text is 1 to ${TASK_TEXT_MAX} characters.`);
    out.text = text;
  }
  if (body.machine !== undefined) {
    const m = machineOf(body.machine);
    if (!m) return bad(COORD_REFUSALS.machine);
    out.machine = m.value;
  }
  if (body.isolate !== undefined) {
    if (body.isolate !== null && typeof body.isolate !== "boolean")
      return bad("isolate is true or false.");
    out.isolate = body.isolate;
  }
  if (body.after !== undefined) {
    if (!Array.isArray(body.after) || body.after.length > TASKS_MAX)
      return bad();
    const ids: string[] = [];
    for (const a of body.after) {
      const hit =
        typeof a === "number" && Number.isInteger(a)
          ? tasks[a - 1]
          : typeof a === "string"
            ? tasks.find((t) => t.id === a)
            : undefined;
      if (!hit) return bad(COORD_REFUSALS.taskGone);
      if (hit.position >= task.position)
        return bad("A task can only follow tasks above it in the plan.");
      ids.push(hit.id);
    }
    out.dependsOn = [...new Set(ids)];
  }
  if (body.result !== undefined) {
    if (typeof body.result !== "string") return bad();
    out.result = clip(body.result, RESULT_MAX);
  }
  if (body.state !== undefined) {
    if (body.state === "queued") {
      if (task.state !== "stopped")
        return refuse(
          409,
          "not_stopped",
          "Only a stopped task can be queued again."
        );
    } else if (body.state === "done") {
      if (task.state === "queued" || task.state === "done")
        return refuse(
          409,
          "not_started",
          "Only a task that started can be marked done."
        );
    } else return bad();
    out.state = body.state;
  }
  if (body.remove !== undefined) {
    if (body.remove !== true) return bad();
    if (task.state !== "queued" && task.state !== "stopped")
      return refuse(
        409,
        "in_flight",
        "A task that is working or waiting can't be removed. Mark it done instead."
      );
    if (tasks.some((t) => t.dependsOn.includes(task.id)))
      return refuse(
        409,
        "followed",
        "Other tasks follow this one. Change them first."
      );
    out.remove = true;
  }
  if (Object.keys(out).length === 0) return bad();
  return { ok: true, value: out };
}

// ---- a worker's live state ----

/**
 * What the server read of a worker chat (lib/coordinator/server.ts):
 * gone: deleted or moved away; stopped: not running, settled or paused;
 * unknown: it couldn't be read (a machine offline), so nothing changes;
 * unreadable: its machine is online but the chat can't be read, which
 * stops the task once it has lasted WORKER_LOST_MS
 */
export type WorkerLook =
  | { kind: "gone" }
  | { kind: "stopped" }
  | { kind: "unknown" }
  | { kind: "unreadable" }
  | { kind: "starting" }
  | { kind: "working"; line: string | null }
  | { kind: "needs_you"; line: string | null }
  | {
      kind: "idle";
      /** Its last turn ended with its own words after a message to it */
      replied: boolean;
      /** When those words were written (ms), when known */
      repliedAt: number | null;
      summary: string | null;
      /** Its last words end with a question: the owner's to answer */
      asks?: string | null;
    };

export interface TaskChange {
  state: TaskState;
  line: string | null;
  result?: string | null;
}

/** The last sentence of a turn's words, when it asks something */
export function endsAsking(text: string | null | undefined): string | null {
  if (!text) return null;
  const last = sentences(text).at(-1);
  return last && /\?["')\]]*$/.test(last) ? clip(last, LINE_MAX - 6) : null;
}

/**
 * A started task's state from its worker's look. Done only once its
 * worker is idle with a reply written after the task started, and not in
 * the first moments (DONE_GRACE_MS); a reply that ends with a question
 * waits for the owner instead. Null: nothing changes
 */
export function deriveTask(
  task: Pick<PlanTask, "state" | "startedAt" | "line"> &
    Partial<Pick<PlanTask, "seenAt">>,
  look: WorkerLook,
  now: number
): TaskChange | null {
  if (task.state !== "working" && task.state !== "needs_you") return null;
  const same = (c: TaskChange): TaskChange | null =>
    c.state === task.state && c.line === task.line && c.result === undefined
      ? null
      : c;
  switch (look.kind) {
    case "unknown":
      return null;
    case "unreadable": {
      const since = task.seenAt ?? task.startedAt ?? now;
      if (now - since < WORKER_LOST_MS) return null;
      return {
        state: "stopped",
        line: `Its chat couldn't be read for ${Math.round(WORKER_LOST_MS / 60_000)} minutes. It may have been deleted there`,
      };
    }
    case "gone":
      return { state: "stopped", line: "Its chat was deleted" };
    case "stopped":
      return { state: "stopped", line: "Its chat stopped" };
    case "starting":
      return same({ state: "working", line: "Starting" });
    case "working":
      return same({
        state: "working",
        line: look.line ? clip(look.line, LINE_MAX) : null,
      });
    case "needs_you":
      return same({
        state: "needs_you",
        line: look.line ? clip(look.line, LINE_MAX) : "Waiting for you",
      });
    case "idle": {
      const started = task.startedAt ?? now;
      const replied =
        look.replied &&
        now - started >= DONE_GRACE_MS &&
        // Written after the task went to it (a second's slack for clocks)
        (look.repliedAt === null || look.repliedAt >= started - 1000);
      if (!replied) return same({ state: "working", line: "Starting" });
      if (look.asks)
        return same({
          state: "needs_you",
          line: clip(`Asks: ${look.asks}`, LINE_MAX),
        });
      return {
        state: "done",
        line: null,
        result: look.summary ? clip(look.summary, RESULT_MAX) : null,
      };
    }
  }
}

/** A start claimed but never given its chat (a restart in between) */
export function startLost(
  task: Pick<PlanTask, "state" | "worker" | "startedAt">,
  now: number
): boolean {
  return (
    (task.state === "working" || task.state === "needs_you") &&
    !task.worker &&
    now - (task.startedAt ?? 0) >= START_LOST_MS
  );
}

// ---- what starts next ----

export const inFlight = (t: Pick<PlanTask, "state">) =>
  t.state === "working" || t.state === "needs_you";

export interface StartContext {
  /** Workers in flight in every running plan, this one included */
  workingEverywhere: number;
  machine(target: string): MachineCheck;
}

export interface StartPick {
  /** Ids of the tasks to start now, in order */
  start: string[];
  /** Tasks that can never start where they are: stopped with why */
  stop: { id: string; why: string }[];
  /** Why nothing more starts now, for the page; null when nothing waits */
  wait: string | null;
}

/**
 * Which queued tasks start now: in plan order, each only once the tasks it
 * follows are done, while the plan has free slots, the server has room
 * for more workers and the plan hasn't used up its starts. A paused or
 * ended plan starts nothing. A machine offline makes its task wait; one
 * that can't take chats any more stops it
 */
export function pickStarts(
  plan: Pick<Plan, "state" | "paused" | "slots" | "starts">,
  tasks: readonly PlanTask[],
  ctx: StartContext
): StartPick {
  const out: StartPick = { start: [], stop: [], wait: null };
  const queued = tasks.filter((t) => t.state === "queued");
  if (plan.state !== "running" || queued.length === 0) return out;
  if (plan.paused) {
    out.wait = "Paused";
    return out;
  }
  const done = new Set(
    tasks.filter((t) => t.state === "done").map((t) => t.id)
  );
  let free = plan.slots - tasks.filter(inFlight).length;
  let room = WORKERS_MAX - ctx.workingEverywhere;
  let starts = STARTS_MAX - plan.starts;
  const sorted = [...queued].sort((a, b) => a.position - b.position);
  for (const t of sorted) {
    if (!t.dependsOn.every((id) => done.has(id))) continue;
    if (free <= 0) {
      out.wait ??= "The next task starts when a slot frees up.";
      break;
    }
    if (room <= 0) {
      out.wait ??= `${WORKERS_MAX} worker chats are already working on this server.`;
      break;
    }
    if (starts <= 0) {
      out.wait ??= `This plan has started ${STARTS_MAX} workers, its limit. Make a new plan.`;
      break;
    }
    const where = t.machine ? ctx.machine(t.machine) : { ok: true as const };
    if (!where.ok) {
      if (where.wait) out.wait ??= where.why;
      else out.stop.push({ id: t.id, why: where.why });
      continue;
    }
    out.start.push(t.id);
    free--;
    room--;
    starts--;
  }
  return out;
}

/** Every task done (a plan with none isn't) */
export function planFinished(tasks: readonly Pick<PlanTask, "state">[]) {
  return tasks.length > 0 && tasks.every((t) => t.state === "done");
}

export type Counts = Record<TaskState, number>;

export function countTasks(tasks: readonly Pick<PlanTask, "state">[]): Counts {
  const c: Counts = {
    queued: 0,
    working: 0,
    needs_you: 0,
    done: 0,
    stopped: 0,
  };
  for (const t of tasks) c[t.state]++;
  return c;
}

/** "1 done · 1 working · 1 needs you · 2 queued", the plan's head */
export function countsLine(tasks: readonly Pick<PlanTask, "state">[]): string {
  const c = countTasks(tasks);
  const parts: string[] = [];
  if (c.done) parts.push(`${c.done} done`);
  if (c.working) parts.push(`${c.working} working`);
  if (c.needs_you)
    parts.push(`${c.needs_you} ${c.needs_you === 1 ? "needs" : "need"} you`);
  if (c.queued) parts.push(`${c.queued} queued`);
  if (c.stopped) parts.push(`${c.stopped} stopped`);
  return parts.join(" · ");
}

/** "5 tasks · 2 at a time" */
export function sizeLine(plan: Pick<Plan, "slots" | "tasks">): string {
  const n = plan.tasks.length;
  return `${n} ${n === 1 ? "task" : "tasks"} · ${plan.slots} at a time`;
}

/**
 * The first message a worker chat gets: who sent it, the task, and that
 * the owner answers its permission requests
 */
export function workerPrompt(
  plan: Pick<Plan, "title">,
  task: Pick<PlanTask, "title" | "text" | "position">,
  coordinator: string
): string {
  const from = clip(coordinator, NAME_MAX) || "a coordinator chat";
  return [
    `[A task from the coordinator chat "${from}" in AgentOS, plan "${plan.title}", task ${task.position + 1}: ${task.title}. The owner answers your permission requests and questions in AgentOS. When the task is done, end your turn with a short summary of what you delivered.]`,
    "",
    task.text,
  ].join("\n");
}

// ---- what workers delivered (the Library) ----

export interface DeliverInput {
  kind: DeliverKind;
  title: string;
  /** A page's https link, a note's text, or a file's path as sent */
  ref: string;
}

/** The same title, whatever its case and spacing: one item's versions */
export function titleKey(title: string): string {
  return cleanText(title, false).toLowerCase();
}

/** An https link, one line, at most URL_MAX; null otherwise */
function pageUrlOf(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const text = v.trim();
  if (!text || text.length > URL_MAX || /\s/.test(text)) return null;
  try {
    const url = new URL(text);
    return url.protocol === "https:" && !url.username && !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}

// eslint-disable-next-line no-control-regex
const PATH_BAD = /[\u0000-\u001f\u007f]/;

/**
 * A file's path as sent: one line, at most FILE_PATH_MAX, never into a
 * .git folder. Where it really is (inside the worker's folder, no link out)
 * is the server's to check (lib/coordinator/files.ts)
 */
export function filePathOf(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const text = v.trim();
  if (!text || text.length > FILE_PATH_MAX || PATH_BAD.test(text)) return null;
  if (text.split(/[\\/]/).some((p) => p === ".git")) return null;
  return text;
}

/**
 * POST /api/coordinator/deliver: { kind, title, url? (a page), note? (a
 * note), path? (a file in the worker's own folder) }
 */
export function deliverInput(body: unknown): Result<DeliverInput> {
  if (!isObject(body)) return bad();
  const title = titleOf(body.title);
  if (!title)
    return bad(
      `A delivered item needs a title of 1 to ${TITLE_MAX} characters.`
    );
  if (body.kind === "file") {
    const file = filePathOf(body.path);
    if (!file)
      return bad(
        `A file is delivered as its path in your working folder, at most ${FILE_PATH_MAX} characters, never inside .git.`
      );
    return { ok: true, value: { kind: "file", title, ref: file } };
  }
  if (body.kind === "page") {
    const url = pageUrlOf(body.url);
    if (!url)
      return bad(
        `A page is delivered as its https link, at most ${URL_MAX} characters.`
      );
    return { ok: true, value: { kind: "page", title, ref: url } };
  }
  if (body.kind === "note") {
    const note =
      typeof body.note === "string" ? cleanText(body.note, true) : "";
    if (!note || note.length > NOTE_MAX)
      return bad(`A note is 1 to ${NOTE_MAX} characters.`);
    return { ok: true, value: { kind: "note", title, ref: note } };
  }
  return bad("kind is page, note or file.");
}

/** Whether one more version fits: the plan's and the item's limits */
export function deliverRoom(
  planCount: number,
  itemVersions: number
): CoordRefusal | null {
  if (planCount >= DELIVERED_MAX)
    return {
      status: 409,
      code: "too_many",
      error: COORD_REFUSALS.tooManyDelivered,
    };
  if (itemVersions >= VERSIONS_MAX)
    return {
      status: 409,
      code: "too_many_versions",
      error: COORD_REFUSALS.tooManyVersions,
    };
  return null;
}

/** One stored version, as the store reads it */
export interface DeliveredRow {
  id: string;
  taskId: string;
  sessionId: string;
  kind: DeliverKind;
  title: string;
  titleKey: string;
  version: number;
  ref: string | null;
  /** A file: its copy's id in the plan's store (null once swept) */
  keptId: string | null;
  size: number | null;
  /** A file: its sniffed type (lib/coordinator/files.ts) */
  fileType: string | null;
  createdAt: number;
}

/** How a stored type is shown: only a few image types as pictures */
export function fileShowOf(type: string | null): FileShow {
  if (
    type === "image/png" ||
    type === "image/jpeg" ||
    type === "image/gif" ||
    type === "image/webp"
  )
    return "image";
  if (type === "text/plain") return "text";
  return "other";
}

/**
 * The name a delivered file downloads as: the path's last part, with
 * anything but plain characters made "_"
 */
export function fileNameOf(filePath: string): string {
  const last = filePath.split(/[\\/]/).filter(Boolean).pop() ?? "";
  let name = last.replace(/[^A-Za-z0-9._ ()+,@-]/g, "_");
  if (name.startsWith(".")) name = `_${name.slice(1)}`;
  if (name.length > 120) name = name.slice(-120);
  return name.replace(/^[_.]*$/, "") ? name : "file";
}

/** A file row as the page sees it */
export function fileView(
  r: Pick<DeliveredRow, "kind" | "ref" | "size" | "fileType" | "keptId">
): DeliveredFile | null {
  if (r.kind !== "file") return null;
  return {
    name: fileNameOf(r.ref ?? ""),
    path: r.ref ?? "",
    size: r.size ?? 0,
    show: fileShowOf(r.fileType),
    gone: !r.keptId,
  };
}

/**
 * The worker's versions as items: one per task and title, the newest
 * version first in each, newest item first
 */
export function groupDelivered(rows: readonly DeliveredRow[]): Delivered[] {
  const items = new Map<string, DeliveredRow[]>();
  for (const r of rows) {
    const key = `item:${r.taskId}:${r.titleKey}`;
    const list = items.get(key);
    if (list) list.push(r);
    else items.set(key, [r]);
  }
  const out: Delivered[] = [];
  for (const [key, list] of items) {
    list.sort((a, b) => b.version - a.version);
    const [top, ...rest] = list;
    const view = (r: DeliveredRow) => ({
      url: r.kind === "page" ? r.ref : null,
      note: r.kind === "note" ? r.ref : null,
      file: fileView(r),
    });
    out.push({
      key,
      from: "worker",
      kind: top.kind,
      ...view(top),
      title: top.title,
      versions: top.version,
      sessionId: top.sessionId,
      taskId: top.taskId,
      updatedAt: top.createdAt,
      itemId: top.id,
      earlier: rest.map((r) => ({
        id: r.id,
        version: r.version,
        ...view(r),
        createdAt: r.createdAt,
      })),
    });
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

// ---- workers in their own worktrees ----

/** The plan's short id: "plan_3f9a0c1b2d4e" → "3f9a0c" */
export const planShort = (planId: string) =>
  planId.replace(/^plan_/, "").slice(0, 6);

/** "Fix the toolbar height!" → "fix-the-toolbar-height", at most 40 */
export function taskSlug(title: string, position: number): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return slug || `task-${position + 1}`;
}

/** A worker's branch: coord/<plan short id>/<task slug>, "-2" on a clash */
export function branchFor(
  planId: string,
  task: Pick<PlanTask, "title" | "position">,
  n = 1
): string {
  const base = `coord/${planShort(planId)}/${taskSlug(task.title, task.position)}`;
  return n > 1 ? `${base}-${n}` : base;
}

/** Every task `id` waits for, through the tasks those wait for */
function ancestors(
  id: string,
  byId: Map<string, Pick<PlanTask, "id" | "dependsOn">>
): Set<string> {
  const out = new Set<string>();
  const todo = [...(byId.get(id)?.dependsOn ?? [])];
  while (todo.length) {
    const next = todo.pop()!;
    if (out.has(next)) continue;
    out.add(next);
    todo.push(...(byId.get(next)?.dependsOn ?? []));
  }
  return out;
}

/**
 * Whether the task can ever run while another of the plan's tasks runs:
 * the plan has two slots or more and some other task neither waits for it
 * nor is waited for by it
 */
export function canOverlap(
  task: Pick<PlanTask, "id">,
  plan: { slots: number; tasks: readonly Pick<PlanTask, "id" | "dependsOn">[] }
): boolean {
  if (plan.slots < 2) return false;
  const byId = new Map(plan.tasks.map((t) => [t.id, t]));
  const mine = ancestors(task.id, byId);
  return plan.tasks.some(
    (t) =>
      t.id !== task.id && !mine.has(t.id) && !ancestors(t.id, byId).has(task.id)
  );
}

/**
 * Whether a task's worker starts in its own worktree: never on a linked
 * machine or when the task says no; when it says yes, the project must be
 * a git repository ("no_git" then); left open, yes in a git repository
 * when it can run beside another task
 */
export function wantsWorktree(
  task: Pick<PlanTask, "id" | "machine" | "isolate">,
  plan: { slots: number; tasks: readonly Pick<PlanTask, "id" | "dependsOn">[] },
  isGit: boolean
): boolean | "no_git" {
  if (task.machine || task.isolate === false) return false;
  if (task.isolate === true) return isGit ? true : "no_git";
  return isGit && canOverlap(task, plan);
}

/** What a worker in its own worktree is told, after its task */
export function worktreeNote(branch: string): string {
  return `[You work in your own git worktree, on the branch ${branch}, so other workers never edit the same files. Commit your work on this branch. Nothing is merged for you: the owner, or a later task, brings it together.]`;
}
