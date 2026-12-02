"use client";

import { useEffect, useMemo } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { proxy, useSnapshot } from "valtio";
import { fetchOn } from "@/lib/client/machine";
import { refusalText, reprove } from "@/lib/client/user-fetch";
import { HUB_TARGET } from "@/lib/machine-marker";
import {
  countRuns,
  filterRuns,
  isLive,
  runQueryString,
  scopeRuns,
} from "@/lib/runs/format";
import {
  ANSWER_MAX,
  answerState,
  checkMachineRuns,
  checkMachineWorkflowPage,
  machineNote,
  machinePageNote,
  parseMachineRunId,
  readCapped,
  type MachineReadState,
  type MachineRef,
} from "@/lib/runs/machine-workflows";
import type { RunNotify } from "@/lib/runs/notify";
import type { RunPageData } from "@/lib/runs/page";
import type {
  RunAction,
  RunCounts,
  RunQuery,
  RunsResponse,
  RunView,
} from "@/lib/runs/types";
import { placesStore } from "@/stores/places";
import { jobKeys } from "./jobs";
import { useMachines, type MachineView } from "./machines";

export const runKeys = {
  all: ["runs"] as const,
  list: (query: Partial<RunQuery>) => [...runKeys.all, "list", query] as const,
  counts: () => [...runKeys.all, "counts"] as const,
  page: (id: string) => [...runKeys.all, "page", id] as const,
  machine: (id: string) => [...runKeys.all, "machine", id] as const,
  notify: () => ["runNotify"] as const,
};

/** Why the list couldn't be read: the page says each its own way */
export class RunsError extends Error {
  constructor(
    /** 404: Runs is off on the server; 403: it couldn't tell it was you */
    readonly status: number
  ) {
    super(`runs ${status}`);
  }
}

/**
 * Until when the page asks the server to read its sources anew: the few
 * seconds after an action here, so the run shows its new state at once
 * instead of the read the server kept from just before
 */
let freshUntil = 0;
const FRESH_MS = 3000;

/** Right after an action elsewhere (a command started or cancelled): read anew */
export function markRunsFresh(): void {
  freshUntil = Date.now() + FRESH_MS;
}

/** How many whole (unnarrowed) lists are on screen: their counts are the sidebar's */
const wholeLists = proxy({ open: 0 });

/** Always the server's own list, whichever machine the tab is on */
async function readRuns(query: Partial<RunQuery>): Promise<RunsResponse> {
  const fresh = Date.now() < freshUntil;
  const path = `/api/runs?${runQueryString(fresh ? { ...query, fresh } : query)}`;
  let res = await fetchOn(HUB_TARGET, path);
  if (res.status === 403) {
    // The per-boot proof went stale: a fresh one, then once more
    await reprove();
    res = await fetchOn(HUB_TARGET, path);
  }
  if (!res.ok) throw new RunsError(res.status);
  return res.json();
}

const busy = (data: RunsResponse | undefined) =>
  !!data &&
  (data.runs.some((r) => isLive(r.state)) ||
    data.counts.running > 0 ||
    data.counts.waiting > 0);

/**
 * Runs as the query asks: often while something is going, slowly when
 * nothing is, never in the background, and not at all with Runs off
 */
export function useRuns(query: Partial<RunQuery>, on = true) {
  const { runs } = useSnapshot(placesStore);
  const enabled = runs && on;
  const client = useQueryClient();
  const result = useQuery({
    queryKey: runKeys.list(query),
    queryFn: () => readRuns(query),
    enabled,
    staleTime: 1500,
    retry: (count, error) =>
      !(error instanceof RunsError && error.status < 500) && count < 2,
    refetchInterval: (q) =>
      !enabled ? false : busy(q.state.data) ? 3000 : 15000,
    refetchIntervalInBackground: false,
    placeholderData: (previous) => previous,
  });
  // Unnarrowed, its counts are the sidebar's too (counts ignore the state
  // filter and paging): the sidebar shows them without asking again
  const whole =
    !query.sources?.length &&
    !query.machine &&
    !query.project &&
    !query.session;
  const fresh = result.isPlaceholderData ? undefined : result.data;
  useEffect(() => {
    if (whole && fresh) client.setQueryData(runKeys.counts(), fresh);
  }, [whole, fresh, client]);
  // And while one is up, the sidebar's own ask stands down
  useEffect(() => {
    if (!whole || !enabled) return;
    wholeLists.open += 1;
    return () => {
      wholeLists.open -= 1;
    };
  }, [whole, enabled]);
  return result;
}

/**
 * The counts alone ("1 running" beside Runs in the sidebar). Asks only
 * while Runs is on and something shows it, and slowly: the sidebar is always
 * up, a run waiting for you can stay busy for hours, and each read asks the
 * background-agents CLI once its cache is out. The Runs page itself asks
 * more often while it is open, and hands its counts over: this asks nothing
 * then
 */
export function useRunCounts(on = true) {
  const { runs } = useSnapshot(placesStore);
  const { open } = useSnapshot(wholeLists);
  const enabled = runs && on;
  const asking = enabled && open === 0;
  const { data } = useQuery({
    queryKey: runKeys.counts(),
    queryFn: () => readRuns({ limit: 1 }),
    enabled: asking,
    staleTime: 10_000,
    retry: false,
    refetchInterval: (q) =>
      !asking ? false : busy(q.state.data) ? 15_000 : 60_000,
    refetchIntervalInBackground: false,
  });
  return enabled ? (data?.counts ?? null) : null;
}

/** A run's action on its own endpoint, as the user: null when done, else why not */
export function useRunAction() {
  const client = useQueryClient();
  return async (action: RunAction): Promise<string | null> => {
    const init: RequestInit = {
      method: action.method,
      ...(action.body
        ? {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(action.body),
          }
        : {}),
    };
    const send = () =>
      action.hub
        ? fetchOn(HUB_TARGET, action.path, init)
        : fetch(action.path, init);
    let res: Response;
    try {
      res = await send();
      if (res.status === 403) {
        await reprove();
        res = await send();
      }
    } catch {
      return "AgentOS could not be reached. Try again.";
    }
    freshUntil = Date.now() + FRESH_MS;
    await Promise.all([
      client.invalidateQueries({ queryKey: runKeys.all }),
      client.invalidateQueries({ queryKey: jobKeys.all }),
    ]);
    if (res.ok) return null;
    return refusalText(
      (await res.json().catch(() => ({}))) as {
        error?: string;
        reason?: string;
      }
    );
  };
}

/** The few words beside Runs in the sidebar: "1 running", else "1 waiting" */
export function useRunsPlaceCount(): string | null {
  const counts = useRunCounts();
  if (!counts) return null;
  if (counts.running > 0) return `${counts.running} running`;
  if (counts.waiting > 0) return `${counts.waiting} waiting`;
  return null;
}

/** A hub call as the user: a fresh proof once on a refusal */
async function asUser(path: string, init?: RequestInit): Promise<Response> {
  let res = await fetchOn(HUB_TARGET, path, init);
  if (res.status === 403) {
    await reprove();
    res = await fetchOn(HUB_TARGET, path, init);
  }
  return res;
}

/** Why a run's page couldn't be read: 404 no such run (or Runs off), 400 not a run */
export class RunPageError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** The message is plain words for the page to show as they are */
    readonly plain = false,
    /** Plain words for when the run as last read is still on screen */
    readonly stale: string | null = null
  ) {
    super(message);
  }
}

async function readRunPage(id: string): Promise<RunPageData> {
  const res = await asUser(`/api/runs/${encodeURIComponent(id)}`);
  const body = (await res.json().catch(() => ({}))) as RunPageData & {
    error?: string;
    reason?: string;
  };
  if (!res.ok) throw new RunPageError(refusalText(body), res.status);
  return body;
}

const MACHINE_TIMEOUT_MS = 15_000;

/**
 * POST /api/runs/workflows on a linked machine, through the owner's relay
 * (lib/link/server.ts): the browser's own proof, and once more after a
 * fresh one when the machine couldn't tell it was the owner. What comes
 * back is the machine's word: read capped, then checked by the caller
 */
async function askMachine(
  machineId: string,
  body: Record<string, unknown>
): Promise<{ state: MachineReadState; body: unknown }> {
  const send = () =>
    fetchOn(machineId, "/api/runs/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(MACHINE_TIMEOUT_MS),
    });
  const read = async (res: Response) => {
    const text = await readCapped(res, ANSWER_MAX);
    if (text === null) return { too: true, json: null };
    try {
      return { too: false, json: JSON.parse(text) as unknown };
    } catch {
      return { too: false, json: null };
    }
  };
  try {
    let res = await send();
    let got = await read(res);
    if (
      res.status === 403 &&
      (got.json as { reason?: unknown } | null)?.reason === "no_proof"
    ) {
      await reprove();
      res = await send();
      got = await read(res);
    }
    if (got.too) return { state: "error", body: null };
    return { state: answerState(res.status, got.json), body: got.json };
  } catch {
    return { state: "error", body: null };
  }
}

/** One machine's workflows as its relay answered, checked */
interface MachineRead {
  state: MachineReadState;
  runs: RunView[];
}

async function readMachineWorkflows(m: {
  id: string;
  name: string;
}): Promise<MachineRead> {
  const answer = await askMachine(m.id, { op: "list" });
  if (answer.state !== "ok") return { state: answer.state, runs: [] };
  const runs = checkMachineRuns(answer.body, m);
  return runs ? { state: "ok", runs } : { state: "error", runs: [] };
}

async function readMachineRunPage(
  ref: MachineRef,
  machine: MachineView | undefined
): Promise<RunPageData> {
  if (!machine || machine.status !== "approved")
    throw new RunPageError("This run is no longer listed.", 404, true);
  const m = { id: machine.id, name: machine.name };
  const unreadable = (state: Exclude<MachineReadState, "ok">) =>
    new RunPageError(
      machinePageNote(state, m.name),
      503,
      true,
      machinePageNote(state, m.name, true)
    );
  if (machine.presence !== "online") throw unreadable("offline");
  const answer = await askMachine(m.id, {
    op: "page",
    sessionId: ref.sessionId,
    runId: ref.runId,
  });
  if (answer.state !== "ok") {
    if (
      answer.state === "older" &&
      (answer.body as { error?: unknown } | null)?.error === "No such run"
    )
      throw new RunPageError("This run is no longer listed.", 404, true);
    throw unreadable(answer.state);
  }
  const page = checkMachineWorkflowPage(answer.body, ref, m, Date.now());
  if (!page) throw unreadable("error");
  return page;
}

export interface MachineWorkflows {
  runs: RunView[];
  /** Over the runs as filtered, ignoring the state, like the hub's counts */
  counts: RunCounts;
  /** One plain line per machine whose workflows are missing */
  notes: { machineId: string; text: string }[];
}

const NO_COUNTS: RunCounts = { all: 0, running: 0, failed: 0, waiting: 0 };

/**
 * The workflows of sessions on linked machines, for the Runs list: asked
 * of each approved machine that is online, through the owner's relay, only
 * while Runs is on, the list is on screen and its filters can show
 * workflows. Often while one is going, slowly when none is, never in the
 * background. The hub's server asks nothing
 */
export function useMachineWorkflows(
  query: Pick<RunQuery, "state" | "sources" | "machine">,
  on = true
): MachineWorkflows {
  const { runs: runsOn } = useSnapshot(placesStore);
  const wants =
    runsOn &&
    on &&
    (!query.sources || query.sources.includes("workflow")) &&
    (!query.machine || query.machine.startsWith("m_"));
  const { data: list } = useMachines();
  // Presence is kept fresh only while there is a machine to ask: with none
  // linked, the list asks nothing more than it did before
  useMachines(
    wants && list?.enabled && list.machines.some((m) => m.status === "approved")
      ? 15_000
      : undefined
  );
  const machines = useMemo(
    () =>
      wants && list?.enabled
        ? list.machines.filter(
            (m) =>
              m.status === "approved" &&
              (!query.machine || m.id === query.machine)
          )
        : [],
    [wants, list, query.machine]
  );
  const results = useQueries({
    queries: machines.map((m) => {
      const enabled = m.presence === "online";
      return {
        queryKey: [...runKeys.machine(m.id), m.name] as const,
        queryFn: () => readMachineWorkflows({ id: m.id, name: m.name }),
        enabled,
        staleTime: 2500,
        retry: false,
        refetchInterval: (q: { state: { data?: MachineRead } }) =>
          !enabled
            ? false
            : q.state.data?.runs.some((r) => isLive(r.state))
              ? 5000
              : 30_000,
        refetchIntervalInBackground: false,
      };
    }),
  });
  return useMemo(() => {
    const all: RunView[] = [];
    const notes: { machineId: string; text: string }[] = [];
    machines.forEach((m, i) => {
      if (m.presence !== "online") {
        notes.push({ machineId: m.id, text: machineNote("offline", m.name) });
        return;
      }
      const data = results[i]?.data;
      if (!data) return;
      if (data.state !== "ok")
        notes.push({ machineId: m.id, text: machineNote(data.state, m.name) });
      all.push(...data.runs);
    });
    const q: RunQuery = {
      state: query.state,
      sources: query.sources,
      machine: query.machine,
      project: null,
      session: null,
      limit: 200,
      before: null,
    };
    const scoped = scopeRuns(all, { ...q, state: "all" });
    return {
      runs: filterRuns(scoped, q),
      counts: scoped.length ? countRuns(scoped) : NO_COUNTS,
      notes,
    };
  }, [machines, results, query.state, query.sources, query.machine]);
}

/**
 * One run in full for its page (GET /api/runs/[id] on the hub): every 3s
 * while it runs, every 5s while its kept files are being set aside, else
 * once. Never in the background; nothing with Runs off. `poll: false`
 * reads it once (a chat's run card wants only its usual time)
 */
export function useRunPage(
  runId: string | null,
  { on = true, poll = true }: { on?: boolean; poll?: boolean } = {}
) {
  const { runs } = useSnapshot(placesStore);
  // A linked machine's workflow is read from that machine (its id says
  // which), through the owner's relay; every other run from the hub
  const ref = runId ? parseMachineRunId(runId) : null;
  const { data: machines } = useMachines();
  const machine = ref
    ? machines?.machines.find((m) => m.id === ref.machineId)
    : undefined;
  const enabled = runs && on && !!runId && (!ref || machines !== undefined);
  return useQuery({
    queryKey: runKeys.page(runId ?? ""),
    queryFn: () =>
      ref
        ? readMachineRunPage(ref, machines?.enabled ? machine : undefined)
        : readRunPage(runId!),
    enabled,
    staleTime: 1500,
    retry: (count, error) =>
      !(error instanceof RunPageError && (error.status < 500 || error.plain)) &&
      count < 2,
    refetchInterval: (q) => {
      const data = q.state.data;
      if (!enabled || !poll || !data) return false;
      if (isLive(data.run.state)) return 3000;
      if (data.kept?.state === "pending") return 5000;
      return false;
    },
    refetchIntervalInBackground: false,
    placeholderData: (previous, prev) =>
      prev?.queryKey[2] === runId ? previous : undefined,
  });
}

export type RunNotifySettings = RunNotify & { longMinutes: number };

/** The two switches for runs' notifications (Settings, Notifications) */
export function useRunNotify(on = true) {
  const { runs } = useSnapshot(placesStore);
  return useQuery({
    queryKey: runKeys.notify(),
    queryFn: async (): Promise<RunNotifySettings> => {
      const res = await asUser("/api/runs/notify");
      const body = (await res.json().catch(() => ({}))) as RunNotifySettings & {
        error?: string;
        reason?: string;
      };
      if (!res.ok) throw new RunPageError(refusalText(body), res.status);
      return body;
    },
    enabled: runs && on,
    staleTime: 30_000,
    retry: false,
  });
}

/** Saves one or both switches; the saved settings, or throws with why not */
export async function setRunNotify(
  patch: Partial<RunNotify>
): Promise<RunNotifySettings> {
  const res = await asUser("/api/runs/notify", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  const body = (await res.json().catch(() => ({}))) as RunNotifySettings & {
    error?: string;
    reason?: string;
  };
  if (!res.ok) throw new RunPageError(refusalText(body), res.status);
  return body;
}
