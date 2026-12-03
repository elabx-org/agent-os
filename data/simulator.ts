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

/** Turns the simulator itself a quarter turn */
export function simRotate(
  place: SimPlace,
  udid: string,
  direction: "left" | "right"
) {
  return simJson<{ ok?: boolean }>(place, "/api/sim", {
    op: "rotate",
    udid,
    direction,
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
