/**
 * Runs from Labs' Coordinator chats: a coordinator's plan as a run, its
 * tasks as steps in plan order, read from the plan as it is stored
 * (lib/coordinator). Nothing here starts, answers or changes anything:
 * Open goes to the plan's Work panel, where the owner acts. Pure.
 */

import { countsLine } from "../../coordinator/rules";
import type { Plan, PlanTask, TaskState } from "../../coordinator/types";
import type { StepSummary } from "../summary";
import type { RunColumn, RunGraph, RunStep, StepState } from "../steps";
import { clip, TITLE_MAX } from "../format";
import type { RunState, RunView } from "../types";

export const PLAN_RUN_ID = /^plan_[0-9a-f]{12}$/;

/** A plan's state as a run's: waiting while a worker needs the owner */
export function planRunState(plan: Pick<Plan, "state" | "tasks">): RunState {
  if (plan.state === "done") return "passed";
  if (plan.state === "stopped") return "cancelled";
  if (plan.tasks.some((t) => t.state === "needs_you")) return "waiting";
  if (plan.tasks.some((t) => t.state === "working")) return "running";
  return "queued";
}

const STEP_OF: Record<TaskState, StepState> = {
  queued: "waiting",
  working: "going",
  needs_you: "going",
  done: "passed",
  stopped: "cancelled",
};

/** "2 of 5 tasks done · 1 needs you", or how it ended */
export function planWhere(
  plan: Pick<Plan, "state" | "paused" | "why" | "tasks">
) {
  const n = plan.tasks.length;
  const done = plan.tasks.filter((t) => t.state === "done").length;
  if (plan.state === "done") return `All ${n} tasks done`;
  if (plan.state === "stopped")
    return plan.why ? `Stopped: ${plan.why}` : "Stopped";
  const needs = plan.tasks.filter((t) => t.state === "needs_you").length;
  const parts = [`${done} of ${n} ${n === 1 ? "task" : "tasks"} done`];
  if (needs) parts.push(`${needs} ${needs === 1 ? "needs" : "need"} you`);
  if (plan.paused) parts.push("paused");
  return parts.join(" · ");
}

function taskLine(t: PlanTask): string | null {
  if (t.state === "needs_you")
    return clip(`Needs you: ${t.line ?? "waiting"}`, 200);
  if (t.state === "done") return t.result ? clip(t.result, 200) : null;
  return t.line ? clip(t.line, 200) : null;
}

/** The tasks as steps, one column each in plan order */
export function planGraph(
  plan: Pick<Plan, "state" | "paused" | "why" | "tasks">
): RunGraph {
  const columns: RunColumn[] = plan.tasks.map((t) => {
    const step: RunStep = {
      id: `task:${t.id}`,
      name: clip(t.title, 120) || "Task",
      state: STEP_OF[t.state],
      startedAt: t.startedAt,
      endedAt: t.state === "done" || t.state === "stopped" ? t.endedAt : null,
      line: taskLine(t),
      pick: { kind: "run" },
    };
    return { id: `task:${t.id}`, name: null, steps: [step] };
  });
  if (!columns.length)
    columns.push({ id: "tasks:none", name: null, steps: [], note: "No tasks" });
  const steps = columns.flatMap((c) => c.steps);
  const needs = plan.tasks.find((t) => t.state === "needs_you");
  const current =
    (needs && `task:${needs.id}`) ??
    steps.find((s) => s.state === "going")?.id ??
    [...steps].reverse().find((s) => s.state === "passed")?.id ??
    steps[0]?.id ??
    null;
  return {
    columns,
    current,
    where: planWhere(plan),
    done: plan.tasks.filter((t) => t.state === "done").length,
    total: plan.tasks.length,
  };
}

const SENTENCE: Record<TaskState, string> = {
  queued:
    "Queued. It starts when a slot frees up and the tasks it follows are done.",
  working: "Its worker chat is on it.",
  needs_you:
    "Its worker is waiting for you. Only you can answer, in the Work panel or its chat.",
  done: "Done.",
  stopped: "Stopped.",
};

/** What each task's step says when picked */
export function planStepDetails(
  plan: Pick<Plan, "tasks">
): Record<string, StepSummary> {
  const out: Record<string, StepSummary> = {};
  for (const t of plan.tasks) {
    const sentences = [SENTENCE[t.state]];
    if (t.line && t.state !== "done") sentences.push(t.line);
    out[`task:${t.id}`] = {
      sentences,
      text: t.result ? { label: "What it delivered", body: t.result } : null,
    };
  }
  return out;
}

export function planToRun(
  plan: Plan,
  coordinator: string | null,
  projectName: string | null,
  hub: { id: string; name: string }
): RunView {
  const state = planRunState(plan);
  const over = plan.state !== "running";
  return {
    id: `plan:${plan.id}`,
    source: "plan",
    sourceId: plan.id,
    title: clip(plan.title, TITLE_MAX),
    detail: plan.tasks.length ? countsLine(plan.tasks) : null,
    where: planWhere(plan),
    state,
    startedAt: plan.createdAt,
    endedAt: over ? plan.updatedAt : null,
    durationMs: over ? Math.max(0, plan.updatedAt - plan.createdAt) : null,
    machine: hub,
    project:
      plan.projectId && projectName
        ? { id: plan.projectId, name: projectName }
        : null,
    startedBy: {
      sessionId: plan.sessionId,
      name: coordinator ?? "Coordinator",
    },
    actions: {
      open: { kind: "work", sessionId: plan.sessionId },
      // Pause, stop and the rest are the Work panel's, the owner's alone
      cancel: null,
      again: null,
    },
  };
}
