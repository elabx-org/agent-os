/**
 * The owner going to an address while they drive a chat's browser
 * (lib/browser/manager.ts ownerOpen) with the rig's fake browser: what
 * they type read as an address (lib/browser/rules.ts ownerAddress), the
 * chat's own dev servers and the owner's allowed sites open, anything else
 * is refused in words without an ask card or a change to the list, and it
 * takes over from the chat.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fakeDriver, fakeResolver } from "../../lib/browser/fake";
import {
  BrowserHub,
  type BrowserDeps,
  type ChatWho,
} from "../../lib/browser/manager";
import { checkOwnerCall, ownerAddress } from "../../lib/browser/rules";
import {
  SETTINGS_DEFAULT,
  URL_MAX,
  type AllowEntry,
  type BrowserSettings,
} from "../../lib/browser/types";

function rig(over: Partial<BrowserDeps> = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-browser-"));
  let now = 1_000_000;
  const settings: BrowserSettings = {
    ...SETTINGS_DEFAULT,
    on: true,
    allow: [],
    recent: [],
  };
  const hub = new BrowserHub({
    driver: fakeDriver,
    resolve: fakeResolver,
    now: () => now,
    settings: () => settings,
    labOn: () => true,
    ports: async (who) => new Set(who.projectId === "p1" ? [5173, 4000] : []),
    refusedPort: (p) => p === 3011,
    preview: () => ({
      origin: "https://agent.example.com",
      subdomainBase: null,
    }),
    home,
    sessionAlive: () => true,
    noteRecent: () => {},
    allowAlways: (host, projectId) =>
      settings.allow.push({ host, projectId, at: now } as AllowEntry),
    ...over,
  });
  return {
    hub,
    settings,
    tick: (ms: number) => (now += ms),
    done: async () => {
      await hub.closeAll("test over");
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

const who: ChatWho = { sessionId: "s1", title: "Chat 1", projectId: "p1" };

async function opened(r: ReturnType<typeof rig>) {
  const a = await r.hub.chatCall(who, {
    op: "open",
    url: "http://localhost:5173/",
  });
  assert.equal(a.status, 200, JSON.stringify(a.body));
}

const go = (r: ReturnType<typeof rig>, url: string) =>
  r.hub.ownerCall("s1", { op: "open", url });

test("the address field: a scheme added when there is none, other schemes refused", () => {
  const ok = (input: string) => {
    const a = ownerAddress(input);
    assert.ok(a.ok, `${input}: ${JSON.stringify(a)}`);
    return a.url;
  };
  const code = (input: string) => {
    const a = ownerAddress(input);
    assert.ok(!a.ok, `${input} should be refused`);
    return a.code;
  };
  assert.equal(ok("localhost:5173/x"), "http://localhost:5173/x");
  assert.equal(ok("  localhost:5173  "), "http://localhost:5173/");
  assert.equal(ok("127.0.0.1:4000/a?b=1"), "http://127.0.0.1:4000/a?b=1");
  assert.equal(ok("[::1]:5173"), "http://[::1]:5173/");
  assert.equal(ok("app.localhost:3000"), "http://app.localhost:3000/");
  assert.equal(ok("192.168.1.20"), "http://192.168.1.20/");
  assert.equal(ok("github.com"), "https://github.com/");
  assert.equal(ok("github.com/x/y#top"), "https://github.com/x/y#top");
  assert.equal(ok("GitHub.com:8443/x"), "https://github.com:8443/x");
  assert.equal(ok("http://example.com/a"), "http://example.com/a");
  assert.equal(ok("HTTPS://example.com"), "https://example.com/");

  assert.equal(code("file:///etc/passwd"), "scheme");
  assert.equal(code("javascript:alert(1)"), "scheme");
  assert.equal(code("data:text/html,<b>x</b>"), "scheme");
  assert.equal(code("chrome://settings"), "scheme");
  assert.equal(code("about:blank"), "scheme");
  assert.equal(code("ftp://example.com/"), "scheme");
  assert.equal(code("blob:https://example.com/x"), "scheme");
  assert.equal(code(""), "bad_url");
  assert.equal(code("   "), "bad_url");
  assert.equal(code("/just/a/path"), "bad_url");
  assert.equal(code("http:example.com"), "bad_url");
  assert.equal(code("two words.com"), "bad_url");
  assert.equal(code("a\\b.com"), "bad_url");
  assert.equal(code(`x.com/${"a".repeat(URL_MAX)}`), "too_long");
});

test("the owner's open call: its shape, and the address read the same way", () => {
  const c = checkOwnerCall({ op: "open", url: "localhost:5173" });
  assert.ok(c.ok);
  assert.deepEqual(c.call, { op: "open", url: "http://localhost:5173/" });
  const bad = (body: unknown) => {
    const x = checkOwnerCall(body);
    return x.ok ? "ok" : x.code;
  };
  assert.equal(bad({ op: "open" }), "bad_request");
  assert.equal(bad({ op: "open", url: 5 }), "bad_request");
  assert.equal(
    bad({ op: "open", url: "x.com", viewport: "phone" }),
    "bad_request"
  );
  assert.equal(bad({ op: "open", url: "javascript:alert(1)" }), "scheme");
});

test("the owner opens the chat's own dev server: it takes over, the chat waits", async () => {
  const r = rig();
  try {
    await opened(r);
    assert.equal(r.hub.view("s1", "Chat 1").state, "driving");
    let a = await go(r, "localhost:4000/runs");
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(a.body.url, "http://localhost:4000/runs");
    const view = r.hub.view("s1", "Chat 1");
    assert.equal(view.state, "owner");
    assert.equal(view.url, "http://localhost:4000/runs");
    const texts = view.activity.map((x) => x.text);
    assert.deepEqual(texts.slice(-2), ["You took over", "You opened"]);

    // The chat's own calls wait until the owner hands it back
    a = await r.hub.chatCall(who, { op: "click", x: 1, y: 1 });
    assert.equal(a.body.code, "owner_driving");
    a = await r.hub.chatCall(who, {
      op: "open",
      url: "http://localhost:5173/",
    });
    assert.equal(a.body.code, "owner_driving");

    // This server's own preview link reads as the server it stands for
    a = await go(r, "https://agent.example.com/proxy/5173/x");
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(a.body.url, "http://127.0.0.1:5173/x");

    await r.hub.ownerCall("s1", { op: "handback" });
    a = await r.hub.chatCall(who, { op: "back" });
    assert.equal(a.status, 200);
  } finally {
    await r.done();
  }
});

test("a site on the owner's allowed list opens; the list is unchanged", async () => {
  const r = rig();
  try {
    await opened(r);
    r.settings.allow.push({ host: "github.com", projectId: "p1", at: 0 });
    const a = await go(r, "github.com/x/y");
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(a.body.url, "https://github.com/x/y");
    assert.equal(r.settings.allow.length, 1);
    // Listed for another project only: not this chat's
    r.settings.allow.splice(0, 1, {
      host: "github.com",
      projectId: "p2",
      at: 0,
    });
    const b = await go(r, "https://github.com/z");
    assert.equal(b.body.code, "not_listed");
  } finally {
    await r.done();
  }
});

test("refused: another site, private, AgentOS's port, other ports, bad schemes; no ask, no change", async () => {
  const r = rig();
  try {
    await opened(r);
    const before = r.hub.view("s1", "Chat 1").url;
    let a = await go(r, "example.com");
    assert.equal(a.status, 403);
    assert.equal(a.body.code, "not_listed");
    assert.equal(
      a.body.error,
      "That site isn't on your allowed list. Add it in Settings, Browser."
    );
    a = await go(r, "http://10.0.0.5/");
    assert.equal(a.body.code, "private");
    assert.match(a.body.error as string, /allowed list/);
    a = await go(r, "localhost:3011/api/browser/settings");
    assert.equal(a.body.code, "port_refused");
    assert.match(a.body.error as string, /AgentOS itself/);
    a = await go(r, "https://agent.example.com/proxy/3011/");
    assert.equal(a.body.code, "port_refused");
    a = await go(r, "localhost:8443");
    assert.equal(a.body.code, "not_yours");
    a = await go(r, "http://169.254.169.254/latest");
    assert.equal(a.body.code, "blocked_address");
    // A listed name that answers with loopback is still refused
    r.settings.allow.push({ host: "evil.rebind.test", projectId: null, at: 0 });
    a = await go(r, "evil.rebind.test");
    assert.equal(a.body.code, "blocked_address");
    r.settings.allow.pop();
    for (const bad of [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:text/html,x",
      "chrome://settings",
      "about:blank",
    ]) {
      a = await go(r, bad);
      assert.equal(a.body.code, "scheme", bad);
      assert.equal(a.body.error, "Only http and https addresses open.");
    }

    const view = r.hub.view("s1", "Chat 1");
    assert.equal(view.asks.length, 0, "no ask card");
    assert.equal(view.state, "owner", "it took over all the same");
    assert.equal(view.url, before, "the page stayed where it was");
    assert.deepEqual(view.once, []);
    assert.deepEqual(r.settings.allow, [], "nothing was allowed");
    assert.match(JSON.stringify(view.activity), /You were stopped going to/);
  } finally {
    await r.done();
  }
});

test("on a linked machine (no asks, no list) only the chat's own dev servers open", async () => {
  const r = rig({ asks: () => false });
  try {
    await opened(r);
    let a = await go(r, "github.com");
    assert.equal(a.body.code, "not_listed");
    assert.equal(a.body.error, "Here only this chat's own dev servers open.");
    a = await go(r, "localhost:4000");
    assert.equal(a.status, 200);
    assert.equal(r.hub.view("s1", "Chat 1").asks.length, 0);
  } finally {
    await r.done();
  }
});

test("nothing open: the owner's address has no browser to go to", async () => {
  const r = rig();
  try {
    const a = await go(r, "localhost:5173");
    assert.equal(a.body.code, "not_open");
    assert.equal(r.hub.count, 0, "it never starts one");
  } finally {
    await r.done();
  }
});
