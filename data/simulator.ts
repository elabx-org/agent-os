"use client";

/**
 * The iOS Simulator for the owner's own pages: which Macs can show one
 * (the hub's /api/sim/targets), what a Mac can do, its simulators, start,
 * stop, a screenshot and the Mac's settings. Every call is a POST so the
 * page's Origin travels and the owner check holds on the hub and again on
 * the Mac; a refusal renews the owner's proof once. Nothing here runs with
 * Labs' iOS Simulator off.
 */

import { useQuery } from "@tanstack/react-query";
import { fetchOn, hubFetch } from "@/lib/client/machine";
import { reprove } from "@/lib/client/user-fetch";
import { useFlag } from "@/hooks/useFlags";
import { sessionKeys } from "@/data/sessions/keys";
import {
  SIGN_POLL_MS,
  type SimChatUse,
  type SimChatsHere,
} from "@/lib/sim/chat-types";
import {
  parseAllowedMacs,
  parseChatUses,
  parseSignAsks,
  signPollMs,
  type SignAsk,
} from "@/lib/sim/client/chat-view";
import type { SimAsksView } from "@/lib/sim/chat-types";
import type {
  SimDevicesView,
  SimHere,
  SimSettings,
  SimTarget,
  SimTargetsView,
  SimUsageView,
} from "@/lib/sim/protocol";

export const simKeys = {
  all: ["sim"] as const,
  targets: () => [...simKeys.all, "targets"] as const,
  here: (target: string) => [...simKeys.all, "here", target] as const,
  devices: (target: string) => [...simKeys.all, "devices", target] as const,
  usage: (target: string) => [...simKeys.all, "usage", target] as const,
  chats: () => [...simKeys.all, "chats"] as const,
  asks: () => [...simKeys.all, "asks"] as const,
  types: (target: string) => [...simKeys.all, "types", target] as const,
  clips: () => [...simKeys.all, "clips"] as const,
};

/** A refusal or a failure, with the route's own words when it had some */
export class SimError extends Error {
  constructor(
    readonly status: number,
    readonly error?: string,
    readonly text?: string
  ) {
    super(text || error || `HTTP ${status}`);
  }
}

/** Where a target's routes are: this server, or a linked Mac by its id */
export type SimPlace = Pick<SimTarget, "id" | "kind">;

function post(place: SimPlace | "hub", path: string, body: unknown) {
  const init: RequestInit = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  };
  return place === "hub" || place.kind === "here"
    ? hubFetch(path, init)
    : fetchOn(place.id, path, init);
}

/** POST with the owner's proof renewed once on a 403 */
export async function simCall(
  place: SimPlace | "hub",
  path: string,
  body: unknown
): Promise<Response> {
  let res: Response;
  try {
    res = await post(place, path, body);
  } catch {
    throw new SimError(0);
  }
  if (res.status === 403) {
    await reprove().catch(() => {});
    try {
      res = await post(place, path, body);
    } catch {
      throw new SimError(0);
    }
  }
  return res;
}

async function simJson<T>(
  place: SimPlace | "hub",
  path: string,
  body: unknown
): Promise<T> {
  const res = await simCall(place, path, body);
  const data = (await res.json().catch(() => ({}))) as T & {
    error?: string;
    text?: string;
  };
  if (!res.ok) throw new SimError(res.status, data.error, data.text);
  return data;
}

const noRetry = (n: number, e: unknown) =>
  n < 1 && !(e instanceof SimError && e.status >= 400 && e.status < 500);

/** The Macs this page can watch, from the hub (Labs on only) */
export function useSimTargets(opts: { poll?: boolean } = {}) {
  const on = useFlag("simulator");
  return useQuery({
    queryKey: simKeys.targets(),
    queryFn: () => simJson<SimTargetsView>("hub", "/api/sim/targets", {}),
    enabled: on,
    staleTime: 15_000,
    retry: noRetry,
    refetchInterval: on && opts.poll ? 10_000 : false,
  });
}

/** What a Mac can do (Xcode, the helper, its settings and recent use) */
export function useSimHere(
  place: SimPlace | null,
  opts: { poll?: boolean } = {}
) {
  const on = useFlag("simulator");
  return useQuery({
    queryKey: simKeys.here(place?.id ?? ""),
    queryFn: () => simJson<SimHere>(place!, "/api/sim", { op: "here" }),
    enabled: on && !!place,
    staleTime: 10_000,
    retry: noRetry,
    refetchInterval: (q) =>
      on && place && (opts.poll || q.state.data?.state === "building")
        ? 5000
        : false,
  });
}

/**
 * A Mac's simulators: every 5 s while a panel shows them and the page is
 * in view, every 2 s while one is starting
 */
export function useSimDevices(
  place: SimPlace | null,
  opts: { fast?: boolean } = {}
) {
  const on = useFlag("simulator");
  return useQuery({
    queryKey: simKeys.devices(place?.id ?? ""),
    queryFn: () =>
      simJson<SimDevicesView>(place!, "/api/sim", { op: "devices" }),
    enabled: on && !!place,
    staleTime: 1000,
    retry: noRetry,
    refetchInterval: on && place ? (opts.fast ? 2000 : 5000) : false,
  });
}

/** A Mac's simulators once, outside the panel (a run step's Watch) */
export function simDevices(place: SimPlace) {
  return simJson<SimDevicesView>(place, "/api/sim", { op: "devices" });
}

export function simStart(place: SimPlace, udid: string, client: string) {
  return simJson<{ state: string }>(place, "/api/sim", {
    op: "start",
    udid,
    client,
  });
}

/**
 * Shuts a simulator down. `any` also takes one AgentOS didn't start: the
 * page sends it only after asking the owner
 */
export function simStop(
  place: SimPlace,
  udid: string,
  client: string,
  any = false
) {
  return simJson<{ ok?: boolean }>(place, "/api/sim", {
    op: "stop",
    udid,
    client,
    ...(any ? { any: true } : {}),
  });
}

export function simCheck(place: SimPlace) {
  return simJson<SimHere>(place, "/api/sim", { op: "check" });
}

export function simUsage(place: SimPlace) {
  return simJson<{ recent: SimUsageView[] }>(place, "/api/sim", {
    op: "usage",
  });
}

/** Keep it running for, Most at once (kept on the hub, sent to the Mac) */
export function simSaveSettings(machineId: string, s: SimSettings) {
  return simJson<{ ok?: boolean }>("hub", "/api/sim/settings", {
    machineId,
    keepMinutes: s.keepMinutes,
    most: s.most,
  });
}

/** A full-size PNG of the screen, with the file name the Mac gave it */
export async function simScreenshot(
  place: SimPlace,
  udid: string
): Promise<{ blob: Blob; name: string }> {
  const res = await simCall(place, "/api/sim/screenshot", {
    udid,
    format: "png",
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
      text?: string;
    };
    throw new SimError(res.status, data.error, data.text);
  }
  const blob = await res.blob();
  const cd = res.headers.get("content-disposition") ?? "";
  const m = /filename="([^"]{1,120})"/.exec(cd);
  const ext = blob.type === "image/jpeg" ? "jpg" : "png";
  return { blob, name: m?.[1] ?? `Simulator screenshot.${ext}` };
}

/**
 * "Let chats use the simulator" on a Mac: one half kept on the hub, one on
 * the Mac, both written only by the owner's page, and chats need both. On:
 * the hub's half first, and back off if the Mac says no. Off: both, the
 * hub's first, so chats stop at the hub at once even if the Mac can't be
 * reached (an older Mac answers 400)
 */
export async function simSetChats(place: SimPlace, on: boolean) {
  const hub = (v: boolean) =>
    simJson<{ chats: boolean }>("hub", "/api/sim/settings", {
      machineId: place.id,
      chats: v,
    });
  const mac = () =>
    simJson<{ chats: SimChatsHere }>(place, "/api/sim", { op: "chats", on });
  if (!on) {
    const [h, m] = await Promise.allSettled([hub(false), mac()]);
    if (h.status === "rejected") throw h.reason;
    if (m.status === "rejected") throw m.reason;
    return m.value;
  }
  await hub(true);
  try {
    return await mac();
  } catch (e) {
    await hub(false).catch(() => {});
    throw e;
  }
}

/**
 * Chats off with only the hub's half, for a Mac that is offline, older or
 * can't be reached: every chat's call goes through the hub, so chats stop
 * at once; the Mac's own half stays as it was until it can be asked
 */
export async function simChatsOffHub(place: SimPlace) {
  await simJson<{ chats: boolean }>("hub", "/api/sim/settings", {
    machineId: place.id,
    chats: false,
  });
}

/** The sign's answer: the uses now, and how many Macs allow chats */
export interface SimChatSignData {
  uses: SimChatUse[];
  /** null from an older hub, which doesn't say */
  allowedMacs: number | null;
  /** Chats waiting for the owner to say which simulator they may use */
  asks: SignAsk[];
}

/**
 * The marker on the session list the page already asks for every 10 s
 * (app/api/sessions, lib/sim/chat-marker.ts): how many chats use a
 * simulator now, 0 when the field is missing (no chat, or an older hub).
 * This only reads what that query has; it never asks itself
 */
function useSimChatsMarker(on: boolean): number {
  const { data } = useQuery({
    queryKey: sessionKeys.list(),
    enabled: false,
    select: (d: unknown) => {
      const n = (d as { simChats?: unknown } | null)?.simChats;
      return typeof n === "number" && Number.isInteger(n) && n > 0
        ? Math.min(n, 50)
        : 0;
    },
  });
  return on ? (data ?? 0) : 0;
}

/**
 * Which chats use a simulator now, from the hub's own record (the sign
 * outside the panel). It costs no request of its own while no chat uses
 * one: the session list's marker says when one does, and only then is the
 * owner's /api/sim/chats asked, at once and every 10 s while a use lasts,
 * never in the background. Nothing at all with Labs' iOS Simulator or
 * Linked machines off
 */
export function useSimChatUses() {
  const sim = useFlag("simulator");
  const machines = useFlag("machines");
  const on = sim && machines;
  const marker = useSimChatsMarker(on);
  const enabled = on && marker > 0;
  const q = useQuery({
    // The marker in the key: a new count asks at once
    queryKey: [...simKeys.chats(), marker],
    queryFn: async (): Promise<SimChatSignData> => {
      const v = await simJson<unknown>("hub", "/api/sim/chats", {});
      return {
        uses: parseChatUses(v),
        allowedMacs: parseAllowedMacs(v),
        asks: parseSignAsks(v),
      };
    },
    enabled,
    staleTime: SIGN_POLL_MS / 2,
    retry: noRetry,
    refetchInterval: signPollMs(enabled),
    refetchIntervalInBackground: false,
  });
  // No chat uses one now: the sign goes, whatever was asked before
  return enabled ? q : { ...q, data: undefined };
}

/**
 * Which simulator each chat may use (the hub's /api/sim/asks): the chats
 * waiting for the owner's answer and what each may use now. Asked every
 * 5 s while the simulator panel shows, never in the background
 */
export function useSimAsks(enabled = true) {
  const sim = useFlag("simulator");
  const machines = useFlag("machines");
  const on = sim && machines;
  return useQuery({
    queryKey: simKeys.asks(),
    queryFn: () => simJson<SimAsksView>("hub", "/api/sim/asks", { op: "list" }),
    enabled: on && enabled,
    staleTime: 2000,
    retry: noRetry,
    refetchInterval: on && enabled ? 5000 : false,
    refetchIntervalInBackground: false,
  });
}

/**
 * The owner's answer to a chat's ask: a temporary simulator of a device
 * type, one of theirs, or not now
 */
export function simAnswerAsk(
  ask: string,
  choice:
    | { choice: "temp"; type: string }
    | { choice: "device"; udid: string; name: string }
    | { choice: "no" }
) {
  return simJson<{ ok: true }>("hub", "/api/sim/asks", {
    op: "answer",
    ask,
    ...choice,
  });
}

/** The owner's Stop on what a chat may use */
export function simRevokeGrant(session: string, machineId: string) {
  return simJson<{ ok: true; deleted?: boolean }>("hub", "/api/sim/asks", {
    op: "revoke",
    session,
    machineId,
  });
}

/** The device types a Mac can make a temporary simulator of */
export function useSimTypes(place: SimPlace | null, enabled = true) {
  const on = useFlag("simulator");
  return useQuery({
    queryKey: simKeys.types(place?.id ?? ""),
    queryFn: () =>
      simJson<{ types: string[] }>(place!, "/api/sim", { op: "types" }),
    enabled: on && !!place && enabled,
    staleTime: 5 * 60_000,
    retry: noRetry,
  });
}

/** A kept clip of the simulator, as /api/sim/clips lists it */
export interface SimClip {
  id: string;
  at: number;
  bytes: number;
  ms: number;
  type: string;
  device: string;
  machine: string;
  udid: string | null;
  /** Its file name for a download */
  name: string;
}

/** The clips the owner recorded, newest first (on this server, Labs on only) */
export function useSimClips(enabled = true) {
  const on = useFlag("simulator");
  return useQuery({
    queryKey: simKeys.clips(),
    queryFn: async () =>
      (
        await simJson<{ clips: SimClip[] }>("hub", "/api/sim/clips", {
          op: "list",
        })
      ).clips ?? [],
    enabled: on && enabled,
    staleTime: 5000,
    retry: noRetry,
  });
}

/** Keeps a recorded clip on this server */
export async function simSaveClip(
  blob: Blob,
  meta: { device: string; machine: string; udid: string; ms: number }
): Promise<SimClip> {
  const q = new URLSearchParams({
    device: meta.device,
    machine: meta.machine,
    udid: meta.udid,
    ms: String(Math.max(1, Math.round(meta.ms))),
  });
  const path = `/api/sim/clips/save?${q}`;
  const send = () =>
    hubFetch(path, {
      method: "POST",
      headers: { "Content-Type": blob.type.split(";")[0] || "video/webm" },
      body: blob,
      cache: "no-store",
    });
  let res: Response;
  try {
    res = await send();
    if (res.status === 403) {
      await reprove().catch(() => {});
      res = await send();
    }
  } catch {
    throw new SimError(0);
  }
  const data = (await res.json().catch(() => ({}))) as {
    clip?: SimClip;
    error?: string;
    text?: string;
  };
  if (!res.ok || !data.clip)
    throw new SimError(res.status, data.error, data.text);
  return data.clip;
}

/** One kept clip's video */
export async function simClipBlob(id: string): Promise<Blob> {
  const res = await simCall("hub", "/api/sim/clips", { op: "get", id });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
      text?: string;
    };
    throw new SimError(res.status, data.error, data.text);
  }
  return res.blob();
}

export function simDeleteClip(id: string) {
  return simJson<{ ok: true }>("hub", "/api/sim/clips", { op: "delete", id });
}
