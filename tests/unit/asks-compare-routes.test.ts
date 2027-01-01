/**
 * Labs' Compare models through its routes (/api/asks, /api/asks/[id],
 * /api/asks/models): 404 with its flag off, a chat refused, the owner's
 * page reads and the owner alone starts, picks and shows the names; and
 * every answer before the reveal blinded. No chat is started: the loop is
 * off here (AGENTOS_DISABLE_TICKERS), so the legs' ends are written to
 * the store by the test.
 */

import { before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-compare-routes-"));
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

type Handler = (r: Request, ctx?: unknown) => Promise<Response>;
let list: { GET: Handler; POST: Handler };
let one: { GET: Handler; POST: Handler; DELETE: Handler };
let models: { GET: Handler };
let flags: typeof import("../../lib/flags");
let store: ReturnType<typeof import("../../lib/asks/store").askStore>;
let getDb: typeof import("../../lib/db").getDb;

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
const readModels = async (headers: Record<string, string>) =>
  json(await models.GET(req("/api/asks/models", "GET", headers)));
const act = async (
  id: string,
  headers: Record<string, string>,
  body: unknown
) =>
  json(await one.POST(req(`/api/asks/${id}`, "POST", headers, body), ctx(id)));

const GOOD = {
  kind: "compare",
  question: "Explain a mutex to a new developer.",
  models: ["claude:opus", "claude:sonnet", "claude:haiku"],
};

/** Every leg answered, as the engine would leave it */
function finish(id: string) {
  const run = store.get(id)!;
  for (const leg of run.legs)
    store.updateLeg(id, leg.n, {
      session_id: `sess-${leg.model}`,
      state: "done",
      answer: `Answer number ${leg.n + 1}.`,
      started_at: 1000,
      ended_at: 5000 + leg.n,
    });
  store.updateRun(id, { state: "done", started_at: 1000, ended_at: 6000 });
}

/** What must not be in a comparison sent before the reveal */
function assertBlind(body: unknown) {
  const text = JSON.stringify(body);
  for (const word of ["opus", "sonnet", "haiku", "sess-"])
    assert.ok(!text.toLowerCase().includes(word), `names ${word}: ${text}`);
  const visit = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(visit);
    if (!v || typeof v !== "object") return;
    for (const [k, inner] of Object.entries(v)) {
      if (["agent", "model", "sessionId"].includes(k))
        assert.ok(inner == null, `${k}: ${JSON.stringify(inner)}`);
      visit(inner);
    }
  };
  visit(body);
}

before(async () => {
  list = (await import("../../app/api/asks/route")) as never;
  one = (await import("../../app/api/asks/[id]/route")) as never;
  models = (await import("../../app/api/asks/models/route")) as never;
  flags = await import("../../lib/flags");
  store = (await import("../../lib/asks/store")).askStore();
  getDb = (await import("../../lib/db")).getDb;
});

beforeEach(() => {
  getDb().exec(`DELETE FROM ask_legs; DELETE FROM ask_runs;`);
});

test("with its flag off a comparison is 404, even for the owner", async () => {
  flags.setFlags({ research: true, compare: false });
  const o = await owner();
  assert.equal((await readModels(o)).status, 404);
  assert.equal((await start(o, GOOD)).status, 404);
  // One made while it was on is not found once it is off
  flags.setFlags({ compare: true });
  const { ask } = (await start(o, GOOD)).body;
  flags.setFlags({ compare: false });
  assert.equal((await readOne(ask.id, o)).status, 404);
  assert.equal((await act(ask.id, o, { action: "reveal" })).status, 404);
  assert.deepEqual((await readAll(o)).body.asks, []);
  // Both off: everything 404
  flags.setFlags({ research: false, compare: false });
  assert.equal((await readAll(o)).status, 404);
});

test("a chat can't start, read, pick or reveal", async () => {
  flags.setFlags({ compare: true });
  const o = await owner();
  const refused = await start(agent(), GOOD);
  assert.equal(refused.status, 403);
  assert.equal(refused.body.code, "owner_only");
  assert.equal((await readModels(agent())).status, 403);
  assert.match(
    (await readModels(agent())).body.error,
    /comparison/,
    "in compare's words"
  );
  const { ask } = (await start(o, GOOD)).body;
  finish(ask.id);
  assert.equal((await readOne(ask.id, agent())).status, 403);
  assert.equal(
    (await act(ask.id, agent(), { action: "pick", answer: 0 })).status,
    403
  );
  assert.equal((await act(ask.id, agent(), { action: "reveal" })).status, 403);
  assert.equal(store.get(ask.id)!.revealedAt, null);
});

test("the models and what a new comparison may be", async () => {
  flags.setFlags({ compare: true });
  const o = await owner();
  const m = await readModels(o);
  assert.equal(m.status, 200);
  assert.deepEqual(
    m.body.choices.map((c: { id: string }) => c.id),
    ["claude:fable", "claude:opus", "claude:sonnet", "claude:haiku"]
  );
  assert.equal(m.body.min, 2);
  assert.equal(m.body.max, 4);
  assert.ok(Array.isArray(m.body.tally));
  const code = async (over: Record<string, unknown>) =>
    (await start(o, { ...GOOD, ...over })).body.code;
  assert.equal(await code({ models: ["claude:opus"] }), "models");
  assert.equal(await code({ models: ["claude:opus", "codex"] }), "models");
  assert.equal(await code({ question: "x".repeat(4001) }), "too_long");
  assert.equal(await code({ question: "" }), "question");
});

test("before the reveal nothing sent tells the models apart", async () => {
  flags.setFlags({ compare: true });
  const o = await owner();
  const created = await start(o, GOOD);
  assert.equal(created.status, 201);
  assertBlind(created.body);
  const id = created.body.ask.id;
  assert.equal(created.body.ask.kind, "compare");
  assert.equal(created.body.ask.answers.length, 3);
  finish(id);
  const detail = await readOne(id, o);
  assertBlind(detail.body);
  assert.deepEqual(
    detail.body.ask.answers.map((a: { letter: string }) => a.letter),
    ["A", "B", "C"]
  );
  assertBlind((await readAll(o)).body);
  // A Stop or a refused pick sends it blinded too
  const live = (await start(o, GOOD)).body.ask.id;
  assertBlind((await act(live, o, { action: "stop" })).body);
});

test("pick maps the shown position to its leg; then the names show", async () => {
  flags.setFlags({ compare: true });
  const o = await owner();
  const { ask } = (await start(o, GOOD)).body;
  finish(ask.id);
  const order = JSON.parse(store.get(ask.id)!.shownOrder!) as number[];
  assert.deepEqual([...order].sort(), [0, 1, 2]);
  assert.equal(
    (await act(ask.id, o, { action: "pick", answer: 3 })).status,
    400
  );
  const picked = await act(ask.id, o, { action: "pick", answer: 1 });
  assert.equal(picked.status, 200);
  const run = store.get(ask.id)!;
  assert.equal(run.pick, order[1]);
  assert.ok(run.revealedAt);
  const shown = picked.body.ask;
  assert.equal(shown.revealed, true);
  assert.equal(shown.picked, 1);
  const names = ["Claude Opus", "Claude Sonnet", "Claude Haiku"];
  assert.deepEqual(
    shown.answers.map((a: { name: string }) => a.name),
    order.map((n) => names[n])
  );
  assert.equal(shown.answers[1].picked, true);
  assert.ok(shown.answers.every((a: { durationMs: number }) => a.durationMs));
  // Once only, and no reveal after it
  assert.equal(
    (await act(ask.id, o, { action: "pick", answer: 0 })).status,
    409
  );
  assert.equal((await act(ask.id, o, { action: "reveal" })).status, 409);
  // The tally counts it
  const tally = (await readModels(o)).body.tally as {
    id: string;
    compared: number;
    picked: number;
  }[];
  const pickedId = GOOD.models[order[1]];
  assert.deepEqual(
    tally.find((t) => t.id === pickedId),
    { id: pickedId, compared: 1, picked: 1 }
  );
  assert.deepEqual(
    tally.find((t) => t.id === "claude:fable"),
    { id: "claude:fable", compared: 0, picked: 0 }
  );
});

test("reveal without a pick; neither while it is going", async () => {
  flags.setFlags({ compare: true });
  const o = await owner();
  const { ask } = (await start(o, GOOD)).body;
  assert.equal((await act(ask.id, o, { action: "reveal" })).status, 409);
  assert.equal(
    (await act(ask.id, o, { action: "pick", answer: 0 })).status,
    409
  );
  finish(ask.id);
  const shown = await act(ask.id, o, { action: "reveal" });
  assert.equal(shown.status, 200);
  assert.equal(shown.body.ask.picked, null);
  assert.equal(store.get(ask.id)!.pick, null);
  assert.ok(shown.body.ask.answers.every((a: { name: string }) => a.name));
  assert.equal((await act(ask.id, o, { action: "nope" })).status, 400);
});
