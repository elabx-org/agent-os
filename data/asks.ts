"use client";

/**
 * Labs' Research for the owner's pages: typed calls to the hub's
 * /api/asks routes, always on the hub whichever machine the tab is on, with
 * the owner's proof renewed once on a refusal. Reading a run is the Runs
 * page's own (GET /api/runs/ask:<id>); these only start, stop and delete.
 */

import { fetchOn } from "@/lib/client/machine";
import { refusalText, reprove } from "@/lib/client/user-fetch";
import { HUB_TARGET } from "@/lib/machine-marker";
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
