/**
 * Runs from a project's scripts (lib/script-runs.ts, script_runs). A run in
 * the background has a log and can be stopped; one typed into a session's
 * terminal can only be stopped there. Pure.
 */

import type { ScriptRun, ScriptRunStatus } from "../../project-config-types";
import { clip, DETAIL_MAX, TITLE_MAX } from "../format";
import { scriptWhere } from "../steps";
import type { RunState, RunView } from "../types";

const STATE: Record<ScriptRunStatus, RunState> = {
  running: "running",
  passed: "passed",
  failed: "failed",
  stopped: "cancelled",
};

export function scriptToRun(
  row: ScriptRun,
  scriptName: string | null,
  projectName: string | null,
  hub: { id: string; name: string }
): RunView {
  const state = STATE[row.status] ?? "cancelled";
  const endedAt = state === "running" ? null : (row.finished_at ?? null);
  const exit =
    state === "failed" && row.exit_code !== null
      ? ` · exit ${row.exit_code}`
      : "";
  return {
    id: `script:${row.id}`,
    source: "script",
    sourceId: row.id,
    title: clip(scriptName?.trim() || row.script_id, TITLE_MAX),
    detail: `${clip(row.command, DETAIL_MAX)}${exit}`,
    where: scriptWhere({
      state,
      exitCode: row.exit_code,
      // Typed into a terminal: no log of its own (inTerminal)
      inTerminal: state === "running" && !row.log_path,
    }),
    state,
    startedAt: row.started_at,
    endedAt,
    durationMs: endedAt !== null ? Math.max(0, endedAt - row.started_at) : null,
    machine: hub,
    project: { id: row.project_id, name: projectName ?? "Project" },
    // No chat is stored with a script run
    startedBy: null,
    actions: {
      open: { kind: "project", projectId: row.project_id },
      // POST /api/script-runs/[id]/stop: requireUser; background runs only
      cancel:
        state === "running" && row.log_path
          ? {
              method: "POST",
              path: `/api/script-runs/${row.id}/stop`,
              asUser: true,
              hub: true,
            }
          : null,
      // Its folder and chat aren't stored: run it again from the project
      again: null,
    },
  };
}

/** A run typed into a terminal: stopped there, not from here */
export const inTerminal = (run: RunView) =>
  run.source === "script" && run.state === "running" && !run.actions.cancel;
