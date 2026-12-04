/**
 * The one way out of a chat's browser: a small HTTP proxy on 127.0.0.1,
 * its own per browser, that Chrome must use for everything (loopback too:
 * "--proxy-bypass-list=<-loopback>"). Each connection is checked with the
 * chat's URL policy, the host is resolved here, every address it gives is
 * checked, and the proxy connects to the address it checked, so a name
 * that answers differently the second time (DNS rebinding) never gets in.
 * Plain http, CONNECT (https and wss) and plain ws upgrades. Server only.
 */

import http from "node:http";
import net from "node:net";
import dns from "node:dns";
import type { Duplex } from "node:stream";
import { bareHost, checkResolved, type UrlDecision } from "./policy";

export type Resolver = (host: string) => Promise<string[]>;

export const systemResolver: Resolver = async (host) => {
  const h = bareHost(host);
  if (net.isIP(h)) return [h];
  const found = await dns.promises.lookup(h, { all: true, verbatim: true });
  return found.map((f) => f.address);
};

export interface Egress {
  port: number;
  close(): void;
}

export interface EgressOptions {
  /** The policy for one URL (the chat's, as it is now) */
  decide: (url: string) => UrlDecision;
  resolve?: Resolver;
  /** A request refused: its host and why, for the owner's list */
  onBlocked?: (host: string, code: string) => void;
}

const HOP_HEADERS = new Set([
  "proxy-connection",
  "proxy-authorization",
  "connection",
  "keep-alive",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/** host:port of a CONNECT line, as a URL the policy can read */
export function connectUrl(authority: string): string | null {
  const m = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+):(\d{1,5})$/i.exec(authority.trim());
  if (!m) return null;
  const port = Number(m[2]);
  if (port < 1 || port > 65535) return null;
  // CONNECT carries TLS (https, wss) on any port; the policy reads the host
  // and port, so https is the honest scheme for it
  return `https://${m[1]}:${port}/`;
}

async function admit(
  url: string,
  opts: EgressOptions
): Promise<{ address: string; port: number } | { refused: string }> {
  const decision = opts.decide(url);
  if (!decision.ok) {
    opts.onBlocked?.(decision.host ?? "", decision.code);
    return { refused: decision.code };
  }
  let addresses: string[];
  try {
    addresses = await (opts.resolve ?? systemResolver)(decision.host);
  } catch {
    return { refused: "nav_failed" };
  }
  const resolved = checkResolved(decision, addresses);
  if (!resolved.ok) {
    opts.onBlocked?.(decision.host, resolved.code);
    return { refused: resolved.code };
  }
  return { address: resolved.address, port: decision.port };
}

function refuse(socket: Duplex, status = 403) {
  try {
    socket.end(
      `HTTP/1.1 ${status} ${status === 403 ? "Forbidden" : "Bad Gateway"}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`
    );
  } catch {
    socket.destroy();
  }
}

export function startEgress(opts: EgressOptions): Promise<Egress> {
  const sockets = new Set<Duplex>();
  const track = (s: Duplex) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
    s.on("error", () => s.destroy());
  };

  const server = http.createServer(async (req, res) => {
    track(req.socket);
    const target = req.url ?? "";
    if (!/^http:\/\//i.test(target)) {
      res.writeHead(400).end();
      return;
    }
    const ok = await admit(target, opts);
    if ("refused" in ok) {
      res.writeHead(403, { "Content-Length": "0" }).end();
      return;
    }
    const url = new URL(target);
    const headers: http.OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(req.headers))
      if (!HOP_HEADERS.has(k.toLowerCase())) headers[k] = v;
    headers.host = url.host;
    const upstream = http.request(
      {
        host: ok.address,
        port: ok.port,
        method: req.method,
        path: `${url.pathname}${url.search}`,
        // An address, so nothing resolves the name again
        headers,
      },
      (up) => {
        const out: http.OutgoingHttpHeaders = {};
        for (const [k, v] of Object.entries(up.headers))
          if (!HOP_HEADERS.has(k.toLowerCase())) out[k] = v;
        res.writeHead(up.statusCode ?? 502, out);
        up.pipe(res);
      }
    );
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502, { "Content-Length": "0" });
      res.end();
    });
    req.pipe(upstream);
  });

  server.on("connect", async (req, socket: Duplex, head: Buffer) => {
    track(socket);
    const url = connectUrl(req.url ?? "");
    if (!url) return refuse(socket, 400);
    const ok = await admit(url, opts);
    if ("refused" in ok) return refuse(socket);
    const upstream = net.connect({ host: ok.address, port: ok.port });
    track(upstream);
    upstream.once("connect", () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.once("error", () => refuse(socket, 502));
  });

  // Plain ws:// through the proxy: an absolute URL with Upgrade
  server.on("upgrade", async (req, socket: Duplex, head: Buffer) => {
    track(socket);
    const target = req.url ?? "";
    if (!/^http:\/\//i.test(target)) return refuse(socket, 400);
    const ok = await admit(target, opts);
    if ("refused" in ok) return refuse(socket);
    const url = new URL(target);
    const upstream = net.connect({ host: ok.address, port: ok.port });
    track(upstream);
    upstream.once("connect", () => {
      const lines = [`${req.method} ${url.pathname}${url.search} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const k = req.rawHeaders[i];
        if (/^proxy-/i.test(k)) continue;
        lines.push(
          `${k}: ${k.toLowerCase() === "host" ? url.host : req.rawHeaders[i + 1]}`
        );
      }
      upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.once("error", () => refuse(socket, 502));
  });

  server.on("clientError", (_e, socket) => socket.destroy());

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({
        port,
        close: () => {
          for (const s of sockets) s.destroy();
          server.close();
        },
      });
    });
  });
}
