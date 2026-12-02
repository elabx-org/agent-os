/**
 * The hub's own identity: an Ed25519 key pair made once and kept in
 * $AGENT_OS_HOME/link-hub-key.json (mode 600). Each time a machine dials
 * in, the hub signs that machine's nonce with it (lib/link/hub.ts), so the
 * machine knows it reached its own hub (lib/link/hub-pin.ts). Server only;
 * the private half is never logged or sent.
 *
 * The file also says when the key was made (createdAt), and when a hub
 * with it first ran past the settle window (settledAt). The watchdog puts
 * back the previous build if a new one fails its health checks within a
 * few minutes, and that build may have no hub identity, so machines are
 * only asked to remember the key until both hold:
 * - this run of the hub has lasted the settle window (pinSettleMs), so it
 *   is past the watchdog's revert, and
 * - the soak (pinSoakMs) has passed since the key first got that far, so
 *   a deploy that was reverted at once never counts towards it.
 * After that, the hub tells them to insist on it (lib/link/hub-pin.ts
 * "enforce").
 */

import { randomBytes } from "crypto";
import fs from "fs";
import path from "path";
import { generateMachineKey, isPublicKey, type MachineKey } from "./keys";
import { home } from "./secrets";

export const hubIdentityPath = () => path.join(home(), "link-hub-key.json");

export interface HubIdentity extends MachineKey {
  /** When this key was made, or first seen by a build that records it */
  createdAt: number;
  /** When this process loaded it; never stored */
  startedAt: number;
  /** When a hub with this key first ran past the settle window */
  settledAt?: number;
}

/** How long a hub has run with the key before machines are asked to insist */
export const PIN_SOAK_MS = 72 * 60 * 60_000;

/** How long each start must run first: well past the watchdog's revert */
export const PIN_SETTLE_MS = 30 * 60_000;

function envMs(name: string, fallback: number): number {
  const text = process.env[name];
  if (text === undefined || text.trim() === "") return fallback;
  const value = Number(text);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

/** PIN_SOAK_MS, or AGENTOS_LINK_PIN_SOAK_MS (0: at once) for tests and the rig */
export const pinSoakMs = (): number =>
  envMs("AGENTOS_LINK_PIN_SOAK_MS", PIN_SOAK_MS);

/** PIN_SETTLE_MS, or AGENTOS_LINK_PIN_SETTLE_MS (0: at once) for tests and the rig */
export const pinSettleMs = (): number =>
  envMs("AGENTOS_LINK_PIN_SETTLE_MS", PIN_SETTLE_MS);

/**
 * From when machines are asked to insist on this key: the soak after it
 * first settled, and never before this run has settled. Not settled yet:
 * a whole soak after this run would settle. No start time: now.
 */
export function enforceFrom(
  identity: { startedAt?: number; settledAt?: number },
  now = Date.now()
): number {
  const settled = (identity.startedAt ?? now) + pinSettleMs();
  return Math.max((identity.settledAt ?? settled) + pinSoakMs(), settled);
}

// server.ts and the Next route bundles are separate module graphs in one
// process: both must sign with the same key
const shared = globalThis as typeof globalThis & {
  /** undefined: not loaded yet; null: damaged, unusable this boot */
  __agentosHubIdentity?: HubIdentity | null;
};

/** The key, and when it was made: null for a file from before that */
function parse(text: string): {
  key: MachineKey;
  createdAt: number | null;
  settledAt: number | undefined;
} | null {
  try {
    const value = JSON.parse(text) as Partial<HubIdentity>;
    if (
      !isPublicKey(value.publicKey) ||
      typeof value.privateKey !== "string" ||
      value.privateKey.length === 0
    ) {
      return null;
    }
    const time = (v: unknown) =>
      typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;
    return {
      key: { publicKey: value.publicKey, privateKey: value.privateKey },
      createdAt: time(value.createdAt) ?? null,
      settledAt: time(value.settledAt),
    };
  } catch {
    return null;
  }
}

/** The key file is there but isn't a key: kept for the owner to restore */
export class DamagedHubKey extends Error {
  constructor(file: string) {
    super(`${file} is damaged`);
    this.name = "DamagedHubKey";
  }
}

/** Filesystems without hard links: rename instead, once nothing is there */
const NO_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EXDEV"]);

/** What the file holds: never the start time, which is this process's */
const stored = (identity: HubIdentity) =>
  JSON.stringify({
    publicKey: identity.publicKey,
    privateKey: identity.privateKey,
    createdAt: identity.createdAt,
    ...(identity.settledAt !== undefined
      ? { settledAt: identity.settledAt }
      : {}),
  });

/**
 * Written aside and flushed, mode 600, for the caller to move into place;
 * nothing is left behind when it fails
 */
function writeAside(file: string, text: string): string {
  const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    const fd = fs.openSync(temp, "wx", 0o600);
    try {
      fs.writeFileSync(fd, text);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.chmodSync(temp, 0o600);
    return temp;
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

/**
 * Writes a new key whole or not at all: written aside and flushed, then
 * linked into place, which fails if another process made one first.
 * Returns false when one was already there.
 */
function writeNew(file: string, key: HubIdentity): boolean {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let temp: string | null = null;
  try {
    temp = writeAside(file, stored(key));
    try {
      fs.linkSync(temp, file);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (code === "EEXIST") return false;
      if (!NO_LINKS.has(code)) throw error;
      if (fs.existsSync(file)) return false;
      fs.renameSync(temp, file);
      return true;
    }
  } finally {
    if (temp) fs.rmSync(temp, { force: true });
  }
}

/**
 * Writes the same key again with a time added (createdAt to a file from
 * before it, or settledAt): written aside and flushed, then renamed over
 * it, and only while the file still holds this key. A failure leaves the
 * file as it was and is logged; the time is then tried again next start.
 */
function rewrite(file: string, identity: HubIdentity, what: string): void {
  let temp: string | null = null;
  try {
    temp = writeAside(file, stored(identity));
    const now = parse(fs.readFileSync(file, "utf8"));
    if (
      now?.key.publicKey !== identity.publicKey ||
      now.key.privateKey !== identity.privateKey
    ) {
      throw new Error(`${file} no longer holds this key`);
    }
    fs.renameSync(temp, file);
  } catch (error) {
    console.error(
      `[link] couldn't record when this hub's identity key was ${what}:`,
      (error as Error).message
    );
  } finally {
    if (temp) fs.rmSync(temp, { force: true });
  }
}

/**
 * Reads the key, or makes it when there is none; never replaces one.
 * now: when this process starts using it (startedAt).
 */
export function loadHubIdentity(
  file = hubIdentityPath(),
  now = Date.now()
): HubIdentity {
  let text: string | null = null;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (text === null) {
    const key: HubIdentity = {
      ...generateMachineKey(),
      createdAt: now,
      startedAt: now,
    };
    if (writeNew(file, key)) return key;
    // Another process made it first: theirs is the one
    text = fs.readFileSync(file, "utf8");
  }
  const parsed = parse(text);
  // A damaged file is left as it is: a new key would strand every machine
  // that knows this one, and the owner may still restore it
  if (!parsed) throw new DamagedHubKey(file);
  const identity: HubIdentity = {
    ...parsed.key,
    createdAt: parsed.createdAt ?? now,
    startedAt: now,
    ...(parsed.settledAt !== undefined ? { settledAt: parsed.settledAt } : {}),
  };
  // Made by a build from before createdAt: it counts from now
  if (parsed.createdAt === null) rewrite(file, identity, "first seen");
  return identity;
}

/**
 * Once this run has lasted the settle window, records the first time a
 * hub with this key got that far (settledAt), which the soak counts from.
 * A run the watchdog reverts never gets there. Kept in memory even when
 * the file can't be written, so this run still counts it.
 */
export function settleHubIdentity(
  identity: HubIdentity,
  file = hubIdentityPath(),
  now = Date.now()
): void {
  if (identity.settledAt !== undefined) return;
  if (now < identity.startedAt + pinSettleMs()) return;
  identity.settledAt = now;
  rewrite(file, identity, "settled");
}

/** When each failure was last logged, so a retry every call stays quiet */
const logged = new Map<string, number>();
const LOG_EVERY_MS = 10 * 60_000;

/**
 * This hub's identity, or null when it can't be read or made. The hub then
 * signs nothing: machines that never pinned it, or only remember it, carry
 * on unsealed; machines that insist on it refuse it and say so. A damaged
 * file is given up on until a restart; any other failure (a busy or full disk) is tried again on the next call.
 */
export function hubIdentity(): HubIdentity | null {
  const known = shared.__agentosHubIdentity;
  if (known !== undefined) {
    if (known) settleHubIdentity(known);
    return known;
  }
  try {
    shared.__agentosHubIdentity = loadHubIdentity();
    return shared.__agentosHubIdentity;
  } catch (error) {
    const damaged = error instanceof DamagedHubKey;
    if (damaged) shared.__agentosHubIdentity = null;
    const message = (error as Error).message;
    const last = logged.get(message);
    if (damaged || last === undefined || Date.now() - last > LOG_EVERY_MS) {
      logged.set(message, Date.now());
      console.error(
        `[link] This hub's identity key couldn't be loaded, so linked machines that insist on it will refuse this hub${damaged ? "" : " (trying again on the next connection)"}: ${message}`
      );
    }
    return null;
  }
}
