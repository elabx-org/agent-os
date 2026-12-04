/**
 * Labs' Automations, running them: one pass over every automation that is
 * on (the server loop, lib/automations/loop.ts) and Run now (the owner's
 * route). The world comes in as deps, so the tests drive it with fakes.
 * Server only.
 */

import {
  afterRun,
  CAP_LINE,
  decideDue,
  failedLine,
  runNotice,
  startedLine,
  startsLeft,
} from "./rules";
import type { AutomationStore } from "./store";
import { AUTO_REFUSALS, type Automation, type AutomationRun } from "./types";

/** Whether a run can start on its machine now */
export type MachineCheck =
  | { ok: true }
  /** Wait for it (offline): a scheduled run waits, Run now is refused */
  | { ok: false; wait: true; why: string }
  /** It can't start there at all (not linked, chats not allowed): a failure */
  | { ok: false; wait: false; why: string };

export interface RunnerDeps {
  store: AutomationStore;
  now(): number;
  timeZone(): string;
  machine(target: string): MachineCheck;
  /** The last run's chat is still working (this server's chats only) */
  lastRunWorking(run: AutomationRun | null): boolean;
  /** Starts the chat; throws an Error whose message says why not */
  start(a: Automation): Promise<{ sessionId: string; name: string }>;
  tell(notice: { title: string; body: string }, sessionId: string | null): void;
}

export type RunAnswer =
  | { ok: true; run: AutomationRun }
  | { ok: false; status: number; code: string; error: string };

/** Starts one run that was claimed; records it and its outcome */
async function startClaimed(
  a: Automation,
  via: AutomationRun["via"],
  dueAt: number | null,
  late: boolean,
  deps: RunnerDeps
): Promise<AutomationRun> {
  const { store } = deps;
  const at = deps.now();
  const run = store.addRun({
    automationId: a.id,
    via,
    dueAt,
    startedAt: at,
    endedAt: null,
    state: "starting",
    target: a.target,
    sessionId: null,
    sessionName: null,
    line: "Starting",
  });
  let ok = false;
  let why: string | null = null;
  let line: string;
  let sessionId: string | null = null;
  let sessionName: string | null = null;
  const machine = deps.machine(a.target);
  if (!machine.ok) {
    why = machine.why;
    line = failedLine(why);
  } else {
    try {
      const started = await deps.start(a);
      ok = true;
      sessionId = started.sessionId;
      sessionName = started.name;
      line = startedLine(
        started.name,
        late && dueAt !== null ? { due: dueAt, at, tz: deps.timeZone() } : null
      );
    } catch (error) {
      why =
        (error instanceof Error && error.message.slice(0, 200)) ||
        "the chat couldn't be started";
      line = failedLine(why);
    }
  }
  store.endRun(run.id, {
    state: ok ? "started" : "failed",
    line,
    sessionId,
    sessionName,
  });
  // Read again: the owner may have turned it off or on meanwhile
  const fresh = store.get(a.id) ?? a;
  const after = afterRun(fresh, ok, why);
  store.release(a.id, after);
  if (!ok) {
    deps.tell(runNotice(a.name, "failed", line), null);
    if (after.paused)
      deps.tell(runNotice(a.name, "paused", after.pausedWhy ?? line), null);
  }
  return {
    ...run,
    state: ok ? "started" : "failed",
    line,
    sessionId,
    sessionName,
    endedAt: deps.now(),
  };
}

/** Runs in the last hour against the cap */
function capLeft(deps: RunnerDeps): number {
  const now = deps.now();
  return startsLeft(deps.store.runsSince(now - 3600_000), now);
}

/** The owner's Run now: on or off, outside its schedule, within the cap */
export async function runNow(id: string, deps: RunnerDeps): Promise<RunAnswer> {
  const a = deps.store.get(id);
  if (!a)
    return { ok: false, status: 404, code: "gone", error: AUTO_REFUSALS.gone };
  if (a.running)
    return { ok: false, status: 409, code: "busy", error: AUTO_REFUSALS.busy };
  if (capLeft(deps) <= 0)
    return { ok: false, status: 429, code: "cap", error: AUTO_REFUSALS.cap };
  const machine = deps.machine(a.target);
  if (!machine.ok && machine.wait)
    return {
      ok: false,
      status: 409,
      code: "offline",
      error: `${machine.why}. Try again when it's back.`,
    };
  if (!deps.store.claim(a.id, deps.now(), null))
    return { ok: false, status: 409, code: "busy", error: AUTO_REFUSALS.busy };
  const run = await startClaimed(a, "now", null, false, deps);
  return { ok: true, run };
}

/** What one pass did, for the log and the tests */
export interface PassReport {
  started: number;
  failed: number;
  skipped: number;
  waiting: number;
}

/** One pass over every automation that is on and due */
export async function automationsPass(deps: RunnerDeps): Promise<PassReport> {
  const report: PassReport = { started: 0, failed: 0, skipped: 0, waiting: 0 };
  const { store } = deps;
  store.settleStale(deps.now());
  const tz = deps.timeZone();
  for (const a of store.list(deps.now())) {
    try {
      const now = deps.now();
      if (!a.enabled || a.nextRunAt === null || now < a.nextRunAt) continue;
      const machine = deps.machine(a.target);
      const block =
        !machine.ok && machine.wait
          ? machine.why
          : capLeft(deps) <= 0
            ? CAP_LINE
            : deps.lastRunWorking(a.lastRun)
              ? "The last run is still working"
              : null;
      const step = decideDue(a, now, { starting: a.running, block }, tz);
      if (step.do === "nothing") continue;
      if (step.do === "wait") {
        store.setWaiting(a.id, step.why, now);
        report.waiting++;
        continue;
      }
      if (step.do === "skip") {
        if (!store.skip(a.id, a.nextRunAt, step.next, now)) continue;
        store.addRun({
          automationId: a.id,
          via: "schedule",
          dueAt: a.nextRunAt,
          startedAt: now,
          endedAt: now,
          state: "skipped",
          target: a.target,
          sessionId: null,
          sessionName: null,
          line: step.line,
        });
        deps.tell(runNotice(a.name, "skipped", step.line), null);
        report.skipped++;
        continue;
      }
      // Claimed with the next slot written first: a restart never runs it again
      if (!store.claim(a.id, now, { was: a.nextRunAt, next: step.next }))
        continue;
      const run = await startClaimed(
        a,
        "schedule",
        a.nextRunAt,
        step.late,
        deps
      );
      if (run.state === "started") report.started++;
      else report.failed++;
    } catch (error) {
      console.error("[automations]", error);
    }
  }
  return report;
}
