/**
 * Labs' Research's routes (/api/asks, /api/asks/[id]): 404 with the flag
 * off, a chat or a linked machine refused, the owner's page reads and the
 * owner alone starts, stops and deletes. No chat is started: the loop is
 * off here (AGENTOS_DISABLE_TICKERS), so a new run stays queued.
 */

import { before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-asks-routes-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home");
process.env.AGENTOS_DISABLE_TICKERS = "1";
process.env.AGENTOS_DISABLE_PUSH = "1";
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
const agent = () => ({
  host: "127.0.0.1:3011",
  "x-agentos-origin": "agent",
  "x-agentos-actor": "claude-s1",
});
const forged = async () => ({ ...(await owner()), ...agent() });
const machine = async () => ({
  ...(await owner()),
  "x-agentos-from-machine": "m_0123456789ab",
});
const script = () => ({ host: "127.0.0.1:3011" });

type Handler = (r: Request, ctx?: unknown) => Promise<Response>;
let list: { GET: Handler; POST: Handler };
let one: { GET: Handler; POST: Handler; DELETE: Handler };
let flags: typeof import("../../lib/flags");
let store: typeof import("../../lib/asks/store");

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

const start = async (headers: Record<string, string>, body: unknown) =>
  json(await list.POST(req("/api/asks", "POST", headers, body)));
const readAll = async (headers: Record<string, string>) =>
  json(await list.GET(req("/api/asks", "GET", headers)));
const readOne = async (id: string, headers: Record<string, string>) =>
  json(await one.GET(req(`/api/asks/${id}`, "GET", headers), ctx(id)));
const act = async (
  id: string,
  headers: Record<string, string>,
  body: unknown
) =>
  json(await one.POST(req(`/api/asks/${id}`, "POST", headers, body), ctx(id)));
const remove = async (id: string, headers: Record<string, string>) =>
  json(await one.DELETE(req(`/api/asks/${id}`, "DELETE", headers), ctx(id)));

const GOOD = {
  kind: "research",
  question: "Is WAL safe on NFS?",
  depth: "quick",
};

before(async () => {
  list = (await import("../../app/api/asks/route")) as never;
  one = (await import("../../app/api/asks/[id]/route")) as never;
  flags = await import("../../lib/flags");
  store = await import("../../lib/asks/store");
});

test("with the flag off every route is 404, even for the owner", async () => {
  flags.setFlags({ research: false });
  assert.equal((await readAll(await owner())).status, 404);
  assert.equal((await start(await owner(), GOOD)).status, 404);
  assert.equal((await readOne("ask_0123456789ab", await owner())).status, 404);
  assert.equal(
    (await act("ask_0123456789ab", await owner(), { action: "stop" })).status,
    404
  );
  assert.equal((await remove("ask_0123456789ab", await owner())).status, 404);
});

test("a chat, a linked machine or a bare script is refused", async () => {
  flags.setFlags({ research: true });
  for (const headers of [agent(), await forged()]) {
    const r = await start(headers, GOOD);
    assert.equal(r.status, 403);
    assert.equal(r.body.code, "owner_only");
    assert.equal((await readAll(headers)).status, 403);
  }
  assert.equal((await start(await machine(), GOOD)).body.code, "machine");
  assert.equal((await start(script(), GOOD)).status, 403);
  assert.equal((await readAll(script())).status, 403);
  assert.equal(store.askStore().list().length, 0, "nothing was made");
});

test("the owner starts one: it is queued with its own folder", async () => {
  flags.setFlags({ research: true });
  const r = await start(await owner(), GOOD);
  assert.equal(r.status, 201);
  const ask = r.body.ask;
  assert.match(ask.id, /^ask_[0-9a-f]{12}$/);
  assert.equal(ask.state, "queued");
  assert.equal(ask.kind, "research");
  assert.equal(ask.depth, "quick");
  assert.equal(ask.question, GOOD.question);
  assert.equal(ask.folder, path.join(tmp, "home", "research", ask.id));
  assert.equal(ask.legs.length, 1);
  assert.equal(ask.legs[0].agent, "claude");
  const all = await readAll(await owner());
  assert.equal(all.status, 200);
  assert.equal(all.body.asks[0].id, ask.id);
  assert.equal((await readOne(ask.id, await owner())).body.ask.id, ask.id);
});

test("what a new run may be", async () => {
  flags.setFlags({ research: true });
  const o = await owner();
  assert.equal((await start(o, { ...GOOD, question: "  " })).status, 400);
  assert.equal(
    (await start(o, { ...GOOD, question: "x".repeat(2001) })).body.code,
    "too_long"
  );
  assert.equal(
    (await start(o, { ...GOOD, kind: "compare" })).body.code,
    "kind"
  );
  assert.equal((await start(o, { ...GOOD, depth: "deep" })).body.code, "depth");
  const text = await list.POST(
    new Request(`https://${HOST}/api/asks`, {
      method: "POST",
      headers: { ...o, "content-type": "text/plain" },
      body: "hi",
    })
  );
  assert.equal(text.status, 415);
});

test("stop, then delete: the row and its folder go", async () => {
  flags.setFlags({ research: true });
  const o = await owner();
  const { ask } = (await start(o, GOOD)).body;
  fs.mkdirSync(path.join(ask.folder, ".claude"), { recursive: true });
  assert.equal((await act(ask.id, agent(), { action: "stop" })).status, 403);
  assert.equal((await remove(ask.id, agent())).status, 403);
  assert.equal((await remove(ask.id, o)).status, 409, "still going");
  assert.equal((await act(ask.id, o, { action: "nope" })).status, 400);
  const stopped = await act(ask.id, o, { action: "stop" });
  assert.equal(stopped.status, 200);
  assert.equal(stopped.body.ask.state, "stopped");
  assert.equal((await act(ask.id, o, { action: "stop" })).status, 409);
  assert.equal((await remove(ask.id, o)).status, 200);
  assert.equal(fs.existsSync(ask.folder), false);
  assert.equal((await readOne(ask.id, o)).status, 404);
  assert.equal((await readOne("../etc", o)).status, 404);
});
