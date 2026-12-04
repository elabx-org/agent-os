/**
 * Where a chat's browser may go (lib/browser/policy.ts): schemes, user
 * names, every way of writing loopback, the chat's own ports, the owner's
 * list, asks, DNS answers (rebinding), preview links, the list's entries.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  checkResolved,
  checkUrl,
  fromPreviewLink,
  listed,
  normalizeAllowHost,
  type PolicyContext,
} from "../../lib/browser/policy";

const ctx = (over: Partial<PolicyContext> = {}): PolicyContext => ({
  ownPorts: new Set([5173]),
  refusedPort: (p) => p === 3011 || p === 3012 || p === 9999,
  allow: [
    { host: "github.com", projectId: "p1", at: 1 },
    { host: "registry.npmjs.org", projectId: null, at: 1 },
    { host: "nas.lan", projectId: null, at: 1 },
    { host: "192.168.1.20", projectId: "p1", at: 1 },
  ],
  projectId: "p1",
  once: new Set(),
  ...over,
});

const code = (url: string, c = ctx()) => {
  const d = checkUrl(url, c);
  return d.ok ? `ok:${d.why}` : d.code;
};

test("only http and https; files, browser pages, data:, javascript: never", () => {
  for (const url of [
    "file:///etc/passwd",
    "chrome://settings",
    "chrome-extension://abc/x",
    "data:text/html,<b>hi</b>",
    "javascript:alert(1)",
    "blob:https://github.com/x",
    "ftp://example.com/",
    "about:config",
    "view-source:https://github.com/",
    "ws://localhost:5173/",
  ])
    assert.equal(code(url), "scheme", url);
});

test("odd addresses are refused, not guessed at", () => {
  for (const url of [
    "",
    "not a url",
    "https://github.com/\nx",
    "https:\\\\github.com",
    "https://" + "a".repeat(2050),
  ])
    assert.equal(code(url), url.length > 2048 ? "bad_url" : "bad_url", url);
});

test("a user name or password in the address: refused (the @ trick too)", () => {
  assert.equal(code("https://github.com@evil.example/"), "userinfo");
  assert.equal(code("https://user:pw@github.com/"), "userinfo");
  assert.equal(code("http://localhost:5173@169.254.169.254/"), "userinfo");
});

test("loopback in every spelling reaches only the chat's own ports", () => {
  for (const host of [
    "localhost",
    "127.0.0.1",
    "127.1",
    "2130706433",
    "0x7f.0.0.1",
    "0x7f000001",
    "017700000001",
    "0177.0.0.1",
    "[::1]",
    "[::ffff:127.0.0.1]",
    "[0:0:0:0:0:0:0:1]",
    "LocalHost",
    "app.localhost",
  ]) {
    assert.equal(code(`http://${host}:5173/runs`), "ok:own", host);
    assert.equal(code(`http://${host}:8443/`), "not_yours", host);
  }
  // AgentOS itself and the proxy's refused ports, never
  assert.equal(code("http://localhost:3011/api/sessions"), "port_refused");
  assert.equal(code("http://127.0.0.1:3012/"), "port_refused");
  assert.equal(code("http://[::1]:9999/"), "port_refused");
  // Port 80 on loopback isn't the chat's
  assert.equal(code("http://localhost/"), "not_yours");
});

test("metadata, link-local and reserved addresses: always refused, listed or not", () => {
  for (const url of [
    "http://169.254.169.254/latest/meta-data/",
    "http://2852039166/",
    "http://0xa9fea9fe/",
    "http://0251.0376.0251.0376/",
    "http://[::ffff:169.254.169.254]/",
    "http://[fd00:ec2::254]/",
    "http://metadata.google.internal/",
    "http://100.100.100.200/",
    "http://[fe80::1]/",
    "http://0.0.0.0:5173/",
    "http://192.0.2.1/",
    "http://[2001:db8::1]/",
  ])
    assert.equal(code(url), "blocked_address", url);
  const all = ctx({
    allow: [{ host: "169.254.169.254", projectId: null, at: 1 }],
  });
  assert.equal(code("http://169.254.169.254/", all), "blocked_address");
});

test("private networks: refused unless the owner listed that host", () => {
  assert.equal(code("http://10.0.0.5/"), "private");
  assert.equal(code("http://0x0a000005/"), "private");
  assert.equal(code("http://[fd12::1]/"), "private");
  assert.equal(code("http://100.101.102.103/"), "private");
  assert.equal(code("http://printer.local/"), "private");
  assert.equal(code("http://intranet/"), "private");
  assert.equal(code("http://nas.lan:5000/"), "ok:listed");
  assert.equal(code("http://192.168.1.20/"), "ok:listed");
  // That entry is for p1 only
  assert.equal(
    code("http://192.168.1.20/", ctx({ projectId: "p2" })),
    "private"
  );
});

test("public sites: listed (host and subdomains, per project) or asked", () => {
  assert.equal(code("https://github.com/elabx-org/agent-os"), "ok:listed");
  assert.equal(code("https://api.github.com/"), "ok:listed");
  assert.equal(code("https://GITHUB.COM./x"), "ok:listed");
  assert.equal(code("https://evilgithub.com/"), "asked");
  assert.equal(code("https://github.com.evil.example/"), "asked");
  assert.equal(code("https://github.com/", ctx({ projectId: "p2" })), "asked");
  assert.equal(
    code("https://registry.npmjs.org/react", ctx({ projectId: null })),
    "ok:listed"
  );
  assert.equal(code("https://stripe.com/"), "asked");
  assert.equal(
    code("https://docs.stripe.com/", ctx({ once: new Set(["stripe.com"]) })),
    "ok:once"
  );
  // IDN: judged by its punycode name
  const idn = checkUrl("https://bücher.example/", ctx());
  assert.equal(idn.ok, false);
  assert.equal(!idn.ok && idn.host, "xn--bcher-kva.example");
  // A public IP literal is a site too
  assert.equal(code("http://8.8.8.8/"), "asked");
});

test("DNS answers: every address must fit the host; the checked one is used", () => {
  const ok = (url: string, c = ctx()) => {
    const d = checkUrl(url, c);
    assert.ok(d.ok, url);
    return d as Extract<typeof d, { ok: true }>;
  };
  const gh = ok("https://github.com/");
  assert.deepEqual(checkResolved(gh, ["140.82.121.4"]), {
    ok: true,
    address: "140.82.121.4",
  });
  // Rebinding: a listed public name pointing inside, at loopback or metadata
  for (const a of [
    "127.0.0.1",
    "::1",
    "10.0.0.1",
    "169.254.169.254",
    "0.0.0.0",
    "::ffff:127.0.0.1",
  ])
    assert.equal(checkResolved(gh, ["140.82.121.4", a]).ok, false, a);
  assert.equal(checkResolved(gh, []).ok, false);
  assert.equal(checkResolved(gh, ["not-an-ip"]).ok, false);
  // localhost must stay loopback
  const local = ok("http://localhost:5173/");
  assert.equal(checkResolved(local, ["127.0.0.1", "::1"]).ok, true);
  assert.equal(checkResolved(local, ["93.184.215.14"]).ok, false);
  // A listed intranet name may reach inside, not loopback or metadata
  const nas = ok("http://nas.lan/");
  assert.equal(checkResolved(nas, ["192.168.1.9"]).ok, true);
  assert.equal(checkResolved(nas, ["127.0.0.1"]).ok, false);
  assert.equal(checkResolved(nas, ["169.254.169.254"]).ok, false);
  // Allowed once: public only
  const once = ok(
    "https://stripe.com/",
    ctx({ once: new Set(["stripe.com"]) })
  );
  assert.equal(checkResolved(once, ["10.1.1.1"]).ok, false);
});

test("this server's preview links read as the loopback address they stand for", () => {
  const where = {
    origin: "https://agent.example.com",
    subdomainBase: "preview.example.com",
  };
  assert.equal(
    fromPreviewLink("https://agent.example.com/proxy/5173/runs?x=1#top", where),
    "http://127.0.0.1:5173/runs?x=1#top"
  );
  assert.equal(
    fromPreviewLink("https://agent.example.com/absproxy/5173/a", where),
    "http://127.0.0.1:5173/absproxy/5173/a"
  );
  assert.equal(
    fromPreviewLink("https://5173.preview.example.com/runs", where),
    "http://127.0.0.1:5173/runs"
  );
  assert.equal(
    fromPreviewLink("https://agent.example.com/proxy/5173", where),
    "http://127.0.0.1:5173/"
  );
  // Not a preview: another site, a dot-dot path, a user name
  assert.equal(fromPreviewLink("https://github.com/proxy/5173/", where), null);
  assert.equal(
    fromPreviewLink("https://agent.example.com/proxy/5173/%2e%2e/api", where),
    null
  );
  assert.equal(
    fromPreviewLink("https://u@agent.example.com/proxy/5173/", where),
    null
  );
  assert.equal(
    fromPreviewLink("https://agent.example.com/api/sessions", where),
    null
  );
  assert.equal(
    fromPreviewLink("https://agent.example.com/proxy/5173/", {
      origin: null,
      subdomainBase: null,
    }),
    null
  );
  // ...and the address it gives is still checked: AgentOS's port never
  const own = fromPreviewLink("https://agent.example.com/proxy/3011/", where)!;
  assert.equal(code(own), "port_refused");
});

test("the owner's entries: bare hosts, no loopback or metadata", () => {
  const host = (v: unknown) => {
    const r = normalizeAllowHost(v);
    return r.ok ? r.host : `!${r.error}`;
  };
  assert.equal(host("GitHub.com"), "github.com");
  assert.equal(host("https://github.com/elabx-org"), "github.com");
  assert.equal(host("*.vercel.app"), "vercel.app");
  assert.equal(host("bücher.example"), "xn--bcher-kva.example");
  assert.equal(host("nas.lan"), "nas.lan");
  assert.equal(host("192.168.1.20:8080"), "192.168.1.20");
  assert.match(host("localhost"), /^!Local previews/);
  assert.match(host("127.0.0.1"), /^!Local previews/);
  assert.match(host("169.254.169.254"), /^!That address is never allowed/);
  assert.match(host("metadata.google.internal"), /^!That address/);
  assert.match(host("ftp://x.example"), /^!Only web sites/);
  assert.match(host("https://a:b@x.example"), /^!Leave out/);
  assert.match(host(""), /^!/);
  assert.match(host(42), /^!/);
  assert.equal(
    listed(
      "API.GitHub.com",
      [{ host: "github.com", projectId: null, at: 0 }],
      "p9"
    ),
    true
  );
});
