"use client";

/**
 * Labs' Research and Compare models for the owner's pages: typed calls to
 * the hub's /api/asks routes, always on the hub whichever machine the tab
 * is on, with the owner's proof renewed once on a refusal. Reading a run
 * is the Runs page's own (GET /api/runs/ask:<id>); these start, stop,
 * pick, show the names and delete, and read what a comparison can use.
 */

import { useQuery } from "@tanstack/react-query";
import { fetchOn } from "@/lib/client/machine";
import { refusalText, reprove } from "@/lib/client/user-fetch";
import { HUB_TARGET } from "@/lib/machine-marker";
import type { CompareView, TallyLine } from "@/lib/asks/compare";
import type { AskDepth, AskRun } from "@/lib/asks/types";
import { markRunsFresh } from "./runs";

export class AskError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

async function call<T>(
  path: string,
  method: string,
  body?: unknown
): Promise<T> {
  const init: RequestInit = {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
  };
  let res: Response;
  try {
    res = await fetchOn(HUB_TARGET, path, init);
    if (res.status === 403) {
      await reprove();
      res = await fetchOn(HUB_TARGET, path, init);
    }
  } catch {
    throw new AskError("AgentOS could not be reached. Try again.", 0);
  }
  const data = (await res.json().catch(() => ({}))) as T & {
    error?: string;
    reason?: string;
  };
  if (!res.ok) throw new AskError(refusalText(data), res.status);
  markRunsFresh();
  return data;
}

/** Starts a research run on this server; answers it, queued */
export async function startResearch(input: {
  question: string;
  depth: AskDepth;
}): Promise<AskRun> {
  const { ask } = await call<{ ask: AskRun }>("/api/asks", "POST", {
    kind: "research",
    ...input,
  });
  return ask;
}

/** Stops one still going */
export async function stopResearch(id: string): Promise<void> {
  await call(`/api/asks/${encodeURIComponent(id)}`, "POST", {
    action: "stop",
  });
}

/** Deletes one that is over, with its folder */
export async function deleteResearch(id: string): Promise<void> {
  await call(`/api/asks/${encodeURIComponent(id)}`, "DELETE");
}

/** Starts a comparison of these models (ids from useCompareModels) */
export async function startCompare(input: {
  question: string;
  models: string[];
}): Promise<CompareView> {
  const { ask } = await call<{ ask: CompareView }>("/api/asks", "POST", {
    kind: "compare",
    ...input,
  });
  return ask;
}

/** Picks the answer shown at this position (0 is A); the names show */
export async function pickAnswer(id: string, position: number): Promise<void> {
  await call(`/api/asks/${encodeURIComponent(id)}`, "POST", {
    action: "pick",
    answer: position,
  });
}

/** Shows the names without a pick */
export async function revealNames(id: string): Promise<void> {
  await call(`/api/asks/${encodeURIComponent(id)}`, "POST", {
    action: "reveal",
  });
}

export interface CompareModels {
  choices: { id: string; name: string }[];
  min: number;
  max: number;
  tally: TallyLine[];
}

async function readCompareModels(): Promise<CompareModels> {
  let res: Response;
  try {
    res = await fetchOn(HUB_TARGET, "/api/asks/models", { method: "GET" });
  } catch {
    throw new AskError("AgentOS could not be reached. Try again.", 0);
  }
  const data = (await res.json().catch(() => ({}))) as CompareModels & {
    error?: string;
  };
  if (!res.ok) throw new AskError(refusalText(data), res.status);
  return data;
}

/** The models a comparison can use here, and how often each was picked */
export function useCompareModels(enabled: boolean) {
  return useQuery({
    queryKey: ["asks", "models"],
    queryFn: readCompareModels,
    enabled,
    staleTime: 30_000,
  });
}
