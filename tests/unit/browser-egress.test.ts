/**
 * The one way out of a chat's browser (lib/browser/egress.ts): plain http
 * and CONNECT through it, checked by the chat's policy and by the
 * addresses DNS gives, connecting only to the address it checked.
 */
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { connectUrl, startEgress } from "../../lib/browser/egress";
import { fakeResolver } from "../../lib/browser/fake";
import { checkUrl, type PolicyContext } from "../../lib/browser/policy";

async function devServer() {
  const server = http.createServer((req, res) => {
    res.setHeader("x-saw-host", req.headers.host ?? "");
    res.setHeader(
      "x-saw-proxy-auth",
      String(!!req.headers["proxy-authorization"])
    );
    res.end(`hello ${req.url}`);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { server, port: (server.address() as AddressInfo).port };
}

function viaProxy(
  proxyPort: number,
  url: string,
  headers: Record<string, string> = {}
) {
  return new Promise<{
    status: number;
    body: string;
    headers: http.IncomingHttpHeaders;
  }>((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port: proxyPort, method: "GET", path: url, headers },
      (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, body, headers: res.headers })
        );
      }
    );
    req.on("error", reject);
    req.end();
  });
}

function connect(proxyPort: number, authority: string) {
  return new Promise<{ line: string; socket: net.Socket }>(
    (resolve, reject) => {
      const socket = net.connect(proxyPort, "127.0.0.1", () =>
        socket.write(
          `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`
        )
      );
      let text = "";
      const onData = (c: Buffer) => {
        text += c.toString();
        if (text.includes("\r\n\r\n")) {
          socket.off("data", onData);
          resolve({ line: text.split("\r\n")[0], socket });
        }
      };
      socket.on("data", onData);
      socket.on("error", reject);
    }
  );
}

test("CONNECT lines read as host and port, nothing else", () => {
  assert.equal(connectUrl("github.com:443"), "https://github.com:443/");
  assert.equal(connectUrl("[::1]:5173"), "https://[::1]:5173/");
  assert.equal(connectUrl("github.com"), null);
  assert.equal(connectUrl("github.com:0"), null);
  assert.equal(connectUrl("github.com:99999"), null);
  assert.equal(connectUrl("a b:443"), null);
  assert.equal(connectUrl("user@github.com:443"), null);
});

test("through the proxy: the chat's own server yes; other ports, metadata, rebinding no", async () => {
  const dev = await devServer();
  const other = await devServer();
  const blocked: string[] = [];
  const ctx: PolicyContext = {
    ownPorts: new Set([dev.port]),
    refusedPort: (p) => p === 3011,
    allow: [{ host: "evil.rebind.test", projectId: null, at: 0 }],
    projectId: "p1",
    once: new Set(),
  };
  const egress = await startEgress({
    decide: (url) => checkUrl(url, ctx),
    resolve: fakeResolver,
    onBlocked: (host, code) => blocked.push(`${host}:${code}`),
  });
  try {
    let r = await viaProxy(
      egress.port,
      `http://localhost:${dev.port}/runs?x=1`,
      {
        "Proxy-Authorization": "Basic eA==",
      }
    );
    assert.equal(r.status, 200);
    assert.equal(r.body, "hello /runs?x=1");
    assert.equal(r.headers["x-saw-host"], `localhost:${dev.port}`);
    assert.equal(r.headers["x-saw-proxy-auth"], "false");

    r = await viaProxy(egress.port, `http://localhost:${other.port}/`);
    assert.equal(r.status, 403);
    r = await viaProxy(egress.port, "http://169.254.169.254/latest/meta-data/");
    assert.equal(r.status, 403);
    r = await viaProxy(
      egress.port,
      "http://localhost:3011/api/browser/settings"
    );
    assert.equal(r.status, 403);
    // Listed, but DNS answers loopback: refused at the address
    r = await viaProxy(egress.port, `http://evil.rebind.test:${dev.port}/`);
    assert.equal(r.status, 403);
    // Not a proxy request at all
    r = await viaProxy(egress.port, "/relative");
    assert.equal(r.status, 400);

    let c = await connect(egress.port, `localhost:${dev.port}`);
    assert.match(c.line, / 200 /);
    // The tunnel reaches the dev server
    const reply = await new Promise<string>((resolve) => {
      let text = "";
      c.socket.on("data", (d) => {
        text += d.toString();
        if (text.includes("hello")) resolve(text);
      });
      c.socket.write(
        `GET /tunnel HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`
      );
    });
    assert.match(reply, /hello \/tunnel/);
    c.socket.destroy();

    for (const authority of [
      "169.254.169.254:443",
      "10.0.0.5:443",
      `127.0.0.1:${other.port}`,
      "evil.rebind.test:443",
      "github.com:443",
    ]) {
      c = await connect(egress.port, authority);
      assert.match(c.line, / 40[03] /, authority);
      c.socket.destroy();
    }
    assert.ok(blocked.some((b) => b.startsWith("169.254.169.254:")));
    assert.ok(blocked.some((b) => b === "github.com:asked"));
  } finally {
    egress.close();
    dev.server.close();
    other.server.close();
  }
});
