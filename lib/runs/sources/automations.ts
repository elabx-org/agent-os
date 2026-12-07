/**
 * Runs from Labs' Automations: each time an automation fired, on its
 * schedule or tried once by the owner, as a run of its own kind, read from
 * automation_runs as it is stored (lib/automations/store.ts). Nothing here
 * starts or changes anything: Open goes to the chat it started. Pure.
 */

import type { AutomationRun } from "../../automations/types";
import { HERE } from "../../automations/types";
import { clip, TITLE_MAX } from "../format";
import type { RunGraph, StepState } from "../steps";
import type { StepSummary } from "../summary";
import type { RunState, RunView } from "../types";

/** The run page's id after "automation:": the run's own number */
export const AUTOMATION_RUN_ID = /^[1-9]\d{0,14}$/;

export function automationRunState(state: AutomationRun["state"]): RunState {
  switch (state) {
    case "starting":
      return "queued";
    case "started":
      return "running";
    case "done":
      return "passed";
    case "failed":
      return "failed";
    case "skipped":
      return "cancelled";
  }
}

/** When it was over: its chat's finish, else the start's end for one that never ran a chat */
function endOf(run: AutomationRun): number | null {
  if (run.state === "done" || run.state === "failed")
    return run.finishedAt ?? run.endedAt;
  if (run.state === "skipped") return run.endedAt;
  return null;
}

/** Where it stands, in words */
export function automationWhere(run: AutomationRun): string {
  if (run.state === "starting") return "Starting its chat";
  if (run.state === "started") return "Its chat is working";
  return clip(run.line, 200);
}

/** "Started by: schedule" or "Tried by you" */
export function automationTrigger(
  run: Pick<AutomationRun, "via">
): NonNullable<RunView["trigger"]> {
  return run.via === "now"
    ? { kind: "you", text: "Tried by you" }
    : { kind: "schedule", text: "schedule" };
}

export function automationToRun(
  run: AutomationRun,
  automation: {
    name: string;
    projectId: string | null;
    projectName: string | null;
  } | null,
  machine: { id: string; name: string }
): RunView {
  const state = automationRunState(run.state);
  const ended = endOf(run);
  const first = run.summary?.split("\n").find((l) => l.trim()) ?? null;
  return {
    id: `automation:${run.id}`,
    source: "automation",
    sourceId: String(run.id),
    title: clip(automation?.name ?? "Automation", TITLE_MAX),
    detail: first ? clip(first.trim(), 200) : null,
    where: automationWhere(run),
    state,
    startedAt: run.startedAt,
    endedAt: ended,
    durationMs: ended === null ? null : Math.max(0, ended - run.startedAt),
    machine,
    project:
      automation?.projectId && automation.projectName
        ? { id: automation.projectId, name: automation.projectName }
        : null,
    startedBy: null,
    trigger: automationTrigger(run),
    actions: {
      open: run.sessionId
        ? {
            kind: "session",
            sessionId: run.sessionId,
            machineId: run.target === HERE ? null : run.target,
          }
        : null,
      // Stopping is its chat's; again is Try it once, on its page
      cancel: null,
      again: null,
    },
  };
}

const STEP_OF: Record<RunState, StepState> = {
  queued: "waiting",
  running: "going",
  waiting: "going",
  passed: "passed",
  failed: "failed",
  cancelled: "cancelled",
};

/** One step: its chat */
export function automationGraph(view: RunView): RunGraph {
  return {
    columns: [
      {
        id: "chat",
        name: null,
        steps: [
          {
            id: "chat",
            name: "Its chat",
            state: STEP_OF[view.state],
            startedAt: view.startedAt,
            endedAt: view.endedAt,
            line: view.where,
            pick: { kind: "run" },
          },
        ],
      },
    ],
    current: "chat",
    where: view.where,
    done: view.state === "passed" ? 1 : 0,
    total: 1,
  };
}

/** What the step says when picked: how it went, and its chat's summary */
export function automationStepDetails(
  run: AutomationRun
): Record<string, StepSummary> {
  const sentences = [
    run.via === "now"
      ? "Tried by you, outside its schedule."
      : "Started by its schedule.",
    automationWhere(run),
  ];
  return {
    chat: {
      sentences,
      text: run.summary ? { label: "What it said", body: run.summary } : null,
    },
  };
}
