/**
 * Labs' Coordinator chats, driving them: one look at every running plan
 * (the server loop, lib/coordinator/loop.ts). Each in-flight task's worker
 * chat is read and its state follows (working, needs you, done, stopped);
 * then the next queued tasks start in free slots, each claimed before its
 * chat is started. A worker starts through the same POST /api/sessions a
 * chat's start_session uses, as an agent's request, so it always asks the
 * owner first. Nothing is ever answered or typed into a worker, and no
 * permission is changed. Server only.
 */

import {
  deriveTask,
  inFlight,
  pickStarts,
  planFinished,
  startLost,
  workerPrompt,
  type MachineCheck,
  type WorkerLook,
} from "./rules";
import type { CoordStore } from "./store";
import { SEEN_EVERY_MS, type Plan, type PlanTask } from "./types";

/** At most this many workers are started in one look, every plan together */
const STARTS_PER_LOOK = 2;

export interface CoordinatorDeps {
  store: CoordStore;
  now(): number;
  /** The coordinator chat on this server: its name, or null when it's gone */
  coordinator(sessionId: string): { name: string; tmux: string } | null;
  machine(target: string): MachineCheck;
  /** What the worker chat is doing now */
  look(task: PlanTask): Promise<WorkerLook>;
  /** Starts the worker; throws an Error whose message says why not */
  start(
    plan: Plan,
    task: PlanTask,
    prompt: string,
    coordinator: { name: string; tmux: string }
  ): Promise<{ sessionId: string; name: string | null }>;
  tell(notice: { title: string; body: string }, sessionId: string): void;
}

export interface CoordinatorReport {
  started: number;
  changed: number;
  failed: number;
  ended: number;
}

export async function coordinatorPass(
  deps: CoordinatorDeps
): Promise<CoordinatorReport> {
  const report: CoordinatorReport = {
    started: 0,
    changed: 0,
    failed: 0,
    ended: 0,
  };
  let budget = STARTS_PER_LOOK;
  for (const plan of deps.store.listRunning()) {
    try {
      budget = await one(plan, deps, report, budget);
    } catch (error) {
      console.error("[coordinator]", error);
    }
  }
  return report;
}

async function one(
  plan: Plan,
  deps: CoordinatorDeps,
  report: CoordinatorReport,
  budget: number
): Promise<number> {
  const lead = deps.coordinator(plan.sessionId);
  if (!lead) {
    if (
      deps.store.end(
        plan.id,
        "stopped",
        "Its coordinator chat was deleted",
        deps.now()
      )
    )
      report.ended++;
    return budget;
  }

  // The workers in flight: their state follows their chats
  for (const task of plan.tasks.filter(inFlight)) {
    const now = deps.now();
    if (!task.worker) {
      if (
        startLost(task, now) &&
        deps.store.applyChange(
          task,
          { state: "stopped", line: "It didn't start" },
          now
        )
      )
        report.changed++;
      continue;
    }
    let look: WorkerLook;
    try {
      look = await deps.look(task);
    } catch {
      look = { kind: "unknown" };
    }
    const read = deps.now();
    // Read well: written down now and then, so an unreadable spell is timed
    if (
      look.kind !== "unknown" &&
      look.kind !== "unreadable" &&
      look.kind !== "gone" &&
      (task.seenAt === null || read - task.seenAt >= SEEN_EVERY_MS)
    )
      deps.store.seen(task.id, read);
    const change = deriveTask(task, look, read);
    if (change && deps.store.applyChange(task, change, deps.now()))
      report.changed++;
  }

  let fresh = deps.store.get(plan.id);
  if (!fresh || fresh.state !== "running") return budget;
  if (planFinished(fresh.tasks)) {
    if (deps.store.end(fresh.id, "done", null, deps.now())) {
      report.ended++;
      deps.tell(
        {
          title: `Plan done: ${fresh.title}`,
          body: `All ${fresh.tasks.length} tasks are done.`,
        },
        fresh.sessionId
      );
    }
    return budget;
  }

  // The next tasks, in free slots
  const pick = pickStarts(fresh, fresh.tasks, {
    workingEverywhere: deps.store.workingEverywhere(),
    machine: deps.machine,
  });
  for (const s of pick.stop)
    if (deps.store.stopQueued(s.id, s.why, deps.now())) report.changed++;
  const why = pick.start.length ? null : pick.wait;
  if (why !== fresh.why) deps.store.updatePlan(fresh.id, { why }, deps.now());
  for (const id of pick.start) {
    if (budget <= 0) break;
    // Read again: the owner may have paused or stopped it since
    fresh = deps.store.get(plan.id);
    if (!fresh || fresh.state !== "running" || fresh.paused) break;
    const task = fresh.tasks.find((t) => t.id === id);
    if (!task || task.state !== "queued") continue;
    if (!deps.store.claimStart(task, deps.now())) continue;
    budget--;
    try {
      const chat = await deps.start(
        fresh,
        task,
        workerPrompt(fresh, task, lead.name),
        lead
      );
      deps.store.setWorker(task.id, chat.sessionId, chat.name);
      report.started++;
    } catch (error) {
      const said =
        error instanceof Error && error.message
          ? error.message.slice(0, 160)
          : "it couldn't be started";
      const claimed: PlanTask = { ...task, state: "working" };
      deps.store.applyChange(
        claimed,
        { state: "stopped", line: `It didn't start: ${said}` },
        deps.now()
      );
      report.failed++;
    }
  }
  return budget;
}

// ---- the owner's actions (PATCH /api/coordinator/[id]) ----

/** Applies pause, resume or stop; false when it doesn't fit the plan now */
export function ownerAction(
  store: CoordStore,
  plan: Plan,
  action: "pause" | "resume" | "stop",
  now = Date.now()
): boolean {
  if (plan.state !== "running") return false;
  switch (action) {
    case "pause":
      if (plan.paused) return false;
      store.updatePlan(plan.id, { paused: true, why: "Paused" }, now);
      return true;
    case "resume":
      if (!plan.paused) return false;
      store.updatePlan(plan.id, { paused: false, why: null }, now);
      return true;
    case "stop":
      return store.end(plan.id, "stopped", "You stopped it", now);
  }
}
