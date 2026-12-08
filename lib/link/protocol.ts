/**
 * The link between a hub (the AgentOS you open) and a linked machine
 * (another AgentOS, e.g. on a Mac, that dials out to the hub). One
 * WebSocket carries everything: JSON text frames for control, binary
 * frames for bodies. The hub sends HTTP requests and WebSocket opens down
 * the link; the machine answers them from its own loopback server.
 *
 * Handshake: machine "hello" -> hub "challenge" -> machine "proof" -> hub
 * "welcome" (approved, or pending until the user approves it in Settings).
 * A machine's hello carries a nonce and a one-time key of its own; the
 * hub's challenge then signs them with the hub's identity key
 * (lib/link/hub-identity.ts), which the machine pins (lib/link/hub-pin.ts),
 * and from there on everything is sealed (lib/link/seal.ts). Older peers
 * leave all of it out.
 */

import type { PullsAskFrame, PullsReposFrame } from "./pulls-word";

export const LINK_PATH = "/api/link/connect";
export const LINK_VERSION = 1;

/** What a signature covers: the hub the machine meant, and the hub's nonce */
export function proofText(hubHost: string, nonce: string): string {
  return `agentos-link-v${LINK_VERSION}\n${hubHost.toLowerCase()}\n${nonce}`;
}

/**
 * What the hub's identity signature covers: the hub the machine meant, the
 * machine's nonce and the hub's (so it can't be replayed), the machine's
 * key (so it can't be relayed to another machine) and both one-time keys
 * the link is sealed with (so no one in between can swap in their own)
 */
export function hubProofText(
  hubHost: string,
  machineNonce: string,
  hubNonce: string,
  machineKey: string,
  machineLinkKey: string,
  hubLinkKey: string
): string {
  return `agentos-hub-v${LINK_VERSION}\n${hubHost.toLowerCase()}\n${machineNonce}\n${hubNonce}\n${machineKey}\n${machineLinkKey}\n${hubLinkKey}`;
}

/**
 * A machine's signature on a sealed link: proofText and both one-time
 * keys, so its proof can't be carried onto a link someone else sealed
 */
export function sealedProofText(
  hubHost: string,
  nonce: string,
  machineLinkKey: string,
  hubLinkKey: string
): string {
  return `${proofText(hubHost, nonce)}\nsealed\n${machineLinkKey}\n${hubLinkKey}`;
}

/** A nonce either side accepts from the other: base64url, 16 to 128 */
export const isLinkNonce = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{16,128}$/.test(value);

export type Headers = Record<string, string | string[] | undefined>;

/**
 * Abilities named in hello and welcome. LINK_VERSION stays 1 so older
 * peers still connect; a side sends nothing new unless the other named it.
 */
/** Can send and answer upward requests (a machine asking the hub) */
export const CAP_UP = "up1";
/** Honours "taken": pauses a session the hub continued from its copy */
export const CAP_TAKE = "take1";
/** On a call the link itself vouches for (lib/link/up-guard.ts) */
export const LINK_PROOF_HEADER = "x-agentos-link-proof";
export const LINK_MACHINE_HEADER = "x-agentos-link-machine";
/**
 * On a machine's session's call relayed to another machine through the
 * hub (lib/link/up.ts): the hub's per-boot proof, so the hub keeps that
 * call's x-agentos-from-machine and x-agentos-chain and nobody else's
 */
export const LINK_RELAY_HEADER = "x-agentos-link-relay";
/** Who a machine's inbox hears from: its hub */
export const HUB_PEER = "hub";
/** Takes copies of its hub's sessions (lib/backup/hub-send.ts) */
export const CAP_PEER = "peer1";
/** Runs jobs its hub's chats hand it (lib/jobs) */
export const CAP_JOBS = "jobs1";
/**
 * The hub keeps its sessions to the short list (lib/link/agent-routes.ts)
 * and says which calls are the user's browser (`browser` on req and ws),
 * so the machine can hold every other call to that list too
 */
export const CAP_AGENT_LIST = "agentlist1";
/** A hub that shows a machine staying ahead of its version ("held") */
export const CAP_HELD = "held1";
/**
 * Command runs (lib/commands): a machine that can run one, and a hub that
 * says in its welcome and agents frames whether its chats may (`commands`)
 */
export const CAP_COMMANDS = "cmd1";
/**
 * The owner's marks across the link (lib/attention), on sealed links only:
 * a machine says when a session it reported as needing you went back to
 * work ("answered"), and a hub tells a machine which of its sessions the
 * owner snoozed ("snoozes")
 */
export const CAP_MARKS = "marks1";
/**
 * Saved pipelines (lib/pipelines/space*.ts): a machine that keeps one copy
 * of the code for all the steps of a pipeline run, takes "run again from a
 * step", and answers its own projects' pipelines to the owner
 */
export const CAP_PIPELINES = "pipe1";
/**
 * A pipeline's agent step (lib/pipelines/agent-run.ts): a machine that runs
 * one itself, as a job-like Claude session in the run's copy. The hub sends
 * one only to a machine that named it
 */
export const CAP_PIPE_AGENT = "pipeagent1";
/**
 * A pipeline step's test report (lib/pipelines/junit.ts): a machine that
 * reads a step's JUnit file when it ends and says what it found
 */
export const CAP_PIPE_REPORT = "pipereport1";

/** agent: a session's tool call; system: AgentOS itself (copies) */
export type UpKind = "agent" | "system";

/** Largest BIN_UP payload */
export const UP_CHUNK = 64 * 1024;
/** Request-body bytes a machine may have unacknowledged per request */
export const UP_WINDOW = 1024 * 1024;
/** Up bodies wait while the socket holds more than this unsent */
export const UP_SOCKET_HIGH = 256 * 1024;
/** Largest answer body to an upward request */
export const UP_ANSWER_MAX = 16 * 1024 * 1024;
/** Largest frame either side accepts */
export const LINK_MAX_FRAME = 16 * 1024 * 1024;

/** What the hub lets this machine ask of it, and the names to show */
export interface UpAllowed {
  agents: boolean;
  backup: boolean;
  name: string;
  hubName: string | null;
}

/**
 * A session the hub continued from this machine's copy (lib/backup): the
 * machine must pause its own and say what it did since
 */
export interface TakenSession {
  sessionId: string;
  /** 16 hex; also the move id on the hub */
  takeId: string;
  at: number;
  /** When the copy it continued from was made */
  copyAt: number;
  hubName: string;
  claudeSessionId: string;
  transcriptBytes: number;
  head: string | null;
  tree: string | null;
}

export interface TakenResult {
  sessionId: string;
  takeId: string;
  state: "paused" | "already" | "gone" | "failed";
  /** What the machine did after the copy */
  ahead?: { conversation: boolean; code: boolean };
  /** Where that work is; shown as text only */
  folder?: string;
}

export type MachineFrame =
  | {
      t: "hello";
      v: number;
      key: string;
      name: string;
      platform: string;
      sha: string | null;
      hubHost: string;
      /** One-time code from Settings -> Machines; only needed the first time */
      code?: string;
      /** What this machine can do (CAP_UP, ...); absent on older machines */
      caps?: string[];
      /** For the hub to sign with its identity key; absent on older machines */
      hubNonce?: string;
      /** This connection's one-time key (lib/link/seal.ts); sent with hubNonce */
      linkKey?: string;
    }
  | { t: "proof"; sig: string }
  | { t: "res"; id: number; status: number; headers: Headers }
  | { t: "res-end"; id: number }
  | { t: "res-error"; id: number; message: string }
  | { t: "ws-open"; id: number }
  | { t: "ws-msg"; id: number; data: string }
  | { t: "ws-close"; id: number; code?: number }
  | { t: "pong" }
  /** The machine's owner, from the machine itself: may the hub's sessions use it */
  | { t: "agents"; allowed: boolean }
  /** Something the user should hear about (a session needs them, finished) */
  | {
      t: "notify";
      kind: string;
      title: string;
      body: string;
      sessionId?: string;
      agentId?: string;
      projectName?: string;
    }
  /** The machine asks the hub (ids are its own, from 1 per connection) */
  | {
      t: "up";
      id: number;
      kind: UpKind;
      method: string;
      path: string;
      headers: Headers;
    }
  | { t: "up-end"; id: number }
  | { t: "up-abort"; id: number }
  /** What it did about the hub's "taken" list */
  | { t: "taken-ack"; results: TakenResult[] }
  /**
   * The machine won't move back to this hub commit by itself (it runs a
   * newer one; lib/link/update-rules.ts); null: nothing held. Shown only.
   */
  | { t: "held"; sha: string | null }
  /**
   * Sealed links only, after the welcome: how this machine holds the hub's
   * identity (lib/link/hub-pin.ts). Shown only; older hubs ignore it.
   */
  | { t: "pin"; stage: PinStage }
  /**
   * Sealed links, both sides named CAP_MARKS: a session this machine said
   * needs you went back to work, or its prompt went. The hub only clears
   * "asking" for that session under this machine's own id
   */
  | { t: "answered"; sessionId: string }
  | PullsReposFrame;

/** remembered: still answers a hub with no proof; enforced: never */
export type PinStage = "remembered" | "enforced";

export type LinkNotice = Omit<Extract<MachineFrame, { t: "notify" }>, "t">;

export type HubFrame =
  | {
      t: "challenge";
      nonce: string;
      /**
       * To a machine that sent hubNonce and linkKey, from a hub with an
       * identity key: that key (raw Ed25519, base64url), the hub's one-time
       * key for this connection and its signature over hubProofText. Every
       * message after this one, either way, is sealed. Absent from older
       * hubs.
       */
      hubKey?: string;
      hubSig?: string;
      linkKey?: string;
    }
  | {
      t: "welcome";
      machineId: string;
      status: "approved" | "pending";
      /** The hub's commit, so the machine can match its own copy to it */
      sha: string | null;
      /** Shown on both sides while pending, to match by eye */
      code: string;
      /** Approved only: whether the hub's sessions may use this machine */
      agents?: boolean;
      /**
       * Approved only: whether they may also open a terminal and reach its
       * files (lib/link/agent-routes.ts); absent on older hubs: no
       */
      agentsRaw?: boolean;
      /**
       * Approved only: whether its chats may also run commands there without
       * asking (lib/commands). A machine takes it only from a hub that proved
       * its identity on a sealed link and named CAP_COMMANDS; absent on
       * older hubs: no
       */
      commands?: boolean;
      /** What this hub can do; absent on older hubs */
      caps?: string[];
      /** Approved, to a machine that named CAP_UP: what it may ask */
      up?: UpAllowed;
      /**
       * On a sealed link only (the hub proved its key): whether the machine
       * should now insist on that key, and from when the hub asks it to
       * (lib/link/hub-identity.ts). A machine acts on it only when sealed.
       */
      identity?: { enforce: boolean; from: number };
      /**
       * Approved, on a sealed link, to a machine that named CAP_SIM
       * (lib/link/sim-word.ts): whether the simulator is on, and its settings
       */
      sim?: unknown;
      /**
       * Approved, on a sealed link, to a machine that named CAP_BROWSER
       * (lib/link/browser-word.ts): whether its own chats may use the
       * browser there
       */
      browser?: boolean;
    }
  /**
   * That setting, when it changes on either side; raw: the second switch;
   * commands: the third (as in the welcome)
   */
  | {
      t: "agents";
      allowed: boolean;
      raw?: boolean;
      commands?: boolean;
      sim?: unknown;
      browser?: boolean;
    }
  | { t: "refused"; reason: string }
  | {
      t: "req";
      id: number;
      method: string;
      path: string;
      headers: Headers;
      /** The hub checked this came from the user's own browser */
      user: boolean;
      /**
       * It carries the hub's proof cookie, the check the hub let it pass
       * on (lib/link/server.ts fromBrowser); absent on older hubs
       */
      browser?: boolean;
      /** The hub's own call to this machine's inbox (lib/link/own-proof.ts) */
      own?: boolean;
      /** The hub's own "keep matching" call (lib/claude-setup/proof.ts) */
      setup?: boolean;
    }
  | { t: "req-end"; id: number }
  | { t: "abort"; id: number }
  | {
      t: "ws";
      id: number;
      path: string;
      headers: Headers;
      user: boolean;
      browser?: boolean;
    }
  | { t: "ws-msg"; id: number; data: string }
  | { t: "ws-close"; id: number; code?: number }
  | { t: "ping" }
  /** Its switches or names changed */
  | ({ t: "up-allowed" } & UpAllowed)
  /** The answer to an upward request; its body follows as BIN_UP */
  | { t: "up-res"; id: number; status: number; headers: Headers }
  | { t: "up-res-end"; id: number }
  | { t: "up-res-error"; id: number; message: string }
  /** The hub took in this many more bytes of that request's body */
  | { t: "up-credit"; id: number; bytes: number }
  /**
   * Every session the hub continued from this machine's copies: sent
   * right after welcome (even empty) and again on change
   */
  | { t: "taken"; sessions: TakenSession[] }
  /**
   * Sealed links, both sides named CAP_MARKS: every session of this machine
   * the owner snoozed on the hub, whole each time (after welcome and on any
   * change). ms: time left; null: until the owner ends it
   */
  | { t: "snoozes"; list: HubSnooze[] }
  | PullsAskFrame;

export interface HubSnooze {
  sessionId: string;
  ms: number | null;
}

/** Binary frame kinds: a body chunk of a request/response, a binary socket message */
export const BIN_BODY = 1;
export const BIN_WS = 2;
/** A body chunk of an upward request or of its answer; the id is the machine's */
export const BIN_UP = 3;

export function encodeBinary(id: number, kind: number, data: Buffer): Buffer {
  const head = Buffer.allocUnsafe(5);
  head.writeUInt32BE(id >>> 0, 0);
  head.writeUInt8(kind, 4);
  return Buffer.concat([head, data]);
}

export function decodeBinary(
  frame: Buffer
): { id: number; kind: number; data: Buffer } | null {
  if (frame.length < 5) return null;
  return {
    id: frame.readUInt32BE(0),
    kind: frame.readUInt8(4),
    data: frame.subarray(5),
  };
}

export function parseFrame<T extends { t: string }>(text: string): T | null {
  try {
    const value = JSON.parse(text) as T;
    return value && typeof value.t === "string" ? value : null;
  } catch {
    return null;
  }
}

/** Headers that describe one hop, never forwarded */
const HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/**
 * Request headers the hub sends down the link. The hub's own cookies and
 * credentials stay on the hub; forwarding headers are dropped so the
 * machine's server sees a plain loopback call; nothing a browser sends
 * can pose as the link (x-agentos-link*).
 */
export function requestHeadersForLink(headers: Headers): Headers {
  const out: Headers = {};
  for (const [name, value] of Object.entries(headers)) {
    const key = name.toLowerCase();
    if (value === undefined || HOP.has(key)) continue;
    if (key === "cookie" || key === "authorization" || key === "host") continue;
    if (key.startsWith("x-forwarded-") || key === "x-real-ip") continue;
    if (key.startsWith("x-agentos-link") || key === "x-agentos-machine")
      continue;
    if (key.startsWith("sec-websocket-")) continue;
    if (key.startsWith("remote-")) continue;
    out[key] = value;
  }
  return out;
}

/** Response headers the hub passes back to the browser: no cookies, no hop headers */
export function responseHeadersFromLink(headers: Headers): Headers {
  const out: Headers = {};
  for (const [name, value] of Object.entries(headers)) {
    const key = name.toLowerCase();
    if (value === undefined || HOP.has(key) || key === "set-cookie") continue;
    out[key] = value;
  }
  return out;
}
