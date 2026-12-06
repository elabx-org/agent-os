/**
 * A chat's temporary simulator on this Mac: made when the owner answered a
 * chat's ask with "A temporary simulator" (the hub's own call down the
 * link, app/api/link/inbox/sim/temp/[op]), and deleted when the hub says
 * the grant ended (revoked, the chat ended, idle, or the hub found it left
 * over after a restart).
 *
 * Like a pipeline run's (lib/sim/run-sims.ts), what AgentOS made is known
 * only from its own record, ${AGENT_OS_HOME}/sim/chat-simulators.json
 * (0600): a simulator is deleted only when the record holds its UDID, or,
 * for one whose create never answered, the exact unique name the record
 * holds. Nothing else is ever shut down or deleted, so the owner's own
 * simulators are never touched. It is made, not started: the chat starts
 * it with start_simulator, under "Most at once" like any other. Server
 * only; every outside thing comes in through ChatTempDeps.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { CHAT_SESSION_RE, DEVICE_TYPE_NAME_RE } from "./chat-types";
import { UDID_RE } from "./protocol";
import {
  CHAT_SIM_NAME,
  createdUdid,
  pickRuntime,
  type ListedDevice,
  type Simctl,
} from "./simctl";

export const CHAT_RECORD_FILE = "chat-simulators.json";
const RECORDS_MAX = 50;
/** A record whose create never answered is forgotten this long after */
const PENDING_FORGET_MS = 10 * 60_000;
/** Device types offered to the owner, at most */
export const TYPES_MAX = 60;

export interface ChatSimRecord {
  /** The chat's session on the hub */
  session: string;
  /** "AgentOS chat 1a2b3c 9f8e" */
  name: string;
  /** null until simctl create answered */
  udid: string | null;
  /** The device type ("iPhone Duo") */
  device: string;
  /** "iOS 27.1" */
  runtime: string;
  createdAt: number;
}

export interface ChatTempDeps {
  dir: string;
  simctl: Simctl;
  now(): number;
  /**
   * Shuts a device down the way the owner's Stop does (ends its viewers
   * and helper first); true when it is down
   */
  stop(device: ListedDevice): Promise<boolean>;
  /** After a create or delete: the next list asks simctl again */
  forget?(): void;
}

const file = (dir: string) => path.join(dir, CHAT_RECORD_FILE);

function cleanRecord(v: unknown): ChatSimRecord | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.session !== "string" || !CHAT_SESSION_RE.test(o.session))
    return null;
  if (typeof o.name !== "string" || !CHAT_SIM_NAME.test(o.name)) return null;
  if (o.udid !== null && (typeof o.udid !== "string" || !UDID_RE.test(o.udid)))
    return null;
  if (typeof o.device !== "string" || o.device.length > 120) return null;
  if (typeof o.runtime !== "string" || o.runtime.length > 40) return null;
  if (typeof o.createdAt !== "number" || !Number.isFinite(o.createdAt))
    return null;
  return {
    session: o.session,
    name: o.name,
    udid: o.udid as string | null,
    device: o.device,
    runtime: o.runtime,
    createdAt: o.createdAt,
  };
}

/** The record as it is; [] when missing or unreadable */
export function readChatSims(dir: string): ChatSimRecord[] {
  try {
    const st = fs.lstatSync(file(dir));
    if (!st.isFile() || st.size > 256 * 1024) return [];
    const v = JSON.parse(fs.readFileSync(file(dir), "utf8")) as {
      sims?: unknown;
    };
    if (!Array.isArray(v?.sims)) return [];
    return v.sims
      .map(cleanRecord)
      .filter((r): r is ChatSimRecord => r !== null)
      .slice(-RECORDS_MAX);
  } catch {
    return [];
  }
}

function writeRecords(dir: string, sims: ChatSimRecord[]): void {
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

function change(
  dir: string,
  f: (sims: ChatSimRecord[]) => ChatSimRecord[]
): void {
  writeRecords(dir, f(readChatSims(dir)));
}

/** A new temporary simulator's name for a chat */
export function chatSimName(rand = randomBytes(5)): string {
  const hex = rand.toString("hex");
  return `AgentOS chat ${hex.slice(0, 6)} ${hex.slice(6, 10)}`;
}

/**
 * The device types the owner may pick for a temporary simulator: every
 * type of the installed runtimes, the newest runtime's first, each once
 */
export async function chatSimTypes(s: Simctl): Promise<string[]> {
  if (!s.runtimes) return [];
  const out: string[] = [];
  for (const r of await s.runtimes())
    for (const t of r.deviceTypes)
      if (
        DEVICE_TYPE_NAME_RE.test(t.name) &&
        !out.some((x) => x.toLowerCase() === t.name.toLowerCase())
      )
        out.push(t.name);
  return out.slice(0, TYPES_MAX);
}

export type MakeChatSim =
  | { ok: true; rec: ChatSimRecord & { udid: string } }
  | { ok: false; code: "no_type" | "no_sim" | "create_failed" };

/**
 * Makes a chat's temporary simulator of this device type on the newest
 * runtime that has it. `name` is the hub's (it records it before asking,
 * so a lost answer can still be found and deleted); one is made here when
 * left out
 */
export async function makeChatSim(
  ask: { session: string; type: string; name?: string },
  deps: ChatTempDeps
): Promise<MakeChatSim> {
  const s = deps.simctl;
  if (!s.runtimes || !s.create || !s.remove)
    return { ok: false, code: "no_sim" };
  const picked = pickRuntime(await s.runtimes(), ask.type);
  if (!picked) return { ok: false, code: "no_type" };
  const name =
    ask.name && CHAT_SIM_NAME.test(ask.name) ? ask.name : chatSimName();
  // Already made under this name (the hub asked again after a lost answer)
  const had = readChatSims(deps.dir).find(
    (r) => r.name === name && r.udid !== null
  );
  if (had && had.session === ask.session)
    return { ok: true, rec: had as ChatSimRecord & { udid: string } };
  const rec: ChatSimRecord = {
    session: ask.session,
    name,
    udid: null,
    device: picked.type.name,
    runtime: picked.runtime.label,
    createdAt: deps.now(),
  };
  // Recorded before it is made: a restart in between still finds it by
  // this name, which nothing else has
  change(deps.dir, (sims) => [...sims.filter((r) => r.name !== name), rec]);
  const made = await s.create(name, picked.type.id, picked.runtime.id);
  deps.forget?.();
  const udid = made.code === 0 ? createdUdid(made.stdout) : null;
  if (!udid) return { ok: false, code: "create_failed" };
  rec.udid = udid;
  change(deps.dir, (sims) => sims.map((r) => (r.name === name ? rec : r)));
  return { ok: true, rec: rec as ChatSimRecord & { udid: string } };
}

/**
 * Deletes a chat's temporary simulator, found only through the record: by
 * its UDID, or by its name when the hub never heard the UDID. True when it
 * is gone (or was never there); false when it is still there
 */
export async function deleteChatSim(
  want: { udid?: string; name?: string },
  deps: ChatTempDeps
): Promise<boolean> {
  const recs = readChatSims(deps.dir);
  const rec = recs.find(
    (r) =>
      (want.udid !== undefined && r.udid === want.udid) ||
      (want.name !== undefined && r.name === want.name)
  );
  // Not ours (or already gone): nothing is touched, and it counts as gone
  if (!rec) return true;
  const s = deps.simctl;
  const list = await s.list();
  const device = rec.udid
    ? list.find((d) => d.udid === rec.udid)
    : list.find((d) => d.name === rec.name);
  const drop = () =>
    change(deps.dir, (sims) => sims.filter((r) => r.name !== rec.name));
  if (!device) {
    // Made and gone, or a create that never made one and is old enough
    if (rec.udid !== null || deps.now() - rec.createdAt > PENDING_FORGET_MS)
      drop();
    return true;
  }
  if (!s.remove) return false;
  if (device.state !== "shutdown") {
    const down = await deps.stop(device).catch(() => false);
    if (!down) return false;
  }
  const r = await s.remove(device.udid).catch(() => null);
  deps.forget?.();
  if (!r || r.code !== 0) return false;
  drop();
  return true;
}
