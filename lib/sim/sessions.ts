/**
 * Every live simulator on this Mac (one SimSession per device), on
 * globalThis because server.ts (the socket) and the Next routes (start,
 * stop, screenshot) are separate module graphs in one process. Also where
 * the real Mac (or the rig's fake one) is wired in, and where "most at
 * once", the link cap and the hub's word turning off are applied.
 */
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { ensureHelper, realDeps, type HelperBuild } from "./build";
import { readDisplays, setOrientation } from "./displays";
import { SimHelper } from "./helper";
import type { SimWord } from "../link/sim-word";
import { SIM_TEXT, type SimClient } from "./protocol";
import { linkCap } from "./quality";
import { SimSession, type SessionDeps } from "./session";
import {
  forgetDeviceList,
  listDevices,
  simctl,
  type ListedDevice,
} from "./simctl";
import { StillLimiter } from "./stills";
import { fakeSim, fakeSpawn, macName, simHome } from "./platform";
import {
  forgetStarted,
  ownStartedNow,
  readStarted,
  wasStarted,
} from "./started";
import { appendUsage } from "./usage";
import { hubSimWord, simSettingsHere } from "./gate";

export const STILL_MAX_BYTES = 20 * 1024 * 1024;

/** The rig's fixed build: what ensureHelper says on a Mac with Xcode 27.2 */
export const FAKE_BUILD: HelperBuild = {
  state: "ready",
  bin: "/fake/agentos-simhelper",
  hash: "fake",
  xcode: {
    developerDir: "/Applications/Xcode.app/Contents/Developer",
    version: "27.2",
    build: "27B52",
  },
  built: false,
};

interface Registry {
  sessions: Map<string, SimSession>;
  stillLimiter: StillLimiter;
  building: Promise<HelperBuild> | null;
  /** Tests: different deps */
  makeDeps: ((udid: string) => SessionDeps) | null;
  swept: boolean;
}

const shared = globalThis as typeof globalThis & {
  __agentosSimSessions?: Registry;
};

function registry(): Registry {
  shared.__agentosSimSessions ??= {
    sessions: new Map(),
    stillLimiter: new StillLimiter(2),
    building: null,
    makeDeps: null,
    swept: false,
  };
  return shared.__agentosSimSessions;
}

function linkName(): string | null {
  try {
    const f = path.join(
      process.env.AGENT_OS_HOME ||
        path.join(process.env.HOME ?? "/", ".agent-os"),
      "link.json"
    );
    const v = JSON.parse(fs.readFileSync(f, "utf8")) as { name?: unknown };
    return typeof v.name === "string" ? v.name : null;
  } catch {
    return null;
  }
}

/** What the owner calls this Mac */
export const thisMacName = (): string => macName(linkName());

/** Builds the helper once at a time; "Check again" passes force */
export function buildHelper(force = false): Promise<HelperBuild> {
  if (fakeSim()) return Promise.resolve(FAKE_BUILD);
  const r = registry();
  if (r.building && !force) return r.building;
  const p = ensureHelper(realDeps(thisMacName()), { force }).finally(() => {
    if (r.building === p) r.building = null;
  });
  r.building = p;
  return p;
}

/** A helper build is under way */
export function isBuilding(): boolean {
  return registry().building !== null;
}

/** A screenshot as JPEG or PNG bytes, through simctl, in a 0700 folder; null when it failed */
export async function simctlStill(
  udid: string,
  type: "png" | "jpeg"
): Promise<Uint8Array | null> {
  const dir = path.join(simHome(), "tmp");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(
    dir,
    `still-${randomBytes(8).toString("hex")}.${type === "png" ? "png" : "jpg"}`
  );
  try {
    const r = await simctl().screenshot(udid, type, file);
    if (r.code !== 0) return null;
    const st = fs.statSync(file);
    if (!st.isFile() || st.size === 0 || st.size > STILL_MAX_BYTES) return null;
    return new Uint8Array(fs.readFileSync(file));
  } catch {
    return null;
  } finally {
    fs.rmSync(file, { force: true });
  }
}

function realSessionDeps(udid: string): SessionDeps {
  const fake = fakeSim();
  const r = registry();
  return {
    now: () => Date.now(),
    macName: thisMacName,
    ensureHelper: (force) => buildHelper(force),
    startHelper: (o) =>
      SimHelper.start({
        bin: o.bin,
        udid: o.udid,
        developerDir: o.developerDir,
        ...(o.screen !== undefined ? { screen: o.screen } : {}),
        ...(fake ? { spawn: fakeSpawn(fake) } : {}),
      }),
    displays: (u, dev) => readDisplays(u, dev),
    orient: (u, held, dev) => setOrientation(u, held, dev),
    listDevices: () => listDevices(),
    screenshot: (u) => simctlStill(u, "jpeg"),
    shot: (u) => simctlStill(u, "png"),
    shutdown: async (u) => {
      await simctl().shutdown(u);
      forgetDeviceList();
    },
    settings: simSettingsHere,
    startedByAgentOS: (u) => wasStarted(simHome(), u),
    ownsNow: async (u) => u in ownStartedNow(simHome(), await listDevices(0)),
    forgetStarted: (u) => forgetStarted(simHome(), u),
    usage: (line) => appendUsage(simHome(), line),
    stillLimiter: r.stillLimiter,
    onChange: () => recomputeCap(),
    onIdle: (u) => forget(u),
  };
  void udid;
}

/** The session for a device, made when first needed */
export function sessionFor(device: ListedDevice): SimSession {
  const r = registry();
  let s = r.sessions.get(device.udid);
  if (!s) {
    const deps = (r.makeDeps ?? realSessionDeps)(device.udid);
    s = new SimSession(
      device.udid,
      { name: device.name, runtime: device.runtime },
      deps
    );
    r.sessions.set(device.udid, s);
  }
  return s;
}

export function existingSession(udid: string): SimSession | null {
  return registry().sessions.get(udid) ?? null;
}

/** Devices with a live picture now (a helper or stills), for "most at once" */
export function liveCount(except?: string): number {
  let n = 0;
  for (const [udid, s] of registry().sessions)
    if (udid !== except && (s.viewerCount > 0 || s.chatHeldNow())) n++;
  return n;
}

/** The chat holding a device now, for the chat tools' list; null when none */
export function chatUsing(
  udid: string
): { session: string; title: string; last: number } | null {
  return existingSession(udid)?.chatHolder() ?? null;
}

/** Every chat stops on every device here at once (the chats switch went off) */
export function endAllChats(): void {
  for (const s of [...registry().sessions.values()]) s.endChats();
}

function forget(udid: string): void {
  const r = registry();
  const s = r.sessions.get(udid);
  if (!s) return;
  r.sessions.delete(udid);
  s.dispose();
  recomputeCap();
}

/** Keeps every picture on the link together under 8 Mbit/s */
export function recomputeCap(): void {
  const list = [...registry().sessions.values()];
  const caps = linkCap(list.map((s) => s.capInput()));
  for (const s of list) {
    const c = caps.get(s.udid);
    if (c !== undefined) s.setCap(c);
  }
}

/**
 * The owner pressed Stop: viewers are told, the helper stops, the device
 * shuts down. False when simctl couldn't shut it down: the start mark is
 * kept then, so AgentOS still knows it started it
 */
export async function stopDevice(
  device: ListedDevice,
  by: SimClient,
  /** What the viewers read instead (a chat stopped it) */
  text?: string
): Promise<boolean> {
  const s = existingSession(device.udid);
  if (s) {
    s.end("stopped", () => text ?? SimSession.stoppedText(device.name, by));
    await s.shutdownHelper();
    forget(device.udid);
  }
  const r = await simctl()
    .shutdown(device.udid)
    .catch(() => ({ code: 1 }));
  forgetDeviceList();
  // Already shut down counts as stopped; anything else is still running
  const down =
    r.code === 0 ||
    (await listDevices(0)).find((d) => d.udid === device.udid)?.state ===
      "shutdown";
  if (!down) return false;
  forgetStarted(simHome(), device.udid);
  return true;
}

/**
 * The hub's word changed (lib/link/machine.ts): when it says off, every
 * viewer that came over the link is closed with the reason. A page on the
 * Mac itself follows the Mac's own flag and stays.
 */
export function simWordChanged(
  word: SimWord | null,
  hubName: string | null = null
): void {
  if (word?.on) {
    sweepStarted();
    return;
  }
  // Chats come only through the hub's word: none goes on without it
  endAllChats();
  for (const s of [...registry().sessions.values()]) {
    if (s.viewerCount === 0) continue;
    s.end(
      "off",
      () => SIM_TEXT.off(hubName || "the hub"),
      (v) => v.via === "link"
    );
  }
}

/** The Mac's own flag went off: its own pages close too */
export function simFlagOffHere(): void {
  endAllChats();
  for (const s of [...registry().sessions.values()]) {
    if (s.viewerCount === 0) continue;
    s.end(
      "off",
      () => SIM_TEXT.offHere,
      (v) => v.via === "local"
    );
  }
}

/**
 * Once, when the simulator is first used here: a simulator AgentOS started
 * that is still running with nobody watching gets its keep-alive countdown.
 */
export function sweepStarted(): void {
  const r = registry();
  if (r.swept) return;
  r.swept = true;
  const started = readStarted(simHome());
  if (Object.keys(started).length === 0) return;
  void listDevices(0).then((list) => {
    const ours = ownStartedNow(simHome(), list);
    for (const d of list) {
      if (d.state !== "booted" || !(d.udid in ours)) continue;
      sessionFor(d).startKeepAlive();
    }
  });
}

/** What the routes show: who watches each device */
export function watching(udid: string): { viewers: number } | null {
  const s = existingSession(udid);
  return s && s.viewerCount > 0 ? { viewers: s.viewerCount } : null;
}

/** Tests only */
export function resetSimSessions(
  makeDeps: ((udid: string) => SessionDeps) | null = null
): void {
  const r = registry();
  for (const s of r.sessions.values()) s.dispose();
  r.sessions.clear();
  r.makeDeps = makeDeps;
  r.swept = false;
  r.stillLimiter = new StillLimiter(2);
}

export { hubSimWord };
