"use client";

import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { proxy, useSnapshot } from "valtio";
import { fetchOn } from "@/lib/client/machine";
import { refusalText, reprove } from "@/lib/client/user-fetch";
import { HUB_TARGET } from "@/lib/machine-marker";
import { isLive, runQueryString } from "@/lib/runs/format";
import type { RunNotify } from "@/lib/runs/notify";
import type { RunPageData } from "@/lib/runs/page";
import type { RunAction, RunQuery, RunsResponse } from "@/lib/runs/types";
import { placesStore } from "@/stores/places";
import { jobKeys } from "./jobs";

export const runKeys = {
  all: ["runs"] as const,
  list: (query: Partial<RunQuery>) => [...runKeys.all, "list", query] as const,
  counts: () => [...runKeys.all, "counts"] as const,
  page: (id: string) => [...runKeys.all, "page", id] as const,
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
    readonly status: number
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
  const enabled = runs && on && !!runId;
  return useQuery({
    queryKey: runKeys.page(runId ?? ""),
    queryFn: () => readRunPage(runId!),
    enabled,
    staleTime: 1500,
    retry: (count, error) =>
      !(error instanceof RunPageError && error.status < 500) && count < 2,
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
