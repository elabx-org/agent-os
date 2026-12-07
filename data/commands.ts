"use client";

/**
 * Command runs (lib/commands) for the user's pages: typed calls to the
 * hub's /api/commands routes, always on the hub whichever machine the tab
 * is on, with the user's proof renewed once on a refusal. Nothing here asks
 * anything by itself: the screens call these, and only with Labs' Runs on.
 */

import { useQuery } from "@tanstack/react-query";
import { useSnapshot } from "valtio";
import { fetchOn } from "@/lib/client/machine";
import { refusalText, reprove } from "@/lib/client/user-fetch";
import { HUB_TARGET } from "@/lib/machine-marker";
import type { KeptView } from "@/lib/commands/keep";
import type { CommandRun } from "@/lib/commands/types";
import { placesStore } from "@/stores/places";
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

/** Whose code the user can pick (this server's chats and projects) */
export interface CodeChoices {
  sessions: { id: string; name: string; projectId: string | null }[];
  projects: { id: string; name: string }[];
}

export const readCommandTargets = () =>
  json<{ targets: CommandTarget[]; code: CodeChoices }>(
    "/api/commands/targets"
  );

/** Where a command can go and on whose code: asked only while the form is open */
export function useCommandTargets(open: boolean) {
  const { runs } = useSnapshot(placesStore);
  return useQuery({
    queryKey: commandKeys.targets(),
    queryFn: readCommandTargets,
    enabled: runs && open,
    staleTime: 2000,
    retry: false,
    refetchInterval: runs && open ? 5000 : false,
    refetchIntervalInBackground: false,
  });
}

/**
 * One run as the hub has it, for what only it holds: the newest output
 * while the middle of a long log is held back. Asked only while `on`
 */
export function useCommandLive(id: string, on: boolean) {
  const { runs } = useSnapshot(placesStore);
  return useQuery({
    queryKey: commandKeys.one(id),
    queryFn: () => readCommand(id),
    enabled: runs && on,
    staleTime: 1000,
    retry: false,
    refetchInterval: runs && on ? 2000 : false,
    refetchIntervalInBackground: false,
  });
}

export const readCommand = (id: string) =>
  json<CommandDetail>(`/api/commands/${encodeURIComponent(id)}`);

/** Runs one: on a chat's or a project's code */
export async function startCommand(input: {
  machine: string;
  command: string;
  title?: string;
  limitMinutes?: number;
  code: { session: string } | { project: string };
  /** Up to 5 paths inside the code to keep when it ends */
  keep?: string[];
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

/**
 * A piece of its raw output from a byte offset, or its last `tail` bytes;
 * null when it was removed to save space
 */
export async function readCommandLog(
  id: string,
  at: { from: number; max: number } | { tail: number }
): Promise<LogPiece | null> {
  const query =
    "tail" in at ? `tail=${at.tail}` : `from=${at.from}&max=${at.max}`;
  const res = await hubCall(
    `/api/commands/${encodeURIComponent(id)}/log?${query}`
  );
  if (res.status === 410) return null;
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new CommandError(refusalText(body), res.status);
  }
  const cut = res.headers.get("X-Log-Cut-At");
  return {
    bytes: new Uint8Array(await res.arrayBuffer()),
    from: Number(res.headers.get("X-Log-From")) || 0,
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

/**
 * Downloads a run's kept file n: a ticket first (with the user's proof, so
 * a refusal is said in words, e.g. its machine is offline), then the
 * browser fetches the file itself as a download. Throws CommandError
 */
export async function keptDownload(
  id: string,
  n: number
): Promise<{ name: string; size: number }> {
  const t = await json<{ url: string; name: string; size: number }>(
    `/api/commands/${encodeURIComponent(id)}/kept/${n}`,
    { method: "POST" }
  );
  // Only ever our own download route
  if (!/^\/api\/commands\/cmd_[0-9a-f]{12}\/kept\/[0-9]\?/.test(t.url)) {
    throw new CommandError("Something went wrong", 500);
  }
  const a = document.createElement("a");
  a.href = t.url;
  a.download = t.name;
  a.rel = "noopener";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  return { name: t.name, size: t.size };
}

const PICTURE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

/**
 * A run's kept picture (a pipeline's simulator screenshot, a screenshot a
 * command kept), as a picture to show (fetched with the user's proof,
 * never a navigation). Throws CommandError
 */
export async function keptImage(id: string, n: number): Promise<Blob> {
  const res = await hubCall(
    `/api/commands/${encodeURIComponent(id)}/kept/${n}/image`,
    { method: "POST" }
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as {
      error?: string;
      reason?: string;
    };
    throw new CommandError(refusalText(body), res.status);
  }
  const blob = await res.blob();
  if (!PICTURE_TYPES.has(blob.type))
    throw new CommandError("Not a picture", 500);
  return blob;
}

/** Removes a run's kept files from the machine that kept them, now */
export async function removeKept(id: string): Promise<KeptView> {
  const { kept } = await json<{ kept: KeptView }>(
    `/api/commands/${encodeURIComponent(id)}/kept`,
    { method: "DELETE" }
  );
  markRunsFresh();
  return kept;
}
