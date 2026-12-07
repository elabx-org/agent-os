import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// lib/db reads DB_PATH when it loads, so the env is set before the imports
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-todos-routes-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;
delete process.env.AGENTOS_MACHINE_MODE;
delete process.env.OIDC_ISSUER;
delete process.env.AUTH_SECRET;

const HOST = "agent.example.com";
const MACHINE = "m_0123456789ab";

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
/** A chat through the MCP tools: its marker and its own tmux */
const agent = (tmux = "claude-s1") => ({
  host: "127.0.0.1:3011",
  "x-agentos-origin": "agent",
  "x-agentos-actor": tmux,
});
/** A chat that also forged the owner's page headers: still a chat */
const forged = async () => ({ ...(await owner()), ...agent() });
const machine = async () => ({
  ...(await owner()),
  "x-agentos-from-machine": MACHINE,
});
const overLink = async () => ({
  ...(await owner()),
  "x-agentos-link-proof": "x",
});
const crossSite = async () => ({
  ...(await owner()),
  "sec-fetch-site": "cross-site",
});
/** A local script with neither proof nor a chat's marker */
const script = () => ({ host: "127.0.0.1:3011" });

type Handler = (r: Request, ctx?: unknown) => Promise<Response>;
let list: { GET: Handler; POST: Handler };
let one: { GET: Handler; PATCH: Handler; DELETE: Handler };
let start: { POST: Handler };
let done: { POST: Handler };
let reopen: { POST: Handler };
let flags: typeof import("../../lib/flags");
let dbm: typeof import("../../lib/db");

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
  return {
    status: res.status,
    body: (await res.json()) as Record<string, any>,
  };
}

const create = async (headers: Record<string, string>, body: unknown) =>
  json(await list.POST(req("/api/todos", "POST", headers, body)));
const patch = async (
  id: string,
  headers: Record<string, string>,
  body: unknown
) =>
  json(
    await one.PATCH(req(`/api/todos/${id}`, "PATCH", headers, body), ctx(id))
  );
const startIt = async (
  id: string,
  headers: Record<string, string>,
  body: unknown
) =>
  json(
    await start.POST(
      req(`/api/todos/${id}/start`, "POST", headers, body),
      ctx(id)
    )
  );
const doneIt = async (id: string, headers: Record<string, string>) =>
  json(
    await done.POST(req(`/api/todos/${id}/done`, "POST", headers, {}), ctx(id))
  );
const reopenIt = async (id: string, headers: Record<string, string>) =>
  json(
    await reopen.POST(
      req(`/api/todos/${id}/reopen`, "POST", headers, {}),
      ctx(id)
    )
  );
const remove = async (id: string, headers: Record<string, string>) =>
  json(await one.DELETE(req(`/api/todos/${id}`, "DELETE", headers), ctx(id)));
const readAll = async (headers: Record<string, string>) =>
  json(await list.GET(req("/api/todos", "GET", headers)));

before(async () => {
  const log = console.log;
  console.log = () => {};
  try {
    dbm = await import("../../lib/db");
    dbm.getDb();
    flags = await import("../../lib/flags");
    list = (await import("../../app/api/todos/route")) as never;
    one = (await import("../../app/api/todos/[id]/route")) as never;
    start = (await import("../../app/api/todos/[id]/start/route")) as never;
    done = (await import("../../app/api/todos/[id]/done/route")) as never;
    reopen = (await import("../../app/api/todos/[id]/reopen/route")) as never;
  } finally {
    console.log = log;
  }
  const db = dbm.getDb();
  db.prepare(
    `INSERT INTO projects (id, name, working_directory) VALUES ('p1', 'Harbor', ?)`
  ).run(tmp);
  db.prepare(
    `INSERT INTO sessions (id, name, tmux_name, working_directory, project_id, agent_type)
     VALUES ('s1', 'Toolbar fix', 'claude-s1', ?, 'p1', 'claude'),
            ('s2', 'Other chat', 'claude-s2', ?, 'p1', 'claude'),
            ('s3', 'Fresh chat', 'claude-s3', ?, 'p1', 'claude')`
  ).run(tmp, tmp, tmp);
  db.prepare(
    `INSERT INTO machines (id, name, public_key, status, created_at, agents)
     VALUES (?, 'Mac Studio', 'key', 'approved', 1, 1),
            ('m_aaaaaaaaaaaa', 'Old Mac', 'key2', 'approved', 1, 0)`
  ).run(MACHINE);
  flags.setFlags({ todos: true });
});

after(() => {
  try {
    flags.setFlags({ todos: false });
  } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("flag off: every route is 404 for everyone, and nothing is written", async () => {
  flags.setFlags({ todos: false });
  try {
    const o = await owner();
    assert.equal((await readAll(o)).status, 404);
    assert.equal((await create(o, { title: "x" })).status, 404);
    assert.equal((await create(agent(), { title: "x" })).status, 404);
    assert.equal(
      (await patch("todo_0123456789ab", o, { title: "x" })).status,
      404
    );
    assert.equal((await startIt("todo_0123456789ab", o, {})).status, 404);
    assert.equal((await doneIt("todo_0123456789ab", o)).status, 404);
    assert.equal((await reopenIt("todo_0123456789ab", o)).status, 404);
    assert.equal((await remove("todo_0123456789ab", o)).status, 404);
    const n = dbm.getDb().prepare(`SELECT COUNT(*) AS n FROM todos`).get() as {
      n: number;
    };
    assert.equal(n.n, 0);
  } finally {
    flags.setFlags({ todos: true });
  }
});

test("the owner adds, reads, edits and orders to-dos", async () => {
  const o = await owner();
  const a = await create(o, {
    title: "First",
    notes: "Do it",
    projectId: "p1",
  });
  assert.equal(a.status, 201);
  assert.equal(a.body.todo.state, "todo");
  assert.deepEqual(a.body.todo.createdBy, { kind: "you" });
  // The project's name comes from its record here
  assert.equal(a.body.todo.projectName, "Harbor");
  const b = await create(o, { title: "Second" });
  const c = await create(o, { title: "Third" });
  const all = await readAll(o);
  assert.equal(all.status, 200);
  const ids = [a, b, c].map((x) => x.body.todo.id);
  const order = () =>
    dbm
      .getDb()
      .prepare(
        `SELECT id FROM todos WHERE state = 'todo' AND id IN (?, ?, ?) ORDER BY position`
      )
      .all(...ids)
      .map((r) => (r as { id: string }).id);
  assert.deepEqual(order(), ids);
  const moved = await patch(ids[2], o, { position: 0 });
  assert.equal(moved.status, 200);
  assert.deepEqual(order(), [ids[2], ids[0], ids[1]]);
  const edited = await patch(ids[0], o, { title: "First, better" });
  assert.equal(edited.body.todo.title, "First, better");
  assert.equal(edited.body.todo.editedBy, null);
  // A project filter
  const p1 = await json(await list.GET(req("/api/todos?project=p1", "GET", o)));
  assert.deepEqual(
    p1.body.todos.map((t: { id: string }) => t.id),
    [ids[0]]
  );
  assert.equal(
    (await create(o, { title: "x", projectId: "nope" })).body.code,
    "project"
  );
  assert.equal(
    (await create(o, { title: "x", machine: "m_ffffffffffff" })).body.code,
    "machine"
  );
});

test("a chat adds and edits; the to-do says so, and the owner's edit clears it", async () => {
  const added = await create(agent(), {
    title: "<b>Hinge gap</b> $(rm -rf ~)",
    notes: "<script>alert(1)</script>",
  });
  assert.equal(added.status, 201);
  const t = added.body.todo;
  // Text from a chat is data: kept and sent back as the same text
  assert.equal(t.title, "<b>Hinge gap</b> $(rm -rf ~)");
  assert.equal(t.notes, "<script>alert(1)</script>");
  assert.deepEqual(t.createdBy, {
    kind: "chat",
    sessionId: "s1",
    name: "Toolbar fix",
  });
  assert.equal(t.state, "todo");
  assert.equal(t.chat, null);
  const edited = await patch(t.id, agent("claude-s2"), {
    notes: "Also the fold",
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.todo.editedBy.name, "Other chat");
  const mine = await patch(t.id, await owner(), { title: "Hinge gap" });
  assert.equal(mine.body.todo.editedBy, null);
  // A chat with no tmux of ours is still a chat
  const unknown = await create(agent("not-ours"), { title: "Who" });
  assert.deepEqual(unknown.body.todo.createdBy, {
    kind: "chat",
    sessionId: null,
    name: "a chat",
  });
  // A chat's machine is a label; its project id there isn't checked or kept
  const there = await create(agent(), {
    title: "On the Mac",
    machine: MACHINE,
    projectId: "p9",
    projectName: "Feather",
  });
  assert.equal(there.status, 201);
  assert.equal(there.body.todo.projectId, null);
  assert.equal(there.body.todo.projectName, "Feather");
});

test("a chat is refused start, delete, done, reopen, the state, a link and the order", async () => {
  const { body } = await create(await owner(), { title: "Owner's" });
  const id = body.todo.id;
  for (const headers of [agent(), await forged()]) {
    const s = await startIt(id, headers, { target: "hub", sessionId: "s1" });
    assert.equal(s.status, 403);
    assert.equal(s.body.code, "user_only");
    assert.equal((await remove(id, headers)).status, 403);
    assert.equal((await doneIt(id, headers)).status, 403);
    assert.equal((await reopenIt(id, headers)).status, 403);
    for (const change of [
      { state: "done" },
      { state: "started" },
      { sessionId: "s1" },
      { sessionTarget: "hub" },
      { position: 0 },
    ]) {
      const r = await patch(id, headers, change);
      assert.equal(r.status, 403, JSON.stringify(change));
      assert.equal(r.body.code, "agent_not_allowed");
    }
    assert.equal(
      (await create(headers, { title: "x", state: "done" })).body.code,
      "agent_not_allowed"
    );
  }
  const row = (
    await json(
      await one.GET(req(`/api/todos/${id}`, "GET", await owner()), ctx(id))
    )
  ).body.todo;
  assert.equal(row.state, "todo");
  assert.equal(row.chat, null);
});

test("a linked machine, the link, another site and a bare script are refused", async () => {
  const { body } = await create(await owner(), { title: "Guarded" });
  const id = body.todo.id;
  for (const headers of [await machine(), await overLink()]) {
    assert.equal((await readAll(headers)).status, 403);
    assert.equal((await create(headers, { title: "x" })).status, 403);
    assert.equal((await patch(id, headers, { title: "x" })).status, 403);
    assert.equal(
      (await startIt(id, headers, { target: "hub", sessionId: "s3" })).status,
      403
    );
    assert.equal((await doneIt(id, headers)).status, 403);
    assert.equal((await remove(id, headers)).status, 403);
  }
  // A machine's chat marked as an agent too: still refused
  const both = { ...(await machine()), "x-agentos-origin": "agent" };
  assert.equal((await create(both, { title: "x" })).status, 403);
  for (const headers of [await crossSite(), script()]) {
    assert.equal((await create(headers, { title: "x" })).status, 403);
    assert.equal((await doneIt(id, headers)).status, 403);
    assert.equal((await remove(id, headers)).status, 403);
  }
  assert.equal((await readAll(script())).status, 403);
  // A chat may read
  assert.equal((await readAll(agent())).status, 200);
});

test("bodies: JSON only, capped, over-long refused", async () => {
  const o = await owner();
  const notJson = await list.POST(
    new Request(`https://${HOST}/api/todos`, {
      method: "POST",
      headers: { ...o, "content-type": "text/plain" },
      body: "title=x",
    })
  );
  assert.equal(notJson.status, 415);
  const big = await create(o, { title: "x", notes: "n".repeat(20_000) });
  assert.equal(big.status, 413);
  const long = await create(agent(), { title: "t".repeat(201) });
  assert.equal(long.status, 400);
  assert.equal(long.body.code, "too_long");
  const bad = await list.POST(
    new Request(`https://${HOST}/api/todos`, {
      method: "POST",
      headers: { ...agent(), "content-type": "application/json" },
      body: "{not json",
    })
  );
  assert.equal(bad.status, 400);
  assert.equal((await patch("nope", o, { title: "x" })).status, 404);
  assert.equal(
    (await patch("todo_ffffffffffff", o, { title: "x" })).status,
    404
  );
});

test("start links the owner's chat; it can't start twice; a chat then only adds notes", async () => {
  const o = await owner();
  const { body } = await create(o, { title: "Ship it", notes: "Carefully" });
  const id = body.todo.id;
  assert.equal(
    (await startIt(id, o, { target: "hub", sessionId: "nope" })).body.code,
    "no_chat"
  );
  assert.equal(
    (await startIt(id, o, { target: "m_ffffffffffff", sessionId: "x1" }))
      .status,
    400
  );
  // A machine that doesn't allow agents isn't offered
  assert.equal(
    (await startIt(id, o, { target: "m_aaaaaaaaaaaa", sessionId: "x1" }))
      .status,
    400
  );
  assert.equal(
    (await startIt(id, o, { target: "hub", sessionId: "a b;c" })).status,
    400
  );
  const s = await startIt(id, o, {
    target: "hub",
    sessionId: "s1",
    sessionName: "ignored",
  });
  assert.equal(s.status, 200);
  assert.equal(s.body.todo.state, "started");
  assert.deepEqual(
    { ...s.body.todo.chat, startedAt: 0 },
    { sessionId: "s1", target: "hub", name: "Toolbar fix", startedAt: 0 }
  );
  assert.equal(
    (await startIt(id, o, { target: "hub", sessionId: "s3" })).status,
    409
  );
  // Started: a chat's change beyond a note is refused, a note is kept
  const refused = await patch(id, agent("claude-s2"), { title: "Other" });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.code, "started");
  const noted = await patch(id, agent("claude-s2"), {
    appendNote: "Run passed",
  });
  assert.equal(noted.body.todo.notes, "Carefully\n\nOther chat: Run passed");
  // Only its own chat asks to close it
  assert.equal(
    (await patch(id, agent("claude-s2"), { askToClose: true })).body.code,
    "not_yours"
  );
  const asked = await patch(id, agent("claude-s1"), { askToClose: true });
  assert.equal(asked.body.todo.closeAsked.by, "Toolbar fix");
  assert.equal(asked.body.todo.state, "started");
  // A linked machine that allows agents: the owner's page names the chat
  const other = (await create(o, { title: "On the Mac" })).body.todo.id;
  const there = await startIt(other, o, {
    target: MACHINE,
    sessionId: "abc-123",
    sessionName: "Closed layout <toolbar>",
  });
  assert.equal(there.status, 200);
  assert.equal(there.body.todo.chat.target, MACHINE);
  assert.equal(there.body.todo.chat.name, "Closed layout <toolbar>");
});

test("done and reopen are the owner's; reopen goes back to the chat or to To do", async () => {
  const o = await owner();
  const plain = (await create(o, { title: "Plain" })).body.todo.id;
  const d = await doneIt(plain, o);
  assert.equal(d.body.todo.state, "done");
  assert.ok(d.body.todo.doneAt);
  const r = await reopenIt(plain, o);
  assert.equal(r.body.todo.state, "todo");
  assert.equal(r.body.todo.doneAt, null);
  const chat = (await create(o, { title: "With a chat" })).body.todo.id;
  await startIt(chat, o, { target: "hub", sessionId: "s2" });
  await patch(chat, agent("claude-s2"), { askToClose: true });
  assert.equal((await doneIt(chat, o)).body.todo.state, "done");
  const back = await reopenIt(chat, o);
  assert.equal(back.body.todo.state, "started");
  assert.equal(back.body.todo.chat.sessionId, "s2");
  assert.equal(back.body.todo.closeAsked, null);
  // A done one can't be started
  await doneIt(plain, o);
  assert.equal(
    (await startIt(plain, o, { target: "hub", sessionId: "s3" })).status,
    409
  );
  // Ordering a started one is refused for the owner too
  assert.equal((await patch(chat, o, { position: 0 })).body.code, "not_todo");
  assert.equal((await doneIt("todo_ffffffffffff", o)).status, 404);
});

test("delete is the owner's alone", async () => {
  const o = await owner();
  const id = (await create(agent(), { title: "Delete me" })).body.todo.id;
  assert.equal((await remove(id, agent())).status, 403);
  assert.equal((await remove(id, o)).status, 200);
  assert.equal((await remove(id, o)).status, 404);
});

test("numbers: per project, never reused there, a new one on a move", async () => {
  const o = await owner();
  dbm
    .getDb()
    .prepare(
      `INSERT INTO projects (id, name, working_directory) VALUES ('p2', 'Quay', ?)`
    )
    .run(tmp);
  const a = (await create(o, { title: "Q one", projectId: "p2" })).body.todo;
  const b = (await create(agent(), { title: "Q two", projectName: "quay" }))
    .body.todo;
  assert.equal(a.number, 1);
  assert.equal(b.number, 2);
  assert.equal((await remove(b.id, o)).status, 200);
  const c = (await create(o, { title: "Q three", projectId: "p2" })).body.todo;
  assert.equal(c.number, 3);
  // Harbor counts on its own
  const h = (await create(o, { title: "H", projectId: "p1" })).body.todo;
  assert.ok(h.number >= 1);
  const moved = await patch(a.id, o, { projectId: "p1", projectName: null });
  assert.equal(moved.body.todo.projectName, "Harbor");
  assert.equal(moved.body.todo.number, h.number + 1);
  // A change that keeps the project keeps the number
  const same = await patch(c.id, o, { title: "Q three, again" });
  assert.equal(same.body.todo.number, 3);
});

test("priority and due: the owner sets and changes them; a chat is refused", async () => {
  const o = await owner();
  const made = await create(o, {
    title: "Due soon",
    priority: "urgent",
    due: "2026-12-10",
  });
  assert.equal(made.status, 201);
  assert.equal(made.body.todo.priority, "urgent");
  assert.equal(made.body.todo.due, "2026-12-10");
  const id = made.body.todo.id;
  const changed = await patch(id, o, { priority: "low", due: null });
  assert.equal(changed.body.todo.priority, "low");
  assert.equal(changed.body.todo.due, null);
  const byChat = await create(agent(), { title: "x", priority: "high" });
  assert.equal(byChat.status, 403);
  assert.equal(byChat.body.code, "agent_not_allowed");
  const chatEdit = await patch(id, agent(), { due: "2026-12-11" });
  assert.equal(chatEdit.status, 403);
  assert.equal((await patch(id, o, { due: "12/10/2026" })).status, 400);
  // The MCP's own fields still work for a chat
  assert.equal((await patch(id, agent(), { title: "Due later" })).status, 200);
});

test("timeline: what happened is stored and read with the to-do", async () => {
  const o = await owner();
  const getOne = async (id: string, headers: Record<string, string>) =>
    json(await one.GET(req(`/api/todos/${id}`, "GET", headers), ctx(id)));
  const id = (await create(agent("claude-s2"), { title: "Timeline" })).body.todo
    .id;
  await patch(id, agent("claude-s2"), { notes: "More" });
  await patch(id, o, { title: "Timeline, owner", priority: "high" });
  await startIt(id, o, { target: "hub", sessionId: "s3" });
  const store = await import("../../lib/todos/store");
  const watch = await import("../../lib/todos/watch");
  // An answer with no open question isn't logged; one to it is
  watch.noteAnswered("s3", "Yes", "you");
  store.recordEvent(id, "asked", "the chat", "Which database?");
  watch.noteAnswered("s3", "Postgres", "you");
  await patch(id, agent("claude-s3"), { askToClose: true });
  await doneIt(id, o);
  await reopenIt(id, o);
  const read = await getOne(id, o);
  assert.equal(read.status, 200);
  assert.deepEqual(
    read.body.timeline.map((e: { kind: string; by: string }) => [e.kind, e.by]),
    [
      ["created", "Other chat"],
      ["edited", "Other chat"],
      ["edited", "you"],
      ["started", "you"],
      ["asked", "the chat"],
      ["answered", "you"],
      ["close_asked", "Fresh chat"],
      ["done", "you"],
      ["reopened", "you"],
    ]
  );
  assert.equal(read.body.timeline[2].detail, "the title and the priority");
  assert.equal(read.body.timeline[3].detail, "Fresh chat");
  assert.equal(read.body.timeline[5].detail, "Postgres");
  // A chat reads it too; a machine doesn't
  assert.equal((await getOne(id, agent())).status, 200);
  assert.equal((await getOne(id, await machine())).status, 403);
  // Deleting the to-do takes its timeline
  await remove(id, o);
  assert.equal(store.listEvents(id).length, 0);
});
