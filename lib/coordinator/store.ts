/**
 * Labs' Coordinator chats: tables coordinator_plans and coordinator_tasks
 * (migration 86), and coordinator_delivered (migration 89). A worker's start is claimed with a compare-and-set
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
  DELIVER_KINDS,
  PLAN_STATES,
  TASK_STATES,
  type CoordRefusal,
  type DeliverKind,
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
  created_at: number;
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
const newItemId = () => `dlv_${randomBytes(6).toString("hex")}`;

export function coordStore(db: Database.Database = getDb()) {
  const tasksOf = (planId: string): PlanTask[] =>
    (
      db
        .prepare(
          `SELECT * FROM coordinator_tasks WHERE plan_id = ? ORDER BY position`
        )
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
         machine, depends_on, state, state_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)`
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
          .prepare(
            `SELECT * FROM coordinator_tasks WHERE worker_session_id IN (${marks})`
          )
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
    remove(planId: string): void {
      db.transaction(() => {
        db.prepare(`DELETE FROM coordinator_delivered WHERE plan_id = ?`).run(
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
    deliver(
      task: Pick<PlanTask, "id" | "planId">,
      sessionId: string,
      input: DeliverInput,
      now = Date.now()
    ): { row: DeliveredRow } | { refuse: CoordRefusal } {
      return db.transaction(() => {
        const key = titleKey(input.title);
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
          id: newItemId(),
          plan_id: task.planId,
          task_id: task.id,
          session_id: sessionId,
          kind: input.kind,
          title: input.title,
          title_key: key,
          version: v + 1,
          ref: input.ref,
          created_at: now,
        };
        db.prepare(
          `INSERT INTO coordinator_delivered (id, plan_id, task_id, session_id,
             kind, title, title_key, version, ref, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
          row.created_at
        );
        touch(task.planId, now);
        return { row: deliveredOf(row) };
      })();
    },
    /**
     * Removes a delivered item (every version of it) named by any of its
     * versions' ids; false when the plan has no such item
     */
    removeDelivered(planId: string, itemId: string, now = Date.now()): boolean {
      return db.transaction(() => {
        const hit = db
          .prepare(
            `SELECT task_id, title_key FROM coordinator_delivered
             WHERE id = ? AND plan_id = ?`
          )
          .get(itemId, planId) as
          | { task_id: string; title_key: string }
          | undefined;
        if (!hit) return false;
        db.prepare(
          `DELETE FROM coordinator_delivered
           WHERE plan_id = ? AND task_id = ? AND title_key = ?`
        ).run(planId, hit.task_id, hit.title_key);
        touch(planId, now);
        return true;
      })();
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
