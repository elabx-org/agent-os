/**
 * /ws/sim on the Mac: the live picture for the owner's own page, and the
 * owner's touches and keys back. server.ts hands the upgrade here after its
 * sign-in, same-origin and origin-gate checks. The guards, in this order:
 *   1. this server can run a simulator (a Mac, or the rig's fake): else 404
 *   2. exactly /ws/sim?device=<UDID>[&machine=hub]: else 400
 *   3. the owner's page: no agent marker and this boot's user cookie
 *      (down the link the machine adds it only when the hub's requireUser
 *      passed): else 403
 *   4. the simulator is on for this caller (lib/sim/gate.ts): else 404
 * Then the socket opens, and the device must be booted on this Mac, under
 * the viewer limits, and say hello within 5 s. Every message after that is
 * checked (lib/sim/protocol.ts); anything malformed closes it with 4400.
 * No WebSocketServer exists until the first upgrade that passes 1 to 4.
 */
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket, type RawData } from "ws";
import { hasUserCookie } from "../user-proof";
import { simOnFor, simSettingsHere, viaLink } from "./gate";
import { simPlatform } from "./platform";
import {
  HELLO_WAIT_MS,
  SIM_CLOSE,
  SIM_TEXT,
  SIM_WS_PATH,
  UDID_RE,
  VIEWERS_MAX,
  VIEWER_TEXT_MAX,
  parseTouch,
  parseViewerMsg,
  type ServerMsg,
} from "./protocol";
import { liveCount, sessionFor, sweepStarted, thisMacName } from "./sessions";
import { listDevices, type ListedDevice } from "./simctl";
import type { SimSession, ViewerSocket } from "./session";

const shared = globalThis as typeof globalThis & {
  __agentosSimWss?: WebSocketServer;
};

const plain = (status: string, body = "") =>
  `HTTP/1.1 ${status}\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`;

function refuse(socket: Duplex, status: string, body = ""): true {
  socket.write(plain(status, body));
  socket.destroy();
  return true;
}

/** Pure: the device a socket asks for, or null when the path or query is off */
export function simTarget(url: string | undefined): string | null {
  let u: URL;
  try {
    u = new URL(url ?? "", "http://x");
  } catch {
    return null;
  }
  if (u.pathname !== SIM_WS_PATH) return null;
  const keys = [...u.searchParams.keys()];
  if (keys.some((k) => k !== "device" && k !== "machine")) return null;
  if (u.searchParams.getAll("device").length !== 1) return null;
  const machine = u.searchParams.getAll("machine");
  if (machine.length > 1 || (machine.length === 1 && machine[0] !== "hub"))
    return null;
  const device = u.searchParams.get("device")!;
  return UDID_RE.test(device) ? device : null;
}

function headersOf(req: IncomingMessage): Headers {
  const h = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    h.set(
      name,
      Array.isArray(value) ? value.join(name === "cookie" ? "; " : ", ") : value
    );
  }
  return h;
}

/** Guards 1 to 4, before any socket exists: why not, or null */
export function simUpgradeRefusal(
  req: IncomingMessage
): { status: string; body: string } | null {
  if (!simPlatform()) return { status: "404 Not Found", body: "" };
  if (!simTarget(req.url))
    return {
      status: "400 Bad Request",
      body: JSON.stringify({ error: "bad_request" }),
    };
  const headers = headersOf(req);
  if (
    headers.get("x-agentos-origin")?.toLowerCase() === "agent" ||
    !hasUserCookie(new Request("http://sim/", { headers }))
  )
    return {
      status: "403 Forbidden",
      body: JSON.stringify({ error: "user_only" }),
    };
  if (!simOnFor(viaLink(req.headers as Record<string, unknown>)))
    return {
      status: "404 Not Found",
      body: JSON.stringify({ error: "sim_off" }),
    };
  return null;
}

/** server.ts: a /ws/sim upgrade */
export function simUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer
): void {
  const why = simUpgradeRefusal(req);
  if (why) {
    refuse(socket, why.status, why.body);
    return;
  }
  shared.__agentosSimWss ??= new WebSocketServer({
    noServer: true,
    maxPayload: 4096,
    perMessageDeflate: false,
  });
  const wss = shared.__agentosSimWss;
  const udid = simTarget(req.url)!;
  const via = viaLink(req.headers as Record<string, unknown>)
    ? "link"
    : "local";
  wss.handleUpgrade(req, socket, head, (ws) => {
    void accept(ws, udid, via);
  });
}

const RATE = 300;
const BURST = 120;
const FLOOD = 1000;
const FLOOD_MS = 2000;

/** A token bucket, plus the flood rule: over 1000 a second for 2 s closes it */
export class Rate {
  private tokens = BURST;
  private last: number;
  private windowStart: number;
  private windowCount = 0;
  private lastOver = false;
  constructor(now: number) {
    this.last = now;
    this.windowStart = now;
  }
  /** "ok", "drop" (over the rate), or "flood" (two seconds over 1000 a second: close it) */
  take(now: number): "ok" | "drop" | "flood" {
    this.tokens = Math.min(
      BURST,
      this.tokens + ((now - this.last) * RATE) / 1000
    );
    this.last = now;
    if (now - this.windowStart >= 1000) {
      this.lastOver = this.windowCount > FLOOD && now - this.windowStart < 2000;
      this.windowStart = now;
      this.windowCount = 0;
    }
    this.windowCount++;
    if (this.lastOver && this.windowCount > FLOOD) return "flood";
    if (this.tokens < 1) return "drop";
    this.tokens -= 1;
    return "ok";
  }
}

function sendError(
  ws: WebSocket,
  code: ServerMsg & { t: "error" },
  close: number
): void {
  try {
    ws.send(JSON.stringify(code));
  } catch {
    // closing anyway
  }
  ws.close(close);
}

async function accept(
  ws: WebSocket,
  udid: string,
  via: "link" | "local"
): Promise<void> {
  const queue: { data: RawData; binary: boolean }[] = [];
  let ready = false;
  let closed = false;
  let session: SimSession | null = null;
  let viewerId: string | null = null;
  ws.on("message", (data, binary) => {
    if (!ready) {
      if (queue.length < 8) queue.push({ data, binary });
      return;
    }
    handle(data, binary);
  });
  ws.on("close", () => {
    closed = true;
    if (session && viewerId) session.removeViewer(viewerId, adapter);
  });
  ws.on("error", () => ws.terminate());

  const mac = thisMacName();
  let device: ListedDevice | undefined;
  try {
    device = (await listDevices()).find((d) => d.udid === udid);
  } catch {
    device = undefined;
  }
  if (closed) return;
  if (!device || device.state !== "booted") {
    return sendError(
      ws,
      {
        t: "error",
        code: "not_booted",
        text: SIM_TEXT.notBooted(device?.name ?? "This simulator", mac),
      },
      SIM_CLOSE.gone
    );
  }
  sweepStarted();
  const most = simSettingsHere().most;
  session = sessionFor(device);
  if (session.viewerCount === 0 && liveCount(udid) >= most) {
    session = null;
    return sendError(
      ws,
      { t: "error", code: "most", text: SIM_TEXT.mostLive(mac, most) },
      SIM_CLOSE.full
    );
  }
  const adapter: ViewerSocket = {
    send: (data) => {
      if (ws.readyState !== ws.OPEN) return;
      if (typeof data === "string") ws.send(data);
      else ws.send(data, { binary: true });
    },
    close: (code) => ws.close(code),
  };
  const rate = new Rate(Date.now());
  const helloTimer = setTimeout(() => {
    if (!viewerId)
      sendError(
        ws,
        { t: "error", code: "bad", text: SIM_TEXT.bad },
        SIM_CLOSE.bad
      );
  }, HELLO_WAIT_MS);
  const bad = () => {
    clearTimeout(helloTimer);
    sendError(
      ws,
      { t: "error", code: "bad", text: SIM_TEXT.bad },
      SIM_CLOSE.bad
    );
  };

  function handle(data: RawData, binary: boolean): void {
    if (closed || !session) return;
    const bytes = Buffer.isBuffer(data)
      ? data
      : Array.isArray(data)
        ? Buffer.concat(data)
        : Buffer.from(data as ArrayBuffer);
    if (binary) {
      if (!viewerId) return bad();
      const touch = parseTouch(
        new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length)
      );
      if (!touch) return bad();
      const r = rate.take(Date.now());
      if (r === "flood")
        return sendError(
          ws,
          { t: "error", code: "rate", text: SIM_TEXT.rate },
          SIM_CLOSE.rate
        );
      // Over the rate: a move is dropped (the next one carries the finger on)
      if (r === "drop" && touch.phase === "move") return;
      session.onTouch(viewerId, touch);
      return;
    }
    if (bytes.length > VIEWER_TEXT_MAX) return bad();
    const msg = parseViewerMsg(bytes.toString("utf8"), {
      buttons: session.buttons(),
    });
    if (!msg) return bad();
    if (msg.t === "hello") {
      if (viewerId) return bad();
      if (
        session.viewerCount >= VIEWERS_MAX &&
        !session.hasViewer(msg.viewer)
      ) {
        clearTimeout(helloTimer);
        return sendError(
          ws,
          { t: "error", code: "full", text: SIM_TEXT.tooManyViewers },
          SIM_CLOSE.full
        );
      }
      clearTimeout(helloTimer);
      viewerId = msg.viewer;
      session.addViewer(adapter, msg, via);
      return;
    }
    if (!viewerId) return bad();
    const r = rate.take(Date.now());
    if (r === "flood")
      return sendError(
        ws,
        { t: "error", code: "rate", text: SIM_TEXT.rate },
        SIM_CLOSE.rate
      );
    if (r === "drop" && msg.t !== "ack") return;
    session.onMessage(viewerId, msg);
  }

  ready = true;
  for (const m of queue.splice(0)) handle(m.data, m.binary);
}

/** Tests: whether the socket server exists yet */
export function simWssExists(): boolean {
  return !!shared.__agentosSimWss;
}
