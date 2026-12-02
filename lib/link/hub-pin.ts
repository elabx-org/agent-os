/**
 * A linked machine's check that it reached its own hub. The hub signs the
 * machine's nonce with its identity key (lib/link/hub-identity.ts); the
 * machine pins that key in $AGENT_OS_HOME/link-hub-pin.json (mode 600),
 * from the link command when it carries one, or else the first time a hub
 * proves a key. Only the owner re-pins, by linking again
 * (scripts/agentos-link.ts setup). A hub that proves its key also seals the
 * link for that connection (lib/link/seal.ts), so the proof covers
 * everything after it, not just the handshake.
 *
 * A pin has two stages. Remembered (enforce false): a hub proving another
 * key, or a proof that doesn't verify, is refused, but a hub that offers no
 * proof at all (a build from before hub identity, as after a rollback) is
 * still answered, unsealed. Enforced: a hub that can't prove the pinned key
 * is refused before this machine answers anything. Only the hub that just
 * proved the pinned key moves a pin to enforced, inside the sealed part of
 * the link (lib/link/client.ts, the welcome's identity); nothing but
 * linking again moves it back.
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
/** It insists on the hub's key and the hub offered no proof at all */
export const HUB_UNPROVEN = "hub_unproven";

const REFUSAL_TEXT = new Map([
  [
    HUB_UNRECOGNISED,
    "This machine no longer recognises the hub. Link it again.",
  ],
  [
    // What a hub gone back to a version from before hub identity looks
    // like. Linking again would only make this machine forget the key
    HUB_UNPROVEN,
    "The hub didn't prove its identity, so this machine won't link to it. This happens when the hub goes back to an older AgentOS: update the hub and this machine links again by itself. If the hub is up to date, something on the network between them is interfering.",
  ],
  [
    HUB_PIN_UNREADABLE,
    "This machine couldn't read which hub it trusts. Link it again.",
  ],
]);

/** What the owner reads for one of those (agent-os link status, the log) */
export const hubRefusalText = (reason: string): string | null =>
  REFUSAL_TEXT.get(reason) ?? null;

/**
 * A refusal as the other end sent it, for the owner to read. Anyone who
 * answers at the hub's address can send one before proving anything, so it
 * is never one of this machine's own reasons (which say "Link it again",
 * and linking again is what resets what this machine trusts), and "removed"
 * only counts once the hub passed its challenge (checked).
 */
export function hubsReason(reason: unknown, checked: boolean): string {
  const text =
    typeof reason === "string"
      ? reason
          .replace(/[^\x20-\x7e]/g, " ")
          .trim()
          .slice(0, 160)
      : "";
  if (!text || REFUSAL_TEXT.has(text)) return "no reason given";
  if (text === "removed" && !checked) return "removed (not confirmed)";
  return text;
}

export type PinSource = "invite" | "first-use";

export type HubPin =
  | { status: "none" }
  | { status: "pinned"; publicKey: string; enforce: boolean }
  /** The file is there but can't be used: refused, never treated as none */
  | { status: "unreadable"; error: string };

interface PinFile {
  v: 1;
  hubHost: string;
  publicKey: string;
  from: PinSource;
  at: number;
  /** Absent from older files: remembered */
  enforce?: boolean;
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
    return {
      status: "pinned",
      publicKey: value.publicKey,
      enforce: value.enforce === true,
    };
  } catch {
    return { status: "unreadable", error: "not a pin" };
  }
}

/**
 * Saves the pin whole or not at all (written aside, then renamed), as
 * remembered: only enforceHubPin makes it enforced
 */
export function writeHubPin(
  hubUrl: string,
  publicKey: string,
  from: PinSource,
  file = hubPinPath()
): void {
  if (!isPublicKey(publicKey)) throw new Error("not a hub key");
  saveHubPin(file, {
    v: 1,
    hubHost: hostOf(hubUrl),
    publicKey,
    from,
    at: Date.now(),
    enforce: false,
  });
}

/**
 * The hub that just proved `publicKey` on a sealed link asked this machine
 * to insist on it: the pin becomes enforced. Only when the pin on disk is
 * for that hub and that key; false when nothing changed. May throw.
 */
export function enforceHubPin(
  hubUrl: string,
  publicKey: string,
  file = hubPinPath()
): boolean {
  let value: Partial<PinFile>;
  try {
    value = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<PinFile>;
  } catch {
    return false;
  }
  if (
    !isPublicKey(value.publicKey) ||
    !isPublicKey(publicKey) ||
    typeof value.hubHost !== "string" ||
    value.hubHost.toLowerCase() !== hostOf(hubUrl) ||
    !sameKey(value.publicKey, publicKey) ||
    value.enforce === true
  ) {
    return false;
  }
  saveHubPin(file, {
    v: 1,
    hubHost: value.hubHost,
    publicKey: value.publicKey,
    from: value.from === "invite" ? "invite" : "first-use",
    at: typeof value.at === "number" ? value.at : Date.now(),
    enforce: true,
  });
  return true;
}

function saveHubPin(file: string, value: PinFile): void {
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
 *   pin         hub proves          result
 *   none        nothing (older hub) carry on unsealed, pin nothing
 *   none        a key, validly      carry on, pin it (remembered)
 *   pinned      the pinned key      carry on
 *   remembered  nothing (older hub) carry on unsealed
 *   enforced    nothing             refuse
 *   pinned      another key         refuse
 *   any         a bad signature     refuse
 *   unreadable                      refuse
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
    return pin.status === "pinned" && pin.enforce
      ? { ok: false, reason: HUB_UNPROVEN }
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
