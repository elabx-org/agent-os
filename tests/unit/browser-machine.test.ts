/**
 * The chat browser on a linked machine (a Mac): with the rig's fake
 * browser (AGENTOS_FAKE_BROWSER=1) and a stand-in link client. Its own
 * chats get a browser there only while its proven hub's word is on; the
 * owner sees one chat's browser through the hub (the link's mark and the
 * user's proof), never a chat, AgentOS's own link calls or another
 * machine; Settings stay the server's. The manager there never asks the
 * owner: a site that would be asked about, or a private one, is refused
 * plainly, and the same address rules hold. macOS launches are headless,
 * with the mock keychain and a throwaway profile.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromeArgs } from "../../lib/browser/cdp";
import {
  ENGINE_NAME_RE,
  enginePathShape,
  macApps,
  machineEngine,
} from "../../lib/browser/engine";
import { fakeDriver, fakeResolver } from "../../lib/browser/fake";
import { BrowserHub, type ChatWho } from "../../lib/browser/manager";
import { CAP_BROWSER } from "../../lib/link/browser-word";
import type { MachineRow } from "../../lib/link/store";
import {
  SETTINGS_DEFAULT,
  type BrowserSettings,
} from "../../lib/browser/types";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-browser-mac-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;
process.env.AGENTOS_DISABLE_PUSH = "1";
process.env.AGENTOS_FAKE_BROWSER = "1";
delete process.env.OIDC_ISSUER;
delete process.env.AUTH_SECRET;

const HOST = "agent.example.com";

const link = {
  state: { status: "linked", machineId: "m_0123456789ab", hubSha: null },
  upAllowed: {
    agents: false,
    backup: false,
    name: "Mac Studio",
    hubName: "Unraid",
  },
  browser: false,
  hubCaps: new Set<string>([CAP_BROWSER]),
};

type Handler = (r: Request, ctx?: unknown) => Promise<Response>;
let chat: { POST: Handler };
let view: { GET: Handler };
let settings: { POST: Handler };
let one: { GET: Handler; POST: Handler };
let shot: { GET: Handler };
let serverMod: typeof import("../../lib/browser/server");
let machinesMod: typeof import("../../lib/browser/machines");
let mark = "";

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

async function owner(): Promise<Record<string, string>> {
  const { userSecret, USER_PROOF_COOKIE } =
    await import("../../lib/user-proof");
  return {
    host: HOST,
    origin: `https://${HOST}`,
    "sec-fetch-site": "same-origin",
    cookie: `${USER_PROOF_COOKIE}=${userSecret()}`,
  };
}
/** The owner's page on the hub, looking at this machine (lib/link/client.ts localHeaders) */
const throughHub = async () => ({
  ...(await owner()),
  "x-agentos-link-local": mark,
});
const agent = (actor = "claude-m1") => ({
  host: "127.0.0.1:3011",
  "x-agentos-origin": "agent",
  "x-agentos-actor": actor,
});

function req(
  url: string,
  method: string,
  headers: Record<string, string>,
  body?: unknown
): Request {
  return new Request(`https://${HOST}${url}`, {
    method,
    headers:
      body === undefined
        ? headers
        : { ...headers, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function json(res: Response) {
  const text = await res.text();
  let body: Record<string, any> = {};
  try {
    body = JSON.parse(text);
  } catch {}
  return { status: res.status, body };
}

const drive = async (headers: Record<string, string>, body: unknown) =>
  json(await chat.POST(req("/api/browser/chat", "POST", headers, body)));
const look = async (id: string, headers: Record<string, string>) =>
  json(
    await one.GET(req(`/api/browser/sessions/${id}`, "GET", headers), ctx(id))
  );
const act = async (
  id: string,
  headers: Record<string, string>,
  body: unknown
) =>
  json(
    await one.POST(
      req(`/api/browser/sessions/${id}`, "POST", headers, body),
      ctx(id)
    )
  );

before(async () => {
  const log = console.log;
  const warn = console.warn;
  console.log = () => {};
  console.warn = () => {};
  try {
    // This AgentOS is a linked machine
    fs.writeFileSync(
      path.join(tmp, "link.json"),
      JSON.stringify({ hubUrl: "https://hub.example.com", name: "Mac" })
    );
    (globalThis as { __agentosLinkClient?: unknown }).__agentosLinkClient =
      link;
    const dbm = await import("../../lib/db");
    const db = dbm.getDb();
    chat = (await import("../../app/api/browser/chat/route")) as never;
    view = (await import("../../app/api/browser/route")) as never;
    settings = (await import("../../app/api/browser/settings/route")) as never;
    one = (await import("../../app/api/browser/sessions/[id]/route")) as never;
    shot =
      (await import("../../app/api/browser/sessions/[id]/screenshot/route")) as never;
    serverMod = await import("../../lib/browser/server");
    machinesMod = await import("../../lib/browser/machines");
    mark = (await import("../../lib/edge-trust")).linkLocalMark();
    db.prepare(
      `INSERT INTO projects (id, name, working_directory) VALUES ('p1', 'Harbor', ?)`
    ).run(tmp);
    db.prepare(
      `INSERT INTO sessions (id, name, tmux_name, working_directory, project_id, agent_type)
       VALUES ('m1', 'On the Mac', 'claude-m1', ?, 'p1', 'claude')`
    ).run(tmp);
  } finally {
    console.log = log;
    console.warn = warn;
  }
});

after(async () => {
  try {
    await serverMod.closeAllBrowsers("test over");
  } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("the hub's word off: its chats are refused in words, the owner sees why, Settings stay the server's", async () => {
  link.browser = false;
  const r = await drive(agent(), {
    op: "open",
    url: "http://localhost:5173/",
  });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, "machine_off");
  assert.match(r.body.error, /Mac Studio/);
  assert.match(r.body.error, /Settings, Browser/);
  const v = await look("m1", await throughHub());
  assert.equal(v.status, 404);
  assert.equal(v.body.code, "machine_off");
  assert.match(v.body.text, /Settings, Browser/);
  // Settings are the server's, word or not
  assert.equal(
    (await json(await view.GET(req("/api/browser", "GET", await owner()))))
      .status,
    404
  );
  assert.equal(serverMod.browserHub().count, 0);
});

test("the hub's word on: only this machine's own chat drives it, and never off its own servers", async () => {
  link.browser = true;
  try {
    // Never another machine, a relay or the link itself
    for (const h of [
      { ...agent(), "x-agentos-from-machine": "hub" },
      { ...agent(), "x-agentos-link-proof": "x" },
      { ...agent(), "x-agentos-link-local": mark },
    ]) {
      const r = await drive(h, { op: "screenshot" });
      assert.equal(r.status, 403);
      assert.equal(r.body.code, "from_machine");
    }
    // Not the owner's page either
    assert.equal(
      (await drive(await owner(), { op: "screenshot" })).body.code,
      "chat_only"
    );
    // A public site it would ask about, and a private one: refused plainly
    for (const url of ["https://github.com/", "http://192.168.1.20/"]) {
      const r = await drive(agent(), { op: "open", url });
      assert.equal(r.status, 403, url);
      assert.equal(r.body.code, "not_here", url);
      assert.match(r.body.error, /dev servers/);
    }
    // Loopback: only its own dev servers, never AgentOS itself
    let r = await drive(agent(), { op: "open", url: "http://localhost:4999/" });
    assert.equal(r.body.code, "not_yours");
    r = await drive(agent(), { op: "open", url: "http://127.0.0.1:3011/" });
    assert.equal(r.body.code, "port_refused");
    r = await drive(agent(), { op: "open", url: "file:///etc/passwd" });
    assert.equal(r.body.code, "scheme");
    r = await drive(agent(), {
      op: "open",
      url: "http://169.254.169.254/latest",
    });
    assert.equal(r.body.code, "blocked_address");
    assert.equal(serverMod.browserHub().count, 0);
  } finally {
    link.browser = false;
  }
});

test("the owner through the hub sees one chat's browser there, marked with the machine", async () => {
  link.browser = true;
  try {
    const v = await look("m1", await throughHub());
    assert.equal(v.status, 200, JSON.stringify(v.body));
    assert.equal(v.body.open, false);
    assert.equal(v.body.where, "Mac Studio");
    assert.equal(v.body.switchOn, true);
    assert.equal(v.body.engine, "fake");
    assert.equal(v.body.projectName, "Harbor");
    // The owner's ops pass the guard (nothing is open to stop)
    const stop = await act("m1", await throughHub(), { op: "stop" });
    assert.equal(stop.body.code, "not_open");
    // Never a chat, a forged mark, AgentOS's own link call, another machine
    for (const h of [
      { ...(await throughHub()), ...agent() },
      { ...(await owner()), "x-agentos-link-local": "f".repeat(64) },
      { ...(await throughHub()), "x-agentos-link-proof": "x" },
      { ...(await throughHub()), "x-agentos-link-machine": "hub" },
      { ...(await throughHub()), "x-agentos-from-machine": "m_0123456789ab" },
    ]) {
      assert.equal((await look("m1", h)).status, 403, JSON.stringify(h));
      assert.equal(
        (await act("m1", h, { op: "stop" })).status,
        403,
        JSON.stringify(h)
      );
      assert.equal(
        (
          await json(
            await shot.GET(
              req("/api/browser/sessions/m1/screenshot", "GET", h),
              ctx("m1")
            )
          )
        ).status,
        403
      );
    }
    // Without the user's proof
    const noProof = { ...(await throughHub()), cookie: "" };
    assert.equal((await look("m1", noProof)).status, 403);
    // Settings are never the machine's
    assert.equal(
      (
        await json(
          await settings.POST(
            req("/api/browser/settings", "POST", await throughHub(), {
              machine: { id: "m_0123456789ab", on: true },
            })
          )
        )
      ).status,
      404
    );
  } finally {
    link.browser = false;
  }
});

// ---------- the manager there: no asks ----------

function rig(asks: boolean) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-browser-m-"));
  const s: BrowserSettings = { ...SETTINGS_DEFAULT, on: true };
  const hub = new BrowserHub({
    driver: fakeDriver,
    resolve: fakeResolver,
    now: () => Date.now(),
    settings: () => s,
    labOn: () => true,
    ports: async () => new Set([5173]),
    refusedPort: (p) => p === 3011,
    preview: () => ({ origin: null, subdomainBase: null }),
    home,
    sessionAlive: () => true,
    noteRecent: () => {
      throw new Error("never noted on a machine");
    },
    allowAlways: () => {
      throw new Error("never on a machine");
    },
    asks: () => asks,
  });
  return {
    hub,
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

const mac: ChatWho = { sessionId: "m1", title: "On the Mac", projectId: "p1" };

test("a machine's manager opens its own dev server; a new site from the page is stopped, never asked", async () => {
  const r = rig(false);
  try {
    // Refused before anything starts
    let a = await r.hub.chatCall(mac, {
      op: "open",
      url: "https://example.org/",
    });
    assert.equal(a.body.code, "not_here");
    assert.equal(r.profiles().length, 0);
    a = await r.hub.chatCall(mac, {
      op: "open",
      url: `http://localhost:5173/?link=${encodeURIComponent("https://example.org/")}`,
    });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(r.profiles().length, 1);
    // A click that leads to a new site: stopped, and no ask is waiting
    a = await r.hub.chatCall(mac, { op: "click", x: 20, y: 20 });
    assert.equal(a.status, 200);
    assert.equal(a.body.asked, undefined);
    const v = r.hub.view("m1", "On the Mac");
    assert.deepEqual(v.asks, []);
    assert.equal(v.state, "driving");
    assert.match(v.url ?? "", /^http:\/\/localhost:5173\//);
    // Closed: the throwaway profile is gone
    a = await r.hub.chatCall(mac, { op: "close" });
    assert.equal(a.body.closed, true);
    assert.equal(r.profiles().length, 0);
  } finally {
    await r.done();
  }
});

test("on the server the same manager still asks the owner", async () => {
  const r = rig(true);
  try {
    const a = await r.hub.chatCall(mac, {
      op: "open",
      url: "https://example.org/",
    });
    assert.equal(a.body.code, "asked");
    assert.equal(r.hub.view("m1", "x").asks.length, 1);
  } finally {
    await r.done();
  }
});

// ---------- launching on macOS ----------

const launch = {
  executable: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  noSandbox: true,
  profileDir: "/tmp/agentos/browser/profiles/m1-abcd",
  proxyPort: 41234,
  viewport: "phone" as const,
  guard: () => true,
  onNote: () => {},
  onEnded: () => {},
};

test("macOS: headless, the mock keychain, its own throwaway profile, never without the sandbox", () => {
  const args = chromeArgs(launch, "darwin");
  for (const want of [
    "--headless=new",
    "--use-mock-keychain",
    `--user-data-dir=${launch.profileDir}`,
    "--remote-debugging-pipe",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-sync",
    "--disable-extensions",
    "--deny-permission-prompts",
    "--proxy-server=http://127.0.0.1:41234",
    "--proxy-bypass-list=<-loopback>",
  ])
    assert.ok(args.includes(want), want);
  for (const never of [
    "--no-sandbox",
    "--password-store=basic",
    "--disable-dev-shm-usage",
  ])
    assert.ok(!args.includes(never), never);
  assert.ok(!args.some((a) => a.startsWith("--remote-debugging-port")));
  assert.ok(!args.some((a) => a.startsWith("--profile-directory")));
  assert.ok(!args.some((a) => a === "--headless" || a === "--headless=old"));
  assert.equal(args.filter((a) => a.startsWith("--user-data-dir")).length, 1);
  assert.equal(args.at(-1), "about:blank");
  // Linux keeps its own switches, and the owner's sandbox choice
  const linux = chromeArgs(launch, "linux");
  assert.ok(linux.includes("--password-store=basic"));
  assert.ok(linux.includes("--no-sandbox"));
  assert.ok(linux.includes("--headless=new"));
});

test("macOS apps: Chrome, Edge and Chromium are names the engine takes", () => {
  const apps = macApps("/Applications");
  assert.deepEqual(apps, [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ]);
  for (const p of apps) {
    assert.equal(enginePathShape(p), p);
    assert.ok(ENGINE_NAME_RE.test(path.basename(p)));
  }
  assert.equal(
    enginePathShape("/Applications/Safari.app/Contents/MacOS/Safari"),
    null
  );
});

test("machineEngine: the fake on the rig; none found is none, never fetched", async () => {
  assert.equal((await machineEngine()).state, "fake");
  delete process.env.AGENTOS_FAKE_BROWSER;
  try {
    let asked = 0;
    const v = await machineEngine(Date.now(), () => {
      asked++;
      return [];
    });
    assert.equal(v.state, "none");
    assert.equal(v.path, null);
    assert.equal(asked, 1);
    // Looked for again only after a minute
    await machineEngine(Date.now() + 1000, () => {
      asked++;
      return [];
    });
    assert.equal(asked, 1);
  } finally {
    process.env.AGENTOS_FAKE_BROWSER = "1";
  }
});

// ---------- the hub's side ----------

const row = (id: string, status = "approved", name = "Mac Studio") =>
  ({ id, status, name }) as MachineRow;

test("the hub's word: Labs' flag and the owner's switch, approved machines only", () => {
  const id = "m_0123456789ab";
  assert.equal(
    machinesMod.browserWordFor(row(id), { lab: true, machines: [id] }),
    true
  );
  assert.equal(
    machinesMod.browserWordFor(row(id), { lab: false, machines: [id] }),
    false
  );
  assert.equal(
    machinesMod.browserWordFor(row(id), { lab: true, machines: [] }),
    false
  );
  assert.equal(
    machinesMod.browserWordFor(row(id, "pending"), {
      lab: true,
      machines: [id],
    }),
    false
  );
});

test("Settings' machine list: whether each can, from what it said when online", () => {
  const caps: Record<string, boolean> = { m_000000000001: true };
  const fakeLink = {
    presence: (id: string) => (id === "m_000000000003" ? "offline" : "online"),
    hasCap: (id: string, cap: string) =>
      cap === CAP_BROWSER ? (caps[id] ?? false) : false,
    tellAgents: () => {},
    tellAgentsAll: () => {},
  };
  const views = machinesMod.machineViews(
    [
      row("m_000000000001", "approved", "Mac Studio"),
      row("m_000000000002", "approved", "Old Mac"),
      row("m_000000000003", "approved", "Laptop"),
      row("m_000000000004", "pending", "New"),
    ],
    fakeLink,
    ["m_000000000001", "m_000000000003"]
  );
  assert.deepEqual(views, [
    {
      id: "m_000000000001",
      name: "Mac Studio",
      online: true,
      able: true,
      on: true,
    },
    {
      id: "m_000000000002",
      name: "Old Mac",
      online: true,
      able: false,
      on: false,
    },
    {
      id: "m_000000000003",
      name: "Laptop",
      online: false,
      able: null,
      on: true,
    },
  ]);
});
