/**
 * Labs' Automations, tables automations and automation_runs (migration
 * 85). A start is claimed with a compare-and-set on running_at (and on
 * next_run_at for a scheduled one) before anything is asked of a machine,
 * so two ticks, or a tick and Run now, never start the same automation
 * twice. Server only.
 */

import { randomBytes } from "crypto";
import type Database from "better-sqlite3";
import { getDb } from "@/lib/db";
import { parseSchedule } from "./rules";
import type { AutomationChanges, AutomationFields } from "./rules";
import {
  RUNS_KEPT,
  STALE_START_MS,
  type AutoPermission,
  type Automation,
  type AutomationRun,
  type RunState,
} from "./types";

interface Row {
  id: string;
  name: string;
  prompt: string;
  target: string;
  project_id: string | null;
  project_name: string | null;
  schedule: string;
  permission: string;
  enabled: number;
  next_run_at: number | null;
  running_at: number | null;
  wait_why: string | null;
  failures: number;
  paused_why: string | null;
  created_at: number;
  updated_at: number;
}

interface RunRow {
  id: number;
  automation_id: string;
  via: string;
  due_at: number | null;
  started_at: number;
  ended_at: number | null;
  state: string;
  target: string;
  session_id: string | null;
  session_name: string | null;
  line: string;
}

const STATES: RunState[] = ["starting", "started", "failed", "skipped"];

function runFromRow(r: RunRow): AutomationRun {
  return {
    id: r.id,
    automationId: r.automation_id,
    via: r.via === "now" ? "now" : "schedule",
    dueAt: r.due_at,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    state: STATES.includes(r.state as RunState)
      ? (r.state as RunState)
      : "failed",
    target: r.target,
    sessionId: r.session_id,
    sessionName: r.session_name,
    line: r.line,
  };
}

function fromRow(
  r: Row,
  lastRun: AutomationRun | null,
  now: number
): Automation {
  let schedule = null;
  try {
    schedule = parseSchedule(JSON.parse(r.schedule));
  } catch {
    schedule = null;
  }
  return {
    id: r.id,
    name: r.name,
    prompt: r.prompt,
    target: r.target,
    projectId: r.project_id,
    projectName: r.project_name,
    // A record this build can't read never runs by itself
    schedule: schedule ?? { kind: "manual", time: "00:00" },
    // Anything but the two it may have reads as Ask first
    permission: r.permission === "acceptEdits" ? "acceptEdits" : "manual",
    enabled: !!r.enabled && !!schedule,
    nextRunAt: r.next_run_at,
    running: r.running_at !== null && now - r.running_at < STALE_START_MS,
    waitWhy: r.wait_why,
    failures: r.failures,
    pausedWhy: r.paused_why,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    lastRun,
  };
}

const newId = () => `auto_${randomBytes(6).toString("hex")}`;

export function automationStore(db: Database.Database = getDb()) {
  const lastRunOf = (id: string): AutomationRun | null => {
    const row = db
      .prepare(
        `SELECT * FROM automation_runs WHERE automation_id = ?
         ORDER BY started_at DESC, id DESC LIMIT 1`
      )
      .get(id) as RunRow | undefined;
    return row ? runFromRow(row) : null;
  };
  const get = (id: string, now = Date.now()): Automation | null => {
    const row = db.prepare(`SELECT * FROM automations WHERE id = ?`).get(id) as
      | Row
      | undefined;
    return row ? fromRow(row, lastRunOf(id), now) : null;
  };

  return {
    get,
    list(now = Date.now()): Automation[] {
      const rows = db
        .prepare(`SELECT * FROM automations ORDER BY created_at ASC`)
        .all() as Row[];
      return rows.map((r) => fromRow(r, lastRunOf(r.id), now));
    },
    count(): number {
      return (
        db.prepare(`SELECT COUNT(*) AS n FROM automations`).get() as {
          n: number;
        }
      ).n;
    },
    insert(
      fields: AutomationFields,
      nextRunAt: number | null,
      now = Date.now()
    ): Automation {
      const id = newId();
      db.prepare(
        `INSERT INTO automations (id, name, prompt, target, project_id,
           project_name, schedule, permission, enabled, next_run_at,
           created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        fields.name,
        fields.prompt,
        fields.target,
        fields.projectId,
        fields.projectName,
        JSON.stringify(fields.schedule),
        fields.permission,
        fields.enabled ? 1 : 0,
        fields.enabled ? nextRunAt : null,
        now,
        now
      );
      return get(id, now)!;
    },
    /**
     * The owner's change. Turning it on (or changing when) sets the next
     * slot afresh and clears what it was waiting on; turning it on also
     * forgets its failures
     */
    update(
      id: string,
      changes: AutomationChanges,
      next: { nextRunAt: number | null } | null,
      now = Date.now()
    ): Automation | null {
      const sets: string[] = ["updated_at = ?"];
      const values: unknown[] = [now];
      const put = (column: string, value: unknown) => {
        sets.push(`${column} = ?`);
        values.push(value);
      };
      if (changes.name !== undefined) put("name", changes.name);
      if (changes.prompt !== undefined) put("prompt", changes.prompt);
      if (changes.target !== undefined) put("target", changes.target);
      if (changes.projectId !== undefined) put("project_id", changes.projectId);
      if (changes.projectName !== undefined)
        put("project_name", changes.projectName);
      if (changes.schedule !== undefined)
        put("schedule", JSON.stringify(changes.schedule));
      if (changes.permission !== undefined)
        put("permission", changes.permission as AutoPermission);
      if (changes.enabled !== undefined) {
        put("enabled", changes.enabled ? 1 : 0);
        if (changes.enabled) {
          put("failures", 0);
          put("paused_why", null);
        }
      }
      if (next) {
        put("next_run_at", next.nextRunAt);
        put("wait_why", null);
      }
      values.push(id);
      const changed = db
        .prepare(`UPDATE automations SET ${sets.join(", ")} WHERE id = ?`)
        .run(...values).changes;
      return changed ? get(id, now) : null;
    },
    remove(id: string): boolean {
      return db.transaction(() => {
        db.prepare(`DELETE FROM automation_runs WHERE automation_id = ?`).run(
          id
        );
        return (
          db.prepare(`DELETE FROM automations WHERE id = ?`).run(id).changes > 0
        );
      })();
    },
    /** Saved while a due run waits; nothing written when it is the same */
    setWaiting(id: string, why: string | null, now = Date.now()): void {
      db.prepare(
        `UPDATE automations SET wait_why = ?, updated_at = ?
         WHERE id = ? AND wait_why IS NOT ?`
      ).run(why, now, id, why);
    },
    /**
     * Takes the start: false when another tick or a Run now has it, or
     * (scheduled) the slot moved since it was read. The next slot is
     * written with the claim, so a restart never runs this slot again
     */
    claim(
      id: string,
      now: number,
      slot: { was: number; next: number | null } | null
    ): boolean {
      const stale = now - STALE_START_MS;
      if (slot) {
        return (
          db
            .prepare(
              `UPDATE automations SET running_at = ?, next_run_at = ?,
                 wait_why = NULL, updated_at = ?
               WHERE id = ? AND enabled = 1 AND next_run_at = ?
                 AND (running_at IS NULL OR running_at < ?)`
            )
            .run(now, slot.next, now, id, slot.was, stale).changes === 1
        );
      }
      return (
        db
          .prepare(
            `UPDATE automations SET running_at = ?, updated_at = ?
             WHERE id = ? AND (running_at IS NULL OR running_at < ?)`
          )
          .run(now, now, id, stale).changes === 1
      );
    },
    /** A due slot skipped: the next one, if the slot is still the one read */
    skip(
      id: string,
      was: number,
      next: number | null,
      now = Date.now()
    ): boolean {
      return (
        db
          .prepare(
            `UPDATE automations SET next_run_at = ?, wait_why = NULL,
               updated_at = ?
             WHERE id = ? AND next_run_at = ?`
          )
          .run(next, now, id, was).changes === 1
      );
    },
    /** The start is over: its outcome on the automation */
    release(
      id: string,
      after: { failures: number; enabled: boolean; pausedWhy: string | null },
      now = Date.now()
    ): void {
      db.prepare(
        `UPDATE automations SET running_at = NULL, failures = ?,
           enabled = ?, paused_why = ?,
           next_run_at = CASE WHEN ? = 1 THEN next_run_at ELSE NULL END,
           updated_at = ?
         WHERE id = ?`
      ).run(
        after.failures,
        after.enabled ? 1 : 0,
        after.pausedWhy,
        after.enabled ? 1 : 0,
        now,
        id
      );
    },
    addRun(run: Omit<AutomationRun, "id">): AutomationRun {
      const info = db
        .prepare(
          `INSERT INTO automation_runs (automation_id, via, due_at, started_at,
             ended_at, state, target, session_id, session_name, line)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          run.automationId,
          run.via,
          run.dueAt,
          run.startedAt,
          run.endedAt,
          run.state,
          run.target,
          run.sessionId,
          run.sessionName,
          run.line
        );
      // The newest RUNS_KEPT per automation
      db.prepare(
        `DELETE FROM automation_runs WHERE automation_id = ? AND id NOT IN (
           SELECT id FROM automation_runs WHERE automation_id = ?
           ORDER BY started_at DESC, id DESC LIMIT ?)`
      ).run(run.automationId, run.automationId, RUNS_KEPT);
      return { ...run, id: Number(info.lastInsertRowid) };
    },
    endRun(
      runId: number,
      end: {
        state: RunState;
        line: string;
        sessionId?: string | null;
        sessionName?: string | null;
      },
      now = Date.now()
    ): void {
      db.prepare(
        `UPDATE automation_runs SET state = ?, line = ?, ended_at = ?,
           session_id = COALESCE(?, session_id),
           session_name = COALESCE(?, session_name)
         WHERE id = ?`
      ).run(
        end.state,
        end.line,
        now,
        end.sessionId ?? null,
        end.sessionName ?? null,
        runId
      );
    },
    runs(id: string, limit = RUNS_KEPT): AutomationRun[] {
      return (
        db
          .prepare(
            `SELECT * FROM automation_runs WHERE automation_id = ?
             ORDER BY started_at DESC, id DESC LIMIT ?`
          )
          .all(id, limit) as RunRow[]
      ).map(runFromRow);
    },
    /** Every automation's runs since `since` (the cap, the week's numbers) */
    runsSince(since: number): AutomationRun[] {
      return (
        db
          .prepare(`SELECT * FROM automation_runs WHERE started_at > ?`)
          .all(since) as RunRow[]
      ).map(runFromRow);
    },
    /**
     * Starts a restart cut off: failed, never tried again (the chat may have
     * started), and the automation's claim let go
     */
    settleStale(now = Date.now()): number {
      const stale = now - STALE_START_MS;
      return db.transaction(() => {
        const n = db
          .prepare(
            `UPDATE automation_runs SET state = 'failed', ended_at = ?,
               line = 'Failed: AgentOS restarted while it was starting. Check its chats before you run it again'
             WHERE state = 'starting' AND started_at < ?`
          )
          .run(now, stale).changes;
        db.prepare(
          `UPDATE automations SET running_at = NULL WHERE running_at < ?`
        ).run(stale);
        return n;
      })();
    },
  };
}

export type AutomationStore = ReturnType<typeof automationStore>;
