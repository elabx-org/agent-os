"use client";

import { useCallback, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSnapshot } from "valtio";
import { fetchOn } from "@/lib/client/machine";
import { refusalText, reprove } from "@/lib/client/user-fetch";
import { HUB_TARGET } from "@/lib/machine-marker";
import type {
  ApproveBody,
  MergeBody,
  MergeMethod,
  PullCheckResponse,
  PullCountResponse,
  PullDiffResponse,
  PullDifferResponse,
  PullPipelinesResponse,
  PullSheetResponse,
  PullsResponse,
  PullThreadResult,
  PullThreadsResponse,
  PullViewResponse,
  PullWriteResult,
  RunChecksBody,
  RunChecksResult,
  ThreadAction,
  ThreadBody,
  WriteAction,
} from "@/lib/pulls/types";
import { MERGE_METHODS } from "@/lib/pulls/types";
import {
  AUTOFIX_NOT_OFFERED_LINE,
  AUTOFIX_SIGN_IN_LINE,
} from "@/lib/pulls/autofix-rules";
import { SERVER_ERROR_LINE, SIGN_IN_NEEDED_LINE } from "@/lib/pulls/words";
import { placesStore } from "@/stores/places";

/**
 * Labs' Pull requests: the hub's read-only GitHub reader (app/api/pulls),
 * always on this server whichever machine the tab is on. Nothing is asked
 * while the flag is off, nothing is asked in the background, and only the
 * count is read again on a timer (it comes from the server's cache and
 * never reaches GitHub by itself)
 */

export const pullKeys = {
  all: ["pulls"] as const,
  list: () => [...pullKeys.all, "list"] as const,
  count: () => [...pullKeys.all, "count"] as const,
  view: (repo: string, n: number) =>
    [...pullKeys.all, "view", repo.toLowerCase(), n] as const,
  threads: (repo: string, n: number) =>
    [...pullKeys.all, "threads", repo.toLowerCase(), n] as const,
  diff: (repo: string, n: number) =>
    [...pullKeys.all, "diff", repo.toLowerCase(), n] as const,
  check: (repo: string, n: number, name: string) =>
    [...pullKeys.all, "check", repo.toLowerCase(), n, name] as const,
  pipelines: (repo: string, n: number) =>
    [...pullKeys.all, "pipelines", repo.toLowerCase(), n] as const,
  differ: (repo: string, n: number, run: string) =>
    [...pullKeys.all, "differ", repo.toLowerCase(), n, run] as const,
};

/** Why the server answered with no data: the page says the line as it is */
export class PullsError extends Error {
  constructor(
    readonly status: number,
    /** Plain words for the page */
    readonly line: string
  ) {
    super(`pulls ${status}`);
  }
}

/** A hub call as the owner's page: a fresh proof once on a refusal */
async function readPulls<T>(path: string): Promise<T> {
  let res: Response;
  try {
    res = await fetchOn(HUB_TARGET, path);
    if (res.status === 403) {
      await reprove();
      res = await fetchOn(HUB_TARGET, path);
    }
  } catch {
    throw new PullsError(0, SERVER_ERROR_LINE);
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as {
      error?: string;
      reason?: string;
    };
    throw new PullsError(
      res.status,
      res.status === 403
        ? refusalText(body)
        : res.status === 404 && body.error === "not_found"
          ? "Pull requests are off. Turn them on in Settings, Labs."
          : res.status >= 500 || !body.error
            ? SERVER_ERROR_LINE
            : body.error
    );
  }
  return (await res.json()) as T;
}

const query = (params: Record<string, string | number>) =>
  new URLSearchParams(
    Object.entries(params).map(([k, v]) => [k, String(v)])
  ).toString();

const noRetry = (count: number, error: unknown) =>
  !(error instanceof PullsError && error.status > 0 && error.status < 500) &&
  count < 1;

/** The flag as the page reads it: nothing is asked with it off */
function usePullsOn(): boolean {
  return useSnapshot(placesStore).pullRequests;
}

/**
 * Every open pull request of this server's projects: read when the page
 * opens (the server keeps it a minute) and on Refresh, never on a timer
 */
export function usePulls() {
  const on = usePullsOn();
  const client = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const result = useQuery({
    queryKey: pullKeys.list(),
    queryFn: async () => {
      const data = await readPulls<PullsResponse>("/api/pulls");
      client.setQueryData<PullCountResponse>(pullKeys.count(), countOf(data));
      return data;
    },
    enabled: on,
    staleTime: 60_000,
    gcTime: 5 * 60_000,
    retry: noRetry,
    refetchOnWindowFocus: false,
  });
  /** Refresh: the server reads GitHub again when its copy is 15s old */
  const refresh = useCallback(async () => {
    if (!on) return;
    setRefreshing(true);
    try {
      const data = await readPulls<PullsResponse>("/api/pulls?fresh=1");
      client.setQueryData(pullKeys.list(), data);
      client.setQueryData<PullCountResponse>(pullKeys.count(), countOf(data));
      // What was read of one pull request goes with it
      await client.invalidateQueries({
        predicate: (q) =>
          q.queryKey[0] === "pulls" &&
          q.queryKey[1] !== "list" &&
          q.queryKey[1] !== "count",
      });
    } catch {
      await result.refetch();
    } finally {
      setRefreshing(false);
    }
  }, [on, client, result]);
  return { ...result, refreshing, refresh };
}

function countOf(data: PullsResponse): PullCountResponse {
  return {
    known: data.state === "ok",
    needYou: data.counts.needYou,
    review: data.counts.review,
    failing: data.counts.failing,
    at: data.fetchedAt,
  };
}

/**
 * The sidebar's number: from the server's last list only (it never calls
 * GitHub for it). Asked once when the sidebar shows and again when the
 * window comes back to the front; never on a timer, so a closed page asks
 * nothing. Reading the list updates it here directly. Nothing while the
 * flag is off. Null when there's nothing to draw
 */
export function usePullCount(): PullCountResponse | null {
  const on = usePullsOn();
  const { data } = useQuery({
    queryKey: pullKeys.count(),
    queryFn: () => readPulls<PullCountResponse>("/api/pulls/count"),
    enabled: on,
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: true,
  });
  return on && data?.known ? data : null;
}

/** One pull request: its description, files, commits, checks and chat */
export function usePullView(repo: string, n: number) {
  const on = usePullsOn();
  return useQuery({
    queryKey: pullKeys.view(repo, n),
    queryFn: () =>
      readPulls<PullViewResponse>(
        `/api/pulls/view?${query({ repo, number: n })}`
      ),
    enabled: on,
    staleTime: 60_000,
    retry: noRetry,
    refetchOnWindowFocus: false,
  });
}

/** The pipelines "Run checks" can start: asked when Local runs shows */
export function usePullPipelines(repo: string, n: number, wanted: boolean) {
  const on = usePullsOn();
  return useQuery({
    queryKey: pullKeys.pipelines(repo, n),
    queryFn: () =>
      readPulls<PullPipelinesResponse>(
        `/api/pulls/pipelines?${query({ repo, number: n })}`
      ),
    enabled: on && wanted,
    staleTime: 60_000,
    retry: noRetry,
    refetchOnWindowFocus: false,
  });
}

/**
 * Why a local run and GitHub's checks ended differently: asked only when
 * the page sees the two results differ (`run`: that local run's id and state)
 */
export function usePullDiffer(repo: string, n: number, run: string | null) {
  const on = usePullsOn();
  return useQuery({
    queryKey: pullKeys.differ(repo, n, run ?? ""),
    queryFn: () =>
      readPulls<PullDifferResponse>(
        `/api/pulls/differ?${query({ repo, number: n })}`
      ),
    enabled: on && !!run,
    staleTime: 5 * 60_000,
    retry: noRetry,
    refetchOnWindowFocus: false,
  });
}

/** Its review threads: asked when the Threads tab first opens */
export function usePullThreads(repo: string, n: number, wanted: boolean) {
  const on = usePullsOn();
  return useQuery({
    queryKey: pullKeys.threads(repo, n),
    queryFn: () =>
      readPulls<PullThreadsResponse>(
        `/api/pulls/threads?${query({ repo, number: n })}`
      ),
    enabled: on && wanted,
    staleTime: 60_000,
    retry: noRetry,
    refetchOnWindowFocus: false,
  });
}

/** Its changes: asked when the Changes tab first opens */
export function usePullDiff(repo: string, n: number, wanted: boolean) {
  const on = usePullsOn();
  return useQuery({
    queryKey: pullKeys.diff(repo, n),
    queryFn: () =>
      readPulls<PullDiffResponse>(
        `/api/pulls/diff?${query({ repo, number: n })}`
      ),
    enabled: on && wanted,
    staleTime: 5 * 60_000,
    gcTime: 2 * 60_000,
    retry: noRetry,
    refetchOnWindowFocus: false,
  });
}

/** One check's summary and the end of its log: asked when it is opened */
export function usePullCheck(repo: string, n: number, name: string | null) {
  const on = usePullsOn();
  return useQuery({
    queryKey: pullKeys.check(repo, n, name ?? ""),
    queryFn: () =>
      readPulls<PullCheckResponse>(
        `/api/pulls/check?${query({ repo, number: n, name: name ?? "" })}`
      ),
    enabled: on && !!name,
    staleTime: 5 * 60_000,
    retry: noRetry,
    refetchOnWindowFocus: false,
  });
}

// Approve and merge (second slice): the confirm sheet and the two writes

/** A fresh read for the confirm sheet: never cached, asked on a press only */
export async function readPullSheet(
  repo: string,
  n: number,
  action: WriteAction
): Promise<PullSheetResponse> {
  return readPulls<PullSheetResponse>(
    `/api/pulls/sheet?${query({ repo, number: n, action })}`
  );
}

/** A write's answer, or the line for a request the server didn't take */
export type PullWriteAnswer =
  | PullWriteResult
  | { state: "error"; action: WriteAction; line: string };

async function postPulls(
  path: string,
  body: ApproveBody | MergeBody | AutofixBody | ThreadBody | RunChecksBody
): Promise<Response> {
  const init: RequestInit = {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    credentials: "same-origin",
    cache: "no-store",
  };
  const res = await fetchOn(HUB_TARGET, path, init);
  if (res.status !== 403) return res;
  const why = (await res
    .clone()
    .json()
    .catch(() => null)) as { reason?: string } | null;
  if (why?.reason !== "no_proof") return res;
  await reprove();
  return fetchOn(HUB_TARGET, path, init);
}

/**
 * Approve or merge, from the confirm sheet only. One at a time on the
 * server too. After a write that may have changed something (done, or
 * GitHub didn't answer in time) the list, the pull request, its threads
 * and the count are read again
 */
export function usePullWrite() {
  const client = useQueryClient();
  return useCallback(
    async (
      action: WriteAction,
      body: ApproveBody | MergeBody
    ): Promise<PullWriteAnswer> => {
      let res: Response;
      try {
        res = await postPulls(
          action === "approve" ? "/api/pulls/approve" : "/api/pulls/merge",
          body
        );
      } catch {
        return { state: "error", action, line: SERVER_ERROR_LINE };
      }
      const json = (await res.json().catch(() => null)) as Record<
        string,
        unknown
      > | null;
      const result =
        json && typeof json.state === "string" && typeof json.line === "string"
          ? (json as unknown as PullWriteResult)
          : null;
      if (
        result &&
        (result.state === "done" ||
          (result.state === "failed" && result.reason === "timeout"))
      )
        await client.invalidateQueries({ queryKey: pullKeys.all });
      if (result) return result;
      const err = (json ?? {}) as { error?: string; reason?: string };
      return {
        state: "error",
        action,
        line:
          res.status === 403
            ? err.reason === "sign_in_needed"
              ? SIGN_IN_NEEDED_LINE
              : refusalText(err)
            : res.status >= 500 || !err.error
              ? SERVER_ERROR_LINE
              : err.error,
      };
    },
    [client]
  );
}

/** POST /api/pulls/autofix's body */
export interface AutofixBody {
  repo: string;
  number: number;
  on: boolean;
}

/**
 * The owner's "Auto-fix failing checks" switch on one pull request. Null
 * when it took, else the line saying why not. The pull request and the
 * list are read again either way
 */
export function useAutofixSwitch() {
  const client = useQueryClient();
  return useCallback(
    async (body: AutofixBody): Promise<string | null> => {
      let res: Response;
      try {
        res = await postPulls("/api/pulls/autofix", body);
      } catch {
        return SERVER_ERROR_LINE;
      }
      await client.invalidateQueries({
        predicate: (q) =>
          q.queryKey[0] === "pulls" &&
          (q.queryKey[1] === "list" || q.queryKey[1] === "view"),
      });
      if (res.ok) return null;
      const err = (await res.json().catch(() => ({}))) as {
        error?: string;
        reason?: string;
      };
      if (res.status === 403)
        return err.reason === "sign_in_needed"
          ? AUTOFIX_SIGN_IN_LINE
          : refusalText(err);
      if (res.status === 409) return AUTOFIX_NOT_OFFERED_LINE;
      return res.status >= 500 || !err.error ? SERVER_ERROR_LINE : err.error;
    },
    [client]
  );
}

const methodKey = (repo: string) =>
  `agentos.pulls.method.${repo.toLowerCase()}`;

/** The merge method last picked for this repository, in this browser only */
export function storedMethod(repo: string): MergeMethod | null {
  try {
    const raw = localStorage.getItem(methodKey(repo));
    return MERGE_METHODS.find((m) => m === raw) ?? null;
  } catch {
    return null;
  }
}

export function storeMethod(repo: string, method: MergeMethod): void {
  try {
    localStorage.setItem(methodKey(repo), method);
  } catch {}
}

/** A route's refusal in words, for the thread and run-checks answers */
async function errorLine(res: Response): Promise<string> {
  const err = (await res.json().catch(() => ({}))) as {
    error?: string;
    reason?: string;
    message?: string;
    line?: string;
  };
  if (typeof err.line === "string") return err.line;
  if (res.status === 403)
    return err.reason === "sign_in_needed"
      ? SIGN_IN_NEEDED_LINE
      : refusalText(err);
  if (res.status === 404 && err.error === "not_found")
    return "Pull requests are off. Turn them on in Settings, Labs.";
  return res.status >= 500 || !err.error ? SERVER_ERROR_LINE : err.error;
}

/** A thread write's answer, or the line for a request the server didn't take */
export type ThreadWriteAnswer =
  | PullThreadResult
  | { state: "error"; action: ThreadAction; line: string };

/**
 * Reply, resolve or reopen one review thread, as the owner on GitHub.
 * With phone approval on, the phone is asked first (fetchOn shows the
 * sheet). After it may have changed something, the threads and the pull
 * request are read again
 */
export function useThreadWrite() {
  const client = useQueryClient();
  return useCallback(
    async (body: ThreadBody): Promise<ThreadWriteAnswer> => {
      let res: Response;
      try {
        res = await postPulls("/api/pulls/thread", body);
      } catch {
        return { state: "error", action: body.action, line: SERVER_ERROR_LINE };
      }
      const json = (await res
        .clone()
        .json()
        .catch(() => null)) as Record<string, unknown> | null;
      const result =
        json &&
        typeof json.state === "string" &&
        typeof json.line === "string" &&
        json.action === body.action
          ? (json as unknown as PullThreadResult)
          : null;
      if (
        result &&
        (result.state === "done" ||
          (result.state === "failed" && result.reason === "timeout"))
      )
        await client.invalidateQueries({
          predicate: (q) =>
            q.queryKey[0] === "pulls" &&
            (q.queryKey[1] === "threads" ||
              q.queryKey[1] === "view" ||
              q.queryKey[1] === "list"),
        });
      if (result) return result;
      return {
        state: "error",
        action: body.action,
        line: await errorLine(res),
      };
    },
    [client]
  );
}

export type RunChecksAnswer =
  | RunChecksResult
  | { state: "error"; line: string };

/** Start "Run checks" on a machine; the pull request is read again after */
export function useRunChecks() {
  const client = useQueryClient();
  return useCallback(
    async (body: RunChecksBody): Promise<RunChecksAnswer> => {
      let res: Response;
      try {
        res = await postPulls("/api/pulls/run-checks", body);
      } catch {
        return { state: "error", line: SERVER_ERROR_LINE };
      }
      const json = (await res
        .clone()
        .json()
        .catch(() => null)) as Record<string, unknown> | null;
      await client.invalidateQueries({
        predicate: (q) =>
          q.queryKey[0] === "pulls" &&
          (q.queryKey[1] === "view" || q.queryKey[1] === "pipelines"),
      });
      if (
        json &&
        (json.state === "started" || json.state === "refused") &&
        typeof json.line === "string"
      )
        return json as unknown as RunChecksResult;
      return { state: "error", line: await errorLine(res) };
    },
    [client]
  );
}
