"use client";

/**
 * Saved pipelines (Labs' Pipelines) for the owner's page: typed calls to
 * the hub's /api/pipelines and /api/pipeline-runs routes, always on the hub
 * whichever machine the tab is on, with the owner's proof renewed once on
 * a refusal. Nothing here asks anything by itself: the Pipelines sheet asks
 * only while it is open, and only with Labs' Runs and Pipelines on.
 */

import { useQuery } from "@tanstack/react-query";
import { useSnapshot } from "valtio";
import { fetchOn } from "@/lib/client/machine";
import { refusalText, reprove } from "@/lib/client/user-fetch";
import { HUB_TARGET } from "@/lib/machine-marker";
import type {
  PipelineDef,
  PipelineFull,
  PipelineList,
  PipelineListItem,
} from "@/lib/pipelines/types";
import type { RunView } from "@/lib/runs/types";
import { placesStore } from "@/stores/places";
import { markRunsFresh } from "./runs";

export const pipelineKeys = {
  all: ["pipelines"] as const,
  list: (project: string) => [...pipelineKeys.all, "list", project] as const,
  one: (project: string, file: string) =>
    [...pipelineKeys.all, "one", project, file] as const,
};

/** A refusal in words; `conflict` when the file changed since it was opened */
export class PipelineError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly conflict: "changed" | "taken" | null = null,
    readonly field: string | null = null
  ) {
    super(message);
  }
}

async function hubCall(path: string, init?: RequestInit): Promise<Response> {
  let res = await fetchOn(HUB_TARGET, path, init);
  if (res.status === 403) {
    await reprove();
    res = await fetchOn(HUB_TARGET, path, init);
  }
  return res;
}

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await hubCall(path, init);
  const body = (await res.json().catch(() => ({}))) as T & {
    error?: string;
    reason?: string;
    conflict?: unknown;
    field?: unknown;
  };
  if (!res.ok)
    throw new PipelineError(
      res.status === 404 && body.error === "not_found"
        ? "Pipelines are off. Turn them on in Settings, Labs."
        : refusalText(body),
      res.status,
      body.conflict === "changed" || body.conflict === "taken"
        ? body.conflict
        : null,
      typeof body.field === "string" ? body.field : null
    );
  return body;
}

const send = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

const q = encodeURIComponent;

export const readPipelines = (project: string) =>
  json<PipelineList>(`/api/pipelines?project=${q(project)}`);

export const readPipeline = (project: string, file: string) =>
  json<PipelineFull>(`/api/pipelines/${q(file)}?project=${q(project)}`);

/** A project's pipelines, asked only while the sheet is open */
export function usePipelines(project: string | null, open: boolean) {
  const { runs } = useSnapshot(placesStore);
  return useQuery({
    queryKey: pipelineKeys.list(project ?? ""),
    queryFn: () => readPipelines(project!),
    enabled: runs && open && !!project,
    staleTime: 2000,
    retry: false,
    refetchOnWindowFocus: open,
  });
}

/** One pipeline in full (its text, what changed, its runs), while it is shown */
export function usePipeline(
  project: string | null,
  file: string | null,
  open: boolean
) {
  const { runs } = useSnapshot(placesStore);
  return useQuery({
    queryKey: pipelineKeys.one(project ?? "", file ?? ""),
    queryFn: () => readPipeline(project!, file!),
    enabled: runs && open && !!project && !!file,
    staleTime: 2000,
    retry: false,
    refetchOnWindowFocus: open,
  });
}

/** A new pipeline in the project; saving approves it */
export const savePipeline = (project: string, def: PipelineDef) =>
  json<{ item: PipelineListItem }>(
    "/api/pipelines",
    send("POST", { project, def })
  ).then((b) => b.item);

/** An edit of the version that was opened; saving approves it */
export const editPipeline = (
  project: string,
  file: string,
  def: PipelineDef,
  baseHash: string
) =>
  json<{ item: PipelineListItem }>(
    `/api/pipelines/${q(file)}`,
    send("PUT", { project, def, baseHash })
  ).then((b) => b.item);

/** Approves the version that was shown */
export const approvePipeline = (project: string, file: string, hash: string) =>
  json<{ item: PipelineListItem }>(
    `/api/pipelines/${q(file)}`,
    send("POST", { op: "approve", project, file, hash })
  ).then((b) => b.item);

/** Runs the version that was shown (and approves it) */
export async function startPipeline(
  project: string,
  file: string,
  hash: string
): Promise<RunView> {
  const { run } = await json<{ run: RunView }>(
    "/api/pipeline-runs",
    send("POST", { project, file, hash })
  );
  markRunsFresh();
  return run;
}

/** The same stored version as an earlier run, once more */
export async function runPipelineAgain(
  id: string,
  hash: string
): Promise<RunView> {
  const { run } = await json<{ run: RunView }>(
    "/api/pipeline-runs",
    send("POST", { again: id, hash })
  );
  markRunsFresh();
  return run;
}

/** Stops the step in flight; the rest don't run */
export async function stopPipeline(id: string): Promise<RunView> {
  const { run } = await json<{ run: RunView }>(`/api/pipeline-runs/${q(id)}`, {
    method: "DELETE",
  });
  markRunsFresh();
  return run;
}
