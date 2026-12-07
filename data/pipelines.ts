"use client";

/**
 * Saved pipelines (Labs' Pipelines) for the owner's page: typed calls to
 * the hub's /api/pipelines and /api/pipeline-runs routes, always on the hub
 * whichever machine the tab is on, with the owner's proof renewed once on
 * a refusal. Nothing here asks anything by itself: the Pipelines sheet asks
 * only while it is open, and only with Labs' Runs and Pipelines on.
 */

import { useMemo } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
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
import {
  MACHINE_ANSWER_MAX,
  checkMachineFull,
  checkMachineItem,
  checkMachineList,
  checkMachineProjects,
  machinePipelinesNote,
  machineRefusal,
  pipelinesAnswerState,
  readCapped,
  type MachineOf,
  type MachinePipelinesState,
} from "@/lib/runs/machine-pipelines";
import type { RunView } from "@/lib/runs/types";
import type {
  TriggerSpec,
  TriggerView,
  TriggersResponse,
} from "@/lib/pipelines/triggers";
import { placesStore } from "@/stores/places";
import { useMachines } from "./machines";
import { markRunsFresh } from "./runs";

export const pipelineKeys = {
  all: ["pipelines"] as const,
  list: (project: string) => [...pipelineKeys.all, "list", project] as const,
  one: (project: string, file: string) =>
    [...pipelineKeys.all, "one", project, file] as const,
  triggers: (project: string, file: string) =>
    [...pipelineKeys.all, "triggers", project, file] as const,
};

/** A refusal in words; `conflict` when the file changed since it was opened */
export class PipelineError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly conflict:
      | "changed"
      | "taken"
      | "copy_gone"
      | "copy_taken"
      | null = null,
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
      body.conflict === "changed" ||
        body.conflict === "taken" ||
        body.conflict === "copy_gone" ||
        body.conflict === "copy_taken"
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

// ---- triggers (Labs' Pipeline triggers): the owner's only ----

const triggersPath = (project: string, file: string, id?: string) =>
  `/api/pipelines/${q(file)}/triggers?project=${q(project)}${id ? `&id=${q(id)}` : ""}`;

/** A pipeline's triggers, asked only while its page is open and the flag is on */
export function usePipelineTriggers(
  project: string | null,
  file: string | null,
  open: boolean
) {
  const { runs } = useSnapshot(placesStore);
  return useQuery({
    queryKey: pipelineKeys.triggers(project ?? "", file ?? ""),
    queryFn: () => json<TriggersResponse>(triggersPath(project!, file!)),
    enabled: runs && open && !!project && !!file,
    staleTime: 2000,
    retry: false,
    refetchInterval: open ? 15_000 : false,
    refetchOnWindowFocus: open,
  });
}

/** A new trigger, on unless `on` is false (turning it on may ask your iPhone) */
export const addPipelineTrigger = (
  project: string,
  file: string,
  trigger: TriggerSpec,
  on = true
) =>
  json<{ trigger: TriggerView }>(
    `/api/pipelines/${q(file)}/triggers`,
    send("POST", { project, trigger, on })
  ).then((b) => b.trigger);

/** Turned on or off, or changed */
export const changePipelineTrigger = (
  project: string,
  file: string,
  id: string,
  change: { on?: boolean; trigger?: TriggerSpec }
) =>
  json<{ trigger: TriggerView }>(
    `/api/pipelines/${q(file)}/triggers`,
    send("PATCH", { project, id, ...change })
  ).then((b) => b.trigger);

export const removePipelineTrigger = (
  project: string,
  file: string,
  id: string
) => json<{ ok: true }>(triggersPath(project, file, id), { method: "DELETE" });

/** The pipeline's triggered runs an hour */
export const setPipelineTriggerCap = (
  project: string,
  file: string,
  perHour: number
) =>
  json<{ perHour: number }>(
    `/api/pipelines/${q(file)}/triggers`,
    send("PATCH", { project, perHour })
  ).then((b) => b.perHour);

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

/**
 * The owner's answer to a run's approve step (`id` is its pl_ id). An
 * approval names the run's pipeline and project, as phone approval shows it
 */
export async function answerApproveStep(
  id: string,
  input: {
    step: number;
    answer: "approve" | "reject";
    file: string;
    project: string;
  }
): Promise<RunView> {
  const { run } = await json<{ run: RunView }>(
    `/api/pipeline-runs/${q(id)}`,
    send("POST", input)
  );
  markRunsFresh();
  return run;
}

// ---- the second slice: run again from a step, and a linked machine's own projects ----

/**
 * A failed or stopped run once more from the step it stopped at, in the
 * copy of the code it left behind (`id` is its pl_ id)
 */
export async function runPipelineAgainFrom(
  id: string,
  hash: string,
  from: number
): Promise<RunView> {
  const { run } = await json<{ run: RunView }>(
    "/api/pipeline-runs",
    send("POST", { again: id, hash, from })
  );
  markRunsFresh();
  return run;
}

/**
 * A pipeline of a project that lives only on a linked machine: started on
 * this server with the exact text the owner was shown (the server works
 * out its hash itself); the machine checks its own approval at each step
 */
export async function startHomePipeline(input: {
  machine: { id: string; name: string };
  project: { id: string; name: string };
  file: string;
  hash: string;
  text: string;
}): Promise<RunView> {
  const { run } = await json<{ run: RunView }>(
    "/api/pipeline-runs",
    send("POST", {
      home: input.machine.id,
      project: input.project.id,
      projectName: input.project.name,
      file: input.file,
      hash: input.hash,
      text: input.text,
    })
  );
  markRunsFresh();
  return run;
}

const MACHINE_TIMEOUT_MS = 15_000;

/**
 * One request to a linked machine's own pipelines, through this page's
 * relay (POST /m/<id>/api/runs/pipelines), with the owner's proof renewed
 * once when the machine couldn't tell it was the owner. What comes back is
 * the machine's word: read capped here, then checked by the caller
 */
async function askMachinePipelines(
  machineId: string,
  body: Record<string, unknown>
): Promise<{ status: number; state: MachinePipelinesState; body: unknown }> {
  const ask = () =>
    fetchOn(machineId, "/api/runs/pipelines", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(MACHINE_TIMEOUT_MS),
    });
  const read = async (res: Response) => {
    const text = await readCapped(res, MACHINE_ANSWER_MAX);
    if (text === null) return { too: true, json: null as unknown };
    try {
      return { too: false, json: JSON.parse(text) as unknown };
    } catch {
      return { too: false, json: null as unknown };
    }
  };
  try {
    let res = await ask();
    let got = await read(res);
    if (
      res.status === 403 &&
      (got.json as { reason?: unknown } | null)?.reason === "no_proof"
    ) {
      await reprove();
      res = await ask();
      got = await read(res);
    }
    if (got.too) return { status: res.status, state: "error", body: null };
    return {
      status: res.status,
      state: pipelinesAnswerState(res.status, got.json),
      body: got.json,
    };
  } catch {
    return { status: 0, state: "error", body: null };
  }
}

/** A machine's answer that isn't what was asked for, in words */
function machineError(
  answer: { status: number; state: MachinePipelinesState; body: unknown },
  machine: MachineOf,
  fallback: string
): PipelineError {
  const refused = machineRefusal(answer.status, answer.body);
  if (refused)
    return new PipelineError(refused.text, answer.status, refused.conflict);
  if (answer.state === "ok")
    return new PipelineError(fallback, answer.status || 502);
  return new PipelineError(
    machinePipelinesNote(answer.state, machine.name),
    answer.status || 502
  );
}

/** One linked machine's projects, and why not when they can't be listed */
export interface MachineProjects {
  machine: MachineOf;
  projects: { id: string; name: string }[];
  /** One plain line when they can't be listed; null when they were */
  note: string | null;
  pending: boolean;
}

async function readMachineProjects(machine: MachineOf) {
  const answer = await askMachinePipelines(machine.id, { op: "projects" });
  if (answer.state !== "ok")
    return {
      projects: [],
      note: machinePipelinesNote(answer.state, machine.name),
    };
  const projects = checkMachineProjects(answer.body);
  return projects
    ? { projects, note: null }
    : { projects: [], note: machinePipelinesNote("error", machine.name) };
}

/**
 * Every approved linked machine's own projects, asked only while the
 * Pipelines sheet is open (and only with Runs on), each through the
 * owner's relay; an offline machine isn't asked and says so in one line
 */
export function useMachinePipelineProjects(open: boolean): MachineProjects[] {
  const { runs } = useSnapshot(placesStore);
  const { data: list } = useMachines();
  const machines = useMemo(
    () =>
      runs && open && list?.enabled
        ? list.machines.filter((m) => m.status === "approved")
        : [],
    [runs, open, list]
  );
  const results = useQueries({
    queries: machines.map((m) => ({
      queryKey: [...pipelineKeys.all, "machine", m.id, "projects"] as const,
      queryFn: () => readMachineProjects({ id: m.id, name: m.name }),
      enabled: m.presence === "online",
      staleTime: 5000,
      retry: false,
      refetchOnWindowFocus: open,
    })),
  });
  return useMemo(
    () =>
      machines.map((m, i) => {
        const machine = { id: m.id, name: m.name };
        if (m.presence !== "online")
          return {
            machine,
            projects: [],
            note: machinePipelinesNote("offline", m.name),
            pending: false,
          };
        const data = results[i]?.data;
        return {
          machine,
          projects: data?.projects ?? [],
          note: data?.note ?? null,
          pending: !data,
        };
      }),
    [machines, results]
  );
}

/** Where a project in the sheet lives, for its reads and writes */
export type Place =
  | { kind: "hub" }
  | { kind: "machine"; id: string; name: string };

const placeKey = (place: Place) => (place.kind === "hub" ? "hub" : place.id);

export const placeKeys = {
  list: (place: Place, project: string) =>
    place.kind === "hub"
      ? pipelineKeys.list(project)
      : ([
          ...pipelineKeys.all,
          "machine",
          placeKey(place),
          "list",
          project,
        ] as const),
  one: (place: Place, project: string, file: string) =>
    place.kind === "hub"
      ? pipelineKeys.one(project, file)
      : ([
          ...pipelineKeys.all,
          "machine",
          placeKey(place),
          "one",
          project,
          file,
        ] as const),
};

async function readMachineList(machine: MachineOf, project: string) {
  const answer = await askMachinePipelines(machine.id, { op: "list", project });
  const list =
    answer.state === "ok" ? checkMachineList(answer.body, machine) : null;
  if (!list)
    throw machineError(
      answer,
      machine,
      "Couldn't read this project's pipelines."
    );
  return list;
}

async function readMachineOne(
  machine: MachineOf,
  project: string,
  file: string
) {
  const answer = await askMachinePipelines(machine.id, {
    op: "one",
    project,
    file,
  });
  const full =
    answer.state === "ok" ? checkMachineFull(answer.body, machine) : null;
  if (!full)
    throw machineError(answer, machine, "Couldn't read this pipeline.");
  return full;
}

/** A project's pipelines on this server or on its machine, asked only while open */
export function usePipelinesAt(
  place: Place,
  project: string | null,
  open: boolean
) {
  const { runs } = useSnapshot(placesStore);
  return useQuery({
    queryKey: placeKeys.list(place, project ?? ""),
    queryFn: () =>
      place.kind === "hub"
        ? readPipelines(project!)
        : readMachineList({ id: place.id, name: place.name }, project!),
    enabled: runs && open && !!project,
    staleTime: 2000,
    retry: false,
    refetchOnWindowFocus: open,
  });
}

/** One pipeline in full, on this server or on its machine, while it is shown */
export function usePipelineAt(
  place: Place,
  project: string | null,
  file: string | null,
  open: boolean
) {
  const { runs } = useSnapshot(placesStore);
  return useQuery({
    queryKey: placeKeys.one(place, project ?? "", file ?? ""),
    queryFn: () =>
      place.kind === "hub"
        ? readPipeline(project!, file!)
        : readMachineOne({ id: place.id, name: place.name }, project!, file!),
    enabled: runs && open && !!project && !!file,
    staleTime: 2000,
    retry: false,
    refetchOnWindowFocus: open,
  });
}

async function machineWrite(
  machine: MachineOf,
  body: Record<string, unknown>,
  fallback: string
): Promise<PipelineListItem> {
  const answer = await askMachinePipelines(machine.id, body);
  const item =
    answer.state === "ok" ? checkMachineItem(answer.body, machine) : null;
  if (!item) throw machineError(answer, machine, fallback);
  return item;
}

/**
 * Approves on the machine the version the owner was shown: its exact
 * text goes too, so an earlier version shown is the one approved
 */
export const approveOnMachine = (
  machine: MachineOf,
  project: string,
  file: string,
  hash: string,
  text: string
) =>
  machineWrite(
    machine,
    { op: "approve", project, file, hash, text },
    "It wasn't approved."
  );

/** A new pipeline, or an edit of the version opened, saved on the machine (and approved there) */
export const saveOnMachine = (
  machine: MachineOf,
  project: string,
  def: PipelineDef,
  edit: { file: string; baseHash: string } | null
) =>
  machineWrite(
    machine,
    edit
      ? { op: "save", project, def, file: edit.file, baseHash: edit.baseHash }
      : { op: "save", project, def },
    "It couldn't be saved."
  );
