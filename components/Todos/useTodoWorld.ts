"use client";

import { useCallback, useMemo } from "react";
import { useSnapshot } from "valtio";
import { openOnMachine } from "@/components/Machines/useOtherMachinesNow";
import type { ViewProps } from "@/components/views/types";
import { usePulls } from "@/data/pulls";
import {
  otherTargets,
  useMachineSources,
  useMachines,
  useTabMachineId,
} from "@/data/machines";
import { isLimitShown } from "@/lib/limits/types";
import { HUB_TARGET } from "@/lib/machine-marker";
import type { Session } from "@/lib/db";
import { serverNameOr } from "@/lib/server-name";
import { todoLook, type ChatLook, type TodoLook } from "@/lib/todos/rules";
import { HERE, type Todo } from "@/lib/todos/types";
import { placesStore } from "@/stores/places";

/** A project a to-do can start in, on one machine */
export interface ProjectChoice {
  id: string;
  name: string;
  directory: string;
  /** Its own first message, sent before the to-do's */
  prompt: string | null;
}

/** Where a to-do can start: this server, or a linked machine that allows agents */
export interface MachineChoice {
  id: string;
  name: string;
  online: boolean;
}

export interface TodoWorld {
  look: (todo: Todo) => TodoLook;
  /** The linked chat, when it can be opened from here */
  openChat: (todo: Todo) => (() => void) | null;
  /** Its chat runs on this tab's machine: its question is answered here */
  chatHere: (todo: Todo) => boolean;
  /** The chat's pull request: its number and how to open it */
  pullOf: (
    todo: Todo
  ) => { number: number; url: string | null; repo: string | null } | null;
  machines: MachineChoice[];
  machineName: (id: string | null) => string | null;
  /** The projects on a machine ("hub" or its id); null while unread */
  projectsOn: (target: string) => ProjectChoice[] | null;
  hubName: string;
}

interface ChatEntry {
  session: Session;
  status: string | undefined;
  lastLine?: string;
}

/**
 * What the to-dos page needs from the rest of AgentOS: every machine's
 * chats and statuses (the tab's own from the view, the others' from the
 * lists Now already reads), the pull requests Labs' Pull requests knows,
 * the machines a to-do may start on and their projects
 */
export function useTodoWorld(
  view: Pick<ViewProps, "sessions" | "sessionStatuses" | "projects">,
  onOpenSession: (session: Session) => void
): TodoWorld {
  const { data: machinesData } = useMachines();
  const mine = useTabMachineId();
  const here = mine ?? HUB_TARGET;
  const tags = useMemo(
    () => otherTargets(machinesData, mine),
    [machinesData, mine]
  );
  const sources = useMachineSources(tags);
  const { pullRequests } = useSnapshot(placesStore);
  const pulls = usePulls();
  const hubName = serverNameOr(machinesData?.serverName, "This server");

  const chats = useMemo(() => {
    const byTarget = new Map<string, Map<string, ChatEntry>>();
    const own = new Map<string, ChatEntry>();
    for (const s of view.sessions)
      own.set(s.id, {
        session: s,
        status: view.sessionStatuses[s.id]?.status,
        lastLine: view.sessionStatuses[s.id]?.lastLine,
      });
    byTarget.set(here, own);
    for (const source of sources) {
      const map = new Map<string, ChatEntry>();
      for (const s of source.sessions)
        map.set(s.id, {
          session: s,
          status: source.statuses[s.id]?.status,
          lastLine: source.statuses[s.id]?.lastLine,
        });
      byTarget.set(source.tag.target, map);
    }
    return byTarget;
  }, [view.sessions, view.sessionStatuses, sources, here]);

  const pullsByChat = useMemo(() => {
    const out = new Map<
      string,
      {
        number: number;
        failed: number;
        running: number;
        url: string | null;
        repo: string;
      }
    >();
    if (!pullRequests || pulls.data?.state !== "ok") return out;
    for (const p of pulls.data.pulls)
      if (p.chat)
        out.set(`${p.chat.machine.id}:${p.chat.sessionId}`, {
          number: p.number,
          failed: p.checks.failed,
          running: p.checks.running,
          url: p.url,
          repo: p.repo,
        });
    return out;
  }, [pullRequests, pulls.data]);

  const chatLook = useCallback(
    (todo: Todo): ChatLook | null => {
      if (!todo.chat) return null;
      const list = chats.get(todo.chat.target);
      if (!list) return { known: false };
      const entry = list.get(todo.chat.sessionId);
      if (!entry) return { known: true, gone: true };
      const s = entry.session;
      const fromPage = pullsByChat.get(
        `${todo.chat.target}:${todo.chat.sessionId}`
      );
      const pull = fromPage
        ? {
            number: fromPage.number,
            state: "open" as const,
            failed: fromPage.failed,
            running: fromPage.running,
          }
        : s.pr_number && s.pr_status
          ? { number: s.pr_number, state: s.pr_status }
          : null;
      return {
        known: true,
        status: entry.status ?? "idle",
        limited: isLimitShown(s, Date.now()),
        lastLine: entry.lastLine ?? null,
        name: s.name,
        pull,
      };
    },
    [chats, pullsByChat]
  );

  const machines = useMemo<MachineChoice[]>(() => {
    const list: MachineChoice[] = [{ id: HERE, name: hubName, online: true }];
    if (machinesData?.enabled)
      for (const m of machinesData.machines)
        if (m.status === "approved" && m.agents)
          list.push({
            id: m.id,
            name: m.name,
            online: m.presence === "online",
          });
    return list;
  }, [machinesData, hubName]);

  const machineName = useCallback(
    (id: string | null) => {
      if (!id) return null;
      if (id === HERE) return hubName;
      return (
        machinesData?.machines.find((m) => m.id === id)?.name ?? "A machine"
      );
    },
    [machinesData, hubName]
  );

  const projectsOn = useCallback(
    (target: string): ProjectChoice[] | null => {
      const raw =
        target === here
          ? view.projects
          : sources.find((s) => s.tag.target === target)?.projects;
      if (!raw) return null;
      return raw
        .filter((p) => !p.is_uncategorized)
        .map((p) => {
          const full = p as typeof p & {
            working_directory?: string;
            initial_prompt?: string | null;
          };
          return {
            id: p.id,
            name: p.name,
            directory: full.working_directory ?? "~",
            prompt: full.initial_prompt ?? null,
          };
        });
    },
    [here, view.projects, sources]
  );

  const openChat = useCallback(
    (todo: Todo) => {
      const chat = todo.chat;
      if (!chat) return null;
      const entry = chats.get(chat.target)?.get(chat.sessionId);
      if (!entry) return null;
      if (chat.target === here) return () => onOpenSession(entry.session);
      const name = machineName(chat.target) ?? "A machine";
      return () =>
        openOnMachine(
          {
            target: chat.target,
            name,
            kind: chat.target === HUB_TARGET ? "server" : "mac",
          },
          { session: chat.sessionId }
        );
    },
    [chats, here, onOpenSession, machineName]
  );

  const pullOf = useCallback(
    (todo: Todo) => {
      if (!todo.chat) return null;
      const fromPage = pullsByChat.get(
        `${todo.chat.target}:${todo.chat.sessionId}`
      );
      if (fromPage)
        return {
          number: fromPage.number,
          url: fromPage.url,
          repo: fromPage.repo,
        };
      const s = chats.get(todo.chat.target)?.get(todo.chat.sessionId)?.session;
      if (s?.pr_number)
        return {
          number: s.pr_number,
          url:
            s.pr_url && /^https:\/\/github\.com\//.test(s.pr_url)
              ? s.pr_url
              : null,
          repo: null,
        };
      return null;
    },
    [pullsByChat, chats]
  );

  const look = useCallback(
    (todo: Todo) => todoLook(todo, chatLook(todo)),
    [chatLook]
  );

  const chatHere = useCallback(
    (todo: Todo) =>
      !!todo.chat &&
      todo.chat.target === here &&
      !!chats.get(here)?.has(todo.chat.sessionId),
    [chats, here]
  );

  return {
    look,
    openChat,
    chatHere,
    pullOf,
    machines,
    machineName,
    projectsOn,
    hubName,
  };
}
