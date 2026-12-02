/**
 * Runs from the Workflow tool: a script a Claude Code session ran that fans
 * work out to many agents (lib/claude-workflows.ts). Pure.
 */

import type { WorkflowInfo } from "../../claude-workflows";
import { clip, DETAIL_MAX, TITLE_MAX } from "../format";
import { detailFromInfo, workflowGraph } from "../steps";
import type { RunState, RunView } from "../types";

const STATE: Record<WorkflowInfo["status"], RunState> = {
  running: "running",
  done: "passed",
  failed: "failed",
  stopped: "cancelled",
};

/** "Phase 2 of 4: Build", or the phase alone when the list isn't known */
export function phaseLine(
  info: Pick<WorkflowInfo, "phase" | "phases">
): string | null {
  if (!info.phase) return null;
  const at = info.phases.indexOf(info.phase);
  return clip(
    at >= 0
      ? `Phase ${at + 1} of ${info.phases.length}: ${info.phase}`
      : info.phase,
    DETAIL_MAX
  );
}

export function workflowToRun(
  info: WorkflowInfo,
  session: { id: string; name: string; project_id: string | null },
  projectName: string | null,
  hub: { id: string; name: string }
): RunView | null {
  const startedAt = Date.parse(info.startedAt);
  if (!Number.isFinite(startedAt)) return null;
  const state = STATE[info.status] ?? "cancelled";
  const updated = Date.parse(info.updatedAt);
  const endedAt =
    state !== "running" && Number.isFinite(updated) ? updated : null;
  return {
    id: `workflow:${session.id}:${info.runId}`,
    source: "workflow",
    sourceId: info.runId,
    title: clip(info.name || "Workflow", TITLE_MAX),
    detail: phaseLine(info),
    where: workflowGraph(detailFromInfo(info), session.id, Date.now()).where,
    state,
    startedAt,
    endedAt,
    // File times: a copied folder can end "before" it started; then unknown
    durationMs:
      endedAt !== null && endedAt >= startedAt ? endedAt - startedAt : null,
    machine: hub,
    project: session.project_id
      ? { id: session.project_id, name: projectName ?? "Project" }
      : null,
    startedBy: {
      sessionId: session.id,
      name: clip(session.name || "A chat", TITLE_MAX),
    },
    actions: {
      open: { kind: "session", sessionId: session.id, machineId: null },
      // Nothing stops or restarts a workflow from outside its chat yet
      cancel: null,
      again: null,
    },
  };
}
