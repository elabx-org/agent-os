/**
 * Runs from command runs: one shell command a machine (or this server) ran
 * in a copy of a chat's or a project's code (lib/commands). The hub's own
 * record of each; nothing is asked of the machine. Pure.
 */

import { isOver, type JobState } from "../../jobs/types";
import { commandResultText, type CommandRun } from "../../commands/types";
import { clip, TITLE_MAX } from "../format";
import { commandGraph, type CommandStage } from "../steps";
import type { RunState, RunView } from "../types";

const STATE: Record<JobState, RunState> = {
  queued: "queued",
  sending: "running",
  running: "running",
  waiting: "running",
  done: "passed",
  failed: "failed",
  stopped: "cancelled",
};

export function commandToRun(
  run: CommandRun,
  projectNames: ReadonlyMap<string, string>,
  hub: { id: string; name: string },
  now = Date.now()
): RunView {
  const over = isOver(run.state);
  const startedAt = run.startedAt ?? run.createdAt;
  const endedAt = over ? (run.endedAt ?? null) : null;
  const result = commandResultText(run, now);
  return {
    where: commandGraph(commandStepInput(run), now).where,
    id: `command:${run.id}`,
    source: "command",
    sourceId: run.id,
    title: clip(
      run.title.trim() ||
        run.command
          .split("\n")
          .find((l) => l.trim())
          ?.trim() ||
        "Command",
      TITLE_MAX
    ),
    detail: over ? (run.error ?? result) : result,
    state: STATE[run.state],
    startedAt,
    endedAt,
    durationMs: endedAt !== null ? Math.max(0, endedAt - startedAt) : null,
    machine:
      run.machineId === "hub"
        ? hub
        : { id: run.machineId, name: run.machineName },
    project: run.projectId
      ? {
          id: run.projectId,
          name: projectNames.get(run.projectId) ?? "Project",
        }
      : null,
    startedBy:
      run.via === "chat" && run.sessionId
        ? { sessionId: run.sessionId, name: run.sessionName ?? "A chat" }
        : null,
    actions: {
      open: run.sessionId
        ? { kind: "session", sessionId: run.sessionId, machineId: null }
        : run.projectId
          ? { kind: "project", projectId: run.projectId }
          : null,
      // DELETE /api/commands/[id]: the user's (a chat only its own)
      cancel: over
        ? null
        : {
            method: "DELETE",
            path: `/api/commands/${run.id}`,
            asUser: true,
            hub: true,
          },
      // POST /api/commands {again}: the user's, on the code as it is now
      again: over
        ? {
            method: "POST",
            path: "/api/commands",
            body: { again: run.id },
            asUser: true,
            hub: true,
          }
        : null,
    },
    command: {
      command: run.command,
      exitCode: run.exitCode,
      endReason: run.endReason,
      result,
      log: run.log,
      limitMs: run.limitMs,
      codeFrom: run.codeFrom,
      code: run.code,
      state: run.state,
      offline: run.offline,
      startedAt: run.startedAt,
      queuedAt: run.createdAt,
      sentAt: run.sentAt,
      setupAt: run.setupAt,
      endStage: run.endStage,
      ahead: run.ahead,
      keep: run.keep,
      kept: run.kept,
    },
  };
}

/** A command run as the step model takes it */
export function commandStepInput(run: CommandRun) {
  return {
    id: run.id,
    title: run.title,
    state: run.state,
    endReason: run.endReason,
    exitCode: run.exitCode,
    error: run.error,
    step: run.step,
    machineId: run.machineId,
    machineName: run.machineName,
    offline: run.offline,
    ahead: run.ahead,
    createdAt: run.createdAt,
    sentAt: run.sentAt,
    setupAt: run.setupAt,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    endStage: run.endStage as CommandStage | null,
    code: run.code,
    limitMs: run.limitMs,
  };
}
