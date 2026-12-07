"use client";

import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSnapshot } from "valtio";
import { fetchOn } from "@/lib/client/machine";
import { refusalText, reprove } from "@/lib/client/user-fetch";
import { HUB_TARGET } from "@/lib/machine-marker";
import { openCount } from "@/lib/todos/rules";
import type {
  Todo,
  TodoEvent,
  TodoResponse,
  TodosResponse,
} from "@/lib/todos/types";
import { placesStore } from "@/stores/places";

/**
 * Labs' To-dos: the hub's list (app/api/todos), always on this server
 * whichever machine the tab is on. Nothing is asked while the flag is off.
 * The page reads it every 10 s while it shows (chats add and change
 * to-dos); the sidebar's number rides on the same query
 */

export const todoKeys = {
  all: ["todos"] as const,
  list: () => [...todoKeys.all, "list"] as const,
  one: (id: string) => [...todoKeys.all, "one", id] as const,
};

const SERVER_LINE = "AgentOS couldn't be reached. Try again.";

/** A call to the hub as the owner's page: a fresh proof once on a refusal */
async function callTodos(path: string, init?: RequestInit): Promise<Response> {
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

/** What a refused or failed call says, in plain words */
async function lineOf(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as {
    error?: string;
    reason?: string;
  };
  if (res.status === 403) return refusalText(body);
  if (res.status === 404 && body.error === "not_found")
    return "To-dos are off. Turn them on in Settings, Labs.";
  if (res.status >= 500 || !body.error) return SERVER_LINE;
  return body.error;
}

export class TodosError extends Error {}

function useTodosOn(): boolean {
  return useSnapshot(placesStore).todos;
}

/** Every to-do. `live`: read again every 10 s (the page while it shows) */
export function useTodos(live = false) {
  const on = useTodosOn();
  return useQuery({
    queryKey: todoKeys.list(),
    queryFn: async () => {
      let res: Response;
      try {
        res = await callTodos("/api/todos");
      } catch {
        throw new TodosError(SERVER_LINE);
      }
      if (!res.ok) throw new TodosError(await lineOf(res));
      return ((await res.json()) as TodosResponse).todos;
    },
    enabled: on,
    staleTime: 5_000,
    refetchInterval: live ? 10_000 : false,
    refetchOnWindowFocus: true,
    retry: 1,
  });
}

/**
 * One to-do's timeline (GET /api/todos/[id]); read again with the list
 * after every write, and while it shows
 */
export function useTodoTimeline(id: string | null, updatedAt?: number) {
  const on = useTodosOn();
  return useQuery({
    queryKey: [...todoKeys.one(id ?? ""), updatedAt ?? 0],
    queryFn: async (): Promise<TodoEvent[]> => {
      let res: Response;
      try {
        res = await callTodos(`/api/todos/${id}`);
      } catch {
        throw new TodosError(SERVER_LINE);
      }
      if (!res.ok) throw new TodosError(await lineOf(res));
      return ((await res.json()) as TodoResponse).timeline ?? [];
    },
    enabled: on && !!id,
    staleTime: 5_000,
    refetchInterval: 20_000,
    retry: 1,
  });
}

/** The sidebar's number: to-dos that aren't done; 0 while off */
export function useTodoCount(): number {
  const { data } = useTodos();
  return data ? openCount(data) : 0;
}

/** One write from the owner's page: the to-do back, or the line saying why not */
export type TodoWrite =
  | { ok: true; todo: Todo | null }
  | { ok: false; line: string };

/** The owner's writes; the list is read again after each */
export function useTodoWrite() {
  const client = useQueryClient();
  return useCallback(
    async (
      path: string,
      method: "POST" | "PATCH" | "DELETE",
      body?: unknown
    ): Promise<TodoWrite> => {
      let res: Response;
      try {
        res = await callTodos(path, {
          method,
          headers:
            body === undefined
              ? undefined
              : { "Content-Type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } catch {
        return { ok: false, line: SERVER_LINE };
      }
      if (!res.ok) {
        const line = await lineOf(res);
        await client.invalidateQueries({ queryKey: todoKeys.all });
        return { ok: false, line };
      }
      const data = (await res.json().catch(() => ({}))) as { todo?: Todo };
      if (data.todo) {
        const todo = data.todo;
        client.setQueryData<Todo[]>(todoKeys.list(), (list) =>
          list
            ? list.some((t) => t.id === todo.id)
              ? list.map((t) => (t.id === todo.id ? todo : t))
              : [...list, todo]
            : list
        );
      }
      await client.invalidateQueries({ queryKey: todoKeys.all });
      return { ok: true, todo: data.todo ?? null };
    },
    [client]
  );
}
