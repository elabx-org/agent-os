/**
 * Signed-in devices: every sign-in is a row here, and its session cookie
 * (lib/auth.ts) carries the row's id. Signing a device out ends its row,
 * so its cookie is refused from the next request on and its open sockets
 * are closed.
 *
 * currentSession() asks on every request and socket, so the rows live in
 * memory: loaded once from the database, changed here first, then written.
 * After the first load the memory copy is the answer, so a database that is
 * briefly busy or gone neither signs the owner out nor lets an ended device
 * back in. Before it has ever loaded nothing can be checked, and the answer
 * is no (fail closed); the load is retried every second.
 *
 * server.ts and the Next route bundles are separate module graphs in one
 * process: the state lives on globalThis so both see the same rows.
 */

import { randomBytes } from "crypto";
import type { Duplex } from "stream";
import { getDb } from "./db";
import type { DeviceView } from "./devices-types";

export interface DeviceRow {
  id: string;
  sub: string;
  label: string;
  created_at: number;
  last_seen_at: number;
  expires_at: number;
  ended_at: number | null;
  legacy_hash: string | null;
}

/** Where rows are kept: the database, or a test's stand-in */
export interface DeviceStore {
  all(): DeviceRow[];
  insert(row: DeviceRow): void;
  touch(id: string, at: number): void;
  end(ids: string[], at: number): void;
  prune(before: number): void;
}

/** A device's last use is written at most this often */
export const SEEN_WRITE_MS = 60_000;
const RETRY_LOAD_MS = 1000;

const sqlStore: DeviceStore = {
  all: () => getDb().prepare(`SELECT * FROM auth_devices`).all() as DeviceRow[],
  insert: (row) => {
    getDb()
      .prepare(
        `INSERT INTO auth_devices (id, sub, label, created_at, last_seen_at, expires_at, ended_at, legacy_hash)
         VALUES (@id, @sub, @label, @created_at, @last_seen_at, @expires_at, @ended_at, @legacy_hash)`
      )
      .run(row);
  },
  touch: (id, at) => {
    getDb()
      .prepare(`UPDATE auth_devices SET last_seen_at = ? WHERE id = ?`)
      .run(at, id);
  },
  end: (ids, at) => {
    const db = getDb();
    const stmt = db.prepare(
      `UPDATE auth_devices SET ended_at = ? WHERE id = ? AND ended_at IS NULL`
    );
    db.transaction(() => ids.forEach((id) => stmt.run(at, id)))();
  },
  prune: (before) => {
    getDb()
      .prepare(`DELETE FROM auth_devices WHERE expires_at < ?`)
      .run(before);
  },
};

interface State {
  store: DeviceStore;
  rows: Map<string, DeviceRow> | null;
  retryAt: number;
  /** When each device's last use was last written */
  written: Map<string, number>;
  sockets: Map<string, Set<Duplex>>;
}

const globalForDevices = globalThis as typeof globalThis & {
  __agentosDevices?: State;
};

function state(): State {
  globalForDevices.__agentosDevices ??= {
    store: sqlStore,
    rows: null,
    retryAt: 0,
    written: new Map(),
    sockets: new Map(),
  };
  return globalForDevices.__agentosDevices;
}

/** Tests: a fresh state over their own store */
export function resetDevicesForTest(store: DeviceStore): void {
  globalForDevices.__agentosDevices = {
    store,
    rows: null,
    retryAt: 0,
    written: new Map(),
    sockets: new Map(),
  };
}

/** The rows, loading them once; null while the database can't be read */
function rows(now = Date.now()): Map<string, DeviceRow> | null {
  const s = state();
  if (s.rows) return s.rows;
  if (now < s.retryAt) return null;
  try {
    try {
      s.store.prune(now);
    } catch {
      // Old rows stay a little longer
    }
    s.rows = new Map(s.store.all().map((row) => [row.id, row]));
    for (const row of s.rows.values()) s.written.set(row.id, row.last_seen_at);
    return s.rows;
  } catch (error) {
    s.retryAt = now + RETRY_LOAD_MS;
    console.error("[devices] can't read signed-in devices:", error);
    return null;
  }
}

const isActive = (row: DeviceRow | undefined, now: number) =>
  !!row && row.ended_at === null && row.expires_at > now;

/**
 * May this device's cookie be used: true signed in, false signed out or
 * unknown, and false too while the devices can't be read (fail closed)
 */
export function deviceActive(id: string, now = Date.now()): boolean {
  return isActive(rows(now)?.get(id), now);
}

/** Notes a device's use; written at most once a minute, never throws */
export function deviceSeen(id: string, now = Date.now()): void {
  const s = state();
  const row = s.rows?.get(id);
  if (!row) return;
  row.last_seen_at = now;
  if (now - (s.written.get(id) ?? 0) < SEEN_WRITE_MS) return;
  s.written.set(id, now);
  try {
    s.store.touch(id, now);
  } catch {
    // The memory copy has it; the next write catches up
  }
}

/**
 * A new device for a sign-in; null when it couldn't be saved (the caller
 * then issues a cookie without one, adopted on a later request)
 */
export function createDevice(
  input: {
    sub: string;
    label: string;
    expiresAt: number;
    legacyHash?: string;
  },
  now = Date.now()
): string | null {
  const map = rows(now);
  if (!map) return null;
  const row: DeviceRow = {
    id: randomBytes(12).toString("base64url"),
    sub: input.sub,
    label: input.label,
    created_at: now,
    last_seen_at: now,
    expires_at: input.expiresAt,
    ended_at: null,
    legacy_hash: input.legacyHash ?? null,
  };
  try {
    state().store.insert(row);
  } catch (error) {
    console.error("[devices] can't save a sign-in:", error);
    return null;
  }
  map.set(row.id, row);
  state().written.set(row.id, now);
  return row.id;
}

export type LegacyLookup =
  | { kind: "device"; id: string }
  | { kind: "unknown" }
  | { kind: "unreadable" };

/** The device a cookie from before devices was adopted as, by its hash */
export function legacyDevice(hash: string, now = Date.now()): LegacyLookup {
  const map = rows(now);
  if (!map) return { kind: "unreadable" };
  for (const row of map.values()) {
    if (row.legacy_hash === hash) return { kind: "device", id: row.id };
  }
  return { kind: "unknown" };
}

/** One account's signed-in devices, the one in use first, then by last use */
export function listDevices(
  sub: string,
  currentId: string | null,
  now = Date.now()
): DeviceView[] | null {
  const map = rows(now);
  if (!map) return null;
  return [...map.values()]
    .filter((row) => row.sub === sub && isActive(row, now))
    .map((row) => ({
      id: row.id,
      label: row.label,
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at,
      current: row.id === currentId,
    }))
    .sort(
      (a, b) =>
        Number(b.current) - Number(a.current) || b.lastSeenAt - a.lastSeenAt
    );
}

export class DevicesUnsaved extends Error {
  constructor(cause: unknown) {
    super("Signed out for now, but it couldn't be saved", { cause });
  }
}

/**
 * Ends devices of one account: refused at once (memory first), their open
 * sockets closed, then saved. Throws DevicesUnsaved when the save failed;
 * they stay signed out until AgentOS restarts. Returns how many ended.
 */
export function endDevices(
  sub: string,
  which: (row: DeviceRow) => boolean,
  now = Date.now()
): number {
  const map = rows(now);
  if (!map) throw new DevicesUnsaved(new Error("devices unreadable"));
  const ended = [...map.values()].filter(
    (row) => row.sub === sub && isActive(row, now) && which(row)
  );
  for (const row of ended) {
    row.ended_at = now;
    closeDeviceSockets(row.id);
  }
  if (!ended.length) return 0;
  try {
    state().store.end(
      ended.map((row) => row.id),
      now
    );
  } catch (error) {
    throw new DevicesUnsaved(error);
  }
  return ended.length;
}

/** Keeps a device's open socket, to close it when the device is ended */
export function trackDeviceSocket(id: string, socket: Duplex): void {
  const sockets = state().sockets;
  let set = sockets.get(id);
  if (!set) sockets.set(id, (set = new Set()));
  set.add(socket);
  socket.once("close", () => {
    set.delete(socket);
    if (!set.size && sockets.get(id) === set) sockets.delete(id);
  });
}

function closeDeviceSockets(id: string): void {
  const s = state();
  const set = s.sockets.get(id);
  if (!set) return;
  s.sockets.delete(id);
  for (const socket of set) socket.destroy();
}

/**
 * A name for the device from its user agent: "iPhone, AgentOS app",
 * "Mac, AgentOS app", "Chrome on Windows", "Safari on Mac"
 */
export function deviceLabel(userAgent: string | undefined): string {
  const ua = userAgent ?? "";
  const os = /iPad/.test(ua)
    ? "iPad"
    : /iPhone|iPod/.test(ua)
      ? "iPhone"
      : /Android/.test(ua)
        ? "Android"
        : /CrOS/.test(ua)
          ? "Chromebook"
          : /Windows/.test(ua)
            ? "Windows"
            : /Macintosh|Mac OS X/.test(ua)
              ? "Mac"
              : /Linux/.test(ua)
                ? "Linux"
                : null;
  if (/AgentOSiOS\//.test(ua)) return `${os ?? "iPhone"}, AgentOS app`;
  if (/AgentOSMac\//.test(ua)) return "Mac, AgentOS app";
  const browser = /Edg(e|A|iOS)?\//.test(ua)
    ? "Edge"
    : /OPR\/|Opera/.test(ua)
      ? "Opera"
      : /SamsungBrowser\//.test(ua)
        ? "Samsung Internet"
        : /Firefox\/|FxiOS\//.test(ua)
          ? "Firefox"
          : /Chrome\/|CriOS\/|Chromium\//.test(ua)
            ? "Chrome"
            : /Safari\//.test(ua)
              ? "Safari"
              : null;
  if (browser && os) return `${browser} on ${os}`;
  if (browser) return browser;
  if (os) return `A browser on ${os}`;
  return "Unknown device";
}
