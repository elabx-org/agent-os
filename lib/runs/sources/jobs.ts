/**
 * Runs from jobs: work a chat on the hub handed to a linked machine
 * (lib/jobs, machine_jobs). The hub's own record of each; nothing is asked
 * of the machine. Pure.
 */

import { isOver, type Job, type JobState } from "../../jobs/types";
import { clip, TITLE_MAX } from "../format";
import { jobGraph } from "../steps";
import type { RunState, RunView } from "../types";

const STATE: Record<JobState, RunState> = {
  queued: "queued",
  sending: "running",
  running: "running",
  waiting: "waiting",
  done: "passed",
  failed: "failed",
  stopped: "cancelled",
};

const firstLine = (text: string) =>
  text
    .split("\n")
    .find((l) => l.trim())
    ?.trim() ?? "";

export function jobToRun(
  job: Job,
  projectNames: ReadonlyMap<string, string>
): RunView {
  const state = STATE[job.state];
  const startedAt = job.startedAt ?? job.createdAt;
  const over = isOver(job.state);
  const endedAt = over ? (job.endedAt ?? null) : null;
  return {
    where: jobGraph({ ...job, sentAt: job.sentAt ?? null }, Date.now()).where,
    id: `job:${job.id}`,
    source: "job",
    sourceId: job.id,
    title: clip(job.title.trim() || firstLine(job.task) || "Job", TITLE_MAX),
    detail:
      (job.state === "waiting" ? job.question : null) ??
      (over ? null : job.step) ??
      job.error ??
      null,
    state,
    startedAt,
    endedAt,
    durationMs: endedAt !== null ? Math.max(0, endedAt - startedAt) : null,
    machine: { id: job.machineId, name: job.machineName },
    project: job.projectId
      ? {
          id: job.projectId,
          name: projectNames.get(job.projectId) ?? "Project",
        }
      : null,
    startedBy: job.sessionId
      ? { sessionId: job.sessionId, name: job.sessionName ?? "A chat" }
      : null,
    actions: {
      open: job.sessionId
        ? { kind: "session", sessionId: job.sessionId, machineId: null }
        : null,
      // DELETE /api/jobs/[id]: ownerWrite (an agent only its own)
      cancel: over
        ? null
        : {
            method: "DELETE",
            path: `/api/jobs/${job.id}`,
            asUser: true,
            hub: true,
          },
      // POST /api/jobs {again}: ownerWrite; runAgain needs the chat that sent it
      again:
        over && job.sessionId
          ? {
              method: "POST",
              path: "/api/jobs",
              body: { again: job.id },
              asUser: true,
              hub: true,
            }
          : null,
    },
  };
}
