/**
 * Pipeline runs' own temporary simulators on this Mac. A run's
 * install-in-simulator step makes one of a device type (the newest installed
 * iOS that has it), named "AgentOS run <run> <4 hex>", boots it and uses
 * it; the run's screenshots steps use the same one. It is shut down and
 * deleted when the run ends however it ends: the hub's word that the run
 * is over (lib/pipelines/space.ts endSpace), and a sweep (with the copies'
 * sweep) for every run whose copy is no longer live here, which covers a
 * hub or a Mac that restarted.
 *
 * What AgentOS made is known only from its own record,
 * ${AGENT_OS_HOME}/sim/pipeline-simulators.json (0600): a simulator is
 * deleted only when the record holds its UDID (or, for one whose create
 * never answered, the exact unique name the record holds). Nothing else is
 * ever shut down or deleted, so the owner's own simulators are never
 * touched. Server only; every outside thing comes in through RunSimDeps so
 * the tests drive it with the fake simctl.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PL_ID } from "../pipelines/types";
import { SIM_PROGRESS, SIM_WORDS } from "../pipelines/sim-steps";
import { runSimPrefix } from "../pipelines/sim-watch";
import { UDID_RE } from "./protocol";
import {
  TEMP_SIM_NAME,
  createdUdid,
  pickRuntime,
  type ListedDevice,
  type Simctl,
} from "./simctl";

export const RECORD_FILE = "pipeline-simulators.json";
/** Records held at most (a run makes one) */
const RECORDS_MAX = 50;
/** A record whose create never answered is forgotten this long after */
const PENDING_FORGET_MS = 10 * 60_000;
const SCHEMES_MAX = 20;
const SCHEME = /^[a-z][a-z0-9+.-]{0,31}$/;

export interface RunSimRecord {
  /** The pipeline run (pl_…) */
  run: string;
  /** The step's command run that made it (cmd_…) */
  step: string;
  /** "AgentOS run 1a2b3c 9f8e" */
  name: string;
  /** null until simctl create answered */
  udid: string | null;
  /** The device type asked for ("iPhone Duo") */
  device: string;
  /** "iOS 27.1" */
  runtime: string;
  createdAt: number;
  /** Its run, in words, for Recent use ("Build and check #4") */
  title?: string;
  /** The app installed on it, and the link schemes its Info.plist declares */
  bundle?: string;
  schemes?: string[];
}

export interface RunSimDeps {
  dir: string;
  simctl: Simctl;
  now(): number;
  /** The run is over here (its copy of the code is no longer live) */
  runOver(run: string): boolean;
  /** Simulators the owner's pages or chats hold now (lib/sim/sessions.ts liveCount) */
  liveCount(): number;
  /** "Most at once" for this Mac */
  most(): number;
  macName(): string;
  /** After a boot, shutdown or delete: the next list asks simctl again */
  forget?(): void;
  /** A temporary simulator was deleted */
  onDeleted?(rec: RunSimRecord): void;
}

const file = (dir: string) => path.join(dir, RECORD_FILE);

function cleanRecord(v: unknown): RunSimRecord | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.run !== "string" || !PL_ID.test(o.run)) return null;
  if (typeof o.step !== "string" || o.step.length > 40) return null;
  if (typeof o.name !== "string" || !TEMP_SIM_NAME.test(o.name)) return null;
  if (o.udid !== null && (typeof o.udid !== "string" || !UDID_RE.test(o.udid)))
    return null;
  if (typeof o.device !== "string" || o.device.length > 120) return null;
  if (typeof o.runtime !== "string" || o.runtime.length > 40) return null;
  if (typeof o.createdAt !== "number" || !Number.isFinite(o.createdAt))
    return null;
  const rec: RunSimRecord = {
    run: o.run,
    step: o.step,
    name: o.name,
    udid: o.udid as string | null,
    device: o.device,
    runtime: o.runtime,
    createdAt: o.createdAt,
  };
  if (typeof o.title === "string" && o.title.length <= 120) rec.title = o.title;
  if (typeof o.bundle === "string" && o.bundle.length <= 155)
    rec.bundle = o.bundle;
  if (Array.isArray(o.schemes))
    rec.schemes = o.schemes
      .filter((s): s is string => typeof s === "string" && SCHEME.test(s))
      .slice(0, SCHEMES_MAX);
  return rec;
}

/** The record as it is; [] when missing or unreadable */
export function readRecords(dir: string): RunSimRecord[] {
  try {
    const st = fs.lstatSync(file(dir));
    if (!st.isFile() || st.size > 256 * 1024) return [];
    const v = JSON.parse(fs.readFileSync(file(dir), "utf8")) as {
      sims?: unknown;
    };
    if (!Array.isArray(v?.sims)) return [];
    return v.sims
      .map(cleanRecord)
      .filter((r): r is RunSimRecord => r !== null)
      .slice(-RECORDS_MAX);
  } catch {
    return [];
  }
}

function writeRecords(dir: string, sims: RunSimRecord[]): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = file(dir);
  const tmp = `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(
    tmp,
    JSON.stringify({ v: 1, sims: sims.slice(-RECORDS_MAX) }),
    { mode: 0o600 }
  );
  fs.renameSync(tmp, target);
}

/** One change to the record, read and written at once (synchronous: nothing comes between) */
function change(
  dir: string,
  f: (sims: RunSimRecord[]) => RunSimRecord[]
): void {
  writeRecords(dir, f(readRecords(dir)));
}

/** Whether there is anything to look after (nothing is read on a server that never made one) */
export const anyRunSims = (dir: string) => fs.existsSync(file(dir));

/** The run's temporary simulator, once made */
export function runSimOf(dir: string, run: string): RunSimRecord | null {
  return readRecords(dir).find((r) => r.run === run && r.udid !== null) ?? null;
}

/** A new temporary simulator's name */
export function tempSimName(run: string, rand = randomBytes(2)): string {
  return `${runSimPrefix(run)}${rand.toString("hex").slice(0, 4)}`;
}

/** The link schemes an app's Info.plist declares (CFBundleURLTypes), lowercased */
export function appSchemes(info: Record<string, unknown> | null): string[] {
  const types = info?.CFBundleURLTypes;
  if (!Array.isArray(types)) return [];
  const out: string[] = [];
  for (const t of types.slice(0, 20)) {
    const list = (t as { CFBundleURLSchemes?: unknown } | null)
      ?.CFBundleURLSchemes;
    if (!Array.isArray(list)) continue;
    for (const s of list) {
      if (typeof s !== "string") continue;
      const l = s.toLowerCase();
      if (SCHEME.test(l) && !out.includes(l)) out.push(l);
    }
  }
  return out.slice(0, SCHEMES_MAX);
}

/** What the app on it is, for the run's screenshots steps */
export function noteApp(
  dir: string,
  run: string,
  bundle: string,
  schemes: string[]
): void {
  change(dir, (sims) =>
    sims.map((r) =>
      r.run === run && r.udid !== null ? { ...r, bundle, schemes } : r
    )
  );
}

const running = (d: ListedDevice) =>
  d.state === "booted" || d.state === "booting";

export type MakeResult =
  | { ok: true; rec: RunSimRecord; made: boolean }
  | { ok: false; error: string };

/**
 * The run's temporary simulator, made and booted: one of this device type
 * on the newest installed iOS that has it, within "most at once". A run
 * makes one; a later install step of the same run uses it again
 */
export async function makeRunSim(
  ask: { run: string; step: string; device: string; title?: string },
  deps: RunSimDeps,
  say: (words: string) => void
): Promise<MakeResult> {
  const s = deps.simctl;
  const had = readRecords(deps.dir).find((r) => r.run === ask.run);
  if (had?.udid) {
    if (had.device.toLowerCase() !== ask.device.toLowerCase())
      return { ok: false, error: SIM_WORDS.other_device(had.device) };
    const listed = (await s.list()).find((d) => d.udid === had.udid);
    if (!listed) return { ok: false, error: SIM_WORDS.sim_gone };
    say(SIM_PROGRESS.reusing(had.device));
    if (!running(listed)) {
      const r = await s.boot(had.udid);
      deps.forget?.();
      if (r.code !== 0)
        return { ok: false, error: SIM_WORDS.start_failed(had.device) };
    }
    await s.bootstatus(had.udid).catch(() => null);
    return { ok: true, rec: had, made: false };
  }
  if (!s.runtimes || !s.create || !s.remove)
    return { ok: false, error: SIM_WORDS.no_sim(deps.macName()) };
  const picked = pickRuntime(await s.runtimes(), ask.device);
  if (!picked)
    return {
      ok: false,
      error: SIM_WORDS.no_device_type(ask.device, deps.macName()),
    };
  // Most at once: this run's simulator counts as one more
  const list = await s.list();
  const most = deps.most();
  if (list.filter(running).length >= most || deps.liveCount() >= most)
    return { ok: false, error: SIM_WORDS.limit(deps.macName(), most) };
  if (deps.runOver(ask.run)) return { ok: false, error: SIM_WORDS.stopped };
  const rec: RunSimRecord = {
    run: ask.run,
    step: ask.step,
    name: tempSimName(ask.run),
    udid: null,
    device: picked.type.name,
    runtime: picked.runtime.label,
    createdAt: deps.now(),
    ...(ask.title ? { title: ask.title.slice(0, 120) } : {}),
  };
  // Recorded before it is made: a restart in between still finds it by
  // this name, which nothing else has
  change(deps.dir, (sims) => [
    ...sims.filter((r) => !(r.run === ask.run && r.udid === null)),
    rec,
  ]);
  say(SIM_PROGRESS.creating(picked.type.name, picked.runtime.label));
  const made = await s.create(rec.name, picked.type.id, picked.runtime.id);
  deps.forget?.();
  const udid = made.code === 0 ? createdUdid(made.stdout) : null;
  if (!udid) {
    // It may exist even so: the run's end finds it by its name
    return { ok: false, error: SIM_WORDS.create_failed(picked.type.name) };
  }
  rec.udid = udid;
  change(deps.dir, (sims) =>
    sims.map((r) => (r.run === rec.run && r.name === rec.name ? rec : r))
  );
  say(SIM_PROGRESS.starting(picked.type.name));
  const booted = await s.boot(udid);
  deps.forget?.();
  if (booted.code !== 0)
    return { ok: false, error: SIM_WORDS.start_failed(picked.type.name) };
  const ready = await s.bootstatus(udid);
  deps.forget?.();
  if (ready.code !== 0)
    return { ok: false, error: SIM_WORDS.start_failed(picked.type.name) };
  return { ok: true, rec, made: true };
}

/** Shuts down and deletes one recorded simulator; true when it is gone */
async function deleteOne(
  rec: RunSimRecord,
  list: ListedDevice[],
  deps: RunSimDeps
): Promise<boolean> {
  const s = deps.simctl;
  // Only what the record names: its UDID, or (create never answered) its
  // own unique name
  const device = rec.udid
    ? list.find((d) => d.udid === rec.udid)
    : list.find((d) => d.name === rec.name);
  if (!device) {
    return rec.udid !== null || deps.now() - rec.createdAt > PENDING_FORGET_MS;
  }
  if (!s.remove) return false;
  if (device.state !== "shutdown")
    await s.shutdown(device.udid).catch(() => null);
  const r = await s.remove(device.udid).catch(() => null);
  deps.forget?.();
  if (!r || r.code !== 0) return false;
  deps.onDeleted?.({ ...rec, udid: device.udid });
  return true;
}

/** A run ended: its temporary simulators go. The ones that couldn't go stay recorded for the sweep */
export async function endRunSims(
  run: string,
  deps: RunSimDeps
): Promise<number> {
  const mine = readRecords(deps.dir).filter((r) => r.run === run);
  if (mine.length === 0) return 0;
  const list = await deps.simctl.list();
  let gone = 0;
  for (const rec of mine) {
    if (await deleteOne(rec, list, deps)) {
      gone++;
      change(deps.dir, (sims) =>
        sims.filter((r) => !(r.run === rec.run && r.name === rec.name))
      );
    }
  }
  return gone;
}

/** Every recorded simulator whose run is over here goes (a restart, an end never told) */
export async function sweepRunSims(deps: RunSimDeps): Promise<number> {
  if (!anyRunSims(deps.dir)) return 0;
  const runs = [...new Set(readRecords(deps.dir).map((r) => r.run))];
  let gone = 0;
  for (const run of runs) {
    if (!deps.runOver(run)) continue;
    gone += await endRunSims(run, deps);
  }
  return gone;
}
