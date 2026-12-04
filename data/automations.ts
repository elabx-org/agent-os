"use client";

import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSnapshot } from "valtio";
import { fetchOn } from "@/lib/client/machine";
import { refusalText, reprove } from "@/lib/client/user-fetch";
import { HUB_TARGET } from "@/lib/machine-marker";
import type {
  AutomationResponse,
  AutomationsResponse,
} from "@/lib/automations/types";
import type { Goal, GoalResponse } from "@/lib/goals/types";
import { placesStore } from "@/stores/places";

/**
 * Labs' Automations and goals: the hub's automations and a chat's goal
 * (app/api/automations, app/api/goals), always on this server whichever
 * machine the tab is on. Nothing is asked while the flag is off
 */

export const autoKeys = {
  all: ["automations"] as const,
  list: () => [...autoKeys.all, "list"] as const,
  one: (id: string) => [...autoKeys.all, "one", id] as const,
};

export const goalKeys = {
  all: ["goals"] as const,
  session: (id: string) => [...goalKeys.all, id] as const,
};

const SERVER_LINE = "AgentOS couldn't be reached. Try again.";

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
    return "Automations are off. Turn them on in Settings, Labs.";
  if (res.status >= 500 || !body.error) return SERVER_LINE;
  return body.error;
}

export class AutomationsError extends Error {}

export function useAutomationsOn(): boolean {
  return useSnapshot(placesStore).automations;
}

/** Every automation. `live`: read again every 15 s (the page while it shows) */
export function useAutomations(live = false) {
  const on = useAutomationsOn();
  return useQuery({
    queryKey: autoKeys.list(),
    queryFn: async (): Promise<AutomationsResponse> => {
      let res: Response;
      try {
        res = await callHub("/api/automations");
      } catch {
        throw new AutomationsError(SERVER_LINE);
      }
      if (!res.ok) throw new AutomationsError(await lineOf(res));
      return (await res.json()) as AutomationsResponse;
    },
    enabled: on,
    staleTime: 5_000,
    refetchInterval: live ? 15_000 : false,
    refetchOnWindowFocus: true,
    retry: 1,
  });
}

/** One automation and its runs */
export function useAutomation(id: string | null) {
  const on = useAutomationsOn();
  return useQuery({
    queryKey: autoKeys.one(id ?? ""),
    queryFn: async (): Promise<AutomationResponse> => {
      let res: Response;
      try {
        res = await callHub(`/api/automations/${id}`);
      } catch {
        throw new AutomationsError(SERVER_LINE);
      }
      if (!res.ok) throw new AutomationsError(await lineOf(res));
      return (await res.json()) as AutomationResponse;
    },
    enabled: on && !!id,
    staleTime: 5_000,
    refetchInterval: 15_000,
    retry: 1,
  });
}

/** One write from the owner's page: its answer, or the line saying why not */
export type HubWrite<T> = { ok: true; data: T } | { ok: false; line: string };

/** The owner's writes; automations and goals are read again after each */
export function useHubWrite() {
  const client = useQueryClient();
  return useCallback(
    async <T = Record<string, unknown>>(
      path: string,
      method: "POST" | "PATCH" | "DELETE",
      body?: unknown
    ): Promise<HubWrite<T>> => {
      let res: Response;
      try {
        res = await callHub(path, {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body ?? {}),
        });
      } catch {
        return { ok: false, line: SERVER_LINE };
      }
      const line = res.ok ? null : await lineOf(res);
      await Promise.all([
        client.invalidateQueries({ queryKey: autoKeys.all }),
        client.invalidateQueries({ queryKey: goalKeys.all }),
      ]);
      if (line !== null) return { ok: false, line };
      return { ok: true, data: (await res.json().catch(() => ({}))) as T };
    },
    [client]
  );
}

/**
 * A chat's goal (on this server only). Read every 10 s while one is live,
 * so the strip follows its turns
 */
export function useGoal(sessionId: string | null, enabled: boolean) {
  const on = useAutomationsOn();
  return useQuery({
    queryKey: goalKeys.session(sessionId ?? ""),
    queryFn: async (): Promise<GoalResponse> => {
      const res = await callHub(
        `/api/goals?sessionId=${encodeURIComponent(sessionId ?? "")}`
      );
      if (!res.ok) throw new AutomationsError(await lineOf(res));
      return (await res.json()) as GoalResponse;
    },
    enabled: on && enabled && !!sessionId,
    staleTime: 5_000,
    refetchInterval: (query) => {
      const goal: Goal | null | undefined = query.state.data?.goal;
      return goal && (goal.state === "active" || goal.state === "paused")
        ? 10_000
        : 60_000;
    },
    retry: 1,
  });
}
