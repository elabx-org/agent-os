/**
 * Labs' Automations, running them: one pass over every automation that is
 * on (the server loop, lib/automations/loop.ts), Try it once (the owner's
 * route), and a run's chat finishing its turn (the session watch's edges).
 * The world comes in as deps, so the tests drive it with fakes. Server only.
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
import { automationNotice, shouldTell } from "./notify";
import type { AutomationStore } from "./store";
import { AUTO_REFUSALS, type Automation, type AutomationRun } from "./types";

/** Whether a run can start on its machine now */
export type MachineCheck =
  | { ok: true }
  /** Wait for it (offline): a scheduled run waits, Try it once is refused */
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
  /**
   * Records the notice in the history; pushes it when `push` (the
   * automation's choice) and the app's own switches allow. `finish`: it is
   * a finished run's notice, not a failure
   */
  tell(
    notice: { title: string; body: string },
    sessionId: string | null,
    push?: boolean,
    finish?: boolean
  ): void;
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
  // Tried by the owner: never moves the schedule, counts no failure
  const tried = via === "now";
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
  const after = tried ? null : afterRun(fresh, ok, why);
  if (after) store.release(a.id, after);
  else store.releaseClaim(a.id);
  if (!ok) {
    const push = shouldTell(fresh.notify, "failed", null);
    const failed = runNotice(a.name, "failed", line);
    deps.tell(
      tried ? { ...failed, title: `${failed.title} (tried by you)` } : failed,
      null,
      push
    );
    if (after?.paused)
      deps.tell(
        runNotice(a.name, "paused", after.pausedWhy ?? line),
        null,
        shouldTell(fresh.notify, "paused", null)
      );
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

/**
 * The owner's Try it once: on or off, outside its schedule (its next slot
 * stays as it is), within the cap; its failure doesn't count towards
 * pausing it. Marked "now" in its history: Tried by you
 */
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
        deps.tell(
          runNotice(a.name, "skipped", step.line),
          null,
          shouldTell(a.notify, "skipped", null)
        );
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

/** How a run's chat ended its turn, from the session watch */
export type ChatEnd =
  /** It finished its turn (no permission prompt up) */
  | "done"
  /** Its terminal went away */
  | "gone";

/**
 * A stable status change of a chat, as a run's end: back to waiting after
 * working with no prompt up is its turn done; dead or gone is gone. A
 * prompt up waits for the owner, so it isn't an end
 */
export function chatEnd(edge: {
  from: string | null;
  to: string;
  promptUp?: boolean;
}): ChatEnd | null {
  if (edge.to === "gone" || edge.to === "dead") return "gone";
  if (
    (edge.to === "waiting" || edge.to === "idle") &&
    edge.from === "running" &&
    !edge.promptUp
  )
    return "done";
  return null;
}

/** The history's line for a run whose chat finished */
export const FINISHED_LINE = "Finished";
export const GONE_LINE = "Failed: its chat ended without a reply";

/**
 * A run's chat ended its turn: the run is over, its summary kept, and the
 * owner told by the automation's choice. Once: a second edge, or a second
 * process, finds it over already. `reply`: its chat's last reply
 */
export function finishChat(
  sessionId: string,
  end: ChatEnd,
  reply: string | null,
  deps: Pick<RunnerDeps, "store" | "now" | "tell">
): AutomationRun | null {
  const { store } = deps;
  const run = store.workingRunOf(sessionId);
  if (!run) return null;
  const summary = reply?.trim() ? reply.trim() : null;
  const failed = end === "gone" && !summary;
  const state = failed ? "failed" : "done";
  const line = failed ? GONE_LINE : FINISHED_LINE;
  const now = deps.now();
  if (!store.finishRun(run.id, { state, line, summary }, now)) return null;
  const a = store.get(run.automationId);
  if (a && store.claimNotice(run.id, now)) {
    const outcome = failed ? "failed" : "done";
    const notice = automationNotice(a.name, outcome, failed ? line : summary, {
      titleOnly: false,
      tried: run.via === "now",
    });
    deps.tell(
      notice,
      sessionId,
      shouldTell(a.notify, outcome, summary),
      outcome === "done"
    );
  }
  return store.run(run.id);
}
