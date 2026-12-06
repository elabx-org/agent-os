/**
 * Labs' Coordinator chats: tables coordinator_plans and coordinator_tasks
 * (migration 86), coordinator_delivered (migration 89), and
 * coordinator_worktrees and coordinator_answers (migration 94). A worker's
 * start is claimed with a compare-and-set
 * (queued to working, started_at and the plan's starts written) before
 * the chat is started, so two looks never start the same task and a
 * restart never starts one again. The runner's state changes are
 * compare-and-set on the state it read, so the owner's or the
 * coordinator's change in between wins. Server only.
 */

import { randomBytes } from "crypto";
import type Database from "better-sqlite3";
import { getDb } from "@/lib/db";
import {
  deliverRoom,
  titleKey,
  type DeliveredRow,
  type DeliverInput,
  type NewTask,
  type PlanCreate,
  type TaskChange,
  type TaskPatch,
} from "./rules";
import {
  ANSWERED_MS,
  COORD_REFUSALS,
  DELIVER_KINDS,
  FILE_KEEP_MS,
  FILES_PER_TASK,
  PLAN_STATES,
  TASK_STATES,
  type Answered,
  type CoordRefusal,
  type DeliverKind,
  type KeptWorktree,
  type Plan,
  type PlanState,
  type PlanTask,
  type TaskState,
} from "./types";

interface PlanRow {
  id: string;
  session_id: string;
  project_id: string | null;
  title: string;
  slots: number;
  paused: number;
  state: string;
  why: string | null;
  starts: number;
  created_at: number;
  updated_at: number;
}

interface TaskRow {
  id: string;
  plan_id: string;
  position: number;
  title: string;
  task_text: string;
  machine: string | null;
  depends_on: string;
  state: string;
  worker_session_id: string | null;
  worker_name: string | null;
  line: string | null;
  result: string | null;
  started_at: number | null;
  ended_at: number | null;
  state_at: number;
  seen_at?: number | null;
  isolate?: number | null;
  wt_branch?: string | null;
  wt_path?: string | null;
  created_at: number;
  updated_at: number;
}

interface DeliveredDbRow {
  id: string;
  plan_id: string;
  task_id: string;
  session_id: string;
  kind: string;
  title: string;
  title_key: string;
  version: number;
  ref: string | null;
  kept_id?: string | null;
  size?: number | null;
  file_type?: string | null;
  created_at: number;
}

interface WorktreeDbRow {
  id: string;
  plan_id: string;
  session_id: string;
  plan_title: string;
  task_id: string;
  task_title: string;
  repo_path: string;
  path: string;
  branch: string;
  base_commit: string;
  state: string;
  why: string | null;
  created_at: number;
  updated_at: number;
}

/** A task's worktree as the server keeps it */
export interface WorktreeRow {
  id: string;
  planId: string;
  sessionId: string;
  planTitle: string;
  taskId: string;
  taskTitle: string;
  repoPath: string;
  path: string;
  branch: string;
  baseCommit: string;
  state: "active" | "kept";
  why: string | null;
  createdAt: number;
}

const worktreeOf = (r: WorktreeDbRow): WorktreeRow => ({
  id: r.id,
  planId: r.plan_id,
  sessionId: r.session_id,
  planTitle: r.plan_title,
  taskId: r.task_id,
  taskTitle: r.task_title,
  repoPath: r.repo_path,
  path: r.path,
  branch: r.branch,
  baseCommit: r.base_commit,
  state: r.state === "kept" ? "kept" : "active",
  why: r.why,
  createdAt: r.created_at,
});

/** A delivered file's copy, as the store hands it to the file store */
export interface FileRef {
  planId: string;
  keptId: string;
}

function deps(raw: string): string[] {
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v)
      ? v.filter((x): x is string => typeof x === "string")
      : [];
  } catch {
    return [];
  }
}

function taskOf(r: TaskRow): PlanTask {
  return {
    id: r.id,
    planId: r.plan_id,
    position: r.position,
    title: r.title,
    text: r.task_text,
    machine: r.machine,
    dependsOn: deps(r.depends_on),
    // A state this build doesn't know never starts or drives anything
    state: TASK_STATES.includes(r.state as TaskState)
      ? (r.state as TaskState)
      : "stopped",
    worker: r.worker_session_id
      ? { sessionId: r.worker_session_id, name: r.worker_name }
      : null,
    line: r.line,
    result: r.result,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    stateAt: r.state_at,
    seenAt: r.seen_at ?? null,
    isolate: r.isolate === 1 ? true : r.isolate === 0 ? false : null,
    worktree:
      r.wt_branch && r.wt_path
        ? { branch: r.wt_branch, path: r.wt_path }
        : null,
    updatedAt: r.updated_at,
  };
}

const deliveredOf = (r: DeliveredDbRow): DeliveredRow => ({
  id: r.id,
  taskId: r.task_id,
  sessionId: r.session_id,
  kind: DELIVER_KINDS.includes(r.kind as DeliverKind)
    ? (r.kind as DeliverKind)
    : "note",
  title: r.title,
  titleKey: r.title_key,
  version: r.version,
  ref: r.ref,
  keptId: r.kept_id ?? null,
  size: r.size ?? null,
  fileType: r.file_type ?? null,
  createdAt: r.created_at,
});

function planOf(r: PlanRow, tasks: PlanTask[]): Plan {
  return {
    id: r.id,
    sessionId: r.session_id,
    projectId: r.project_id,
    title: r.title,
    slots: r.slots,
    paused: !!r.paused,
    state: PLAN_STATES.includes(r.state as PlanState)
      ? (r.state as PlanState)
      : "stopped",
    why: r.why,
    starts: r.starts,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    tasks,
  };
}

const newPlanId = () => `plan_${randomBytes(6).toString("hex")}`;
const newTaskId = () => `task_${randomBytes(6).toString("hex")}`;
export const newItemId = () => `dlv_${randomBytes(6).toString("hex")}`;
const newWorktreeId = () => `cwt_${randomBytes(6).toString("hex")}`;
const newAnswerId = () => `ans_${randomBytes(6).toString("hex")}`;

const TASK_SELECT = `SELECT t.*, w.branch AS wt_branch, w.path AS wt_path
  FROM coordinator_tasks t
  LEFT JOIN coordinator_worktrees w
    ON w.task_id = t.id AND w.plan_id = t.plan_id AND w.state = 'active'`;

export function coordStore(db: Database.Database = getDb()) {
  const tasksOf = (planId: string): PlanTask[] =>
    (
      db
        .prepare(`${TASK_SELECT} WHERE t.plan_id = ? ORDER BY t.position`)
        .all(planId) as TaskRow[]
    ).map(taskOf);

  const get = (id: string): Plan | null => {
    const row = db
      .prepare(`SELECT * FROM coordinator_plans WHERE id = ?`)
      .get(id) as PlanRow | undefined;
    return row ? planOf(row, tasksOf(row.id)) : null;
  };

  const touch = (planId: string, now: number) =>
    db
      .prepare(`UPDATE coordinator_plans SET updated_at = ? WHERE id = ?`)
      .run(now, planId);

  /** Appends tasks from `from` on; the new list's places become ids */
  const insertTasks = (
    planId: string,
    from: number,
    tasks: NewTask[],
    now: number
  ): string[] => {
    const ids = tasks.map(() => newTaskId());
    const insert = db.prepare(
      `INSERT INTO coordinator_tasks (id, plan_id, position, title, task_text,
         machine, depends_on, isolate, state, state_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)`
    );
    tasks.forEach((t, i) => {
      const dependsOn = [
        ...t.dependsOnIds,
        ...t.dependsOnNew.map((n) => ids[n]),
      ];
      insert.run(
        ids[i],
        planId,
        from + i,
        t.title,
        t.text,
        t.machine,
        JSON.stringify(dependsOn),
        t.isolate === null ? null : t.isolate ? 1 : 0,
        now,
        now,
        now
      );
    });
    return ids;
  };

  return {
    get,
    /** Every plan, newest first; one chat's only when sessionId is given */
    list(sessionId?: string): Plan[] {
      const rows = (
        sessionId
          ? db
              .prepare(
                `SELECT * FROM coordinator_plans WHERE session_id = ?
                 ORDER BY created_at DESC`
              )
              .all(sessionId)
          : db
              .prepare(
                `SELECT * FROM coordinator_plans ORDER BY created_at DESC LIMIT 200`
              )
              .all()
      ) as PlanRow[];
      return rows.map((r) => planOf(r, tasksOf(r.id)));
    },
    /** The running plans */
    listRunning(): Plan[] {
      return (
        db
          .prepare(
            `SELECT * FROM coordinator_plans WHERE state = 'running'
             ORDER BY created_at`
          )
          .all() as PlanRow[]
      ).map((r) => planOf(r, tasksOf(r.id)));
    },
    countRunning(): number {
      return (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM coordinator_plans WHERE state = 'running'`
          )
          .get() as { n: number }
      ).n;
    },
    /** The chat's running plan, if any */
    runningFor(sessionId: string): Plan | null {
      const row = db
        .prepare(
          `SELECT * FROM coordinator_plans WHERE session_id = ?
             AND state = 'running' ORDER BY created_at DESC LIMIT 1`
        )
        .get(sessionId) as PlanRow | undefined;
      return row ? planOf(row, tasksOf(row.id)) : null;
    },
    /** Workers in flight in every running plan */
    workingEverywhere(): number {
      return (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM coordinator_tasks t
               JOIN coordinator_plans p ON p.id = t.plan_id
             WHERE p.state = 'running' AND t.state IN ('working', 'needs_you')`
          )
          .get() as { n: number }
      ).n;
    },
    /** Every task a chat is the worker of, with its plan's id */
    tasksOfWorkers(sessionIds: string[]): PlanTask[] {
      if (!sessionIds.length) return [];
      const marks = sessionIds.map(() => "?").join(", ");
      return (
        db
          .prepare(`${TASK_SELECT} WHERE t.worker_session_id IN (${marks})`)
          .all(...sessionIds) as TaskRow[]
      ).map(taskOf);
    },
    insert(fields: PlanCreate, projectId: string | null, now = Date.now()) {
      const id = newPlanId();
      db.transaction(() => {
        db.prepare(
          `INSERT INTO coordinator_plans (id, session_id, project_id, title,
             slots, paused, state, starts, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 0, 'running', 0, ?, ?)`
        ).run(
          id,
          fields.sessionId,
          projectId,
          fields.title,
          fields.slots,
          now,
          now
        );
        insertTasks(id, 0, fields.tasks, now);
      })();
      return get(id)!;
    },
    /**
     * A plan's tasks all replaced, unless one is in flight: false then.
     * The title too; slots, pause and starts stay
     */
    replace(
      planId: string,
      title: string,
      tasks: NewTask[],
      now = Date.now()
    ): boolean {
      return db.transaction(() => {
        const busy = db
          .prepare(
            `SELECT 1 FROM coordinator_tasks WHERE plan_id = ?
               AND state IN ('working', 'needs_you')`
          )
          .get(planId);
        if (busy) return false;
        db.prepare(`DELETE FROM coordinator_tasks WHERE plan_id = ?`).run(
          planId
        );
        insertTasks(planId, 0, tasks, now);
        db.prepare(
          `UPDATE coordinator_plans SET title = ?, why = NULL, updated_at = ?
           WHERE id = ?`
        ).run(title, now, planId);
        return true;
      })();
    },
    /** New tasks at the end; their ids, or null over the limit */
    append(
      planId: string,
      tasks: NewTask[],
      max: number,
      now = Date.now()
    ): string[] | null {
      return db.transaction(() => {
        const { n } = db
          .prepare(
            `SELECT COUNT(*) AS n FROM coordinator_tasks WHERE plan_id = ?`
          )
          .get(planId) as { n: number };
        if (n + tasks.length > max) return null;
        const ids = insertTasks(planId, n, tasks, now);
        touch(planId, now);
        return ids;
      })();
    },
    updatePlan(
      planId: string,
      fields: {
        title?: string;
        slots?: number;
        paused?: boolean;
        state?: PlanState;
        why?: string | null;
      },
      now = Date.now()
    ): void {
      const sets: string[] = [];
      const args: unknown[] = [];
      if (fields.title !== undefined) {
        sets.push("title = ?");
        args.push(fields.title);
      }
      if (fields.slots !== undefined) {
        sets.push("slots = ?");
        args.push(fields.slots);
      }
      if (fields.paused !== undefined) {
        sets.push("paused = ?");
        args.push(fields.paused ? 1 : 0);
      }
      if (fields.state !== undefined) {
        sets.push("state = ?");
        args.push(fields.state);
      }
      if (fields.why !== undefined) {
        sets.push("why = ?");
        args.push(fields.why);
      }
      sets.push("updated_at = ?");
      args.push(now);
      db.prepare(
        `UPDATE coordinator_plans SET ${sets.join(", ")} WHERE id = ?`
      ).run(...args, planId);
    },
    /** Ends a running plan; false when it had ended already */
    end(
      planId: string,
      state: "done" | "stopped",
      why: string | null,
      now = Date.now()
    ): boolean {
      return (
        db
          .prepare(
            `UPDATE coordinator_plans SET state = ?, why = ?, updated_at = ?
             WHERE id = ? AND state = 'running'`
          )
          .run(state, why, now, planId).changes > 0
      );
    },
    /**
     * The plan, its tasks, what was delivered and answered. Its worktrees'
     * rows stay: lib/coordinator/worktrees.ts removes or keeps each first
     */
    remove(planId: string): void {
      db.transaction(() => {
        db.prepare(`DELETE FROM coordinator_delivered WHERE plan_id = ?`).run(
          planId
        );
        db.prepare(`DELETE FROM coordinator_answers WHERE plan_id = ?`).run(
          planId
        );
        db.prepare(`DELETE FROM coordinator_tasks WHERE plan_id = ?`).run(
          planId
        );
        db.prepare(`DELETE FROM coordinator_plans WHERE id = ?`).run(planId);
      })();
    },
    /** A task's own change (the coordinator's or the owner's) */
    patchTask(task: PlanTask, patch: TaskPatch, now = Date.now()): void {
      db.transaction(() => {
        if (patch.remove) {
          db.prepare(`DELETE FROM coordinator_tasks WHERE id = ?`).run(task.id);
          // The places below close up
          db.prepare(
            `UPDATE coordinator_tasks SET position = position - 1
             WHERE plan_id = ? AND position > ?`
          ).run(task.planId, task.position);
          touch(task.planId, now);
          return;
        }
        const sets: string[] = [];
        const args: unknown[] = [];
        const set = (col: string, v: unknown) => {
          sets.push(`${col} = ?`);
          args.push(v);
        };
        if (patch.title !== undefined) set("title", patch.title);
        if (patch.text !== undefined) set("task_text", patch.text);
        if (patch.machine !== undefined) set("machine", patch.machine);
        if (patch.dependsOn !== undefined)
          set("depends_on", JSON.stringify(patch.dependsOn));
        if (patch.isolate !== undefined)
          set("isolate", patch.isolate === null ? null : patch.isolate ? 1 : 0);
        if (patch.result !== undefined) set("result", patch.result);
        if (patch.state === "queued") {
          // Tried again: a fresh worker, nothing of the last one kept
          set("state", "queued");
          set("state_at", now);
          set("worker_session_id", null);
          set("worker_name", null);
          set("line", null);
          set("started_at", null);
          set("ended_at", null);
        } else if (patch.state === "done") {
          set("state", "done");
          set("state_at", now);
          set("line", null);
          set("ended_at", now);
        }
        set("updated_at", now);
        db.prepare(
          `UPDATE coordinator_tasks SET ${sets.join(", ")} WHERE id = ?`
        ).run(...args, task.id);
        touch(task.planId, now);
      })();
    },
    /**
     * Claims a queued task's start: working, started now, the plan's
     * starts counted. False when it isn't queued any more
     */
    claimStart(task: PlanTask, now = Date.now()): boolean {
      return db.transaction(() => {
        const ok =
          db
            .prepare(
              `UPDATE coordinator_tasks SET state = 'working', line = 'Starting',
                 started_at = ?, state_at = ?, updated_at = ?
               WHERE id = ? AND state = 'queued'`
            )
            .run(now, now, now, task.id).changes > 0;
        if (ok)
          db.prepare(
            `UPDATE coordinator_plans SET starts = starts + 1, updated_at = ?
             WHERE id = ?`
          ).run(now, task.planId);
        return ok;
      })();
    },
    /** The chat a claimed start became */
    setWorker(taskId: string, sessionId: string, name: string | null): void {
      db.prepare(
        `UPDATE coordinator_tasks SET worker_session_id = ?, worker_name = ?,
           updated_at = ? WHERE id = ?`
      ).run(sessionId, name, Date.now(), taskId);
    },
    /**
     * The runner's change from the worker's look, only while the task is
     * still in the state it read; false when something changed it first
     */
    applyChange(task: PlanTask, change: TaskChange, now = Date.now()): boolean {
      const moved = change.state !== task.state;
      const ended = change.state === "done" || change.state === "stopped";
      return (
        db
          .prepare(
            `UPDATE coordinator_tasks SET state = ?, line = ?,
               result = COALESCE(?, result),
               state_at = CASE WHEN ? THEN ? ELSE state_at END,
               ended_at = CASE WHEN ? THEN ? ELSE ended_at END,
               updated_at = ?
             WHERE id = ? AND state = ?`
          )
          .run(
            change.state,
            change.line,
            change.result ?? null,
            moved ? 1 : 0,
            now,
            ended ? 1 : 0,
            now,
            now,
            task.id,
            task.state
          ).changes > 0
      );
    },
    /** Its worker was read just now (written at most once a minute) */
    seen(taskId: string, now = Date.now()): void {
      db.prepare(`UPDATE coordinator_tasks SET seen_at = ? WHERE id = ?`).run(
        now,
        taskId
      );
    },
    /** Every version the plan's workers delivered, newest first */
    delivered(planId: string): DeliveredRow[] {
      return (
        db
          .prepare(
            `SELECT * FROM coordinator_delivered WHERE plan_id = ?
             ORDER BY created_at DESC, version DESC`
          )
          .all(planId) as DeliveredDbRow[]
      ).map(deliveredOf);
    },
    /**
     * A worker's delivery for its task: the same title from the same task
     * is the next version. The refusal when a limit is reached
     */
    /** Files (every version) a task delivered */
    filesOfTask(taskId: string): number {
      return (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM coordinator_delivered
             WHERE task_id = ? AND kind = 'file'`
          )
          .get(taskId) as { n: number }
      ).n;
    },
    deliver(
      task: Pick<PlanTask, "id" | "planId">,
      sessionId: string,
      input: DeliverInput,
      now = Date.now(),
      file?: { id: string; keptId: string; size: number; type: string }
    ): { row: DeliveredRow } | { refuse: CoordRefusal } {
      return db.transaction(() => {
        const key = titleKey(input.title);
        if (input.kind === "file") {
          const { f } = db
            .prepare(
              `SELECT COUNT(*) AS f FROM coordinator_delivered
               WHERE task_id = ? AND kind = 'file'`
            )
            .get(task.id) as { f: number };
          if (f >= FILES_PER_TASK)
            return {
              refuse: {
                status: 409,
                code: "too_many_files",
                error: COORD_REFUSALS.tooManyFiles,
              },
            };
        }
        const { n } = db
          .prepare(
            `SELECT COUNT(*) AS n FROM coordinator_delivered WHERE plan_id = ?`
          )
          .get(task.planId) as { n: number };
        const { v, c } = db
          .prepare(
            `SELECT COALESCE(MAX(version), 0) AS v, COUNT(*) AS c
             FROM coordinator_delivered WHERE task_id = ? AND title_key = ?`
          )
          .get(task.id, key) as { v: number; c: number };
        const refusal = deliverRoom(n, c);
        if (refusal) return { refuse: refusal };
        const row: DeliveredDbRow = {
          id: file?.id ?? newItemId(),
          plan_id: task.planId,
          task_id: task.id,
          session_id: sessionId,
          kind: input.kind,
          title: input.title,
          title_key: key,
          version: v + 1,
          ref: input.ref,
          kept_id: file?.keptId ?? null,
          size: file?.size ?? null,
          file_type: file?.type ?? null,
          created_at: now,
        };
        db.prepare(
          `INSERT INTO coordinator_delivered (id, plan_id, task_id, session_id,
             kind, title, title_key, version, ref, kept_id, size, file_type,
             created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          row.id,
          row.plan_id,
          row.task_id,
          row.session_id,
          row.kind,
          row.title,
          row.title_key,
          row.version,
          row.ref,
          row.kept_id,
          row.size,
          row.file_type,
          row.created_at
        );
        touch(task.planId, now);
        return { row: deliveredOf(row) };
      })();
    },
    /** One version, when the plan has it */
    deliveredOne(planId: string, itemId: string): DeliveredRow | null {
      const row = db
        .prepare(
          `SELECT * FROM coordinator_delivered WHERE id = ? AND plan_id = ?`
        )
        .get(itemId, planId) as DeliveredDbRow | undefined;
      return row ? deliveredOf(row) : null;
    },
    /**
     * Removes a delivered item (every version of it) named by any of its
     * versions' ids: the file copies its versions had, or null when the
     * plan has no such item
     */
    removeDelivered(
      planId: string,
      itemId: string,
      now = Date.now()
    ): FileRef[] | null {
      return db.transaction(() => {
        const hit = db
          .prepare(
            `SELECT task_id, title_key FROM coordinator_delivered
             WHERE id = ? AND plan_id = ?`
          )
          .get(itemId, planId) as
          | { task_id: string; title_key: string }
          | undefined;
        if (!hit) return null;
        const files = (
          db
            .prepare(
              `SELECT kept_id FROM coordinator_delivered
               WHERE plan_id = ? AND task_id = ? AND title_key = ?
                 AND kept_id IS NOT NULL`
            )
            .all(planId, hit.task_id, hit.title_key) as { kept_id: string }[]
        ).map((r) => ({ planId, keptId: r.kept_id }));
        db.prepare(
          `DELETE FROM coordinator_delivered
           WHERE plan_id = ? AND task_id = ? AND title_key = ?`
        ).run(planId, hit.task_id, hit.title_key);
        touch(planId, now);
        return files;
      })();
    },
    /**
     * Files delivered before `now - FILE_KEEP_MS` lose their copy: their
     * rows stay (the page says it was removed), the copies to remove are
     * returned
     */
    expireFiles(now = Date.now()): FileRef[] {
      return db.transaction(() => {
        const rows = db
          .prepare(
            `SELECT plan_id, kept_id FROM coordinator_delivered
             WHERE kind = 'file' AND kept_id IS NOT NULL AND created_at <= ?`
          )
          .all(now - FILE_KEEP_MS) as { plan_id: string; kept_id: string }[];
        db.prepare(
          `UPDATE coordinator_delivered SET kept_id = NULL
           WHERE kind = 'file' AND kept_id IS NOT NULL AND created_at <= ?`
        ).run(now - FILE_KEEP_MS);
        return rows.map((r) => ({ planId: r.plan_id, keptId: r.kept_id }));
      })();
    },
    /** Whether a plan with this id exists */
    planExists(planId: string): boolean {
      return !!db
        .prepare(`SELECT 1 FROM coordinator_plans WHERE id = ?`)
        .get(planId);
    },
    // ---- worktrees ----
    addWorktree(
      w: Omit<WorktreeRow, "id" | "state" | "why" | "createdAt">,
      now = Date.now()
    ): WorktreeRow {
      const id = newWorktreeId();
      db.prepare(
        `INSERT INTO coordinator_worktrees (id, plan_id, session_id, plan_title,
           task_id, task_title, repo_path, path, branch, base_commit, state,
           why, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?)`
      ).run(
        id,
        w.planId,
        w.sessionId,
        w.planTitle,
        w.taskId,
        w.taskTitle,
        w.repoPath,
        w.path,
        w.branch,
        w.baseCommit,
        now,
        now
      );
      return { ...w, id, state: "active", why: null, createdAt: now };
    },
    /** The active worktree a task's worker was given, if any */
    worktreeOfTask(taskId: string): WorktreeRow | null {
      const row = db
        .prepare(
          `SELECT * FROM coordinator_worktrees
           WHERE task_id = ? AND state = 'active'
           ORDER BY created_at DESC LIMIT 1`
        )
        .get(taskId) as WorktreeDbRow | undefined;
      return row ? worktreeOf(row) : null;
    },
    worktreesOfPlan(planId: string): WorktreeRow[] {
      return (
        db
          .prepare(
            `SELECT * FROM coordinator_worktrees
             WHERE plan_id = ? AND state = 'active' ORDER BY created_at`
          )
          .all(planId) as WorktreeDbRow[]
      ).map(worktreeOf);
    },
    worktree(id: string): WorktreeRow | null {
      const row = db
        .prepare(`SELECT * FROM coordinator_worktrees WHERE id = ?`)
        .get(id) as WorktreeDbRow | undefined;
      return row ? worktreeOf(row) : null;
    },
    /** Kept after its plan went, because it held work */
    keepWorktree(id: string, why: string, now = Date.now()): void {
      db.prepare(
        `UPDATE coordinator_worktrees SET state = 'kept', why = ?,
           updated_at = ? WHERE id = ?`
      ).run(why, now, id);
    },
    dropWorktree(id: string): void {
      db.prepare(`DELETE FROM coordinator_worktrees WHERE id = ?`).run(id);
    },
    /** Kept worktrees, newest first; one coordinator chat's when named */
    keptWorktrees(sessionId?: string): KeptWorktree[] {
      const rows = (
        sessionId
          ? db
              .prepare(
                `SELECT * FROM coordinator_worktrees
                 WHERE state = 'kept' AND session_id = ?
                 ORDER BY created_at DESC LIMIT 100`
              )
              .all(sessionId)
          : db
              .prepare(
                `SELECT * FROM coordinator_worktrees WHERE state = 'kept'
                 ORDER BY created_at DESC LIMIT 100`
              )
              .all()
      ) as WorktreeDbRow[];
      return rows.map((r) => ({
        id: r.id,
        planTitle: r.plan_title,
        taskTitle: r.task_title,
        branch: r.branch,
        path: r.path,
        why: r.why,
        createdAt: r.created_at,
      }));
    },
    // ---- the owner's answers from the Work panel ----
    addAnswer(
      a: { planId: string; taskId: string; question: string; choice: string },
      now = Date.now()
    ): void {
      db.prepare(
        `INSERT INTO coordinator_answers (id, plan_id, task_id, question,
           choice, at) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(newAnswerId(), a.planId, a.taskId, a.question, a.choice, now);
    },
    /** The last day's answers in a plan, newest first */
    answered(planId: string, now = Date.now()): Answered[] {
      return (
        db
          .prepare(
            `SELECT id, task_id, question, choice, at FROM coordinator_answers
             WHERE plan_id = ? AND at > ? ORDER BY at DESC LIMIT 100`
          )
          .all(planId, now - ANSWERED_MS) as {
          id: string;
          task_id: string;
          question: string;
          choice: string;
          at: number;
        }[]
      ).map((r) => ({
        id: r.id,
        taskId: r.task_id,
        question: r.question,
        choice: r.choice,
        at: r.at,
      }));
    },
    /** Answers older than `before` are forgotten */
    pruneAnswers(before: number): number {
      return db
        .prepare(`DELETE FROM coordinator_answers WHERE at < ?`)
        .run(before).changes;
    },
    /** A queued task that can't start where it is */
    stopQueued(taskId: string, why: string, now = Date.now()): boolean {
      return (
        db
          .prepare(
            `UPDATE coordinator_tasks SET state = 'stopped', line = ?,
               state_at = ?, ended_at = ?, updated_at = ?
             WHERE id = ? AND state = 'queued'`
          )
          .run(why, now, now, now, taskId).changes > 0
      );
    },
  };
}

export type CoordStore = ReturnType<typeof coordStore>;
