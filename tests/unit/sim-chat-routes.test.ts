/**
 * The hub's chat routes: POST /api/sim/chat (a chat's simulator tools) and
 * POST /api/sim/chats (the owner's sign). Who may call which, and a 404 as
 * if they weren't there with Labs' iOS Simulator off.
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-simchat-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home", ".agent-os");
process.env.HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });
for (const key of [
  "OIDC_ISSUER",
  "OIDC_CLIENT_ID",
  "OIDC_CLIENT_SECRET",
  "AGENT_OS_PUBLIC_URL",
  "AUTH_SECRET",
])
  delete process.env[key];

const HOST = "agent.example.com";
type Post = (r: Request) => Promise<Response>;
let chat: Post;
let chats: Post;
let flags: typeof import("../../lib/flags");
let cookie = "";

before(async () => {
  const db = (await import("../../lib/db")).getDb();
  db.prepare(
    "INSERT INTO sessions (id, name, tmux_name, agent_type) VALUES (?, ?, ?, ?)"
  ).run("s1", "Toolbar fix", "claude-s1", "claude");
  chat = (await import("../../app/api/sim/chat/route")).POST;
  chats = (await import("../../app/api/sim/chats/route")).POST;
  flags = await import("../../lib/flags");
  const proof = await import("../../lib/user-proof");
  cookie = `${proof.USER_PROOF_COOKIE}=${proof.userSecret()}`;
});

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const owner = () => ({
  host: HOST,
  origin: `https://${HOST}`,
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
  cookie,
});
const agent = (actor = "claude-s1") => ({
  host: HOST,
  "content-type": "application/json",
  "x-agentos-origin": "agent",
  "x-agentos-actor": actor,
});
const req = (
  url: string,
  headers: Record<string, string>,
  body: unknown = {}
) =>
  new Request(`https://${HOST}${url}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });

test("flag off: both routes answer 404 to everyone", async () => {
  flags.setFlags({ simulator: false, machines: true });
  for (const h of [owner(), agent()]) {
    assert.equal(
      (await chat(req("/api/sim/chat", h, { op: "list", machine: "x" })))
        .status,
      404
    );
    assert.equal((await chats(req("/api/sim/chats", h))).status, 404);
  }
  flags.setFlags({ simulator: true, machines: false });
  assert.equal(
    (await chat(req("/api/sim/chat", agent(), { op: "list", machine: "x" })))
      .status,
    404
  );
});

test("chat route: only a chat here, by its own session", async () => {
  flags.setFlags({ simulator: true, machines: true });
  let r = await chat(
    req("/api/sim/chat", owner(), { op: "list", machine: "x" })
  );
  assert.equal(r.status, 403);
  assert.equal((await r.json()).code, "chat_only");
  r = await chat(
    req(
      "/api/sim/chat",
      { ...agent(), origin: `https://${HOST}` },
      { op: "list", machine: "x" }
    )
  );
  assert.equal(
    (await r.json()).code,
    "chat_only",
    "a browser can't pose as a chat"
  );
  r = await chat(
    req(
      "/api/sim/chat",
      { ...agent(), "x-agentos-from-machine": "m_0123456789ab" },
      { op: "list" }
    )
  );
  assert.equal(r.status, 403);
  r = await chat(
    req("/api/sim/chat", agent("claude-nobody"), { op: "list", machine: "x" })
  );
  assert.equal(r.status, 403);
  assert.equal((await r.json()).error, "Which session?");
  r = await chat(
    req("/api/sim/chat", agent(), { op: "list", machine: "here" })
  );
  assert.equal(r.status, 409);
  assert.equal((await r.json()).code, "not_linked_mac");
  r = await chat(
    req("/api/sim/chat", agent(), { op: "list", machine: "Nope" })
  );
  assert.equal(r.status, 404);
  r = await chat(req("/api/sim/chat", agent(), { op: "fly", machine: "x" }));
  assert.equal(r.status, 400);
});

test("chats route: the owner's page only", async () => {
  flags.setFlags({ simulator: true, machines: true });
  let r = await chats(req("/api/sim/chats", agent()));
  assert.equal(r.status, 403);
  r = await chats(
    req("/api/sim/chats", { host: HOST, "content-type": "application/json" })
  );
  assert.equal(r.status, 403);
  r = await chats(req("/api/sim/chats", owner()));
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { v: 1, uses: [], allowedMacs: 0 });
});
