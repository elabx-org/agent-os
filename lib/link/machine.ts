/**
 * Machine mode: this AgentOS is linked to a hub. Present when
 * $AGENT_OS_HOME/link.json exists (written by `agent-os link`). The
 * server then listens on loopback only and keeps a link open to the hub
 * (lib/link/client.ts); where it stands is mirrored to link-state.json
 * for the command line.
 */

import type { SimWord } from "./sim-word";
import { simPlatform } from "../sim/platform";
import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import { USER_PROOF_COOKIE, userSecret } from "../user-proof";
import { heldSessions } from "../backup/hold";
import { BACKUP_SESSION_ID } from "../backup/types";
import {
  LinkClient,
  UpUnavailable,
  type LinkState,
  type UpAnswer,
  type UpInit,
} from "./client";
import {
  CAP_UP,
  type LinkNotice,
  type PinStage,
  type TakenSession,
  type UpAllowed,
} from "./protocol";
import {
  enforceHubPin,
  hubRefusalText,
  readHubPin,
  writeHubPin,
} from "./hub-pin";
import { generateMachineKey, isPublicKey, type MachineKey } from "./keys";
import { home, readSecret, writeSecret } from "./secrets";
import { ownSha } from "./server";
import { linkProof } from "./up-guard";
import { APPROVAL_INBOX } from "./up-approval-rules";
import { heldBackFrom, readRefusedUpdate } from "./update-rules";
import { signInHeaders, type SignInConfig } from "./signin";
import { checkHubSnoozes } from "../attention/rules";
import { browserHere } from "../browser/engine";
import { replaceHubSnoozes } from "../attention/store";

export interface LinkConfig {
  /** The hub's address as the user opens it */
  hubUrl: string;
  name: string;
  /** One-time code from the hub; dropped after the first connection */
  code?: string;
  /** The sign-in in front of the hub, when there is one */
  signIn?: SignInConfig;
  /** true: stay disconnected until `agent-os link on` */
  paused?: boolean;
}

export const linkConfigPath = () => path.join(home(), "link.json");
export const linkStatePath = () => path.join(home(), "link-state.json");

export function readLinkConfig(): LinkConfig | null {
  try {
    const value = JSON.parse(
      fs.readFileSync(linkConfigPath(), "utf8")
    ) as LinkConfig;
    const url = new URL(value.hubUrl);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return typeof value.name === "string" ? value : null;
  } catch {
    return null;
  }
}

export function writeLinkConfig(config: LinkConfig): void {
  fs.mkdirSync(home(), { recursive: true });
  fs.writeFileSync(linkConfigPath(), JSON.stringify(config, null, 2) + "\n", {
    mode: 0o600,
  });
}

export const isMachineMode = () => readLinkConfig() !== null;

// --- The machine's key ---

function parseKey(text: string): MachineKey | null {
  try {
    const key = JSON.parse(text) as MachineKey;
    return isPublicKey(key.publicKey) && typeof key.privateKey === "string"
      ? key
      : null;
  } catch {
    return null;
  }
}

export const keyAccount = (hubUrl: string) => `key:${new URL(hubUrl).host}`;

export function loadOrCreateKey(hubUrl: string): MachineKey {
  const account = keyAccount(hubUrl);
  const stored = readSecret(account);
  const existing = stored ? parseKey(stored) : null;
  if (existing) return existing;
  const key = generateMachineKey();
  writeSecret(account, JSON.stringify(key));
  return key;
}

// --- What this machine remembers of its hub while the hub is off ---

interface HubMemo {
  machineId: string | null;
  hubName: string | null;
  name: string | null;
}

const hubMemoPath = () => path.join(home(), "hub-peer.json");

/** Its id on the hub and both names, as last heard (lib/backup/peer.ts) */
export function hubMemo(): HubMemo {
  try {
    const v = JSON.parse(fs.readFileSync(hubMemoPath(), "utf8")) as HubMemo;
    return {
      machineId:
        typeof v.machineId === "string" && /^m_[0-9a-f]{12}$/.test(v.machineId)
          ? v.machineId
          : null,
      hubName: typeof v.hubName === "string" ? v.hubName.slice(0, 80) : null,
      name: typeof v.name === "string" ? v.name.slice(0, 80) : null,
    };
  } catch {
    return { machineId: null, hubName: null, name: null };
  }
}

function rememberHub(patch: Partial<HubMemo>): void {
  const now = hubMemo();
  const next = { ...now, ...patch };
  if (JSON.stringify(now) === JSON.stringify(next)) return;
  try {
    fs.mkdirSync(home(), { recursive: true });
    fs.writeFileSync(hubMemoPath(), JSON.stringify(next), { mode: 0o600 });
  } catch {
    // Only names for the pages
  }
}

const hubSince = () =>
  (shared.__agentosHubSince ??= { linked: false, at: Date.now() });

/** How long the hub has been out of reach; 0 while linked */
export function hubOfflineFor(): number {
  const since = hubSince();
  return since.linked ? 0 : Date.now() - since.at;
}

// --- Running the link ---

export interface LinkStatusFile {
  hubUrl: string;
  name: string;
  state: LinkState;
  /** The hub runs a different commit: this copy should update to it */
  updateTo: string | null;
  /** What the hub lets this machine ask (lib/link/up.ts) */
  up?: { supported: boolean; agents: boolean; backup: boolean };
  /**
   * How this machine holds the hub's identity (lib/link/hub-pin.ts):
   * proven, the hub proved it on this connection; from, when the hub asks
   * machines to insist on it. Absent: nothing pinned.
   */
  identity?: { stage: PinStage; proven: boolean; from: number | null };
  at: number;
}

function writeState(
  config: LinkConfig,
  state: LinkState,
  up?: LinkStatusFile["up"],
  identity?: LinkStatusFile["identity"]
): void {
  const hubSha = state.status === "linked" ? state.hubSha : null;
  const mine = ownSha();
  const file: LinkStatusFile = {
    hubUrl: config.hubUrl,
    name: config.name,
    state,
    updateTo: hubSha && mine && hubSha !== mine ? hubSha : null,
    up,
    identity,
    at: Date.now(),
  };
  try {
    fs.writeFileSync(linkStatePath(), JSON.stringify(file, null, 2) + "\n", {
      mode: 0o600,
    });
  } catch {
    // The state file is a convenience
  }
}

let updating = false;

/**
 * The hub runs another commit: switch this copy to it
 * (scripts/agentos-machine.sh, which moves forward only). Only the commit
 * id goes to the script, as one argument.
 */
function matchHub(sha: string): void {
  if (updating || !/^[0-9a-f]{40}$/.test(sha)) return;
  if (process.env.AGENTOS_LINK_NO_UPDATE === "1") return;
  // Already refused (older than this copy, or not in the repository yet):
  // not fetched again, and the hub hears why this machine stays put
  if (readRefusedUpdate()?.sha === sha) return tellHeld(sha);
  updating = true;
  const script = path.join(process.cwd(), "scripts", "agentos-machine.sh");
  try {
    const child = spawn("/bin/bash", [script, "update", sha], {
      detached: true,
      stdio: "ignore",
    });
    // A good update restarts this process. A refused one leaves it
    // running: a later hub version is still tried, and the hub is told
    child.on("exit", () => {
      if (readRefusedUpdate()?.sha !== sha) return;
      updating = false;
      tellHeld(sha);
    });
    child.unref();
    console.log(`[link] updating to the hub's version ${sha.slice(0, 7)}`);
  } catch {
    updating = false;
  }
}

/** Shows on the hub's Machines page: this machine runs a newer version */
function tellHeld(sha: string): void {
  if (heldBackFrom() !== sha) return;
  shared.__agentosLinkClient?.tellHeld(sha);
}

// server.ts and the Next route bundles are separate module graphs in one
// process: the link lives on globalThis so routes can reach it
const shared = globalThis as typeof globalThis & {
  __agentosLinkClient?: LinkClient | null;
  /** Whether the hub is reachable, and since when */
  __agentosHubSince?: { linked: boolean; at: number };
};

/** Whether the hub's sessions may use this machine; null when not linked */
export const hubAgents = (): boolean | null =>
  shared.__agentosLinkClient?.agents ?? null;

/**
 * Whether the hub's chats may run commands here without asking
 * (lib/commands): only what a proven hub said on this link; false when not
 * linked
 */
export const hubCommands = (): boolean =>
  shared.__agentosLinkClient?.commands === true;

/** The proven hub's word on the simulator here (lib/sim); null when none */
export const hubSim = (): SimWord | null =>
  shared.__agentosLinkClient?.sim ?? null;

/** Asks the hub to change it; false when there's no link to ask over */
export const setHubAgents = (allowed: boolean): boolean =>
  shared.__agentosLinkClient?.setAgents(allowed) ?? false;

export { UpUnavailable, type UpAnswer, type UpInit };

const upFailed = (code: UpUnavailable["code"]) =>
  Promise.reject(new UpUnavailable(code));

/**
 * A session's call to the hub, marked as an agent's. Only the machine's
 * /api/hub route calls this.
 */
export function askHub(init: UpInit): Promise<UpAnswer> {
  const client = shared.__agentosLinkClient;
  return client ? client.up("agent", init) : upFailed("not_linked");
}

/**
 * AgentOS's own upload to the hub (copies of sessions). No HTTP route may
 * call this: a session must never be able to send as AgentOS.
 */
export function uploadToHub(init: UpInit): Promise<UpAnswer> {
  const client = shared.__agentosLinkClient;
  return client ? client.up("system", init) : upFailed("not_linked");
}

/**
 * Phone approval's relay to the hub (the Mac as a second approver): the
 * "system" kind, only to /api/link/inbox/approval/*, which the hub ties to
 * this machine's own added key. Only lib/owner-approval/hub-relay.ts
 * calls this; nothing else a route asks for can go up as AgentOS's own
 */
export function approvalToHub(init: UpInit): Promise<UpAnswer> {
  if (!init.path.startsWith(APPROVAL_INBOX) || init.path.includes(".."))
    return upFailed("not_linked");
  const client = shared.__agentosLinkClient;
  return client ? client.up("system", init) : upFailed("not_linked");
}

/** The hub named this link word (false while not linked) */
export function hubHasCap(cap: string): boolean {
  const client = shared.__agentosLinkClient;
  return client?.state?.status === "linked" && !!client.hubCaps.has(cap);
}

/** What the hub lets this machine ask, for its pages and tools */
export function hubUp(): {
  linked: boolean;
  supported: boolean;
  agents: boolean;
  backup: boolean;
  machineId: string | null;
  name: string | null;
  hubName: string | null;
} {
  const client = shared.__agentosLinkClient;
  const state = client?.state;
  const linked = state?.status === "linked";
  const up: UpAllowed | null = linked ? (client?.upAllowed ?? null) : null;
  return {
    linked,
    supported: linked && !!client?.hubCaps.has(CAP_UP),
    agents: up?.agents ?? false,
    backup: up?.backup ?? false,
    machineId: state?.status === "linked" ? state.machineId : null,
    name: up?.name || null,
    hubName: up?.hubName ?? null,
  };
}

/**
 * The hub's "taken" list has come on this connection, so this machine
 * knows what it must not copy or run (lib/backup/machine.ts)
 */
export const takenReceived = (): boolean =>
  !!shared.__agentosLinkClient?.takenSeen;

/** The hub's host and this machine's id there; null while not linked */
export function linkIdentity(): { hubHost: string; machineId: string } | null {
  const client = shared.__agentosLinkClient;
  const state = client?.state;
  const config = readLinkConfig();
  if (state?.status !== "linked" || !config) return null;
  return { hubHost: new URL(config.hubUrl).host, machineId: state.machineId };
}

/**
 * Pauses what the hub continued: each id is held at once, before any
 * later frame, then lib/backup/machine.ts does the rest
 */
function onTaken(list: TakenSession[]) {
  for (const entry of list) {
    if (typeof entry?.sessionId === "string") {
      if (BACKUP_SESSION_ID.test(entry.sessionId)) {
        heldSessions().add(entry.sessionId);
      }
    }
  }
  return import("../backup/machine").then((m) => m.pauseTaken(list));
}

const identityState = (client: LinkClient): LinkStatusFile["identity"] =>
  client.pinStage
    ? { stage: client.pinStage, proven: client.hubProven, from: client.pinFrom }
    : undefined;

const upState = (client: LinkClient): LinkStatusFile["up"] => ({
  supported: client.hubCaps.has(CAP_UP),
  agents: client.upAllowed?.agents ?? false,
  backup: client.upAllowed?.backup ?? false,
});

let running: LinkClient | null = null;

/**
 * A linked machine has no phone of its own: what its sessions want to say
 * goes to the hub, which notifies the way the user set it up there.
 * False when this isn't a linked machine or the link is down.
 */
export function notifyHub(notice: LinkNotice): boolean {
  return running?.notify(notice) ?? false;
}

/**
 * A session this machine told the hub needs you went back to work: the hub
 * clears its "asking" (CAP_MARKS); false when the hub can't hear it
 */
export function tellHubAnswered(sessionId: string): boolean {
  return running?.answered(sessionId) ?? false;
}

/** The hub whose snoozes count here (lib/attention/events.ts) */
const snoozeHost = globalThis as unknown as { __agentosHubSnoozeHost?: string };

/** server.ts, once listening: dials the hub when this is a linked machine */
export function startMachineLink(localPort: number): LinkClient | null {
  const config = readLinkConfig();
  if (!config || running) return running;
  try {
    // Before anything returns early: a paused link still honours the
    // snoozes its hub gave until each lapses
    snoozeHost.__agentosHubSnoozeHost = new URL(config.hubUrl).host;
  } catch {
    // No hub to honour
  }
  if (config.paused) {
    writeState(config, { status: "offline", reason: "paused" });
    return null;
  }
  const client = new LinkClient({
    hubUrl: config.hubUrl,
    key: loadOrCreateKey(config.hubUrl),
    name: config.name,
    localPort,
    sha: ownSha(),
    code: config.code,
    authHeaders: config.signIn
      ? () => signInHeaders(config.hubUrl, config.signIn!)
      : undefined,
    userCookie: () => `${USER_PROOF_COOKIE}=${userSecret()}`,
    // The hub's word on the simulator: off ends what the hub's pages watch
    simHere: () => simPlatform(),
    onSimWord: (word) => {
      void import("../sim/sessions")
        .then((m) =>
          m.simWordChanged(
            word,
            shared.__agentosLinkClient?.upAllowed?.hubName ?? null
          )
        )
        .catch((error) => console.error("[link] the simulator word:", error));
    },
    // Its chats' browser (lib/browser): named only with one installed here;
    // the hub's word off closes what its chats had open
    browserHere: () => browserHere(),
    onBrowserWord: (on) => {
      if (on) return;
      void import("../browser/server")
        .then((m) => m.closeAllBrowsers("Chats' browser was turned off"))
        .catch((error) => console.error("[link] the browser word:", error));
    },
    linkProof,
    onTaken,
    // Which repositories its projects use and its chats' branches, as data
    onPullsAsk: () =>
      import("../pulls/on-machine").then((m) => m.pullsAnswer()),
    // The owner's snoozes of this machine's sessions, from its proven hub
    onHubSnoozes: (raw) => {
      const list = checkHubSnoozes(raw);
      if (!list) return;
      try {
        replaceHubSnoozes(new URL(config.hubUrl).host, list, Date.now());
      } catch (error) {
        console.error("[link] keeping the hub's snoozes:", error);
      }
    },
    // The hub turned commands off for this machine: what runs is cancelled
    onCommandsOff: () => {
      void import("../commands/machine")
        .then((m) => m.cancelAllCommands("switch_off"))
        .catch((error) => console.error("[link] stopping commands:", error));
    },
    // The hub's identity: checked before anything it asks is answered
    hubPin: () => readHubPin(config.hubUrl),
    onHubKey: (publicKey) => {
      writeHubPin(config.hubUrl, publicKey, "first-use");
      console.log(
        "[link] remembered the hub's identity: from now on this machine refuses a hub that proves another"
      );
    },
    onHubEnforce: (publicKey) => {
      const changed = enforceHubPin(config.hubUrl, publicKey);
      if (changed) {
        console.log(
          "[link] this machine now insists on the hub's identity: a hub that can't prove it is refused"
        );
      }
      return changed;
    },
    onUpAllowed: (up) => {
      writeState(config, client.state, upState(client), identityState(client));
      if (up) {
        rememberHub({ hubName: up.hubName, name: up.name || null });
        // Asking is allowed from here on: what was carried on is told
        void import("../backup/peer-taken")
          .then((m) => m.tellHubTaken())
          .catch((error) => console.error("[link] hub back:", error));
        // And each side hears what the other machine can do
        void import("../abilities-view")
          .then((m) => m.swapAbilities())
          .catch((error) => console.error("[link] abilities:", error));
      }
      // Copies just turned on: what changed is sent soon
      if (up?.backup) {
        void import("../backup/machine").then((m) => m.sweep()).catch(() => {});
      }
    },
    onState: (state) => {
      writeState(config, state, upState(client), identityState(client));
      const since = hubSince();
      const linked = state.status === "linked";
      if (linked !== since.linked) {
        shared.__agentosHubSince = { linked, at: Date.now() };
      }
      if (state.status === "linked") {
        rememberHub({ machineId: state.machineId });
        // A copy being continued here gives way, and the hub hears which
        // of its sessions this machine carried on (lib/backup/peer-taken.ts)
        void import("../backup/peer-taken")
          .then((m) => m.onHubBack())
          .catch((error) => console.error("[link] hub back:", error));
      }
      const refusal =
        state.status === "refused" ? hubRefusalText(state.reason) : null;
      if (refusal) {
        console.error(
          `[link] refused the hub at ${new URL(config.hubUrl).host}: ${refusal}`
        );
      } else {
        console.log(
          `[link] ${state.status}${"reason" in state ? `: ${state.reason}` : ""}${state.status === "pending" ? ` (code ${state.code})` : ""}`
        );
      }
      if (state.status === "linked" && state.hubSha) {
        const mine = ownSha();
        if (mine && mine !== state.hubSha) matchHub(state.hubSha);
      }
      // The one-time code has done its job
      if (
        (state.status === "pending" || state.status === "linked") &&
        config.code
      ) {
        delete config.code;
        const onDisk = readLinkConfig();
        if (onDisk?.code) {
          delete onDisk.code;
          writeLinkConfig(onDisk);
        }
      }
    },
  });
  running = client;
  shared.__agentosLinkClient = client;
  client.start();
  return client;
}
