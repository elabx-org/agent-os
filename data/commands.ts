"use client";

/**
 * Command runs (lib/commands) for the user's pages: typed calls to the
 * hub's /api/commands routes, always on the hub whichever machine the tab
 * is on, with the user's proof renewed once on a refusal. Nothing here asks
 * anything by itself: the screens call these, and only with Labs' Runs on.
 */

import { fetchOn } from "@/lib/client/machine";
import { refusalText, reprove } from "@/lib/client/user-fetch";
import { HUB_TARGET } from "@/lib/machine-marker";
import type { CommandRun } from "@/lib/commands/types";
import { markRunsFresh } from "./runs";

export const commandKeys = {
  all: ["commands"] as const,
  one: (id: string) => [...commandKeys.all, "one", id] as const,
  targets: () => [...commandKeys.all, "targets"] as const,
  settings: () => [...commandKeys.all, "settings"] as const,
};

/** Where a command can run (GET /api/commands/targets) */
export interface CommandTarget {
  id: string;
  name: string;
  on: boolean;
  online: boolean;
  ready: boolean | null;
  blocked: string | null;
  running: number;
  queued: number;
}

export interface CommandDetail {
  command: CommandRun;
  /** One plain sentence on where it is or how it ended */
  text: string;
  /** The newest output while its middle is held back */
  live: string | null;
}

export interface LogPiece {
  bytes: Uint8Array;
  from: number;
  /** How much the hub has */
  size: number;
  final: boolean;
  dropped: number;
  cutAt: number | null;
}

export class CommandError extends Error {
  constructor(
    message: string,
    readonly status: number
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
  };
  if (!res.ok) throw new CommandError(refusalText(body), res.status);
  return body;
}

const send = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export const readCommandTargets = () =>
  json<{ targets: CommandTarget[] }>("/api/commands/targets").then(
    (b) => b.targets
  );

export const readCommand = (id: string) =>
  json<CommandDetail>(`/api/commands/${encodeURIComponent(id)}`);

/** Runs one: on a chat's or a project's code */
export async function startCommand(input: {
  machine: string;
  command: string;
  title?: string;
  limitMinutes?: number;
  code: { session: string } | { project: string };
}): Promise<CommandRun> {
  const { command } = await json<{ command: CommandRun }>(
    "/api/commands",
    send("POST", input)
  );
  markRunsFresh();
  return command;
}

export async function runCommandAgain(id: string): Promise<CommandRun> {
  const { command } = await json<{ command: CommandRun }>(
    "/api/commands",
    send("POST", { again: id })
  );
  markRunsFresh();
  return command;
}

export async function stopCommand(id: string): Promise<CommandRun> {
  const { command } = await json<{ command: CommandRun }>(
    `/api/commands/${encodeURIComponent(id)}`,
    { method: "DELETE" }
  );
  markRunsFresh();
  return command;
}

/** A piece of its raw output from a byte offset; null when it was cleared */
export async function readCommandLog(
  id: string,
  from: number,
  max = 256 * 1024
): Promise<LogPiece | null> {
  const res = await hubCall(
    `/api/commands/${encodeURIComponent(id)}/log?from=${from}&max=${max}`
  );
  if (res.status === 410) return null;
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new CommandError(refusalText(body), res.status);
  }
  const cut = res.headers.get("X-Log-Cut-At");
  return {
    bytes: new Uint8Array(await res.arrayBuffer()),
    from,
    size: Number(res.headers.get("X-Log-Size")) || 0,
    final: res.headers.get("X-Log-Final") === "1",
    dropped: Number(res.headers.get("X-Log-Dropped")) || 0,
    cutAt: cut ? Number(cut) : null,
  };
}

/** Whether chats may run commands on this server itself */
export const readCommandsHere = () =>
  json<{ here: boolean }>("/api/commands/settings").then((b) => b.here);

export const setCommandsHere = (here: boolean) =>
  json<{ here: boolean; cancelled: number }>(
    "/api/commands/settings",
    send("PUT", { here })
  );

/** The switch for a linked machine (needs its agents switch on) */
export const setMachineCommands = (id: string, commands: boolean) =>
  json<{ commands: boolean; cancelled: number }>(
    `/api/machines/${encodeURIComponent(id)}`,
    send("PATCH", { commands })
  );
