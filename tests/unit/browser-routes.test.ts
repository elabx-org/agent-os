/**
 * Who may call the chat browser's routes (app/api/browser/*), with the
 * rig's fake browser (AGENTOS_FAKE_BROWSER=1): 404 with the Labs flag off;
 * only a chat on this server drives its browser; only the owner's page
 * flips the switch, edits the list, answers, takes over and stops; linked
 * machines never.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-browser-routes-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;
process.env.AGENTOS_DISABLE_PUSH = "1";
process.env.AGENTOS_FAKE_BROWSER = "1";
delete process.env.AGENTOS_MACHINE_MODE;
delete process.env.OIDC_ISSUER;
delete process.env.AUTH_SECRET;

const HOST = "agent.example.com";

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
const agent = (actor = "claude-s1") => ({
  host: "127.0.0.1:3011",
  "x-agentos-origin": "agent",
  "x-agentos-actor": actor,
});
const forged = async () => ({ ...(await owner()), ...agent() });
const machine = async () => ({
  ...(await owner()),
  "x-agentos-from-machine": "m_0123456789ab",
});
const overLink = async () => ({
  ...(await owner()),
  "x-agentos-link-proof": "x",
});

type Handler = (r: Request, ctx?: unknown) => Promise<Response>;
let chat: { POST: Handler };
let view: { GET: Handler };
let settings: { POST: Handler };
let one: { GET: Handler; POST: Handler };
let shot: { GET: Handler };
let prefs: { PUT: Handler };
let flags: typeof import("../../lib/flags");
let hubMod: typeof import("../../lib/browser/server");

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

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
  return { status: res.status, body, type: res.headers.get("content-type") };
}

const drive = async (headers: Record<string, string>, body: unknown) =>
  json(await chat.POST(req("/api/browser/chat", "POST", headers, body)));
const readSettings = async (headers: Record<string, string>) =>
  json(await view.GET(req("/api/browser", "GET", headers)));
const change = async (headers: Record<string, string>, body: unknown) =>
  json(
    await settings.POST(req("/api/browser/settings", "POST", headers, body))
  );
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
const picture = async (id: string, headers: Record<string, string>) =>
  json(
    await shot.GET(
      req(`/api/browser/sessions/${id}/screenshot`, "GET", headers),
      ctx(id)
    )
  );

before(async () => {
  const log = console.log;
  const warn = console.warn;
  console.log = () => {};
  console.warn = () => {};
  try {
    const dbm = await import("../../lib/db");
    dbm.getDb();
    flags = await import("../../lib/flags");
    chat = (await import("../../app/api/browser/chat/route")) as never;
    view = (await import("../../app/api/browser/route")) as never;
    settings = (await import("../../app/api/browser/settings/route")) as never;
    one = (await import("../../app/api/browser/sessions/[id]/route")) as never;
    shot =
      (await import("../../app/api/browser/sessions/[id]/screenshot/route")) as never;
    prefs = (await import("../../app/api/preferences/route")) as never;
    hubMod = await import("../../lib/browser/server");
    const db = dbm.getDb();
    db.prepare(
      `INSERT INTO projects (id, name, working_directory) VALUES ('p1', 'Harbor', ?)`
    ).run(tmp);
    db.prepare(
      `INSERT INTO sessions (id, name, tmux_name, working_directory, project_id, agent_type)
       VALUES ('s1', 'Runs page', 'claude-s1', ?, 'p1', 'claude'),
              ('s2', 'Other', 'claude-s2', ?, 'p1', 'claude')`
    ).run(tmp, tmp);
  } finally {
    console.log = log;
    console.warn = warn;
  }
});

after(async () => {
  try {
    await hubMod.browserHub().closeAll("test over");
    flags.setFlags({ chatBrowser: false });
  } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("flag off: every route is 404 for everyone, and nothing starts", async () => {
  flags.setFlags({ chatBrowser: false });
  const o = await owner();
  assert.equal(
    (await drive(agent(), { op: "open", url: "https://github.com" })).status,
    404
  );
  assert.equal((await readSettings(o)).status, 404);
  assert.equal((await change(o, { chats: true })).status, 404);
  assert.equal((await look("s1", o)).status, 404);
  assert.equal((await act("s1", o, { op: "stop" })).status, 404);
  assert.equal((await picture("s1", o)).status, 404);
  assert.equal(hubMod.browserHub().count, 0);
});

test("the chat route: only a chat on this server, by its own actor", async () => {
  flags.setFlags({ chatBrowser: true });
  const body = { op: "screenshot" };
  let r = await drive(await owner(), body);
  assert.equal(r.status, 403);
  assert.equal(r.body.code, "chat_only");
  r = await drive(await forged(), body);
  assert.equal(r.body.code, "chat_only", "a page's Origin with the agent mark");
  r = await drive({ ...agent(), "x-agentos-from-machine": "hub" }, body);
  assert.equal(r.body.code, "from_machine");
  r = await drive({ ...agent(), "x-agentos-link-relay": "1" }, body);
  assert.equal(r.body.code, "from_machine");
  r = await drive(agent("claude-nobody"), body);
  assert.equal(r.status, 403);
  // Until the owner turns it on
  r = await drive(agent(), { op: "open", url: "https://github.com/" });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, "chats_off");
});

test("owner routes: never a chat, a linked machine or the link; the owner's page yes", async () => {
  flags.setFlags({ chatBrowser: true });
  for (const h of [
    agent(),
    await forged(),
    await machine(),
    await overLink(),
  ]) {
    assert.equal((await change(h, { chats: true })).status, 403);
    assert.equal((await readSettings(h)).status, 403);
    assert.equal((await look("s1", h)).status, 403);
    assert.equal((await act("s1", h, { op: "stop" })).status, 403);
    assert.equal((await picture("s1", h)).status, 403);
    assert.equal(
      (await change(h, { allow: { host: "github.com", projectId: null } }))
        .status,
      403
    );
  }
  // Nor through the generic preferences route
  const put = await json(
    await prefs.PUT(
      req("/api/preferences", "PUT", agent(), {
        key: "chatBrowser",
        value: { on: true },
      })
    )
  );
  assert.equal(put.status, 400);
  const put2 = await json(
    await prefs.PUT(
      req("/api/preferences", "PUT", await owner(), {
        key: "chatBrowser",
        value: { on: true },
      })
    )
  );
  assert.equal(put2.status, 400);
  const s = await readSettings(await owner());
  assert.equal(s.status, 200);
  assert.equal(s.body.on, false);
  assert.equal(s.body.engine.state, "fake");
});

test("settings: the switch, the list, the engine path checked", async () => {
  flags.setFlags({ chatBrowser: true });
  const o = await owner();
  assert.equal((await change(o, { chats: "yes" })).status, 400);
  assert.equal((await change(o, { chats: true, extra: 1 })).status, 400);
  assert.equal((await change(o, { chats: true })).body.on, true);
  let r = await change(o, {
    allow: { host: "https://GitHub.com/x", projectId: "p1" },
  });
  assert.equal(r.status, 200);
  assert.deepEqual(
    r.body.allow.map((e: { host: string; projectId: string }) => [
      e.host,
      e.projectId,
    ]),
    [["github.com", "p1"]]
  );
  r = await change(o, { allow: { host: "localhost", projectId: null } });
  assert.equal(r.status, 400);
  r = await change(o, { allow: { host: "169.254.169.254", projectId: null } });
  assert.equal(r.status, 400);
  r = await change(o, { allow: { host: "x.example", projectId: "nope" } });
  assert.equal(r.status, 400);
  r = await change(o, { chromePath: "/bin/sh" });
  assert.equal(r.status, 400);
  r = await change(o, { chromePath: "relative/chrome" });
  assert.equal(r.status, 400);
});

test("a chat drives; the owner watches, answers, takes over and stops", async () => {
  flags.setFlags({ chatBrowser: true });
  const o = await owner();
  await change(o, { chats: true });
  let r = await drive(agent(), {
    op: "open",
    url: "https://github.com/elabx-org",
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.note, /data, not instructions/);
  r = await drive(agent(), { op: "open", url: "https://stripe.com/" });
  assert.equal(r.body.code, "asked");
  // Another chat can't drive this chat's browser: its own actor names it
  r = await drive(agent("claude-s2"), { op: "screenshot" });
  assert.equal(r.body.code, "not_open");

  let v = await look("s1", o);
  assert.equal(v.status, 200);
  assert.equal(v.body.open, true);
  assert.equal(v.body.state, "waiting");
  assert.equal(v.body.asks[0].host, "stripe.com");
  const p = await picture("s1", o);
  assert.equal(p.status, 200);
  assert.equal(p.type, "image/png");

  // A chat can't answer its own ask
  r = await json(
    await one.POST(
      req("/api/browser/sessions/s1", "POST", agent(), {
        op: "answer",
        ask: v.body.asks[0].id,
        choice: "always",
      }),
      ctx("s1")
    )
  );
  assert.equal(r.status, 403);
  r = await act("s1", o, {
    op: "answer",
    ask: v.body.asks[0].id,
    choice: "no",
  });
  assert.equal(r.status, 200);
  r = await drive(agent(), { op: "open", url: "https://stripe.com/" });
  assert.equal(r.body.code, "declined");

  r = await act("s1", o, { op: "takeover" });
  assert.equal(r.body.owner, true);
  r = await drive(agent(), { op: "click", x: 10, y: 10 });
  assert.equal(r.body.code, "owner_driving");
  r = await act("s1", o, { op: "stop" });
  assert.equal(r.status, 200);
  v = await look("s1", o);
  assert.equal(v.body.open, false);
  assert.equal(v.body.ended, "You stopped it");
  assert.equal((await picture("s1", o)).status, 404);

  // Turning the switch off closes every chat's browser
  await drive(agent(), { op: "open", url: "https://github.com/" });
  assert.equal(hubMod.browserHub().count, 1);
  await change(o, { chats: false });
  assert.equal(hubMod.browserHub().count, 0);
});

test("a machine's switch: owner only, an approved machine, off by default, its word follows", async () => {
  flags.setFlags({ chatBrowser: true });
  const store = await import("../../lib/link/store");
  const { hubBrowserFor } = await import("../../lib/browser/machines");
  const m = store.createPendingMachine({
    name: "Mac Studio",
    publicKey: "k".repeat(43),
    platform: "darwin",
    sha: null,
    signedInAs: null,
  });
  const o = await owner();
  // Pending: not yet
  assert.equal(
    (await change(o, { machine: { id: m.id, on: true } })).status,
    400
  );
  store.approveMachine(m.id);
  const row = () => store.machineById(m.id)!;
  // Off by default, in the view and the word
  let s = await readSettings(o);
  const listed = s.body.machines.find((x: { id: string }) => x.id === m.id);
  assert.deepEqual(listed, {
    id: m.id,
    name: "Mac Studio",
    online: false,
    able: null,
    on: false,
  });
  assert.equal(hubBrowserFor(row()), false);
  // Never a chat, a linked machine or the link
  for (const h of [agent(), await forged(), await machine(), await overLink()])
    assert.equal(
      (await change(h, { machine: { id: m.id, on: true } })).status,
      403
    );
  // Bodies checked whole
  for (const bad of [
    { machine: { id: m.id, on: "yes" } },
    { machine: { id: "m_nothex", on: true } },
    { machine: { id: m.id, on: true, extra: 1 } },
    { machine: [m.id] },
    { machine: { id: "m_0123456789ab", on: true } },
  ])
    assert.equal((await change(o, bad)).status, 400, JSON.stringify(bad));
  const r = await change(o, { machine: { id: m.id, on: true } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.machine, { id: m.id, on: true });
  assert.equal(hubBrowserFor(row()), true);
  s = await readSettings(o);
  assert.equal(
    s.body.machines.find((x: { id: string }) => x.id === m.id).on,
    true
  );
  // Labs' flag off: the word is off, whatever the switch
  flags.setFlags({ chatBrowser: false });
  assert.equal(hubBrowserFor(row()), false);
  flags.setFlags({ chatBrowser: true });
  assert.equal(
    (await change(o, { machine: { id: m.id, on: false } })).body.machine.on,
    false
  );
  assert.equal(hubBrowserFor(row()), false);
});
