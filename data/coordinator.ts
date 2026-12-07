"use client";

import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSnapshot } from "valtio";
import { useFlag } from "@/hooks/useFlags";
import { fetchOn } from "@/lib/client/machine";
import { refusalText, reprove } from "@/lib/client/user-fetch";
import { HUB_TARGET } from "@/lib/machine-marker";
import type { LibraryResponse } from "@/lib/coordinator/library";
import type {
  KeptWorktreesResponse,
  Plan,
  PlanResponse,
  PlansResponse,
} from "@/lib/coordinator/types";
import { placesStore } from "@/stores/places";

/**
 * Labs' Coordinator chats, the owner's side: the plans (which chats are
 * coordinators), one plan with what its workers delivered, and the
 * owner's changes (app/api/coordinator), always on this server whichever
 * machine the tab is on. Nothing is asked while the flag is off or in the
 * old look
 */

export const coordKeys = {
  all: ["coordinator"] as const,
  list: () => [...coordKeys.all, "list"] as const,
  one: (id: string) => [...coordKeys.all, "one", id] as const,
  worktrees: (sessionId: string) =>
    [...coordKeys.all, "worktrees", sessionId] as const,
  library: () => [...coordKeys.all, "library"] as const,
};

const SERVER_LINE = "AgentOS couldn't be reached. Try again.";

export class CoordinatorError extends Error {}

/** A call to the hub as the owner's page: a fresh proof once on a refusal */
async function callHub(path: string, init?: RequestInit): Promise<Response> {
  let res = await fetchOn(HUB_TARGET, path, init);
  if (res.status === 403) {
    const body = (await res
      .clone()
      .json()
      .catch(() => null)) as { reason?: string } | null;
    if (body?.reason === "no_proof") {
      await reprove();
      res = await fetchOn(HUB_TARGET, path, init);
    }
  }
  return res;
}

async function lineOf(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as {
    error?: string;
    reason?: string;
  };
  if (res.status === 403) return refusalText(body);
  if (res.status === 404 && body.error === "not_found")
    return "Coordinator chats are off. Turn them on in Settings, Labs.";
  if (res.status >= 500 || !body.error) return SERVER_LINE;
  return body.error;
}

/** Labs' Coordinator chats is on, in the new look */
export function useCoordinatorOn(): boolean {
  const on = useFlag("coordinator");
  const { newLook } = useSnapshot(placesStore);
  return on && newLook;
}

/** Every plan, newest first, read every 15 s while anything asks */
export function usePlans() {
  const on = useCoordinatorOn();
  return useQuery({
    queryKey: coordKeys.list(),
    queryFn: async (): Promise<PlansResponse> => {
      let res: Response;
      try {
        res = await callHub("/api/coordinator");
      } catch {
        throw new CoordinatorError(SERVER_LINE);
      }
      if (!res.ok) throw new CoordinatorError(await lineOf(res));
      return (await res.json()) as PlansResponse;
    },
    enabled: on,
    staleTime: 5_000,
    refetchInterval: 15_000,
    retry: 1,
  });
}

/** The chat's plan: its running one, else its newest; null when it has none */
export function usePlanOf(sessionId: string | null | undefined): Plan | null {
  const { data } = usePlans();
  if (!sessionId || !data) return null;
  const mine = data.plans.filter((p) => p.sessionId === sessionId);
  return mine.find((p) => p.state === "running") ?? mine[0] ?? null;
}

/** One plan by its id, from the list; null until it is there */
export function usePlanById(id: string | null | undefined): Plan | null {
  const { data } = usePlans();
  if (!id || !data) return null;
  return data.plans.find((p) => p.id === id) ?? null;
}

/**
 * The Library: every file the plans' workers delivered, and what their
 * runs kept, read every 30 s while shown
 */
export function useLibrary() {
  const on = useCoordinatorOn();
  return useQuery({
    queryKey: coordKeys.library(),
    queryFn: async (): Promise<LibraryResponse> => {
      let res: Response;
      try {
        res = await callHub("/api/coordinator/library");
      } catch {
        throw new CoordinatorError(SERVER_LINE);
      }
      if (!res.ok) throw new CoordinatorError(await lineOf(res));
      return (await res.json()) as LibraryResponse;
    },
    enabled: on,
    staleTime: 10_000,
    refetchInterval: 30_000,
    retry: 1,
  });
}

/** One plan and what its workers delivered, read every 5 s while shown */
export function usePlan(id: string | null) {
  const on = useCoordinatorOn();
  return useQuery({
    queryKey: coordKeys.one(id ?? ""),
    queryFn: async (): Promise<PlanResponse> => {
      let res: Response;
      try {
        res = await callHub(`/api/coordinator/${id}`);
      } catch {
        throw new CoordinatorError(SERVER_LINE);
      }
      if (!res.ok) throw new CoordinatorError(await lineOf(res));
      return (await res.json()) as PlanResponse;
    },
    enabled: on && !!id,
    staleTime: 2_000,
    refetchInterval: 5_000,
    retry: 1,
  });
}

/** The owner removes a delivered item: null when done, else why not */
export function useRemoveDelivered() {
  const client = useQueryClient();
  return useCallback(
    async (planId: string, itemId: string): Promise<string | null> => {
      let res: Response;
      try {
        res = await callHub(`/api/coordinator/${planId}/delivered/${itemId}`, {
          method: "DELETE",
        });
      } catch {
        return SERVER_LINE;
      }
      const line = res.ok ? null : await lineOf(res);
      await client.invalidateQueries({ queryKey: coordKeys.one(planId) });
      return line;
    },
    [client]
  );
}

/** The owner's change to a plan: null when done, else the line saying why not */
export function usePlanAct() {
  const client = useQueryClient();
  return useCallback(
    async (
      id: string,
      body: Record<string, unknown>
    ): Promise<string | null> => {
      let res: Response;
      try {
        res = await callHub(`/api/coordinator/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
      } catch {
        return SERVER_LINE;
      }
      const line = res.ok ? null : await lineOf(res);
      await client.invalidateQueries({ queryKey: coordKeys.all });
      return line;
    },
    [client]
  );
}

/**
 * The worktrees kept after a chat's plans were deleted, because they held
 * work: read every 30 s while shown
 */
export function useKeptWorktrees(sessionId: string | null) {
  const on = useCoordinatorOn();
  return useQuery({
    queryKey: coordKeys.worktrees(sessionId ?? ""),
    queryFn: async (): Promise<KeptWorktreesResponse> => {
      let res: Response;
      try {
        res = await callHub(
          `/api/coordinator/worktrees?sessionId=${encodeURIComponent(sessionId ?? "")}`
        );
      } catch {
        throw new CoordinatorError(SERVER_LINE);
      }
      if (!res.ok) throw new CoordinatorError(await lineOf(res));
      return (await res.json()) as KeptWorktreesResponse;
    },
    enabled: on && !!sessionId,
    staleTime: 10_000,
    refetchInterval: 30_000,
    retry: 1,
  });
}

/** The owner removes a kept worktree: null when done, else why not */
export function useRemoveWorktree() {
  const client = useQueryClient();
  return useCallback(
    async (id: string): Promise<string | null> => {
      let res: Response;
      try {
        res = await callHub(`/api/coordinator/worktrees/${id}`, {
          method: "DELETE",
        });
      } catch {
        return SERVER_LINE;
      }
      const line = res.ok ? null : await lineOf(res);
      await client.invalidateQueries({ queryKey: coordKeys.all });
      return line;
    },
    [client]
  );
}

const fileCall = (planId: string, itemId: string, as: "view" | "download") =>
  callHub(`/api/coordinator/${planId}/files/${itemId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ as }),
  });

/**
 * A delivered picture or text, to show in the page (fetched with the
 * owner's proof, never a navigation). Throws CoordinatorError
 */
export async function deliveredFile(
  planId: string,
  itemId: string
): Promise<Blob> {
  let res: Response;
  try {
    res = await fileCall(planId, itemId, "view");
  } catch {
    throw new CoordinatorError(SERVER_LINE);
  }
  if (!res.ok) throw new CoordinatorError(await lineOf(res));
  return res.blob();
}

/**
 * Downloads a delivered file: a ticket first (with the owner's proof), then
 * the browser fetches the file itself. Throws CoordinatorError
 */
export async function downloadDelivered(
  planId: string,
  itemId: string
): Promise<void> {
  let res: Response;
  try {
    res = await fileCall(planId, itemId, "download");
  } catch {
    throw new CoordinatorError(SERVER_LINE);
  }
  if (!res.ok) throw new CoordinatorError(await lineOf(res));
  const t = (await res.json()) as { url: string; name: string };
  // Only ever our own download route
  if (
    !/^\/api\/coordinator\/plan_[0-9a-f]{12}\/files\/dlv_[0-9a-f]{12}\?/.test(
      t.url
    )
  )
    throw new CoordinatorError(SERVER_LINE);
  const a = document.createElement("a");
  a.href = t.url;
  a.download = t.name;
  a.rel = "noopener";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
}
