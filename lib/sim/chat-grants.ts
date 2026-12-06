/**
 * Which simulator a chat may use, as the owner said it: the hub's side.
 *
 * A chat never picks one of the owner's simulators by itself. Its first
 * simulator call on a Mac, with no answer from the owner for that chat and
 * Mac, is refused with `ask_owner` and leaves an ask for the owner (the
 * Simulator tab's top, and the sign outside it). The owner answers with
 * "A temporary simulator" (AgentOS makes a throwaway of a device type on
 * that Mac for this chat: lib/sim/chat-temp.ts there), "One of mine" (one
 * of their simulators, for this chat only) or "Not now" (refused; the chat
 * may ask again after ASK_NOT_NOW_MS). A granted chat may touch only its
 * granted simulator.
 *
 * Grants are kept in sim_chat_grants (migration 91), one per chat and Mac,
 * and end on the owner's Stop, the chat's end, the owner turning chats off
 * for that Mac, and (a temporary one) TEMP_IDLE_MS unused. A temporary
 * simulator is deleted on the Mac whenever its grant ends; a row stays
 * 'ending' until the Mac says it is gone, and the sweep tries again. At the
 * server's start every temporary one still recorded is ended (a crash or
 * restart left it). Asks and "Not now" are kept in memory only.
 *
 * Server only; every outside thing comes in through GrantDeps so the tests
 * drive it.
 */
import { randomBytes } from "node:crypto";
import type Database from "better-sqlite3";
import { cleanName } from "./chat-rules";
import { chatSimName } from "./chat-temp";
import {
  ASK_NOT_NOW_MS,
  ASK_TTL_MS,
  ASKS_MAX,
  DEVICE_TYPE_NAME_RE,
  TEMP_IDLE_MS,
  type ChatOp,
  type SimAsksView,
  type SimChatAsk,
  type SimChatGrant,
} from "./chat-types";
import { UDID_RE } from "./protocol";

/** A 'making' row older than this lost its answer: it is ended */
const MAKING_MAX_MS = 5 * 60_000;
/** last_used_at is written at most this often per grant */
const TOUCH_EVERY_MS = 30_000;

export interface GrantRow {
  id: string;
  session_id: string;
  machine_id: string;
  kind: "temp" | "device";
  udid: string | null;
  device_name: string;
  device_type: string | null;
  temp_name: string | null;
  state: "making" | "active" | "ending";
  created_at: number;
  last_used_at: number;
}

export interface GrantMachine {
  name: string;
  online: boolean;
  /** The Mac makes and deletes chats' temporary simulators (CAP_SIM_TEMP) */
  temp: boolean;
}

export interface MacTempReply {
  status: number;
  json: unknown;
}

export interface GrantDeps {
  db: Database.Database;
  now(): number;
  /** The chat's name; null when the session is gone */
  sessionName(id: string): string | null;
  machine(id: string): GrantMachine | null;
  /** The hub's own call to the Mac's /api/link/inbox/sim/temp/<op> */
  macTemp(
    machineId: string,
    op: "create" | "delete",
    body: Record<string, unknown>
  ): Promise<MacTempReply>;
  /** A grant ended: the chat's use ends on the sign too */
  onEnded?(session: string, machineId: string): void;
}

// ---------- asks and "not now", in memory ----------

interface AskEntry extends SimChatAsk {
  ops: Set<string>;
}

interface Registry {
  /** By `${session} ${machineId}` */
  asks: Map<string, AskEntry>;
  /** "Not now" or Stop: no new ask before this, by the same key */
  notBefore: Map<string, { until: number; why: "no" | "stopped" }>;
  /** Temporary simulators being made now, by grant id */
  making: Set<string>;
}

const shared = globalThis as typeof globalThis & {
  __agentosSimGrants?: Registry;
};

function registry(): Registry {
  shared.__agentosSimGrants ??= {
    asks: new Map(),
    notBefore: new Map(),
    making: new Set(),
  };
  return shared.__agentosSimGrants;
}

/** Tests only */
export function resetGrants(): void {
  shared.__agentosSimGrants = undefined;
}

const key = (session: string, machineId: string) => `${session} ${machineId}`;

/** What a chat wants, in plain words, from the ops it tried */
const WANT: [ChatOp[], string][] = [
  [["screenshot"], "take screenshots"],
  [["tap", "swipe", "button", "type"], "tap and type"],
  [["install", "open"], "install and open its app"],
  [["pose", "rotate"], "fold and turn it"],
];

export function wantWords(ops: Iterable<string>): string {
  const set = new Set(ops);
  const parts = WANT.filter(([o]) => o.some((x) => set.has(x))).map(
    ([, w]) => w
  );
  if (parts.length === 0) return "use a simulator";
  const list =
    parts.length === 1
      ? parts[0]
      : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return `use a simulator to ${list}`;
}

// ---------- the table ----------

const LIVE = `state IN ('making', 'active')`;

function liveGrant(
  db: Database.Database,
  session: string,
  machineId: string
): GrantRow | null {
  return (
    (db
      .prepare(
        `SELECT * FROM sim_chat_grants WHERE session_id = ? AND machine_id = ? AND ${LIVE} ORDER BY created_at DESC LIMIT 1`
      )
      .get(session, machineId) as GrantRow | undefined) ?? null
  );
}

function allGrants(db: Database.Database): GrantRow[] {
  return db
    .prepare(`SELECT * FROM sim_chat_grants ORDER BY created_at DESC LIMIT 500`)
    .all() as GrantRow[];
}

function grantById(db: Database.Database, id: string): GrantRow | null {
  return (
    (db.prepare(`SELECT * FROM sim_chat_grants WHERE id = ?`).get(id) as
      | GrantRow
      | undefined) ?? null
  );
}

const newId = () => `sg_${randomBytes(6).toString("hex")}`;

// ---------- a chat's call ----------

export type GateResult =
  | { ok: true; udid: string; name: string }
  | { ok: false; status: number; body: Record<string, unknown> };

const quote = (s: string) => `"${cleanName(s, 120).replace(/["“”]/g, "'")}"`;

/** The words a chat reads when it may not use a simulator yet */
export const GRANT_WORDS = {
  askOwner: (mac: string) =>
    `The owner hasn't said which simulator this chat may use on ${mac}. They have been asked: a temporary simulator, one of theirs, or not now. Wait for their answer, then call list_simulators to see the one this chat may use. Never pick a simulator yourself.`,
  stillAsking: (mac: string) =>
    `The owner hasn't answered yet about which simulator this chat may use on ${mac}. Carry on with other work and call again later. Never pick a simulator yourself.`,
  making: (mac: string) =>
    `The owner chose a temporary simulator for this chat on ${mac}. AgentOS is making it. Try again in 15 seconds, then use list_simulators to see it.`,
  notNow: (mac: string, minutes: number) =>
    `The owner said not now to this chat using a simulator on ${mac}. Don't ask again for ${minutes} ${minutes === 1 ? "minute" : "minutes"}: carry on without it, or tell the owner why you need it.`,
  stopped: (mac: string, minutes: number) =>
    `The owner stopped this chat's use of the simulator on ${mac}. Don't ask again for ${minutes} ${minutes === 1 ? "minute" : "minutes"}: carry on without it, or tell the owner why you need it.`,
  notGranted: (mac: string, name: string) =>
    `The owner let this chat use only ${quote(name)} on ${mac}. Use that one, and never another.`,
};

/**
 * Before a chat's call goes down the link: the simulator the owner let it
 * use on this Mac, or the refusal (an ask is left for the owner when none
 * is waiting). `named`: the device the chat named, "" when none
 */
export function gateCall(
  call: {
    session: string;
    title: string;
    machineId: string;
    machineName: string;
    op: ChatOp;
    named: string;
  },
  deps: GrantDeps
): GateResult {
  const now = deps.now();
  const mac = call.machineName;
  const g = liveGrant(deps.db, call.session, call.machineId);
  if (g?.state === "active" && g.udid) {
    if (
      call.named &&
      call.named !== g.udid &&
      call.named.toLowerCase() !== g.device_name.toLowerCase()
    )
      return {
        ok: false,
        status: 403,
        body: {
          error: GRANT_WORDS.notGranted(mac, g.device_name),
          code: "not_granted",
          simulator: { name: g.device_name, id: g.udid },
        },
      };
    if (now - g.last_used_at >= TOUCH_EVERY_MS)
      deps.db
        .prepare(`UPDATE sim_chat_grants SET last_used_at = ? WHERE id = ?`)
        .run(now, g.id);
    return { ok: true, udid: g.udid, name: g.device_name };
  }
  if (g)
    return {
      ok: false,
      status: 409,
      body: {
        error: GRANT_WORDS.making(mac),
        code: "making",
        retry_seconds: 15,
      },
    };
  const r = registry();
  const k = key(call.session, call.machineId);
  const nb = r.notBefore.get(k);
  if (nb && nb.until > now) {
    const minutes = Math.max(1, Math.ceil((nb.until - now) / 60_000));
    return {
      ok: false,
      status: 403,
      body: {
        error:
          nb.why === "stopped"
            ? GRANT_WORDS.stopped(mac, minutes)
            : GRANT_WORDS.notNow(mac, minutes),
        code: "owner_said_no",
        retry_seconds: Math.ceil((nb.until - now) / 1000),
      },
    };
  }
  if (nb) r.notBefore.delete(k);
  expireAsks(now);
  const had = r.asks.get(k);
  if (had) {
    had.ops.add(call.op);
    had.want = wantWords(had.ops);
    if (call.named && !had.named) had.named = cleanName(call.named, 120);
    had.title = call.title;
    return {
      ok: false,
      status: 409,
      body: {
        error: GRANT_WORDS.stillAsking(mac),
        code: "ask_owner",
        retry_seconds: 60,
      },
    };
  }
  if (r.asks.size >= ASKS_MAX) {
    const oldest = [...r.asks.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) r.asks.delete(oldest[0]);
  }
  const ops = new Set<string>([call.op]);
  r.asks.set(k, {
    id: `ask_${randomBytes(6).toString("hex")}`,
    session: call.session,
    title: call.title,
    machineId: call.machineId,
    machineName: call.machineName,
    want: wantWords(ops),
    ...(call.named ? { named: cleanName(call.named, 120) } : {}),
    at: now,
    ops,
  });
  return {
    ok: false,
    status: 409,
    body: {
      error: GRANT_WORDS.askOwner(mac),
      code: "ask_owner",
      retry_seconds: 60,
    },
  };
}

function expireAsks(now: number): void {
  const r = registry();
  for (const [k, a] of r.asks) if (now - a.at >= ASK_TTL_MS) r.asks.delete(k);
}

/** The asks waiting now, for the sign's marker (memory only) */
export function pendingAsks(now: number): SimChatAsk[] {
  expireAsks(now);
  return [...registry().asks.values()]
    .sort((a, b) => b.at - a.at)
    .map(({ ops: _ops, ...a }) => a);
}

/** The owner turned chats off for this Mac: its asks go at once */
export function dropMachineAsks(machineId: string): void {
  const r = registry();
  for (const [k, a] of r.asks) if (a.machineId === machineId) r.asks.delete(k);
}

// ---------- the owner's page ----------

export function asksView(
  deps: GrantDeps,
  machines?: readonly string[]
): SimAsksView {
  const now = deps.now();
  const asks = pendingAsks(now).filter(
    (a) =>
      (!machines || machines.includes(a.machineId)) &&
      deps.sessionName(a.session) !== null
  );
  const grants: SimChatGrant[] = [];
  for (const g of allGrants(deps.db)) {
    const title = deps.sessionName(g.session_id);
    const m = deps.machine(g.machine_id);
    grants.push({
      session: g.session_id,
      title: cleanName(title ?? "A chat that ended", 60) || "A chat",
      machineId: g.machine_id,
      machineName: m?.name ?? "a Mac",
      kind: g.kind,
      udid: g.udid,
      deviceName: g.device_name,
      ...(g.device_type ? { deviceType: g.device_type } : {}),
      state: g.state,
      since: g.created_at,
      last: g.last_used_at,
    });
  }
  return { v: 1, asks, grants };
}

export interface OwnerAnswer {
  status: number;
  body: Record<string, unknown>;
}

const fail = (status: number, error: string, code: string): OwnerAnswer => ({
  status,
  body: { error, code },
});

/** What the Mac said about making one, in the owner's words */
function makeWords(code: unknown, mac: string, type: string): string {
  switch (code) {
    case "no_type":
      return `${mac} has no ${type} simulator. Pick another type.`;
    case "no_sim":
      return `${mac} can't make simulators. Check Xcode there.`;
    case "chats_off":
      return `Chats aren't allowed to use the simulator on ${mac}. Turn on Let chats use the simulator first.`;
    case "agents_off":
      return `Sessions here aren't allowed to use ${mac}. Turn that on in Settings, Machines.`;
    case "sim_off":
      return `${mac} hasn't heard that the simulator is on. Check that it shows as linked.`;
    default:
      return `${mac} didn't make the simulator. Try again.`;
  }
}

/**
 * The owner's answer to an ask: "temp" with a device type, "device" with
 * one of their simulators (udid and its name), or "no"
 */
export async function answerAsk(
  body: Record<string, unknown>,
  deps: GrantDeps
): Promise<OwnerAnswer> {
  const now = deps.now();
  expireAsks(now);
  const r = registry();
  const entry = [...r.asks.entries()].find(([, a]) => a.id === body.ask);
  if (!entry)
    return fail(
      404,
      "That question is gone: the chat may have ended, or it waited too long.",
      "no_ask"
    );
  const [k, ask] = entry;
  if (deps.sessionName(ask.session) === null) {
    r.asks.delete(k);
    return fail(404, "That chat has ended.", "no_ask");
  }
  const m = deps.machine(ask.machineId);
  if (!m) {
    r.asks.delete(k);
    return fail(404, "That Mac isn't linked any more.", "no_machine");
  }
  if (body.choice === "no") {
    r.asks.delete(k);
    r.notBefore.set(k, { until: now + ASK_NOT_NOW_MS, why: "no" });
    return { status: 200, body: { ok: true } };
  }
  if (liveGrant(deps.db, ask.session, ask.machineId)) {
    r.asks.delete(k);
    return fail(
      409,
      "That chat already has a simulator on that Mac.",
      "granted"
    );
  }
  if (body.choice === "device") {
    const udid = body.udid;
    const name = cleanName(body.name, 120);
    if (typeof udid !== "string" || !UDID_RE.test(udid) || !name)
      return fail(400, "Pick one of your simulators.", "bad_request");
    deps.db
      .prepare(
        `INSERT INTO sim_chat_grants (id, session_id, machine_id, kind, udid, device_name, device_type, temp_name, state, created_at, last_used_at)
         VALUES (?, ?, ?, 'device', ?, ?, NULL, NULL, 'active', ?, ?)`
      )
      .run(newId(), ask.session, ask.machineId, udid, name, now, now);
    r.asks.delete(k);
    r.notBefore.delete(k);
    return { status: 200, body: { ok: true } };
  }
  if (body.choice !== "temp")
    return fail(400, "Answer with temp, device or no.", "bad_request");
  const type = body.type;
  if (typeof type !== "string" || !DEVICE_TYPE_NAME_RE.test(type))
    return fail(400, "Pick a device type.", "bad_request");
  if (!m.temp)
    return fail(
      409,
      `${m.name} needs to update AgentOS before it can make a temporary simulator. It updates itself within a few minutes.`,
      "old_mac"
    );
  if (!m.online)
    return fail(
      503,
      `${m.name} can't be reached right now. Try again later.`,
      "offline"
    );
  const id = newId();
  const tempName = chatSimName();
  // Recorded before the Mac is asked: a crash in between still finds it
  deps.db
    .prepare(
      `INSERT INTO sim_chat_grants (id, session_id, machine_id, kind, udid, device_name, device_type, temp_name, state, created_at, last_used_at)
       VALUES (?, ?, ?, 'temp', NULL, ?, ?, ?, 'making', ?, ?)`
    )
    .run(id, ask.session, ask.machineId, tempName, type, tempName, now, now);
  r.asks.delete(k);
  r.notBefore.delete(k);
  r.making.add(id);
  let reply: MacTempReply | null = null;
  try {
    reply = await deps.macTemp(ask.machineId, "create", {
      session: ask.session,
      type,
      name: tempName,
    });
  } catch {
    reply = null;
  } finally {
    r.making.delete(id);
  }
  const v = (reply?.json ?? null) as Record<string, unknown> | null;
  const still = grantById(deps.db, id);
  if (
    reply?.status === 200 &&
    v?.ok === true &&
    typeof v.udid === "string" &&
    UDID_RE.test(v.udid)
  ) {
    const device = cleanName(v.device, 60) || type;
    if (!still || still.state !== "making") {
      // Ended while it was made (the chat ended, the owner turned chats
      // off): it goes at once
      if (still)
        deps.db
          .prepare(`UPDATE sim_chat_grants SET udid = ? WHERE id = ?`)
          .run(v.udid, id);
      await endGrantRow(
        { ...(still ?? rowOf(id, ask, tempName, type, now)), udid: v.udid },
        deps
      );
      return fail(
        409,
        "That chat's use ended while the simulator was made. It was deleted.",
        "ended"
      );
    }
    deps.db
      .prepare(
        `UPDATE sim_chat_grants SET udid = ?, device_type = ?, state = 'active', last_used_at = ? WHERE id = ?`
      )
      .run(v.udid, device, deps.now(), id);
    return {
      status: 200,
      body: {
        ok: true,
        simulator: { name: tempName, id: v.udid, type: device },
      },
    };
  }
  // Not made: the ask comes back so the owner can choose again. With no
  // clear answer it may exist even so: the row ends, and the Mac is asked
  // to delete it by its name
  if (still) {
    if (reply && reply.status !== 200 && reply.status < 500)
      deps.db.prepare(`DELETE FROM sim_chat_grants WHERE id = ?`).run(id);
    else await endGrantRow(still, deps);
  }
  r.asks.set(k, ask);
  return fail(
    502,
    makeWords(v?.code, m.name, type),
    typeof v?.code === "string" ? v.code : "failed"
  );
}

function rowOf(
  id: string,
  ask: SimChatAsk,
  tempName: string,
  type: string,
  now: number
): GrantRow {
  return {
    id,
    session_id: ask.session,
    machine_id: ask.machineId,
    kind: "temp",
    udid: null,
    device_name: tempName,
    device_type: type,
    temp_name: tempName,
    state: "ending",
    created_at: now,
    last_used_at: now,
  };
}

/**
 * A grant ends: one of the owner's simulators is simply no longer this
 * chat's; a temporary one is deleted on the Mac, and its row stays
 * 'ending' until the Mac says it is gone. True when nothing is left
 */
export async function endGrantRow(
  g: GrantRow,
  deps: GrantDeps
): Promise<boolean> {
  deps.onEnded?.(g.session_id, g.machine_id);
  if (g.kind === "device") {
    deps.db.prepare(`DELETE FROM sim_chat_grants WHERE id = ?`).run(g.id);
    return true;
  }
  if (g.state !== "ending")
    deps.db
      .prepare(`UPDATE sim_chat_grants SET state = 'ending' WHERE id = ?`)
      .run(g.id);
  const m = deps.machine(g.machine_id);
  // A Mac that is gone for good: nothing left to delete from here
  if (!m) {
    deps.db.prepare(`DELETE FROM sim_chat_grants WHERE id = ?`).run(g.id);
    return true;
  }
  if (!m.online || !m.temp) return false;
  try {
    const r = await deps.macTemp(g.machine_id, "delete", {
      ...(g.udid ? { udid: g.udid } : {}),
      ...(g.temp_name ? { name: g.temp_name } : {}),
    });
    const v = r.json as { ok?: unknown } | null;
    if (r.status === 200 && v?.ok === true) {
      deps.db.prepare(`DELETE FROM sim_chat_grants WHERE id = ?`).run(g.id);
      return true;
    }
  } catch {
    // tried again by the sweep
  }
  return false;
}

/** The owner's Stop on a chat's grant: the chat may not ask again for a while */
export async function revokeGrant(
  session: string,
  machineId: string,
  deps: GrantDeps
): Promise<OwnerAnswer> {
  const g = liveGrant(deps.db, session, machineId);
  if (!g) {
    // A temporary one still being deleted: try again now
    const ending = allGrants(deps.db).find(
      (x) =>
        x.session_id === session &&
        x.machine_id === machineId &&
        x.state === "ending"
    );
    if (ending) {
      const gone = await endGrantRow(ending, deps);
      return { status: 200, body: { ok: true, deleted: gone } };
    }
    return fail(404, "That chat has no simulator on that Mac.", "no_grant");
  }
  registry().notBefore.set(key(session, machineId), {
    until: deps.now() + ASK_NOT_NOW_MS,
    why: "stopped",
  });
  const gone = await endGrantRow(g, deps);
  return {
    status: 200,
    body: { ok: true, ...(g.kind === "temp" ? { deleted: gone } : {}) },
  };
}

/** The owner turned chats off for this Mac: every grant there ends */
export async function endMachineGrants(
  machineId: string,
  deps: GrantDeps
): Promise<void> {
  dropMachineAsks(machineId);
  for (const g of allGrants(deps.db))
    if (g.machine_id === machineId && g.state !== "ending")
      await endGrantRow(g, deps);
}

/**
 * The grants' upkeep, every minute on the hub: grants of chats that ended,
 * temporary ones unused for TEMP_IDLE_MS and ones whose making lost its
 * answer end, and temporary ones still 'ending' are deleted again. The
 * first sweep after the server's start passes `startedAt`: every temporary
 * one recorded before it ends (a crash or a restart left it). Returns how
 * many rows went
 */
export async function sweepGrants(
  deps: GrantDeps,
  startedAt?: number
): Promise<number> {
  const now = deps.now();
  const r = registry();
  for (const [k, a] of r.asks)
    if (deps.sessionName(a.session) === null) r.asks.delete(k);
  let gone = 0;
  for (const g of allGrants(deps.db)) {
    const ended = deps.sessionName(g.session_id) === null;
    const end =
      g.state === "ending" ||
      ended ||
      (startedAt !== undefined &&
        g.kind === "temp" &&
        g.created_at < startedAt) ||
      (g.kind === "temp" &&
        g.state === "active" &&
        now - g.last_used_at >= TEMP_IDLE_MS) ||
      (g.state === "making" &&
        !r.making.has(g.id) &&
        now - g.created_at >= MAKING_MAX_MS);
    if (!end) continue;
    if (await endGrantRow(g, deps)) gone++;
  }
  return gone;
}

/** Is there anything for the sweep to look at (no query while none) */
export function anyGrants(db: Database.Database): boolean {
  return !!db.prepare(`SELECT 1 FROM sim_chat_grants LIMIT 1`).get();
}
