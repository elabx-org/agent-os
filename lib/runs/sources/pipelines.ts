/**
 * Runs from saved pipelines (Labs' Pipelines): one run per pipeline run,
 * its steps each an ordinary command run of their own. The hub's own
 * records; nothing is asked of a machine. Pure.
 */

import type { CodeFrom } from "../../commands/types";
import { clip, TITLE_MAX } from "../format";
import {
  pipelineGraph,
  pipelineRunState,
  pipelineStepFacts,
  spaceFacts,
  type PipelineRunInput,
} from "../pipeline-steps";
import type { RunView } from "../types";
import { readSource } from "../../pipelines/triggers";

function codeFromOf(raw: string): CodeFrom | null {
  try {
    const v = JSON.parse(raw) as Partial<CodeFrom> | null;
    return v &&
      (v.kind === "session" || v.kind === "project") &&
      typeof v.id === "string" &&
      typeof v.name === "string"
      ? {
          kind: v.kind,
          id: v.id,
          name: v.name,
          ...(typeof v.commit === "string" && /^[0-9a-f]{40}$/.test(v.commit)
            ? { commit: v.commit }
            : {}),
        }
      : null;
  } catch {
    return null;
  }
}

function triggerOf(raw: string | null | undefined): RunView["trigger"] {
  const s = readSource(raw);
  return s
    ? {
        kind: s.kind,
        text: s.text,
        ...(s.pr !== undefined ? { pr: s.pr } : {}),
        ...(s.sha !== undefined ? { sha: s.sha } : {}),
      }
    : null;
}

export function pipelineToRun(
  input: PipelineRunInput,
  projectNames: ReadonlyMap<string, string>,
  hub: { id: string; name: string },
  now = Date.now()
): RunView {
  const { row } = input;
  const graph = pipelineGraph(input, now);
  const facts = pipelineStepFacts(input, now);
  const over = row.state !== "running";
  const endedAt = over ? (row.ended_at ?? null) : null;
  const current = graph.current
    ? facts[Number(graph.current.slice(1))]
    : undefined;
  const failed =
    row.failed_step !== null && row.failed_step !== undefined
      ? facts[row.failed_step]
      : undefined;
  const newest = [...input.steps]
    .reverse()
    .map((s) => (s.cmd_id ? input.commands.get(s.cmd_id) : null))
    .find((c) => c?.code);
  const codeFrom = codeFromOf(row.code_from) ?? {
    kind: "project",
    id: row.project_id,
    name: "Project",
  };
  return {
    id: `pipeline:${row.id}`,
    source: "pipeline",
    sourceId: row.id,
    title: clip(`${row.name} #${row.number}`, TITLE_MAX),
    detail: (failed ?? current)?.line ?? null,
    where: graph.where,
    state: pipelineRunState(input),
    startedAt: row.created_at,
    endedAt,
    durationMs: endedAt !== null ? Math.max(0, endedAt - row.created_at) : null,
    machine:
      row.machine_id === "hub"
        ? hub
        : { id: row.machine_id, name: input.machineName },
    project: row.home
      ? { id: row.project_id, name: row.project_name ?? "Project" }
      : {
          id: row.project_id,
          name: projectNames.get(row.project_id) ?? "Project",
        },
    trigger: triggerOf(row.source),
    startedBy:
      row.via === "chat" && row.origin_session
        ? { sessionId: row.origin_session, name: row.origin_name ?? "A chat" }
        : null,
    actions: {
      open:
        row.via === "chat" && row.origin_session
          ? { kind: "session", sessionId: row.origin_session, machineId: null }
          : row.home
            ? null
            : { kind: "project", projectId: row.project_id },
      // DELETE /api/pipeline-runs/[id]: the user's (a chat only its own)
      cancel: over
        ? null
        : {
            method: "DELETE",
            path: `/api/pipeline-runs/${row.id}`,
            asUser: true,
            hub: true,
          },
      // POST /api/pipeline-runs {again, hash}: the page adds the hash the
      // owner saw in its confirmation; without it the hub refuses
      again: over
        ? {
            method: "POST",
            path: "/api/pipeline-runs",
            body: { again: row.id },
            asUser: true,
            hub: true,
          }
        : null,
    },
    pipeline: {
      file: row.file,
      number: row.number,
      version: row.hash.slice(0, 8),
      hash: row.hash,
      allowedBy: row.allowed_by,
      steps: facts,
      failedStep: row.failed_step ?? null,
      code: newest?.code ?? null,
      codeFrom,
      againOf: row.again_of ?? null,
      ...spaceFacts(input, now),
    },
  };
}
