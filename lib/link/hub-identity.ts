/**
 * The hub's own identity: an Ed25519 key pair made once and kept in
 * $AGENT_OS_HOME/link-hub-key.json (mode 600). Each time a machine dials
 * in, the hub signs that machine's nonce with it (lib/link/hub.ts), so the
 * machine knows it reached its own hub (lib/link/hub-pin.ts). Server only;
 * the private half is never logged or sent.
 *
 * The file also says when the key was made (createdAt). For a soak period
 * after that (pinSoakMs) the hub tells machines only to remember its key,
 * so going back to a build without one still finds them; after it, the
 * hub tells them to insist on it (lib/link/hub-pin.ts "enforce").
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
}

/** How long after the key is made the hub asks machines to insist on it */
export const PIN_SOAK_MS = 72 * 60 * 60_000;

/** PIN_SOAK_MS, or AGENTOS_LINK_PIN_SOAK_MS (0: at once) for tests and the rig */
export function pinSoakMs(): number {
  const text = process.env.AGENTOS_LINK_PIN_SOAK_MS;
  if (text === undefined || text.trim() === "") return PIN_SOAK_MS;
  const value = Number(text);
  return Number.isFinite(value) && value >= 0 ? value : PIN_SOAK_MS;
}

/** From when machines are asked to insist on this key */
export const enforceFrom = (identity: { createdAt?: number }): number =>
  (identity.createdAt ?? Date.now()) + pinSoakMs();

// server.ts and the Next route bundles are separate module graphs in one
// process: both must sign with the same key
const shared = globalThis as typeof globalThis & {
  /** undefined: not loaded yet; null: damaged, unusable this boot */
  __agentosHubIdentity?: HubIdentity | null;
};

/** The key, and when it was made: null for a file from before that */
function parse(
  text: string
): { key: MachineKey; createdAt: number | null } | null {
  try {
    const value = JSON.parse(text) as Partial<HubIdentity>;
    if (
      !isPublicKey(value.publicKey) ||
      typeof value.privateKey !== "string" ||
      value.privateKey.length === 0
    ) {
      return null;
    }
    const createdAt =
      typeof value.createdAt === "number" &&
      Number.isFinite(value.createdAt) &&
      value.createdAt > 0
        ? value.createdAt
        : null;
    return {
      key: { publicKey: value.publicKey, privateKey: value.privateKey },
      createdAt,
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

/**
 * Writes a new key whole or not at all: written aside and flushed, then
 * linked into place, which fails if another process made one first.
 * Returns false when one was already there.
 */
function writeNew(file: string, key: HubIdentity): boolean {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    const fd = fs.openSync(temp, "wx", 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(key));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.chmodSync(temp, 0o600);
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
    fs.rmSync(temp, { force: true });
  }
}

/**
 * Adds when the key was first seen to a file from before createdAt: the
 * same key, written aside and flushed, then renamed over it. A failure
 * leaves the file as it was; the time is then tried again next start.
 */
function addCreatedAt(file: string, identity: HubIdentity): void {
  const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    const fd = fs.openSync(temp, "wx", 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(identity));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.chmodSync(temp, 0o600);
    fs.renameSync(temp, file);
  } catch (error) {
    console.error(
      "[link] couldn't record when this hub's identity key was first seen:",
      (error as Error).message
    );
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

/** Reads the key, or makes it when there is none; never replaces one */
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
    const key: HubIdentity = { ...generateMachineKey(), createdAt: now };
    if (writeNew(file, key)) return key;
    // Another process made it first: theirs is the one
    text = fs.readFileSync(file, "utf8");
  }
  const parsed = parse(text);
  // A damaged file is left as it is: a new key would strand every machine
  // that knows this one, and the owner may still restore it
  if (!parsed) throw new DamagedHubKey(file);
  if (parsed.createdAt !== null) {
    return { ...parsed.key, createdAt: parsed.createdAt };
  }
  // Made by a build from before createdAt: it counts from now
  const identity: HubIdentity = { ...parsed.key, createdAt: now };
  addCreatedAt(file, identity);
  return identity;
}

/** When each failure was last logged, so a retry every call stays quiet */
const logged = new Map<string, number>();
const LOG_EVERY_MS = 10 * 60_000;

/**
 * This hub's identity, or null when it can't be read or made. The hub then
 * signs nothing: machines that never pinned it, or only remember it, carry
 * on unsealed; machines that insist on it refuse it and say so. A damaged file is given up on until a restart; any
 * other failure (a busy or full disk) is tried again on the next call.
 */
export function hubIdentity(): HubIdentity | null {
  if (shared.__agentosHubIdentity !== undefined) {
    return shared.__agentosHubIdentity;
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
