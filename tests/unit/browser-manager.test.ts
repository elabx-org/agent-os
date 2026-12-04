/**
 * Every chat's browser (lib/browser/manager.ts) with the rig's fake
 * browser: opening the chat's own preview, asking the owner before a new
 * site, the owner's answers, Take over, the caps, closing by idle, age, a
 * gone chat or the switch, and the throwaway profiles deleted after.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fakeDriver, fakeResolver } from "../../lib/browser/fake";
import {
  BrowserHub,
  ownerWords,
  type BrowserDeps,
  type ChatWho,
} from "../../lib/browser/manager";
import {
  BROWSERS_MAX,
  BROWSER_IDLE_MS,
  BROWSER_LIFETIME_MS,
  PAGE_NOTE,
  SETTINGS_DEFAULT,
  type AllowEntry,
  type BrowserSettings,
  type RecentAsk,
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
  const recent: RecentAsk[] = [];
  const alive = new Set(["s1", "s2", "s3", "s4"]);
  let lab = true;
  const hub = new BrowserHub({
    driver: fakeDriver,
    resolve: fakeResolver,
    now: () => now,
    settings: () => settings,
    labOn: () => lab,
    ports: async (who) => new Set(who.projectId === "p1" ? [5173] : []),
    refusedPort: (p) => p === 3011,
    preview: () => ({
      origin: "https://agent.example.com",
      subdomainBase: null,
    }),
    home,
    sessionAlive: (id) => alive.has(id),
    noteRecent: (a) => recent.push(a),
    allowAlways: (host, projectId) =>
      settings.allow.push({ host, projectId, at: now } as AllowEntry),
    ...over,
  });
  return {
    hub,
    home,
    settings,
    recent,
    alive,
    tick: (ms: number) => (now += ms),
    setLab: (v: boolean) => (lab = v),
    profiles: () => {
      try {
        return fs.readdirSync(path.join(home, "browser", "profiles"));
      } catch {
        return [];
      }
    },
    done: async () => {
      await hub.closeAll("test over");
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

const who = (n = 1, projectId: string | null = "p1"): ChatWho => ({
  sessionId: `s${n}`,
  title: `Chat ${n}`,
  projectId,
});

test("the chat opens its own dev server, sees it, clicks, reads; every answer says data", async () => {
  const r = rig();
  try {
    let a = await r.hub.chatCall(who(), {
      op: "open",
      url: "http://localhost:5173/runs",
    });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(a.body.url, "http://localhost:5173/runs");
    assert.deepEqual(a.body.points, { w: 390, h: 844 });
    assert.equal(a.body.note, PAGE_NOTE);
    assert.equal(r.profiles().length, 1);

    a = await r.hub.chatCall(who(), { op: "screenshot" });
    assert.equal(a.status, 200);
    assert.equal(a.body.mime, "image/png");
    assert.ok(
      Buffer.from(a.body.image as string, "base64")
        .subarray(1, 4)
        .toString() === "PNG"
    );

    a = await r.hub.chatCall(who(), { op: "click", x: 100, y: 300 });
    assert.equal(a.status, 200);
    a = await r.hub.chatCall(who(), { op: "click", x: 500, y: 300 });
    assert.equal(a.body.code, "off_screen");

    a = await r.hub.chatCall(who(), { op: "read" });
    assert.equal(a.status, 200);
    assert.match(a.body.text as string, /localhost:5173\/runs/);
    assert.equal(a.body.note, PAGE_NOTE);

    // The preview link the user gets reads as the same server
    a = await r.hub.chatCall(who(), {
      op: "open",
      url: "https://agent.example.com/proxy/5173/runs?status=failed",
    });
    assert.equal(a.body.url, "http://127.0.0.1:5173/runs?status=failed");

    a = await r.hub.chatCall(who(), { op: "back" });
    assert.equal(a.body.moved, true);
    assert.equal(a.body.url, "http://localhost:5173/runs");

    const view = r.hub.view("s1", "Chat 1");
    assert.equal(view.open, true);
    assert.equal(view.state, "driving");
    assert.deepEqual(
      view.activity.map((x) => x.text),
      [
        "Opened",
        "Took a screenshot",
        "Clicked at 100, 300",
        "Read the page",
        "Opened",
        "Went back",
      ]
    );

    a = await r.hub.chatCall(who(), { op: "close" });
    assert.equal(a.body.closed, true);
    assert.equal(r.profiles().length, 0, "the profile is deleted");
    assert.equal(r.hub.view("s1", "Chat 1").ended, "The chat closed it");
  } finally {
    await r.done();
  }
});

test("refused before anything starts: other ports, AgentOS, files, metadata, private, the switch", async () => {
  const r = rig();
  try {
    // A second apart, inside the chat's pace
    const open = async (url: string, w = who()) => {
      r.tick(1000);
      return (await r.hub.chatCall(w, { op: "open", url })).body.code;
    };
    assert.equal(await open("http://localhost:8443/"), "not_yours");
    assert.equal(
      await open("http://localhost:5173/", who(2, "p2")),
      "not_yours"
    );
    assert.equal(
      await open("http://localhost:3011/api/browser/settings"),
      "port_refused"
    );
    assert.equal(
      await open("https://agent.example.com/proxy/3011/"),
      "port_refused"
    );
    assert.equal(await open("file:///etc/passwd"), "scheme");
    assert.equal(await open("http://169.254.169.254/"), "blocked_address");
    assert.equal(await open("http://10.0.0.5/"), "private");
    assert.equal(r.hub.count, 0, "nothing was started");
    assert.equal(r.profiles().length, 0);
    // A listed public name that answers with loopback (rebinding)
    r.settings.allow.push({ host: "evil.rebind.test", projectId: null, at: 0 });
    assert.equal(await open("http://evil.rebind.test/"), "blocked_address");
    // ...a listed public-looking name that answers with an inside address
    r.settings.allow.push({ host: "nas.inside.test", projectId: null, at: 0 });
    assert.equal(await open("http://nas.inside.test/"), "blocked_address");
    // ...and a listed intranet name whose DNS gives inside: allowed
    r.settings.allow.push({ host: "nas.lan", projectId: null, at: 0 });
    r.tick(1000);
    assert.equal(
      (await r.hub.chatCall(who(), { op: "open", url: "http://nas.lan/" }))
        .status,
      200
    );
    r.settings.on = false;
    assert.equal(await open("http://localhost:5173/"), "chats_off");
    r.setLab(false);
    assert.equal(await open("http://localhost:5173/"), "not_found");
  } finally {
    await r.done();
  }
});

test("a new site: it stops and asks; once, always for the project, and no", async () => {
  const r = rig();
  try {
    await r.hub.chatCall(who(), { op: "open", url: "http://localhost:5173/" });
    let a = await r.hub.chatCall(who(), {
      op: "open",
      url: "https://github.com/x/y/pull/212",
    });
    assert.equal(a.status, 409);
    assert.equal(a.body.code, "asked");
    assert.equal(a.body.host, "github.com");
    let view = r.hub.view("s1", "Chat 1");
    assert.equal(view.state, "waiting");
    assert.equal(view.asks.length, 1);
    assert.equal(view.asks[0].from, "localhost:5173");
    // Asking again doesn't ask twice
    await r.hub.chatCall(who(), { op: "open", url: "https://github.com/" });
    assert.equal(r.hub.view("s1", "Chat 1").asks.length, 1);

    // A chat can't answer for the owner: the owner's call only
    a = await r.hub.ownerCall("s1", {
      op: "answer",
      ask: view.asks[0].id,
      choice: "once",
    });
    assert.equal(a.status, 200);
    a = await r.hub.chatCall(who(), {
      op: "open",
      url: "https://github.com/x/y/pull/212",
    });
    assert.equal(a.status, 200);
    assert.deepEqual(r.hub.view("s1", "Chat 1").once, ["github.com"]);
    assert.equal(r.recent.at(-1)!.answer, "once");

    // No: refused for the rest of this chat, without asking again
    await r.hub.chatCall(who(), { op: "open", url: "https://stripe.com/" });
    view = r.hub.view("s1", "Chat 1");
    await r.hub.ownerCall("s1", {
      op: "answer",
      ask: view.asks[0].id,
      choice: "no",
    });
    a = await r.hub.chatCall(who(), { op: "open", url: "https://stripe.com/" });
    assert.equal(a.body.code, "declined");
    assert.equal(r.hub.view("s1", "Chat 1").asks.length, 0);

    // Always: onto the owner's list for this chat's project
    await r.hub.chatCall(who(), {
      op: "open",
      url: "https://registry.npmjs.org/",
    });
    view = r.hub.view("s1", "Chat 1");
    await r.hub.ownerCall("s1", {
      op: "answer",
      ask: view.asks[0].id,
      choice: "always",
    });
    assert.deepEqual(
      r.settings.allow.map((e) => [e.host, e.projectId]),
      [["registry.npmjs.org", "p1"]]
    );
    // An old answer id is no good twice
    a = await r.hub.ownerCall("s1", {
      op: "answer",
      ask: view.asks[0].id,
      choice: "always",
    });
    assert.equal(a.status, 409);
  } finally {
    await r.done();
  }
});

test("a click that leads to a new site: stopped at the page, the owner asked", async () => {
  const r = rig();
  try {
    const link = encodeURIComponent("https://github.com/login");
    await r.hub.chatCall(who(), {
      op: "open",
      url: `http://localhost:5173/?link=${link}`,
    });
    const a = await r.hub.chatCall(who(), { op: "click", x: 50, y: 40 });
    assert.equal(a.status, 200);
    assert.equal(a.body.asked, "github.com");
    assert.match(a.body.url as string, /^http:\/\/localhost:5173\//);
    assert.equal(r.hub.view("s1", "Chat 1").blocked[0].host, "github.com");
  } finally {
    await r.done();
  }
});

test("asks no one answers end after five minutes, noted as timed out", async () => {
  const r = rig();
  try {
    await r.hub.chatCall(who(), { op: "open", url: "https://vercel.com/" });
    assert.equal(r.hub.view("s1", "Chat 1").asks.length, 1);
    r.tick(5 * 60_000 + 1);
    assert.equal(r.hub.view("s1", "Chat 1").asks.length, 0);
    assert.equal(r.recent.at(-1)!.answer, "timeout");
  } finally {
    await r.done();
  }
});

test("the owner takes over: the chat waits; the owner's typing is never written down", async () => {
  const r = rig();
  try {
    await r.hub.chatCall(who(), { op: "open", url: "http://localhost:5173/" });
    let a = await r.hub.ownerCall("s1", { op: "type", text: "hunter2" });
    assert.equal(a.status, 200);
    assert.equal(r.hub.view("s1", "Chat 1").state, "owner");
    a = await r.hub.chatCall(who(), { op: "click", x: 1, y: 1 });
    assert.equal(a.body.code, "owner_driving");
    a = await r.hub.chatCall(who(), { op: "close" });
    assert.equal(a.body.code, "owner_driving");
    const texts = JSON.stringify(r.hub.view("s1", "Chat 1").activity);
    assert.doesNotMatch(texts, /hunter2/);
    assert.match(texts, /You typed/);
    await r.hub.ownerCall("s1", { op: "handback" });
    a = await r.hub.chatCall(who(), { op: "click", x: 1, y: 1 });
    assert.equal(a.status, 200);
    assert.equal(ownerWords({ op: "key", key: "Tab" }), "You pressed Tab");
    // Stop
    await r.hub.ownerCall("s1", { op: "stop" });
    assert.equal(r.hub.view("s1", "Chat 1").ended, "You stopped it");
    assert.equal(r.profiles().length, 0);
    a = await r.hub.chatCall(who(), { op: "screenshot" });
    assert.equal(a.body.code, "not_open");
  } finally {
    await r.done();
  }
});

test("at most three at once, one per chat, each in its own profile", async () => {
  const r = rig();
  try {
    for (let n = 1; n <= BROWSERS_MAX; n++) {
      const a = await r.hub.chatCall(who(n), {
        op: "open",
        url: "http://localhost:5173/",
      });
      assert.equal(a.status, 200, `chat ${n}`);
    }
    assert.equal(new Set(r.profiles()).size, BROWSERS_MAX);
    const a = await r.hub.chatCall(who(4), {
      op: "open",
      url: "http://localhost:5173/",
    });
    assert.equal(a.body.code, "most");
    // The same chat opening again reuses its page
    const again = await r.hub.chatCall(who(1), {
      op: "open",
      url: "http://localhost:5173/x",
    });
    assert.equal(again.status, 200);
    assert.equal(r.hub.count, BROWSERS_MAX);
  } finally {
    await r.done();
  }
});

test("closed by the sweep: idle, too old, chat gone, switch off; profiles deleted", async () => {
  const r = rig();
  try {
    await r.hub.chatCall(who(1), { op: "open", url: "http://localhost:5173/" });
    r.tick(BROWSER_IDLE_MS);
    await r.hub.sweep();
    assert.equal(
      r.hub.view("s1", "").ended,
      "Closed after 10 minutes with nothing done"
    );

    await r.hub.chatCall(who(1), { op: "open", url: "http://localhost:5173/" });
    for (let t = 0; t < BROWSER_LIFETIME_MS; t += 5 * 60_000) {
      r.tick(5 * 60_000);
      await r.hub.chatCall(who(1), { op: "scroll", direction: "down" });
    }
    await r.hub.sweep();
    assert.match(r.hub.view("s1", "").ended!, /after an hour/);

    await r.hub.chatCall(who(2), { op: "open", url: "http://localhost:5173/" });
    r.alive.delete("s2");
    await r.hub.sweep();
    assert.equal(r.hub.view("s2", "").ended, "The chat ended");

    await r.hub.chatCall(who(3), { op: "open", url: "http://localhost:5173/" });
    r.settings.on = false;
    await r.hub.sweep();
    assert.equal(r.hub.view("s3", "").ended, "Chats' browser was turned off");
    assert.equal(r.hub.count, 0);
    assert.equal(r.profiles().length, 0);
  } finally {
    await r.done();
  }
});

test("pace: twelve screenshots a minute", async () => {
  const r = rig();
  try {
    await r.hub.chatCall(who(), { op: "open", url: "http://localhost:5173/" });
    let last = 0;
    for (let i = 0; i < 13; i++) {
      r.tick(1000);
      last = (await r.hub.chatCall(who(), { op: "screenshot" })).status;
    }
    assert.equal(last, 429);
  } finally {
    await r.done();
  }
});

test("a profile left by a server that stopped is deleted at the next start", async () => {
  const r = rig();
  try {
    const stale = path.join(r.home, "browser", "profiles", "s9-deadbeef");
    fs.mkdirSync(stale, { recursive: true });
    fs.writeFileSync(path.join(stale, "Cookies"), "x");
    await r.hub.chatCall(who(), { op: "open", url: "http://localhost:5173/" });
    assert.equal(fs.existsSync(stale), false);
    r.hub.killAllNow();
    assert.equal(r.profiles().length, 0);
  } finally {
    await r.done();
  }
});
