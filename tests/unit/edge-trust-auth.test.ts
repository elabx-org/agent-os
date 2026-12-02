import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";

// Sign-in on (fake provider; nothing is fetched), in its own process since
// lib/auth.ts caches its config. Not a linked machine.
process.env.AGENT_OS_HOME = mkdtempSync(
  path.join(tmpdir(), "agentos-edge-auth-")
);
process.env.OIDC_ISSUER = "https://auth.invalid";
process.env.OIDC_CLIENT_ID = "agent-os";
process.env.OIDC_CLIENT_SECRET = "test";
process.env.AGENT_OS_PUBLIC_URL = "https://agent.example.com";
process.env.AUTH_SECRET = "x".repeat(32);
delete process.env.AGENTOS_HOSTS;

import { deny, isAllowed, isSameOrigin } from "../../lib/auth";

function req(
  address: string,
  headers: Record<string, string>
): IncomingMessage {
  return {
    method: "GET",
    url: "/api/sessions",
    headers,
    socket: { remoteAddress: address },
  } as unknown as IncomingMessage;
}

test("the watchdog, MCP server and CLI on loopback still need no sign-in", () => {
  assert.ok(
    isAllowed(req("127.0.0.1", { host: "localhost:3011" }), "/api/sessions")
  );
  assert.ok(isAllowed(req("::1", { host: "[::1]:3011" }), "/"));
  assert.ok(
    isAllowed(
      req("::ffff:127.0.0.1", { host: "127.0.0.1:3011" }),
      "/ws/terminal"
    )
  );
});

test("a rebinding page on loopback falls through to sign-in, not loopback trust", () => {
  const r = req("127.0.0.1", { host: "evil.example:3011" });
  assert.equal(isAllowed(r, "/api/sessions"), false);
  // Public paths stay public, as for anyone
  assert.ok(isAllowed(r, "/auth/login"));
  // Normal sign-in answer, not the no-sign-in 421
  let status = 0;
  deny(r, {
    writeHead: (s: number) => {
      status = s;
    },
    end: () => {},
  } as unknown as ServerResponse);
  assert.equal(status, 401);
});

test("through the reverse proxy: a session is needed, as before", () => {
  const proxied = req("172.18.0.5", {
    host: "agent.example.com",
    "x-forwarded-for": "203.0.113.9",
  });
  assert.equal(isAllowed(proxied, "/api/sessions"), false);
  assert.equal(
    isAllowed(
      req("127.0.0.1", {
        host: "localhost:3011",
        "x-forwarded-for": "1.2.3.4",
      }),
      "/api/sessions"
    ),
    false
  );
});

test("a cross-site Origin can't ride loopback trust onto a socket", () => {
  const own = { host: "127.0.0.1:3011" };
  assert.ok(isSameOrigin(req("127.0.0.1", own)));
  assert.ok(
    !isSameOrigin(req("127.0.0.1", { ...own, origin: "https://evil.example" }))
  );
  assert.ok(
    isSameOrigin(
      req("172.18.0.5", {
        host: "agent.example.com",
        "x-forwarded-host": "agent.example.com",
        origin: "https://agent.example.com",
      })
    )
  );
});
