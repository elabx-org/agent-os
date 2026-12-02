import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";

// Sign-in off here (see edge-trust-auth.test.ts for on); a linked machine's
// link.json names its hub
process.env.AGENT_OS_HOME = mkdtempSync(path.join(tmpdir(), "agentos-edge-"));
for (const key of [
  "OIDC_ISSUER",
  "OIDC_CLIENT_ID",
  "OIDC_CLIENT_SECRET",
  "AGENT_OS_PUBLIC_URL",
  "AUTH_SECRET",
  "AGENTOS_HOSTS",
  "AGENTOS_TRUSTED_PROXIES",
]) {
  delete process.env[key];
}
writeFileSync(
  path.join(process.env.AGENT_OS_HOME, "link.json"),
  JSON.stringify({ hubUrl: "http://Hub.Local:3011", name: "Mac" })
);

import {
  canonicalPath,
  edgeTrust,
  hostnameOf,
  isLoopbackAddress,
  isLoopbackBind,
  isLoopbackName,
  isOwnHost,
  LINK_LOCAL_HEADER,
  linkLocalMark,
  linkMarked,
  parseHostList,
  parseTrustedProxies,
  proxyUser,
  proxyUserFrom,
  startDecision,
} from "../../lib/edge-trust";
import { deny, isAllowed, isSameOrigin } from "../../lib/auth";
import { issueUserProof, USER_PROOF_COOKIE } from "../../lib/user-proof";
import { upstreamRequestHeaders } from "../../lib/port-proxy-headers";

/** What this machine's link client adds to a call from the hub */
const link = () => ({ [LINK_LOCAL_HEADER]: linkLocalMark() });

function req(
  address: string,
  headers: Record<string, string>,
  method = "GET"
): IncomingMessage {
  return {
    method,
    url: "/",
    headers,
    socket: { remoteAddress: address },
  } as unknown as IncomingMessage;
}

describe("names", () => {
  test("hostnameOf drops the port and case", () => {
    assert.equal(hostnameOf("LocalHost:3011"), "localhost");
    assert.equal(hostnameOf("[::1]:3011"), "[::1]");
    assert.equal(hostnameOf("127.0.0.1"), "127.0.0.1");
  });

  test("loopback names: any port, nothing else", () => {
    for (const h of [
      "localhost",
      "localhost:3011",
      "127.0.0.1:39211",
      "[::1]:3011",
    ]) {
      assert.ok(isLoopbackName(h), h);
    }
    for (const h of [
      "evil.example",
      "127.0.0.1.evil.example",
      "localhost.evil.example:3011",
      "foo.localhost",
    ]) {
      assert.ok(!isLoopbackName(h), h);
    }
  });

  test("own hosts: loopback names, extras, and a missing Host (tools only)", () => {
    assert.ok(isOwnHost("localhost:3011", []));
    assert.ok(isOwnHost("hub.example.com:443", ["hub.example.com"]));
    assert.ok(!isOwnHost("evil.example:3011", ["hub.example.com"]));
    assert.ok(isOwnHost(undefined, []));
  });

  test("AGENTOS_HOSTS takes names, with or without scheme and port", () => {
    assert.deepEqual(parseHostList(" a.example , https://B.example:8443/x ,"), [
      "a.example",
      "b.example",
    ]);
  });

  test("loopback addresses", () => {
    for (const a of ["127.0.0.1", "127.0.0.2", "::1", "::ffff:127.0.0.1"]) {
      assert.ok(isLoopbackAddress(a), a);
    }
    for (const a of ["10.0.0.5", "::ffff:10.0.0.5", "", undefined]) {
      assert.ok(!isLoopbackAddress(a), String(a));
    }
  });
});

describe("edgeTrust (pure)", () => {
  const base = { extraHosts: ["hub.example.com"] };

  test("sign-in on: loopback by its own name, no proxy headers", () => {
    const t = (address: string, headers: Record<string, string>) =>
      edgeTrust({ ...base, signIn: true, address, headers });
    assert.equal(t("127.0.0.1", { host: "localhost:3011" }), "loopback");
    assert.equal(t("::1", {}), "loopback");
    // DNS rebinding: loopback, but the page's own name
    assert.equal(t("127.0.0.1", { host: "evil.example:3011" }), "sign_in");
    // Through a front door
    assert.equal(
      t("127.0.0.1", { host: "localhost:3011", "x-forwarded-for": "1.2.3.4" }),
      "sign_in"
    );
    assert.equal(
      t("127.0.0.1", { host: "localhost", forwarded: "for=x" }),
      "sign_in"
    );
    assert.equal(t("10.0.0.2", { host: "localhost:3011" }), "sign_in");
  });

  test("sign-in off: a loopback caller must name this server", () => {
    const t = (
      address: string,
      headers: Record<string, string>,
      hostVerified = false
    ) => edgeTrust({ ...base, signIn: false, address, headers, hostVerified });
    assert.equal(t("127.0.0.1", { host: "127.0.0.1:3011" }), "loopback");
    assert.equal(t("127.0.0.1", { host: "hub.example.com" }), "loopback");
    assert.equal(t("127.0.0.1", { host: "evil.example:3011" }), "foreign_host");
    // A port proxy port host, already matched to the configured base
    assert.equal(
      t("127.0.0.1", { host: "5173.preview.example" }, true),
      "loopback"
    );
    // Only reachable beyond loopback with the rig escape
    assert.equal(t("10.0.0.2", { host: "10.0.0.1:3011" }), "open");
  });

  test("a linked machine: the hub's exact name, and only with the link mark", () => {
    const t = (host: string, linkMarked: boolean) =>
      edgeTrust({
        signIn: false,
        address: "127.0.0.1",
        headers: { host },
        extraHosts: [],
        hubHost: "hub.local:3011",
        linkMarked,
      });
    assert.equal(t("hub.local:3011", true), "loopback");
    assert.equal(t("HUB.local:3011", true), "loopback");
    // Someone pointed the hub's LAN name at 127.0.0.1: no mark
    assert.equal(t("hub.local:3011", false), "foreign_host");
    // Another port on that name is never the link's
    assert.equal(t("hub.local:39211", true), "foreign_host");
    assert.equal(t("hub.local", true), "foreign_host");
  });
});

describe("the link mark", () => {
  test("only this boot's mark counts", () => {
    assert.ok(linkMarked(link()));
    assert.ok(!linkMarked({}));
    assert.ok(!linkMarked({ [LINK_LOCAL_HEADER]: "0".repeat(64) }));
    assert.ok(!linkMarked({ [LINK_LOCAL_HEADER]: "short" }));
  });

  test("never passed on to an app through the port proxy", () => {
    const out = upstreamRequestHeaders(
      [
        "Host",
        "localhost:3011",
        "X-AgentOS-Link-Local",
        linkLocalMark(),
        "X-AgentOS-Link-Proof",
        "p",
        "Accept",
        "*/*",
      ],
      {
        port: 5173,
        mode: "proxy",
        prefix: "/proxy/5173",
        publicHost: "agent.example.com",
        proto: "https",
        clientAddress: "127.0.0.1",
        strippedCookies: [],
      }
    );
    assert.equal(out["x-agentos-link-local"], undefined);
    assert.equal(out["x-agentos-link-proof"], undefined);
    assert.equal(out["accept"], "*/*");
  });
});

describe("canonicalPath", () => {
  test("plain paths pass as they are", () => {
    assert.equal(canonicalPath("/"), "/");
    assert.equal(canonicalPath(""), "/");
    assert.equal(canonicalPath(undefined), "/");
    assert.equal(canonicalPath("/ws/terminal?sessionId=a"), "/ws/terminal");
    assert.equal(canonicalPath("/api/x?next=/a/../b"), "/api/x");
    assert.equal(
      canonicalPath("/m/m_0123456789ab/api/x"),
      "/m/m_0123456789ab/api/x"
    );
    assert.equal(canonicalPath("/a%2Fb"), "/a%2Fb");
  });

  test("a path that climbs out of a public prefix is refused", () => {
    for (const raw of [
      "/auth/../m/m_0123456789ab/ws/terminal",
      "/_next/static/%2e%2e/%2e%2e/ws/terminal?machine=m_0123456789ab",
      "/_next/static/%2E%2E/%2E%2E/api/sessions",
      "/auth/./../ws/terminal",
      "/auth\\..\\ws/terminal",
      "//evil.example/m/m_0123456789ab/ws/terminal",
      "http://evil.example/ws/terminal",
      "*",
    ]) {
      assert.equal(canonicalPath(raw), null, raw);
    }
  });
});

describe("server checks with sign-in off", () => {
  test("isAllowed: tools, the Mac page and the hub's link calls pass", () => {
    assert.ok(
      isAllowed(req("127.0.0.1", { host: "localhost:3011" }), "/api/sessions")
    );
    assert.ok(isAllowed(req("127.0.0.1", { host: "127.0.0.1:39211" }), "/"));
    assert.ok(
      isAllowed(
        req("127.0.0.1", { host: "hub.local:3011", ...link() }),
        "/api/sessions"
      )
    );
  });

  test("isAllowed: the hub's name without the link mark is someone else", () => {
    assert.equal(
      isAllowed(req("127.0.0.1", { host: "hub.local:3011" }), "/api/sessions"),
      false
    );
    assert.equal(
      isAllowed(
        req("127.0.0.1", { host: "hub.local:39211", ...link() }),
        "/api/sessions"
      ),
      false
    );
  });

  test("isAllowed: a rebinding page is refused, with a plain 421", () => {
    const r = req("127.0.0.1", { host: "evil.example:3011" });
    assert.equal(isAllowed(r, "/api/sessions"), false);
    assert.equal(isAllowed(r, "/_next/static/x.js"), false);
    let status = 0;
    let body = "";
    deny(r, {
      writeHead: (s: number) => {
        status = s;
      },
      end: (b: string) => {
        body = b;
      },
    } as unknown as ServerResponse);
    assert.equal(status, 421);
    assert.match(body, /AGENTOS_HOSTS/);
  });

  test("isAllowed: a port host passes when the proxy matched it", () => {
    const r = req("127.0.0.1", { host: "5173.preview.example" });
    assert.equal(isAllowed(r, "/"), false);
    assert.ok(isAllowed(r, "/", { hostVerified: true }));
  });

  test("isSameOrigin: checked even with sign-in off", () => {
    const own = { host: "127.0.0.1:3011" };
    assert.ok(isSameOrigin(req("127.0.0.1", own)));
    assert.ok(
      isSameOrigin(
        req("127.0.0.1", { ...own, origin: "http://127.0.0.1:3011" })
      )
    );
    assert.ok(
      !isSameOrigin(
        req("127.0.0.1", { ...own, origin: "https://evil.example" })
      )
    );
    assert.ok(!isSameOrigin(req("127.0.0.1", { ...own, origin: "null" })));
    // The hub's page, down the link: Origin and Host are the hub's
    assert.ok(
      isSameOrigin(
        req("127.0.0.1", {
          host: "hub.local:3011",
          origin: "http://hub.local:3011",
        })
      )
    );
  });

  test("isSameOrigin: a test AgentOS opened through the hub's port proxy", () => {
    // What upstreamRequestHeaders sends for a subdomain-mode socket
    const viaProxy = {
      host: "localhost:3012",
      origin: "http://localhost:3012",
      "x-forwarded-host": "3012.agent.example.com",
      "x-forwarded-for": "203.0.113.9",
    };
    assert.ok(isSameOrigin(req("127.0.0.1", viaProxy)));
    // Through a front door without the port proxy, as before
    assert.ok(
      isSameOrigin(
        req("172.18.0.5", {
          host: "agentos:3011",
          origin: "https://agent.example.com",
          "x-forwarded-host": "agent.example.com",
        })
      )
    );
    // Neither name: refused
    assert.ok(
      !isSameOrigin(
        req("127.0.0.1", { ...viaProxy, origin: "https://evil.example" })
      )
    );
  });

  test("issueUserProof: never to a rebinding page", () => {
    const set: string[] = [];
    const res = {
      getHeader: () => undefined,
      setHeader: (_: string, v: string) => set.push(v),
    } as unknown as ServerResponse;
    const nav = {
      "sec-fetch-mode": "navigate",
      "sec-fetch-dest": "document",
      "sec-fetch-site": "none",
    };
    issueUserProof(
      req("127.0.0.1", { ...nav, host: "evil.example:3011" }),
      res
    );
    assert.equal(set.length, 0);
    issueUserProof(req("127.0.0.1", { ...nav, host: "127.0.0.1:3011" }), res);
    assert.equal(set.length, 1);
    assert.ok(set[0].startsWith(`${USER_PROOF_COOKIE}=`));
  });
});

describe("startDecision", () => {
  const d = (bind: string | undefined, signIn: boolean, allowOpen = false) =>
    startDecision({ bind, port: 3011, signIn, allowOpen });

  test("sign-in on: starts anywhere, as before", () => {
    assert.deepEqual(d(undefined, true), { start: true, warning: null });
    assert.deepEqual(d("0.0.0.0", true), { start: true, warning: null });
  });

  test("loopback only: starts with no sign-in (a linked Mac)", () => {
    for (const bind of [
      "127.0.0.1",
      "::1",
      "localhost",
      "[::1]",
      "127.0.0.5",
    ]) {
      assert.deepEqual(d(bind, false), { start: true, warning: null }, bind);
    }
  });

  test("on the network with no sign-in: refuses, saying what to do", () => {
    for (const bind of [undefined, "0.0.0.0", "::", "192.168.1.5"]) {
      const result = d(bind, false);
      assert.equal(result.start, false, String(bind));
      if (!result.start) {
        assert.match(result.message, /won't start/);
        assert.match(result.message, /AGENTOS_BIND=127\.0\.0\.1/);
        // The way out for a server a front door or private network guards
        assert.match(result.message, /AGENTOS_INSECURE_NO_SIGNIN=1/);
        assert.equal(result.message.split("\n").length, 1);
      }
    }
  });

  test("the rig escape starts it, with a warning", () => {
    const result = d(undefined, false, true);
    assert.equal(result.start, true);
    assert.match(
      result.start ? (result.warning ?? "") : "",
      /AGENTOS_INSECURE_NO_SIGNIN/
    );
  });

  test("isLoopbackBind", () => {
    assert.ok(isLoopbackBind("127.0.0.1"));
    assert.ok(!isLoopbackBind(undefined));
    assert.ok(!isLoopbackBind("0.0.0.0"));
    assert.ok(!isLoopbackBind("127.0.0.1.example"));
  });
});

describe("Remote-User", () => {
  test("unset: any caller is believed (today's behaviour)", () => {
    assert.equal(parseTrustedProxies(undefined), null);
    assert.equal(parseTrustedProxies(" , "), null);
    assert.equal(
      proxyUserFrom({ "remote-user": "me" }, "10.9.9.9", null),
      "me"
    );
    assert.equal(proxyUserFrom({}, "10.9.9.9", null), null);
    assert.equal(proxyUser(req("10.9.9.9", { "remote-user": "me" })), "me");
  });

  test("set: only the listed addresses and ranges", () => {
    const trusted = parseTrustedProxies("172.18.0.0/16, 10.0.0.7, fd00::/8");
    assert.ok(trusted);
    const u = (address: string) =>
      proxyUserFrom({ "remote-user": "me" }, address, trusted);
    assert.equal(u("172.18.3.4"), "me");
    assert.equal(u("::ffff:172.18.3.4"), "me");
    assert.equal(u("10.0.0.7"), "me");
    assert.equal(u("fd00::1"), "me");
    assert.equal(u("10.0.0.8"), null);
    assert.equal(u("127.0.0.1"), null);
    assert.equal(u(""), null);
  });

  test("set from the environment", () => {
    process.env.AGENTOS_TRUSTED_PROXIES = "10.0.0.7";
    try {
      assert.equal(proxyUser(req("10.0.0.7", { "remote-user": "me" })), "me");
      assert.equal(proxyUser(req("10.0.0.8", { "remote-user": "me" })), null);
    } finally {
      delete process.env.AGENTOS_TRUSTED_PROXIES;
    }
  });

  test("bad entries are skipped, not trusted", () => {
    const trusted = parseTrustedProxies("nonsense, 10.0.0.0/99, 10.0.0.7");
    assert.ok(trusted);
    assert.ok(trusted("10.0.0.7"));
    assert.ok(!trusted("10.0.0.8"));
  });
});
