/**
 * The hub's own identity: an Ed25519 key pair made once and kept in
 * $AGENT_OS_HOME/link-hub-key.json (mode 600). Each time a machine dials
 * in, the hub signs that machine's nonce with it (lib/link/hub.ts), so the
 * machine knows it reached its own hub (lib/link/hub-pin.ts). Server only;
 * the private half is never logged or sent.
 */

import fs from "fs";
import path from "path";
import { generateMachineKey, isPublicKey, type MachineKey } from "./keys";
import { home } from "./secrets";

export const hubIdentityPath = () => path.join(home(), "link-hub-key.json");

// server.ts and the Next route bundles are separate module graphs in one
// process: both must sign with the same key
const shared = globalThis as typeof globalThis & {
  /** undefined: not loaded yet; null: unusable this boot (logged once) */
  __agentosHubIdentity?: MachineKey | null;
};

function parse(text: string): MachineKey | null {
  try {
    const value = JSON.parse(text) as Partial<MachineKey>;
    return isPublicKey(value.publicKey) &&
      typeof value.privateKey === "string" &&
      value.privateKey.length > 0
      ? { publicKey: value.publicKey, privateKey: value.privateKey }
      : null;
  } catch {
    return null;
  }
}

/** Reads the key, or makes it when there is none; never replaces one */
export function loadHubIdentity(file = hubIdentityPath()): MachineKey {
  let text: string | null = null;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (text === null) {
    const key = generateMachineKey();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      // "wx": another process that made it first wins, and is read below
      fs.writeFileSync(file, JSON.stringify(key), { mode: 0o600, flag: "wx" });
      return key;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      text = fs.readFileSync(file, "utf8");
    }
  }
  const key = parse(text);
  // A damaged file is left as it is: a new key would strand every machine
  // that knows this one, and the owner may still restore it
  if (!key) throw new Error(`${file} is damaged`);
  return key;
}

/**
 * This hub's identity, or null when it can't be read or made. The hub then
 * signs nothing: machines that never pinned it carry on, machines that did
 * refuse it and say so.
 */
export function hubIdentity(): MachineKey | null {
  if (shared.__agentosHubIdentity === undefined) {
    try {
      shared.__agentosHubIdentity = loadHubIdentity();
    } catch (error) {
      shared.__agentosHubIdentity = null;
      console.error(
        `[link] This hub's identity key couldn't be loaded, so linked machines that know it will refuse this hub: ${(error as Error).message}`
      );
    }
  }
  return shared.__agentosHubIdentity;
}
