/**
 * A linked machine's check that it reached its own hub. The hub signs the
 * machine's nonce with its identity key (lib/link/hub-identity.ts); the
 * machine pins that key in $AGENT_OS_HOME/link-hub-pin.json (mode 600),
 * from the link command when it carries one, or else the first time a hub
 * proves a key. Once pinned, a hub that can't prove that key is refused
 * before this machine answers anything. Only the owner re-pins, by linking
 * again (scripts/agentos-link.ts setup). A hub that proves its key also
 * seals the link for that connection (lib/link/seal.ts), so the proof
 * covers everything after it, not just the handshake.
 */

import fs from "fs";
import path from "path";
import { isPublicKey, verifyProof } from "./keys";
import { hubProofText } from "./protocol";
import { home } from "./secrets";

export const hubPinPath = () => path.join(home(), "link-hub-pin.json");

/** The reasons a machine refuses its hub, as LinkState "refused" reasons */
export const HUB_UNRECOGNISED = "hub_unrecognised";
export const HUB_PIN_UNREADABLE = "hub_pin_unreadable";

const REFUSAL_TEXT = new Map([
  [
    HUB_UNRECOGNISED,
    "This machine no longer recognises the hub. Link it again.",
  ],
  [
    HUB_PIN_UNREADABLE,
    "This machine couldn't read which hub it trusts. Link it again.",
  ],
]);

/** What the owner reads for one of those (agent-os link status, the log) */
export const hubRefusalText = (reason: string): string | null =>
  REFUSAL_TEXT.get(reason) ?? null;

export type PinSource = "invite" | "first-use";

export type HubPin =
  | { status: "none" }
  | { status: "pinned"; publicKey: string }
  /** The file is there but can't be used: refused, never treated as none */
  | { status: "unreadable"; error: string };

interface PinFile {
  v: 1;
  hubHost: string;
  publicKey: string;
  from: PinSource;
  at: number;
}

const hostOf = (hubUrl: string) => new URL(hubUrl).host.toLowerCase();

/**
 * The pinned key for this hub. A pin made for another hub's address (the
 * machine was linked elsewhere by an older version) counts as none.
 */
export function readHubPin(hubUrl: string, file = hubPinPath()): HubPin {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { status: "none" };
    return { status: "unreadable", error: code ?? "read failed" };
  }
  try {
    const value = JSON.parse(text) as Partial<PinFile>;
    if (!isPublicKey(value.publicKey) || typeof value.hubHost !== "string") {
      return { status: "unreadable", error: "not a pin" };
    }
    if (value.hubHost.toLowerCase() !== hostOf(hubUrl)) {
      return { status: "none" };
    }
    return { status: "pinned", publicKey: value.publicKey };
  } catch {
    return { status: "unreadable", error: "not a pin" };
  }
}

/** Saves the pin whole or not at all (written aside, then renamed) */
export function writeHubPin(
  hubUrl: string,
  publicKey: string,
  from: PinSource,
  file = hubPinPath()
): void {
  if (!isPublicKey(publicKey)) throw new Error("not a hub key");
  const value: PinFile = {
    v: 1,
    hubHost: hostOf(hubUrl),
    publicKey,
    from,
    at: Date.now(),
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(value) + "\n", { mode: 0o600 });
    fs.chmodSync(temp, 0o600);
    fs.renameSync(temp, file);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

export function clearHubPin(file = hubPinPath()): void {
  fs.rmSync(file, { force: true });
}

const sameKey = (a: string, b: string) =>
  Buffer.from(a, "base64url").equals(Buffer.from(b, "base64url"));

export type HubCheck =
  /**
   * pinNow: a key to pin, the first time a hub proves one. linkKey: the
   * hub's one-time key to seal the link with (lib/link/seal.ts), whenever
   * it proved its identity; null from an older hub
   */
  | { ok: true; proven: boolean; pinNow: string | null; linkKey: string | null }
  | { ok: false; reason: string };

/**
 * Pure: whether to answer the hub that sent this challenge.
 *
 *   pin     hub proves          result
 *   none    nothing (older hub) carry on, pin nothing
 *   none    a key, validly      carry on, pin it
 *   pinned  the pinned key      carry on
 *   pinned  nothing / another   refuse
 *   any     a bad signature     refuse
 *   unreadable                  refuse
 */
export function checkHub(input: {
  pin: HubPin;
  challenge: {
    nonce?: unknown;
    hubKey?: unknown;
    hubSig?: unknown;
    linkKey?: unknown;
  };
  hubHost: string;
  machineNonce: string;
  machineKey: string;
  /** This machine's one-time key for this connection */
  machineLinkKey: string;
}): HubCheck {
  const { pin, challenge } = input;
  if (pin.status === "unreadable") {
    return { ok: false, reason: HUB_PIN_UNREADABLE };
  }
  const claims =
    challenge.hubKey !== undefined ||
    challenge.hubSig !== undefined ||
    challenge.linkKey !== undefined;
  if (!claims) {
    return pin.status === "pinned"
      ? { ok: false, reason: HUB_UNRECOGNISED }
      : { ok: true, proven: false, pinNow: null, linkKey: null };
  }
  const valid =
    isPublicKey(challenge.hubKey) &&
    isPublicKey(challenge.linkKey) &&
    typeof challenge.hubSig === "string" &&
    typeof challenge.nonce === "string" &&
    verifyProof(
      challenge.hubKey,
      hubProofText(
        input.hubHost,
        input.machineNonce,
        challenge.nonce,
        input.machineKey,
        input.machineLinkKey,
        challenge.linkKey
      ),
      challenge.hubSig
    );
  if (!valid) return { ok: false, reason: HUB_UNRECOGNISED };
  const key = challenge.hubKey as string;
  const linkKey = challenge.linkKey as string;
  if (pin.status === "pinned") {
    return sameKey(pin.publicKey, key)
      ? { ok: true, proven: true, pinNow: null, linkKey }
      : { ok: false, reason: HUB_UNRECOGNISED };
  }
  return { ok: true, proven: true, pinNow: key, linkKey };
}
