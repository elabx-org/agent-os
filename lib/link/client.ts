/**
 * A linked machine's end of the link (lib/link/protocol.ts). It dials out
 * to the hub, proves its key, then answers the hub's requests from this
 * machine's own AgentOS on loopback. Nothing listens for the hub: if this
 * isn't running, the machine can't be reached.
 */

import http from "http";
import { Readable } from "stream";
import { WebSocket, type RawData } from "ws";
import { LINK_LOCAL_HEADER, linkLocalMark } from "../edge-trust";
import { SETUP_PATH } from "../claude-setup/proof";
import {
  AGENT_LIMITED,
  AGENT_LIMITED_CODE,
  agentRoute,
  markAgent,
} from "./agent-routes";
import { CreditSender } from "./flow";
import { HUB_UNRECOGNISED, checkHub, hubsReason, type HubPin } from "./hub-pin";
import { OWN_PATH } from "./own-proof";
import { newNonce, signProof, type MachineKey } from "./keys";
import {
  SEAL_OVERHEAD,
  linkSeal,
  newLinkKey,
  sealSocket,
  type Seal,
} from "./seal";
import { CAP_ACCOUNTS } from "../ai-accounts/match";
import { CAP_SIM, parseSimWord, sameSimWord, type SimWord } from "./sim-word";
import {
  CAP_PIPE_SIM,
  CAP_SIM_CHATS,
  CAP_SIM_POSE,
  CAP_SIM_TEMP,
  CAP_PIPE_TURN,
  CAP_PIPE_POSE,
} from "./sim-word";
import { CAP_PULLS } from "./pulls-word";
import { CAP_BROWSER, browserWordOf } from "./browser-word";
import { CAP_APPROVE } from "./up-approval-rules";
import {
  BIN_BODY,
  BIN_UP,
  BIN_WS,
  CAP_AGENT_LIST,
  CAP_HELD,
  CAP_COMMANDS,
  CAP_PIPELINES,
  CAP_PIPE_AGENT,
  CAP_PIPE_REPORT,
  CAP_JOBS,
  CAP_MARKS,
  CAP_PEER,
  HUB_PEER,
  LINK_MACHINE_HEADER,
  LINK_PROOF_HEADER,
  CAP_TAKE,
  CAP_UP,
  LINK_MAX_FRAME,
  LINK_PATH,
  LINK_VERSION,
  decodeBinary,
  encodeBinary,
  hubProofText,
  parseFrame,
  proofText,
  sealedProofText,
  type Headers,
  type HubFrame,
  type LinkNotice,
  type PinStage,
  type MachineFrame,
  type TakenResult,
  type TakenSession,
  type UpAllowed,
  type UpKind,
} from "./protocol";

/**
 * Requests the hub sends this server go to it on a fresh connection each
 * time: Node's shared agent keeps connections open, and one this server
 * closes as idle (after 5 s) while a request is written on it answers
 * "read ECONNRESET"
 */
const LOCAL_AGENT = new http.Agent({ keepAlive: false });

/** One request this machine asks of the hub (lib/link/up.ts) */
export interface UpInit {
  method: string;
  /** The hub's path, with its query */
  path: string;
  headers?: Record<string, string>;
  body?: Readable | Buffer | null;
  signal?: AbortSignal;
}

export interface UpAnswer {
  status: number;
  headers: Headers;
  body: Buffer;
}

/** Why the hub couldn't be asked at all; the texts are in lib/link/up.ts */
export class UpUnavailable extends Error {
  constructor(
    public code: "not_linked" | "hub_too_old" | "link_dropped" | "timeout"
  ) {
    super(code);
    this.name = "UpUnavailable";
  }
}

interface UpCall {
  resolve(answer: UpAnswer): void;
  reject(error: Error): void;
  status: number | null;
  headers: Headers;
  chunks: Buffer[];
  sender: CreditSender | null;
  timer: NodeJS.Timeout;
  unlisten: () => void;
}

/**
 * How long this side waits for a whole answer, whatever the hub's rule:
 * a copy may take the hub's 45 minutes, a session's call its 2
 */
const UP_WAIT_MS: Record<UpKind, number> = {
  system: 46 * 60_000,
  agent: 135_000,
};
export type LinkState =
  | { status: "connecting" }
  /** Key accepted; the user hasn't approved this machine yet */
  | { status: "pending"; code: string }
  | { status: "linked"; machineId: string; hubSha: string | null }
  /**
   * The hub said no (not linked, removed, bad signature), or this machine
   * refused the hub (lib/link/hub-pin.ts: hub_unrecognised, ...)
   */
  | { status: "refused"; reason: string }
  /** The sign-in in front of the hub turned the connection away */
  | { status: "signin"; httpStatus: number }
  | { status: "offline"; reason: string };

export interface LinkClientOptions {
  /** The hub's address as the user opens it, e.g. https://agent.example.com */
  hubUrl: string;
  key: MachineKey;
  name: string;
  /** This machine's AgentOS, on loopback */
  localPort: number;
  sha: string | null;
  /** One-time code from the hub's Settings; only for the first connection */
  code?: string;
  /** Headers for the dial-out, e.g. a bearer token for a sign-in proxy */
  authHeaders?: () => Promise<Record<string, string>>;
  /** This machine's own proof-of-user cookie, added when the hub vouches */
  userCookie: () => string;
  /** This machine's per-boot proof that a call came down the link from its hub */
  linkProof?: () => string;
  onState?: (state: LinkState) => void;
  /** What the hub lets this machine ask, when it says; null once the link drops */
  onUpAllowed?: (up: UpAllowed | null) => void;
  /** Tests: how long to wait for an answer to an upward request */
  upWaitMs?: Partial<Record<UpKind, number>>;
  /**
   * The hub continued these sessions from their copies: pause them here.
   * Called at once when the list arrives (before any later frame); what it
   * resolves to goes back as taken-ack (lib/backup/machine.ts pauseTaken)
   */
  onTaken?: (sessions: TakenSession[]) => Promise<TakenResult[]>;
  /**
   * The proven hub's word on the simulator here changed (lib/sim): null
   * when there is none (an older or unproven hub, or the link dropped)
   */
  onSimWord?: (word: SimWord | null) => void;
  /**
   * This machine can run the iOS Simulator (a Mac, or the rig's fake):
   * only then does its hello name CAP_SIM. Absent: it does
   */
  simHere?: () => boolean;
  /**
   * This machine can run the chat browser (lib/browser/engine.ts
   * browserHere): only then does its hello name CAP_BROWSER. Absent: it does
   */
  browserHere?: () => boolean;
  /**
   * The proven hub's word on this machine's chats using its browser changed
   * (false when there is none, or the link dropped)
   */
  onBrowserWord?: (on: boolean) => void;
  /**
   * The hub key this machine pinned (lib/link/hub-pin.ts), read at each
   * connection. Absent: never pinned, never pins.
   */
  hubPin?: () => HubPin;
  /** Pin this key: a hub proved it, and nothing was pinned. May throw. */
  onHubKey?: (publicKey: string) => void;
  /**
   * The hub that just proved this pinned key, on the sealed link, asked
   * this machine to insist on it from now on (lib/link/hub-pin.ts
   * enforceHubPin). True when the pin is now enforced. May throw.
   */
  onHubEnforce?: (publicKey: string) => boolean;
  /**
   * A hub that can say so (CAP_COMMANDS) said its chats may no longer run
   * commands here: runs still going are cancelled (lib/commands/machine.ts).
   * Not called when the link merely drops.
   */
  onCommandsOff?: () => void;
  /**
   * The owner's snoozes of this machine's sessions, as its proven hub keeps
   * them (unchecked: lib/attention/rules.ts checkHubSnoozes). An empty list
   * from a hub that can't keep them current (older, unproven, or removed
   * this machine). Kept when the link merely drops
   */
  onHubSnoozes?: (list: unknown) => void;
  /**
   * A proven hub on a sealed link that named CAP_PULLS asks which GitHub
   * repositories this machine's projects use and which branches its chats
   * are on (lib/pulls/on-machine.ts). Data only; absent: never answered
   */
  onPullsAsk?: () => Promise<unknown>;
}

const RETRY_MS = [1000, 2000, 5000, 10_000, 30_000];
/** No word from the hub (it pings every 25s) for this long: reconnect */
const QUIET_MS = 70_000;
/** Past this much unsent on the link, a body waits for it to drain */
const BUFFER_HIGH = 4 * 1024 * 1024;

const text = (data: RawData) =>
  Array.isArray(data)
    ? Buffer.concat(data).toString()
    : Buffer.from(data as ArrayBuffer).toString();

const bytes = (data: RawData) =>
  Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);

const closeCode = (code: number | undefined) =>
  code === 1000 || (code !== undefined && code >= 3000 && code <= 4999)
    ? code
    : 1000;

/**
 * Only this server's API and sockets; never an absolute or odd URL, and
 * never this machine's own way up to the hub (/api/hub)
 */
export function isForwardablePath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    /^\/(api|ws)\/[^\s]*$/.test(path) &&
    !/^\/api\/hub(?:[/?#%]|$)/i.test(path) &&
    !path.includes("//") &&
    !path.includes("\\")
  );
}

/** The hub's word on a request or socket it sends down */
export interface ForwardFrame {
  method?: unknown;
  path: string;
  headers?: unknown;
  user?: unknown;
  browser?: unknown;
  own?: unknown;
  setup?: unknown;
}

/** What this machine knows of who may use it, and what the hub can say */
export interface ForwardAllowed {
  agents: boolean | null;
  raw: boolean;
  /**
   * The hub named CAP_AGENT_LIST: it marks the user's browser (`browser`)
   * and its own calls, so everything else is a session's or a tool's
   */
  hubLists: boolean;
}

/** The caller said it is an agent (scripts/agentos-mcp.mjs, hooks, jobs) */
function saysAgent(headers: unknown): boolean {
  if (!headers || typeof headers !== "object") return false;
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() !== "x-agentos-origin") continue;
    const text = Array.isArray(value) ? value.join(",") : String(value);
    if (/(^|,)\s*agent\s*(,|$)/i.test(text)) return true;
  }
  return false;
}

/**
 * How this machine treats a call the hub sent down. The user's own
 * browser, the hub's own inbox and "keep matching" calls go as they came.
 * Anything else is a session's (or a tool's) on the hub: refused when the
 * owner has said no, as it came when they allowed a terminal and files,
 * and otherwise only the short list (lib/link/agent-routes.ts), marked as
 * an agent's from another machine.
 *
 * An older hub can't tell the user's browser apart (a same-origin GET
 * carries no Origin, so `user` is false for it), so from one only a call
 * that says it is an agent's is held to the list. Nothing here can hold a
 * hub that lies: the browser's word is the hub's.
 */
export type Forwarded =
  | { kind: "as-is"; path: string }
  | { kind: "limited"; path: string }
  | { kind: "refused"; code: "machine_agents_off" | typeof AGENT_LIMITED_CODE };

export function forwardedAs(
  frame: ForwardFrame,
  allowed: ForwardAllowed,
  socket = false
): Forwarded {
  const asIs = { kind: "as-is", path: frame.path } as const;
  if (frame.user === true || frame.browser === true) return asIs;
  if (!socket && frame.own === true && OWN_PATH.test(frame.path)) return asIs;
  if (!socket && frame.setup === true && SETUP_PATH.test(frame.path)) {
    return asIs;
  }
  if (!allowed.hubLists && !saysAgent(frame.headers)) return asIs;
  if (allowed.agents === false) {
    return { kind: "refused", code: "machine_agents_off" };
  }
  if (allowed.raw && allowed.agents === true) return asIs;
  if (socket) return { kind: "refused", code: AGENT_LIMITED_CODE };
  const route = agentRoute(frame.method, frame.path);
  return route.ok
    ? { kind: "limited", path: route.path }
    : { kind: "refused", code: AGENT_LIMITED_CODE };
}

const AGENTS_OFF_HERE = {
  error:
    "Sessions on the server aren't allowed to use this machine. The user can allow it in AgentOS: Settings, Machines.",
  code: "machine_agents_off",
};

/** The hub's word on what this machine may ask, checked field by field */
function upAllowedOf(value: unknown): UpAllowed | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  return {
    agents: v.agents === true,
    backup: v.backup === true,
    name: typeof v.name === "string" ? v.name.slice(0, 80) : "",
    hubName: typeof v.hubName === "string" ? v.hubName.slice(0, 80) : null,
  };
}

export class LinkClient {
  private ws: WebSocket | null = null;
  private stopped = false;
  private attempt = 0;
  private retry: NodeJS.Timeout | null = null;
  private quiet: NodeJS.Timeout | null = null;
  private requests = new Map<number, http.ClientRequest>();
  private sockets = new Map<number, WebSocket>();
  private hub: URL;
  state: LinkState = { status: "connecting" };
  /** Whether the hub's sessions may use this machine; null when unknown */
  agents: boolean | null = null;
  /** And whether they may also open a terminal and reach its files */
  agentsRaw = false;
  /**
   * The simulator here (lib/sim): only what a hub that proved its identity
   * on this sealed link and named CAP_SIM said; null whenever unsure
   */
  sim: SimWord | null = null;
  /**
   * Whether this machine's own chats may use its browser (lib/browser): only
   * what a hub that proved its identity on this sealed link and named
   * CAP_BROWSER said; false whenever unsure
   */
  browser = false;
  /**
   * And whether its chats may run commands here without asking (lib/commands):
   * only from a hub that proved its identity on this sealed link and named
   * CAP_COMMANDS, and only while agents is on. False whenever unsure
   */
  commands = false;
  /** What the hub said it can do in its welcome; empty on an older hub */
  hubCaps = new Set<string>();
  /**
   * The hub hears "answered" (lib/attention): it proved its identity on
   * this sealed link and named CAP_MARKS. False whenever unsure
   */
  marks = false;
  /** What the hub lets this machine ask; null when unknown */
  upAllowed: UpAllowed | null = null;
  /** The hub's "taken" list has come on this connection: copies may start */
  takenSeen = false;
  /**
   * The hub proved a key on this connection, and the link is sealed
   * (lib/link/seal.ts); false from an older hub
   */
  hubProven = false;
  /**
   * How this machine holds the hub's identity on this connection: null
   * when it pinned none (lib/link/hub-pin.ts)
   */
  pinStage: PinStage | null = null;
  /** From when the hub said it asks machines to insist on its key */
  pinFrom: number | null = null;
  private ups = new Map<number, UpCall>();
  private upNext = 1;

  constructor(private options: LinkClientOptions) {
    this.hub = new URL(options.hubUrl);
  }

  start(): void {
    this.stopped = false;
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    if (this.quiet) clearTimeout(this.quiet);
    this.ws?.close(1000);
    this.dropAll();
  }

  /**
   * Tells the hub this machine stays on its own, newer version rather than
   * go back to the hub's `sha`; false when the hub can't hear it
   */
  tellHeld(sha: string | null): boolean {
    if (this.state.status !== "linked") return false;
    if (!this.hubCaps.has(CAP_HELD)) return false;
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify({ t: "held", sha } as MachineFrame));
    return true;
  }

  /** Tells the hub; false when there's no link to tell it over */
  notify(notice: LinkNotice): boolean {
    if (this.state.status !== "linked") return false;
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify({ t: "notify", ...notice } as MachineFrame));
    return true;
  }

  /**
   * A session this machine told the hub needs you went back to work; false
   * when the hub can't hear it (older, unproven, no link)
   */
  answered(sessionId: string): boolean {
    if (this.state.status !== "linked" || !this.marks) return false;
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify({ t: "answered", sessionId } as MachineFrame));
    return true;
  }

  /** This machine's owner allows or stops the hub's sessions using it */
  setAgents(allowed: boolean): boolean {
    if (this.state.status !== "linked") return false;
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify({ t: "agents", allowed } as MachineFrame));
    return true;
  }

  /**
   * Asks the hub. Rejects with UpUnavailable when there is no link, the
   * hub is too old to be asked, the link drops, or it takes too long.
   */
  up(kind: UpKind, init: UpInit): Promise<UpAnswer> {
    const ws = this.ws;
    if (
      this.state.status !== "linked" ||
      !ws ||
      ws.readyState !== WebSocket.OPEN
    ) {
      return Promise.reject(new UpUnavailable("not_linked"));
    }
    // An older hub would ignore the frame: never send it
    if (!this.hubCaps.has(CAP_UP)) {
      return Promise.reject(new UpUnavailable("hub_too_old"));
    }
    if (init.signal?.aborted) {
      return Promise.reject(new Error("aborted"));
    }
    const id = this.upNext++;
    const send = (frame: MachineFrame) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
    };
    return new Promise<UpAnswer>((resolve, reject) => {
      const finish = () => {
        const call = this.ups.get(id);
        if (!call) return null;
        this.ups.delete(id);
        clearTimeout(call.timer);
        call.unlisten();
        call.sender?.abort();
        return call;
      };
      const onAbort = () => {
        if (!finish()) return;
        send({ t: "up-abort", id });
        reject(new Error("aborted"));
      };
      init.signal?.addEventListener("abort", onAbort, { once: true });
      const wait = this.options.upWaitMs?.[kind] ?? UP_WAIT_MS[kind];
      const call: UpCall = {
        resolve: (answer) => {
          if (finish()) resolve(answer);
        },
        reject: (error) => {
          if (finish()) reject(error);
        },
        status: null,
        headers: {},
        chunks: [],
        sender: null,
        timer: setTimeout(() => {
          if (!finish()) return;
          send({ t: "up-abort", id });
          reject(new UpUnavailable("timeout"));
        }, wait),
        unlisten: () => init.signal?.removeEventListener("abort", onAbort),
      };
      this.ups.set(id, call);
      send({
        t: "up",
        id,
        kind,
        method: init.method,
        path: init.path,
        headers: init.headers ?? {},
      });
      const body = init.body;
      if (!body) return send({ t: "up-end", id });
      const sender = new CreditSender({
        send: (chunk) => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(encodeBinary(id, BIN_UP, chunk));
          }
        },
        buffered: () => ws.bufferedAmount,
      });
      call.sender = sender;
      const source = Buffer.isBuffer(body) ? Readable.from([body]) : body;
      sender.pipe(source).then(
        () => {
          if (this.ups.has(id)) send({ t: "up-end", id });
        },
        () => {
          // Aborted, or the answer came first: nothing more to send
          if (!Buffer.isBuffer(body)) body.destroy();
        }
      );
    });
  }

  private fromHubUp(frame: HubFrame): void {
    switch (frame.t) {
      case "up-res": {
        const call = this.ups.get(frame.id);
        if (!call || call.status !== null) return;
        call.status = Number.isInteger(frame.status) ? frame.status : 502;
        call.headers = frame.headers ?? {};
        return;
      }
      case "up-res-end": {
        const call = this.ups.get(frame.id);
        if (!call) return;
        call.resolve({
          status: call.status ?? 502,
          headers: call.headers,
          body: Buffer.concat(call.chunks),
        });
        return;
      }
      case "up-res-error":
        this.ups.get(frame.id)?.reject(new UpUnavailable("link_dropped"));
        return;
      case "up-credit":
        this.ups.get(frame.id)?.sender?.credit(frame.bytes);
        return;
    }
  }

  private setUpAllowed(up: UpAllowed | null): void {
    this.upAllowed = up;
    this.options.onUpAllowed?.(up);
  }

  private setState(state: LinkState): void {
    this.state = state;
    this.options.onState?.(state);
  }

  private again(slow = false): void {
    if (this.stopped) return;
    const wait = slow
      ? 60_000
      : RETRY_MS[Math.min(this.attempt, RETRY_MS.length - 1)];
    this.attempt++;
    if (this.retry) clearTimeout(this.retry);
    this.retry = setTimeout(() => void this.connect(), wait);
  }

  private heard(): void {
    if (this.quiet) clearTimeout(this.quiet);
    this.quiet = setTimeout(() => this.ws?.terminate(), QUIET_MS);
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    this.setState({ status: "connecting" });
    let headers: Record<string, string> = {};
    try {
      headers = (await this.options.authHeaders?.()) ?? {};
    } catch (error) {
      if (error instanceof Error && error.name === "SignInNeeded") {
        // Nothing to retry with until the user signs in again
        this.setState({ status: "signin", httpStatus: 0 });
        return this.again(true);
      }
      // "fetch failed" alone doesn't say whether it was the name lookup
      // (ENOTFOUND), the network or the sign-in service
      const code = (error as { cause?: { code?: unknown } })?.cause?.code;
      this.setState({
        status: "offline",
        reason:
          error instanceof Error
            ? `${error.message}${typeof code === "string" ? ` (${code})` : ""}`
            : "sign-in failed",
      });
      return this.again();
    }
    const url = new URL(LINK_PATH, this.hub);
    url.protocol = this.hub.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(url, {
      headers,
      followRedirects: false,
      maxPayload: LINK_MAX_FRAME + SEAL_OVERHEAD,
    });
    this.ws = ws;
    let refused: string | null = null;
    /** This machine refused the hub (lib/link/hub-pin.ts) */
    let distrusted: string | null = null;
    /** Nothing from the hub is acted on until its challenge passed */
    let hubChecked = false;
    /** From a proven hub's challenge on: every message either way */
    let seal: Seal | null = null;
    /** A message on a sealed link wasn't from the hub */
    let tampered = false;
    /** The hub itself said this machine was removed, after its challenge */
    let removed = false;
    const hubNonce = newNonce();
    const linkKey = newLinkKey();
    /** The key the hub proved on this connection, and pinned */
    let provenKey: string | null = null;
    this.hubProven = false;
    this.pinStage = null;
    this.pinFrom = null;

    const send = (frame: MachineFrame) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
    };

    ws.on("open", () => {
      this.heard();
      send({
        t: "hello",
        v: LINK_VERSION,
        key: this.options.key.publicKey,
        name: this.options.name,
        platform: process.platform,
        sha: this.options.sha,
        hubHost: this.hub.host,
        code: this.options.code,
        caps: [
          CAP_UP,
          CAP_TAKE,
          CAP_PEER,
          CAP_JOBS,
          CAP_COMMANDS,
          CAP_PIPELINES,
          CAP_PIPE_AGENT,
          CAP_PIPE_REPORT,
          CAP_MARKS,
          ...(this.options.simHere?.() === false ? [] : [CAP_SIM]),
          ...(this.options.simHere?.() === false ? [] : [CAP_SIM_CHATS]),
          ...(this.options.simHere?.() === false ? [] : [CAP_PIPE_SIM]),
          ...(this.options.simHere?.() === false ? [] : [CAP_SIM_POSE]),
          ...(this.options.simHere?.() === false ? [] : [CAP_SIM_TEMP]),
          ...(this.options.simHere?.() === false ? [] : [CAP_PIPE_TURN]),
          ...(this.options.simHere?.() === false ? [] : [CAP_PIPE_POSE]),
          CAP_PULLS,
          CAP_APPROVE,
          CAP_ACCOUNTS,
          ...(this.options.browserHere?.() === false ? [] : [CAP_BROWSER]),
        ],
        hubNonce,
        linkKey: linkKey.publicKey,
      });
    });

    // A sign-in page or an error instead of a socket
    ws.on("unexpected-response", (_request, response) => {
      response.resume();
      this.setState({ status: "signin", httpStatus: response.statusCode ?? 0 });
      ws.terminate();
    });

    /** Whether to answer the hub that sent this challenge */
    const challenge = (frame: Extract<HubFrame, { t: "challenge" }>) => {
      let pin: HubPin;
      try {
        pin = this.options.hubPin?.() ?? { status: "none" };
      } catch (error) {
        pin = { status: "unreadable", error: (error as Error).message };
      }
      const check = checkHub({
        pin,
        challenge: frame,
        hubHost: this.hub.host,
        machineNonce: hubNonce,
        machineKey: this.options.key.publicKey,
        machineLinkKey: linkKey.publicKey,
      });
      if (!check.ok) {
        // Not a word back, and nothing it sends is acted on
        distrusted = check.reason;
        ws.terminate();
        return;
      }
      const nonce = String(frame.nonce);
      if (check.linkKey) {
        try {
          seal = linkSeal(
            "machine",
            linkKey,
            check.linkKey,
            `${hubProofText(
              this.hub.host,
              hubNonce,
              nonce,
              this.options.key.publicKey,
              linkKey.publicKey,
              check.linkKey
            )}\n${String(frame.hubKey)}`
          );
        } catch (error) {
          console.error(
            "[link] couldn't seal the link with the hub:",
            (error as Error).message
          );
          distrusted = HUB_UNRECOGNISED;
          ws.terminate();
          return;
        }
      }
      let stage: PinStage | null =
        pin.status === "pinned"
          ? pin.enforce
            ? "enforced"
            : "remembered"
          : null;
      if (check.pinNow) {
        try {
          this.options.onHubKey?.(check.pinNow);
          if (this.options.onHubKey) stage = "remembered";
        } catch (error) {
          // Still the link it was before: pinning is tried again next time
          console.error(
            "[link] couldn't remember the hub's identity; trying again on the next connection:",
            (error as Error).message
          );
        }
      }
      hubChecked = true;
      this.hubProven = check.proven;
      this.pinStage = stage;
      provenKey = check.proven && stage ? String(frame.hubKey) : null;
      // This proof and all that follows go sealed: only that hub reads them
      if (seal) sealSocket(ws, seal);
      send({
        t: "proof",
        sig: signProof(
          this.options.key.privateKey,
          seal && check.linkKey
            ? sealedProofText(
                this.hub.host,
                nonce,
                linkKey.publicKey,
                check.linkKey
              )
            : proofText(this.hub.host, nonce)
        ),
      });
    };

    ws.on("message", (raw, rawBinary) => {
      this.heard();
      if (distrusted !== null || tampered) return;
      let data: RawData = raw;
      let isBinary = rawBinary;
      if (seal) {
        const opened = seal.open(bytes(raw));
        if (!opened) {
          // Something between this machine and its hub: drop the link
          tampered = true;
          console.error(
            `[link] a message on the link to ${this.hub.host} wasn't from the hub; dropping the connection`
          );
          ws.terminate();
          return;
        }
        data = opened.data;
        isBinary = opened.binary;
      }
      if (isBinary) {
        return hubChecked ? this.fromHubBinary(bytes(data)) : undefined;
      }
      const frame = parseFrame<HubFrame>(text(data));
      if (!frame) return;
      // Before the challenge only a refusal counts; one challenge per link
      if (frame.t === "challenge") {
        return hubChecked ? undefined : challenge(frame);
      }
      if (!hubChecked && frame.t !== "refused") return;
      switch (frame.t) {
        case "agents":
          // The owner's own use: not tied to the agents switch
          this.setSim(frame.sim, !!seal);
          this.setBrowser(frame.browser, !!seal);
          this.agents = frame.allowed === true;
          // An older hub never says: no
          this.agentsRaw = frame.allowed === true && frame.raw === true;
          return this.setCommands(
            frame.allowed === true && frame.commands === true
          );
        case "up-allowed":
          return this.setUpAllowed(upAllowedOf(frame));
        case "up-res":
        case "up-res-end":
        case "up-res-error":
        case "up-credit":
          return this.fromHubUp(frame);
        case "taken":
          return this.taken(ws, frame.sessions);
        case "snoozes":
          // Only the hub that proved its identity on this sealed link, once
          // it welcomed this machine and named the capability
          if (
            seal &&
            this.marks &&
            this.state.status === "linked" &&
            this.hubProven &&
            this.hubCaps.has(CAP_MARKS)
          )
            this.hubSnoozes(frame.list);
          return;
        case "welcome":
          this.attempt = 0;
          this.agents =
            frame.status === "approved" && typeof frame.agents === "boolean"
              ? frame.agents
              : null;
          this.agentsRaw =
            frame.status === "approved" &&
            frame.agents === true &&
            frame.agentsRaw === true;
          this.hubCaps = new Set(
            frame.status === "approved" && Array.isArray(frame.caps)
              ? frame.caps.filter((c) => typeof c === "string")
              : []
          );
          this.setSim(
            frame.status === "approved" ? frame.sim : undefined,
            !!seal
          );
          this.setBrowser(
            frame.status === "approved" ? frame.browser : undefined,
            !!seal
          );
          this.setCommands(
            frame.status === "approved" &&
              frame.agents === true &&
              frame.commands === true
          );
          this.marks =
            frame.status === "approved" &&
            seal !== null &&
            this.hubProven &&
            this.hubCaps.has(CAP_MARKS);
          // A hub that can't keep the list current leaves none behind
          if (frame.status === "approved" && !this.marks) this.hubSnoozes([]);
          this.upNext = 1;
          this.takenSeen = false;
          // Only the hub that proved the pinned key, inside the sealed link
          if (seal && provenKey) {
            this.hubSaid(provenKey, frame.identity);
            if (this.pinStage) send({ t: "pin", stage: this.pinStage });
          }
          this.setUpAllowed(
            frame.status === "approved" ? upAllowedOf(frame.up) : null
          );
          return this.setState(
            frame.status === "approved"
              ? {
                  status: "linked",
                  machineId: frame.machineId,
                  hubSha: frame.sha,
                }
              : { status: "pending", code: frame.code }
          );
        case "refused":
          // The hub's words, never this machine's own (lib/link/hub-pin.ts)
          refused = hubsReason(frame.reason, hubChecked);
          if (hubChecked && frame.reason === "removed") {
            removed = true;
            // Removed by its proven hub: the command runs it asked for stop
            // too (only a proven, sealed hub's word counts: setCommands)
            if (seal) this.setCommands(false);
            // And the owner's snoozes it gave end with it
            if (seal && this.hubProven) this.hubSnoozes([]);
          }
          return;
        case "ping":
          return send({ t: "pong" });
        case "req":
          return this.request(ws, frame);
        case "req-end":
          this.requests.get(frame.id)?.end();
          return;
        case "abort":
          this.requests.get(frame.id)?.destroy();
          this.requests.delete(frame.id);
          return;
        case "ws":
          return this.socket(ws, frame);
        case "ws-msg":
          return this.toLocalSocket(frame.id, frame.data, false);
        case "ws-close": {
          const local = this.sockets.get(frame.id);
          this.sockets.delete(frame.id);
          local?.close(closeCode(frame.code));
          return;
        }
        case "pulls-ask":
          // Only the hub that proved its identity on this sealed link, once
          // it welcomed this machine and named the capability
          if (
            seal &&
            this.hubProven &&
            this.hubCaps.has(CAP_PULLS) &&
            this.state.status === "linked" &&
            Number.isInteger(frame.id) &&
            frame.id >= 1 &&
            frame.id <= 2 ** 31 - 1
          )
            this.pullsAsk(ws, frame.id);
          return;
      }
    });

    ws.on("close", (code) => {
      if (this.quiet) clearTimeout(this.quiet);
      if (this.ws === ws) this.ws = null;
      this.agents = null;
      this.agentsRaw = false;
      this.setSim(undefined, false);
      this.setBrowser(undefined, false);
      // Runs going on here carry on: only the hub's own word stops them
      this.commands = false;
      this.hubCaps = new Set();
      // The hub's snoozes stay: each lapses by itself at its time
      this.marks = false;
      this.takenSeen = false;
      this.hubProven = false;
      this.pinStage = null;
      this.pinFrom = null;
      this.dropAll();
      if (this.upAllowed) this.setUpAllowed(null);
      if (this.stopped) return;
      if (distrusted !== null) {
        // Loud, and tried again slowly: the real hub may be back next time
        this.setState({ status: "refused", reason: distrusted });
        return this.again(true);
      }
      if (tampered) {
        this.setState({ status: "offline", reason: "tampered" });
        return this.again();
      }
      // Only the hub that passed its challenge can say "removed": on a
      // sealed link in a sealed frame, as a close code can be anyone's
      if (code === 4403 && (seal ? removed : hubChecked)) {
        // Removed on the hub: stop for good until it's added again
        this.stopped = true;
        return this.setState({ status: "refused", reason: "removed" });
      }
      if (refused !== null) {
        this.setState({ status: "refused", reason: refused });
        return this.again(true);
      }
      if (this.state.status !== "signin") {
        this.setState({ status: "offline", reason: "disconnected" });
      }
      this.again(this.state.status === "signin");
    });
    ws.on("error", () => {
      // "close" follows; nothing else to do
    });
  }

  /** The latest pull requests ask waiting for an answer, and whether one is being worked out */
  private pullsWanted: number | null = null;
  private pullsBusy = false;

  /**
   * Answers the hub's pull requests ask: one at a time, and only the latest
   * ask; sent only on the same open socket it came on
   */
  private pullsAsk(ws: WebSocket, id: number): void {
    this.pullsWanted = id;
    const compute = this.options.onPullsAsk;
    if (this.pullsBusy || !compute) return;
    this.pullsBusy = true;
    void (async () => {
      while (this.pullsWanted !== null) {
        const want = this.pullsWanted;
        this.pullsWanted = null;
        let answer: unknown = null;
        try {
          answer = await compute();
        } catch (error) {
          console.error("[link] the pull requests answer:", error);
        }
        // A newer ask came while this one ran: answer that one instead
        if (this.pullsWanted !== null) continue;
        if (
          this.ws !== ws ||
          ws.readyState !== WebSocket.OPEN ||
          !answer ||
          typeof answer !== "object"
        )
          continue;
        const a = answer as { repos?: unknown; chats?: unknown };
        const frame: MachineFrame = {
          t: "pulls-repos",
          id: want,
          v: 1,
          repos: Array.isArray(a.repos) ? a.repos : [],
          chats: Array.isArray(a.chats) ? a.chats : [],
        };
        ws.send(JSON.stringify(frame));
      }
    })().finally(() => {
      this.pullsBusy = false;
    });
  }

  private hubSnoozes(list: unknown): void {
    try {
      this.options.onHubSnoozes?.(list);
    } catch (error) {
      console.error("[link] the hub's snoozes:", error);
    }
  }

  /**
   * The hub's word on command runs (lib/commands). Taken only from a hub
   * that proved its identity on this sealed link and named CAP_COMMANDS; such
   * a hub saying no stops what runs
   */
  private setCommands(said: boolean): void {
    const able = this.hubProven && this.hubCaps.has(CAP_COMMANDS);
    this.commands = able && said;
    if (able && !said) {
      try {
        this.options.onCommandsOff?.();
      } catch (error) {
        console.error("[link] stopping command runs:", error);
      }
    }
  }
  /**
   * The hub's word on the simulator here (lib/sim). Taken only on a sealed
   * link from a hub that proved its identity and named CAP_SIM; anything
   * else is no word at all, and forwarded simulator calls are refused
   */
  private setSim(raw: unknown, sealed: boolean): void {
    const able = sealed && this.hubProven && this.hubCaps.has(CAP_SIM);
    const next = able ? parseSimWord(raw) : null;
    if (sameSimWord(next, this.sim)) return;
    this.sim = next;
    try {
      this.options.onSimWord?.(next);
    } catch (error) {
      console.error("[link] the simulator word:", error);
    }
  }

  /**
   * The hub's word on this machine's chats using its browser (lib/browser).
   * Taken only on a sealed link from a hub that proved its identity and
   * named CAP_BROWSER; anything else is off
   */
  private setBrowser(raw: unknown, sealed: boolean): void {
    const next = browserWordOf(raw, {
      sealed,
      proven: this.hubProven,
      named: this.hubCaps.has(CAP_BROWSER),
    });
    if (next === this.browser) return;
    this.browser = next;
    try {
      this.options.onBrowserWord?.(next);
    } catch (error) {
      console.error("[link] the browser word:", error);
    }
  }

  /**
   * What a proven hub said about its identity in its sealed welcome: from
   * when it asks machines to insist on its key, and whether that is now
   */
  private hubSaid(publicKey: string, identity: unknown): void {
    if (!identity || typeof identity !== "object") return;
    const { enforce, from } = identity as { enforce?: unknown; from?: unknown };
    this.pinFrom =
      typeof from === "number" && Number.isFinite(from) ? from : null;
    if (enforce !== true || this.pinStage !== "remembered") return;
    try {
      if (this.options.onHubEnforce?.(publicKey)) this.pinStage = "enforced";
    } catch (error) {
      // Still remembered: the hub asks again on the next connection
      console.error(
        "[link] couldn't save that this machine now insists on the hub's identity:",
        (error as Error).message
      );
    }
  }

  /** Pauses what the hub continued, then says what it did */
  private taken(ws: WebSocket, sessions: unknown): void {
    if (this.state.status !== "linked") return;
    const list = Array.isArray(sessions) ? (sessions as TakenSession[]) : [];
    const done = this.options.onTaken?.(list) ?? Promise.resolve([]);
    this.takenSeen = true;
    done.then(
      (results) => {
        if (this.ws === ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ t: "taken-ack", results } as MachineFrame));
        }
      },
      (error) => console.error("[link] pausing what the hub took:", error)
    );
  }

  private dropAll(): void {
    for (const request of this.requests.values()) request.destroy();
    this.requests.clear();
    for (const socket of this.sockets.values()) socket.terminate();
    this.sockets.clear();
    for (const call of [...this.ups.values()]) {
      call.reject(new UpUnavailable("link_dropped"));
    }
  }

  /** What this machine's server sees: a same-site call on the hub's host */
  private localHeaders(
    headers: Headers,
    user: boolean,
    own = false,
    limited = false
  ): http.OutgoingHttpHeaders {
    let out: http.OutgoingHttpHeaders = {};
    for (const [name, value] of Object.entries(headers ?? {})) {
      const key = name.toLowerCase();
      if (value === undefined || key === "cookie" || key === "host") continue;
      if (key.startsWith("x-forwarded-") || key === "x-real-ip") continue;
      // Only this client says a call is the hub's own
      if (key.startsWith("x-agentos-link")) continue;
      out[key] = value;
    }
    if (limited) out = markAgent(out);
    out.host = this.hub.host;
    // Tells this machine's server the call came down the link, not from a
    // page that pointed the hub's name at 127.0.0.1 (lib/edge-trust.ts)
    out[LINK_LOCAL_HEADER] = linkLocalMark();
    if (user) out.cookie = this.options.userCookie();
    if (own && this.options.linkProof) {
      out[LINK_PROOF_HEADER] = this.options.linkProof();
      out[LINK_MACHINE_HEADER] = HUB_PEER;
    }
    return out;
  }

  private forwardAllowed(): ForwardAllowed {
    return {
      agents: this.agents,
      raw: this.agentsRaw,
      hubLists: this.hubCaps.has(CAP_AGENT_LIST),
    };
  }

  private request(ws: WebSocket, frame: Extract<HubFrame, { t: "req" }>): void {
    const { id } = frame;
    const send = (out: MachineFrame) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(out));
    };
    if (!isForwardablePath(frame.path)) {
      return send({ t: "res-error", id, message: "path not allowed" });
    }
    const as = forwardedAs(frame, this.forwardAllowed());
    if (as.kind === "refused") {
      const body = Buffer.from(
        JSON.stringify(
          as.code === "machine_agents_off" ? AGENTS_OFF_HERE : AGENT_LIMITED
        )
      );
      send({
        t: "res",
        id,
        status: 403,
        headers: {
          "content-type": "application/json",
          "cache-control": "no-store",
          "content-length": String(body.length),
        },
      });
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(encodeBinary(id, BIN_BODY, body));
      }
      return send({ t: "res-end", id });
    }
    const request = http.request(
      {
        host: "127.0.0.1",
        port: this.options.localPort,
        // Never a reused connection: one this server just closed resets
        agent: LOCAL_AGENT,
        method: frame.method,
        path: as.path,
        headers: this.localHeaders(
          frame.headers,
          frame.user === true,
          frame.own === true && as.kind === "as-is",
          as.kind === "limited"
        ),
      },
      (response) => {
        send({
          t: "res",
          id,
          status: response.statusCode ?? 502,
          headers: response.headers,
        });
        response.on("data", (chunk: Buffer) => {
          if (ws.readyState !== WebSocket.OPEN) return;
          ws.send(encodeBinary(id, BIN_BODY, chunk));
          // A large body waits for the link, so pings still get through
          if (ws.bufferedAmount > BUFFER_HIGH) {
            response.pause();
            const drain = setInterval(() => {
              if (
                ws.readyState !== WebSocket.OPEN ||
                ws.bufferedAmount < BUFFER_HIGH / 4
              ) {
                clearInterval(drain);
                response.resume();
              }
            }, 50);
          }
        });
        response.on("end", () => {
          this.requests.delete(id);
          send({ t: "res-end", id });
        });
        response.on("error", () => {
          if (this.requests.delete(id)) {
            send({ t: "res-error", id, message: "response failed" });
          }
        });
      }
    );
    request.on("error", (error) => {
      if (this.requests.delete(id)) {
        send({ t: "res-error", id, message: error.message });
      }
    });
    this.requests.set(id, request);
  }

  private fromHubBinary(frame: Buffer): void {
    const decoded = decodeBinary(frame);
    if (!decoded) return;
    if (decoded.kind === BIN_UP) {
      const call = this.ups.get(decoded.id);
      if (call && call.status !== null) call.chunks.push(decoded.data);
    } else if (decoded.kind === BIN_BODY) {
      this.requests.get(decoded.id)?.write(decoded.data);
    } else if (decoded.kind === BIN_WS) {
      this.toLocalSocket(decoded.id, decoded.data, true);
    }
  }

  private toLocalSocket(
    id: number,
    data: string | Buffer,
    binary: boolean
  ): void {
    const local = this.sockets.get(id);
    if (local?.readyState === WebSocket.OPEN) local.send(data, { binary });
  }

  private socket(ws: WebSocket, frame: Extract<HubFrame, { t: "ws" }>): void {
    const { id } = frame;
    const send = (out: MachineFrame) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(out));
    };
    if (!isForwardablePath(frame.path)) return send({ t: "ws-close", id });
    const as = forwardedAs(frame, this.forwardAllowed(), true);
    if (as.kind !== "as-is") {
      return send({ t: "ws-close", id, code: 4403 });
    }
    const local = new WebSocket(
      `ws://127.0.0.1:${this.options.localPort}${frame.path}`,
      { headers: this.localHeaders(frame.headers, frame.user === true) }
    );
    this.sockets.set(id, local);
    local.on("open", () => send({ t: "ws-open", id }));
    local.on("message", (data, isBinary) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const out = isBinary
        ? encodeBinary(id, BIN_WS, bytes(data))
        : JSON.stringify({ t: "ws-msg", id, data: text(data) });
      // Past the link's frame limit the hub would drop the whole link:
      // only this socket closes instead
      if (Buffer.byteLength(out) > LINK_MAX_FRAME) {
        local.close(1009, "message too big");
        return;
      }
      ws.send(out);
    });
    local.on("close", (code) => {
      if (this.sockets.delete(id)) send({ t: "ws-close", id, code });
    });
    local.on("error", () => local.terminate());
  }
}
