/**
 * Phone approval, the Mac as a second approver for the hub: a linked Mac's
 * requests and calls through the hub's approval inbox
 * (app/api/link/inbox/approval/*, lib/owner-approval/mac-link.ts), the
 * owner's Add and Dismiss (app/api/approvals/requests/<machine>), and the
 * link rules that carry them (lib/link/up-approval-rules.ts).
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";

// lib/db reads DB_PATH when it loads, so the env is set before the imports
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-maclink-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;
delete process.env.AGENTOS_APPROVAL_TEST_KEY;
for (const key of [
  "OIDC_ISSUER",
  "OIDC_CLIENT_ID",
  "OIDC_CLIENT_SECRET",
  "AGENT_OS_PUBLIC_URL",
  "AUTH_SECRET",
]) {
  delete process.env[key];
}

import { decideUp, upRefusal } from "../../lib/link/up";
import { APPROVAL_UP_RULES } from "../../lib/link/up-approval-rules";
import { BACKUP_UP_RULES } from "../../lib/link/up-backup-rules";
import type { MachineRow } from "../../lib/link/store";
import {
  MAC_CALLS_PER_MINUTE,
  MAC_REQUEST_TTL_MS,
  macEnrolState,
  macRequests,
  requestMacEnrol,
  resetMacCalls,
  shortKeyId,
} from "../../lib/owner-approval/mac-link";
import {
  getKey,
  getMode,
  keyIdOf,
  listKeys,
  readChallenge,
} from "../../lib/owner-approval/store";
import { latestApprovals } from "../../lib/owner-approval/log";

const HOST = "agent.example.com";
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const MAC_A = "m_aaaaaaaaaaaa";
const MAC_B = "m_bbbbbbbbbbbb";

interface Key {
  privateKey: KeyObject;
  point: Buffer;
  id: string;
}

function newKey(): Key {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const jwk = publicKey.export({ format: "jwk" });
  const point = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x!, "base64url"),
    Buffer.from(jwk.y!, "base64url"),
  ]);
  return { privateKey, point, id: keyIdOf(point) };
}

const signOf = (k: Key, bytes: Uint8Array) =>
  sign("sha256", bytes, { key: k.privateKey, dsaEncoding: "der" }).toString(
    "base64"
  );

async function owner(): Promise<Record<string, string>> {
  const { userSecret, USER_PROOF_COOKIE } =
    await import("../../lib/user-proof");
  return {
    host: HOST,
    origin: `https://${HOST}`,
    "sec-fetch-site": "same-origin",
    "user-agent": IPHONE,
    cookie: `${USER_PROOF_COOKIE}=${userSecret()}`,
  };
}

/** What the hub's link adds to a machine's own call (lib/link/up.ts) */
async function fromMachine(id: string): Promise<Record<string, string>> {
  const { linkProof } = await import("../../lib/link/up-guard");
  return {
    host: "127.0.0.1:3011",
    "x-agentos-link-machine": id,
    "x-agentos-link-proof": linkProof(),
  };
}

function req(
  method: string,
  url: string,
  headers: Record<string, string>,
  body?: unknown
): Request {
  return new Request(`https://${HOST}${url}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body:
      body === undefined
        ? undefined
        : typeof body === "string"
          ? body
          : JSON.stringify(body),
  });
}

const ctx = <K extends string>(name: K, value: string) =>
  ({ params: Promise.resolve({ [name]: value }) }) as {
    params: Promise<Record<K, string>>;
  };

async function liveDb() {
  const { getDb } = await import("../../lib/db");
  return getDb();
}

async function setFlag(on: boolean) {
  const { setFlags } = await import("../../lib/flags");
  setFlags({ phoneApproval: on });
}

async function reset() {
  const db = await liveDb();
  db.exec(`DELETE FROM owner_keys; DELETE FROM approval_challenges;
    DELETE FROM owner_approval_state; DELETE FROM approval_log;
    DELETE FROM approval_mac_requests; DELETE FROM machines;`);
  for (const [id, name] of [
    [MAC_A, "Mac Studio"],
    [MAC_B, "MacBook"],
  ])
    db.prepare(
      `INSERT INTO machines (id, name, public_key, status, created_at)
       VALUES (?, ?, ?, 'approved', 1)`
    ).run(id, name, `k-${id}`);
  resetMacCalls();
  return db;
}

async function routes() {
  return {
    state: await import("../../app/api/link/inbox/approval/state/route"),
    enrol: await import("../../app/api/link/inbox/approval/enrol/route"),
    list: await import("../../app/api/link/inbox/approval/challenges/route"),
    one: await import("../../app/api/link/inbox/approval/challenges/[id]/route"),
    sign: await import("../../app/api/link/inbox/approval/challenges/[id]/sign/route"),
    deny: await import("../../app/api/link/inbox/approval/challenges/[id]/deny/route"),
    requests: await import("../../app/api/approvals/requests/[machine]/route"),
    keys: await import("../../app/api/approvals/keys/route"),
    mode: await import("../../app/api/approvals/mode/route"),
    phoneSign:
      await import("../../app/api/approvals/challenges/[id]/sign/route"),
  };
}

/** The Mac asks to be added, as its AgentOS relays it */
async function ask(machine: string, k: Key, name = "Mac Studio") {
  const r = await routes();
  return r.enrol.POST(
    req("POST", "/api/link/inbox/approval/enrol", await fromMachine(machine), {
      publicKey: k.point.toString("base64"),
      deviceName: name,
    })
  );
}

/** The owner's ordinary Add (ask-first off) */
async function addAsOwner(machine: string, keyId: string) {
  const r = await routes();
  return r.requests.POST(
    req("POST", `/api/approvals/requests/${machine}`, await owner(), {
      keyId,
    }),
    ctx("machine", machine)
  );
}

// ---------------------------------------------------------------------------

test("the inbox: only a linked machine's own call, and 404 with the flag off", async () => {
  await reset();
  const r = await routes();
  const k = newKey();
  await setFlag(true);
  // The owner's page, a chat, anything without the link's proof: refused
  for (const headers of [
    await owner(),
    { host: "127.0.0.1:3011" },
    { ...(await fromMachine(MAC_A)), "x-agentos-link-proof": "0".repeat(64) },
    await fromMachine("m_cccccccccccc"),
    await fromMachine("hub"),
  ]) {
    const res = await r.enrol.POST(
      req("POST", "/api/link/inbox/approval/enrol", headers, {
        publicKey: k.point.toString("base64"),
        deviceName: "x",
      })
    );
    assert.equal(res.status, 403);
  }
  // Flag off: 404 even for the machine
  await setFlag(false);
  assert.equal((await ask(MAC_A, k)).status, 404);
  const state = await r.state.GET(
    req("GET", "/api/link/inbox/approval/state", await fromMachine(MAC_A))
  );
  assert.equal(state.status, 404);
  assert.equal(macRequests(await liveDb(), Date.now()).length, 0);
  await setFlag(true);
});

test("a request: pending is never usable, a new one replaces it, 24 hours", async () => {
  const db = await reset();
  await setFlag(true);
  const r = await routes();
  const first = newKey();
  const second = newKey();

  let res = await ask(MAC_A, first);
  assert.equal(res.status, 202);
  assert.equal((await res.json()).keyId, first.id);
  // Pending: can't read what waits, can't sign
  res = await r.list.GET(
    req(
      "GET",
      `/api/link/inbox/approval/challenges?key=${first.id}`,
      await fromMachine(MAC_A)
    )
  );
  assert.equal(res.status, 403);
  assert.equal((await res.json()).reason, "not_this_machine");
  assert.equal(getKey(db, first.id), null);
  // Settings sees it, with the key id the Mac shows
  const view = await (
    await r.keys.GET(req("GET", "/api/approvals/keys", await owner()))
  ).json();
  assert.equal(view.requests.length, 1);
  assert.equal(view.requests[0].machineName, "Mac Studio");
  assert.equal(view.requests[0].keyId, first.id);
  assert.equal(
    shortKeyId(first.id),
    first.id.slice(0, 12).match(/.{4}/g)!.join(" ")
  );

  // A new request replaces it: one per machine
  assert.equal((await ask(MAC_A, second, "Mac Studio 2")).status, 202);
  const now = Date.now();
  assert.deepEqual(
    macRequests(db, now).map((q) => [q.machineId, q.keyId, q.deviceName]),
    [[MAC_A, second.id, "Mac Studio 2"]]
  );
  assert.deepEqual(macEnrolState(db, MAC_A, first.id, now), {
    state: "none",
  });
  assert.equal(macEnrolState(db, MAC_A, second.id, now).state, "pending");
  // The owner can't add the replaced key
  res = await addAsOwner(MAC_A, first.id);
  assert.equal(res.status, 404);
  assert.equal(listKeys(db).length, 0);

  // 24 hours on, it is gone
  assert.equal(macRequests(db, now + MAC_REQUEST_TTL_MS + 1).length, 0);
  assert.equal(
    macEnrolState(db, MAC_A, second.id, now + MAC_REQUEST_TTL_MS + 1).state,
    "none"
  );
});

test("Dismiss drops it; a bad key or body is refused", async () => {
  const db = await reset();
  await setFlag(true);
  const r = await routes();
  const k = newKey();
  assert.equal((await ask(MAC_A, k)).status, 202);
  let res = await r.requests.DELETE(
    req("DELETE", `/api/approvals/requests/${MAC_A}`, await owner()),
    ctx("machine", MAC_A)
  );
  assert.equal(res.status, 200);
  assert.equal(macRequests(db, Date.now()).length, 0);
  res = await r.enrol.POST(
    req("POST", "/api/link/inbox/approval/enrol", await fromMachine(MAC_A), {
      publicKey: "AAAA",
    })
  );
  assert.equal(res.status, 400);
  res = await r.enrol.POST(
    req(
      "POST",
      "/api/link/inbox/approval/enrol",
      await fromMachine(MAC_A),
      "x".repeat(5000)
    )
  );
  assert.equal(res.status, 400);
  // A chat can't Add or Dismiss
  res = await r.requests.DELETE(
    req("DELETE", `/api/approvals/requests/${MAC_A}`, {
      ...(await owner()),
      "x-agentos-origin": "agent",
    }),
    ctx("machine", MAC_A)
  );
  assert.equal(res.status, 403);
});

test("a key belongs to its machine: another machine, another device's key, a removed one", async () => {
  const db = await reset();
  await setFlag(true);
  const r = await routes();
  const iphone = newKey();
  const mac = newKey();

  // The iPhone's key, added on the owner's page
  let res = await r.keys.POST(
    req("POST", "/api/approvals/keys", await owner(), {
      publicKey: iphone.point.toString("base64"),
      deviceName: "Elmer's iPhone",
    })
  );
  assert.equal(res.status, 201);
  // A Mac can't ask with the iPhone's key, nor use it
  res = await ask(MAC_A, iphone);
  assert.equal(res.status, 409);
  assert.equal((await res.json()).reason, "taken");
  res = await r.list.GET(
    req(
      "GET",
      `/api/link/inbox/approval/challenges?key=${iphone.id}`,
      await fromMachine(MAC_A)
    )
  );
  assert.equal(res.status, 403);

  // Mac A asks and the owner adds it (ask-first off: the owner's proof)
  assert.equal((await ask(MAC_A, mac)).status, 202);
  res = await addAsOwner(MAC_A, mac.id);
  assert.equal(res.status, 201);
  const added = getKey(db, mac.id)!;
  assert.equal(added.platform, "mac");
  assert.equal(added.machineId, MAC_A);
  assert.equal(macRequests(db, Date.now()).length, 0);
  // Asking again with the same key: already added
  res = await ask(MAC_A, mac);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).state, "added");

  // Mac B can't use Mac A's key for anything
  const asked = await r.mode.PUT(
    req("PUT", "/api/approvals/mode", await owner(), { mode: "on" })
  );
  assert.equal(asked.status, 428);
  const { id } = await asked.json();
  const stored = readChallenge(db, id)!;
  const fromB = await fromMachine(MAC_B);
  for (const call of [
    () =>
      r.list.GET(
        req("GET", `/api/link/inbox/approval/challenges?key=${mac.id}`, fromB)
      ),
    () =>
      r.one.GET(
        req(
          "GET",
          `/api/link/inbox/approval/challenges/${id}?key=${mac.id}`,
          fromB
        ),
        ctx("id", id)
      ),
    () =>
      r.sign.POST(
        req("POST", `/api/link/inbox/approval/challenges/${id}/sign`, fromB, {
          keyId: mac.id,
          signature: signOf(mac, stored.bytes),
        }),
        ctx("id", id)
      ),
    () =>
      r.deny.POST(
        req("POST", `/api/link/inbox/approval/challenges/${id}/deny`, fromB, {
          keyId: mac.id,
        }),
        ctx("id", id)
      ),
  ]) {
    const refused = await call();
    assert.equal(refused.status, 403);
  }
  assert.equal(readChallenge(db, id)!.status, "pending");
  // Nor can Mac A sign with the iPhone's key id
  res = await r.sign.POST(
    req(
      "POST",
      `/api/link/inbox/approval/challenges/${id}/sign`,
      await fromMachine(MAC_A),
      { keyId: iphone.id, signature: signOf(iphone, stored.bytes) }
    ),
    ctx("id", id)
  );
  assert.equal(res.status, 403);
  assert.equal(readChallenge(db, id)!.status, "pending");
  // Mac A with its own key may deny
  res = await r.deny.POST(
    req(
      "POST",
      `/api/link/inbox/approval/challenges/${id}/deny`,
      await fromMachine(MAC_A),
      { keyId: mac.id }
    ),
    ctx("id", id)
  );
  assert.equal(res.status, 200);
  assert.equal(readChallenge(db, id)!.status, "denied");
  assert.match(latestApprovals(db, 1)[0].device ?? "", /Mac Studio/);

  // Removed on the hub: the key is no longer usable, and can't come back
  db.prepare(`UPDATE owner_keys SET revoked_at = 1 WHERE id = ?`).run(mac.id);
  res = await r.list.GET(
    req(
      "GET",
      `/api/link/inbox/approval/challenges?key=${mac.id}`,
      await fromMachine(MAC_A)
    )
  );
  assert.equal(res.status, 403);
  res = await ask(MAC_A, mac);
  assert.equal(res.status, 409);
  assert.equal((await res.json()).reason, "removed");
  assert.equal(macEnrolState(db, MAC_A, mac.id, Date.now()).state, "removed");
});

test("the rate limit: a machine's calls per minute", async () => {
  await reset();
  await setFlag(true);
  const r = await routes();
  const headers = await fromMachine(MAC_A);
  const call = () =>
    r.state.GET(req("GET", "/api/link/inbox/approval/state", headers));
  for (let i = 0; i < MAC_CALLS_PER_MINUTE; i++)
    assert.equal((await call()).status, 200);
  assert.equal((await call()).status, 429);
  // Another machine has its own count
  const other = await r.state.GET(
    req("GET", "/api/link/inbox/approval/state", await fromMachine(MAC_B))
  );
  assert.equal(other.status, 200);
  // Enrol requests have a tighter one
  resetMacCalls();
  const statuses: number[] = [];
  for (let i = 0; i < 6; i++)
    statuses.push((await ask(MAC_B, newKey())).status);
  assert.deepEqual(statuses, [202, 202, 202, 202, 202, 429]);
  resetMacCalls();
});

test("the whole way: the Mac asks, the iPhone approves adding it, then the Mac approves a hub change", async () => {
  const db = await reset();
  await setFlag(true);
  const r = await routes();
  const iphone = newKey();
  const mac = newKey();

  const phoneSigns = async (id: string) => {
    const stored = readChallenge(db, id)!;
    const res = await r.phoneSign.POST(
      req("POST", `/api/approvals/challenges/${id}/sign`, await owner(), {
        keyId: iphone.id,
        signature: signOf(iphone, stored.bytes),
      }),
      ctx("id", id)
    );
    assert.equal(res.status, 200);
  };
  const withApproval = async (id: string) => ({
    ...(await owner()),
    "x-agentos-approval": id,
  });

  // The iPhone, and ask-first on with its approval
  assert.equal(
    (
      await r.keys.POST(
        req("POST", "/api/approvals/keys", await owner(), {
          publicKey: iphone.point.toString("base64"),
          deviceName: "Elmer's iPhone",
        })
      )
    ).status,
    201
  );
  let asked = await r.mode.PUT(
    req("PUT", "/api/approvals/mode", await owner(), { mode: "on" })
  );
  let id = (await asked.json()).id as string;
  await phoneSigns(id);
  assert.equal(
    (
      await r.mode.PUT(
        req("PUT", "/api/approvals/mode", await withApproval(id), {
          mode: "on",
        })
      )
    ).status,
    200
  );

  // 1. The Mac asks over the link
  assert.equal((await ask(MAC_A, mac, "Mac Studio")).status, 202);

  // 2. The owner clicks Add: ask-first is on, so the iPhone is asked, and
  // it is shown the Mac's name and key id
  asked = await addAsOwner(MAC_A, mac.id);
  assert.equal(asked.status, 428);
  const waiting = await asked.json();
  assert.equal(
    waiting.summary,
    `Let Mac Studio, key ${shortKeyId(mac.id)} approve owner changes`
  );
  id = waiting.id;
  // The Mac can't approve its own adding: it isn't usable yet
  const ownTry = await r.sign.POST(
    req(
      "POST",
      `/api/link/inbox/approval/challenges/${id}/sign`,
      await fromMachine(MAC_A),
      { keyId: mac.id, signature: signOf(mac, readChallenge(db, id)!.bytes) }
    ),
    ctx("id", id)
  );
  assert.equal(ownTry.status, 403);
  await phoneSigns(id);
  const addedRes = await r.requests.POST(
    req("POST", `/api/approvals/requests/${MAC_A}`, await withApproval(id), {
      keyId: mac.id,
    }),
    ctx("machine", MAC_A)
  );
  assert.equal(addedRes.status, 201);
  const added = (await addedRes.json()).key;
  assert.equal(added.approvedBy, iphone.id);
  assert.equal(added.machineId, MAC_A);
  const state = await (
    await r.state.GET(
      req(
        "GET",
        `/api/link/inbox/approval/state?key=${mac.id}`,
        await fromMachine(MAC_A)
      )
    )
  ).json();
  assert.equal(state.state, "added");

  // 3. A change on the hub waits; the phone is lost, the Mac approves it
  asked = await r.mode.PUT(
    req("PUT", "/api/approvals/mode", await owner(), { mode: "off" })
  );
  assert.equal(asked.status, 428);
  id = (await asked.json()).id;
  const list = await (
    await r.list.GET(
      req(
        "GET",
        `/api/link/inbox/approval/challenges?key=${mac.id}`,
        await fromMachine(MAC_A)
      )
    )
  ).json();
  const seen = list.challenges.find((c: { id: string }) => c.id === id);
  assert.ok(seen, "the Mac sees what waits");
  const one = await (
    await r.one.GET(
      req(
        "GET",
        `/api/link/inbox/approval/challenges/${id}?key=${mac.id}`,
        await fromMachine(MAC_A)
      ),
      ctx("id", id)
    )
  ).json();
  assert.equal(one.bytes, seen.bytes);
  // A bad signature is refused as the iPhone's would be
  let signed = await r.sign.POST(
    req(
      "POST",
      `/api/link/inbox/approval/challenges/${id}/sign`,
      await fromMachine(MAC_A),
      {
        keyId: mac.id,
        signature: signOf(mac, Buffer.from("something else")),
      }
    ),
    ctx("id", id)
  );
  assert.equal(signed.status, 403);
  assert.equal((await signed.json()).reason, "bad_signature");
  signed = await r.sign.POST(
    req(
      "POST",
      `/api/link/inbox/approval/challenges/${id}/sign`,
      await fromMachine(MAC_A),
      {
        keyId: mac.id,
        signature: signOf(mac, Buffer.from(one.bytes, "base64")),
      }
    ),
    ctx("id", id)
  );
  assert.equal(signed.status, 200);

  // 4. The page repeats its request: it goes through
  const done = await r.mode.PUT(
    req("PUT", "/api/approvals/mode", await withApproval(id), { mode: "off" })
  );
  assert.equal(done.status, 200);
  assert.equal(getMode(db), "off");
  assert.equal(latestApprovals(db, 1)[0].keyId, mac.id);
});

test("the link carries only these calls, as AgentOS's own, copies switch or not", () => {
  const machine = {
    id: MAC_A,
    status: "approved",
    backup: 0,
    uses_hub: 0,
  } as MachineRow;
  const rules = [...BACKUP_UP_RULES, ...APPROVAL_UP_RULES];
  const env = { port: 3011, proof: "p" };
  const decide = (kind: string, method: string, p: string) =>
    decideUp(rules, machine, { kind, method, path: p, headers: {} }, env);
  const id = "0".repeat(32);
  const key = "a".repeat(32);
  for (const [method, p] of [
    ["GET", `/api/link/inbox/approval/state?key=${key}`],
    ["POST", "/api/link/inbox/approval/enrol"],
    ["GET", `/api/link/inbox/approval/challenges?key=${key}`],
    ["GET", `/api/link/inbox/approval/challenges/${id}?key=${key}`],
    ["POST", `/api/link/inbox/approval/challenges/${id}/sign`],
    ["POST", `/api/link/inbox/approval/challenges/${id}/deny`],
  ]) {
    const d = decide("system", method, p);
    assert.equal(d.ok, true, p);
    if (d.ok) {
      assert.equal(d.headers["x-agentos-link-machine"], MAC_A);
      assert.equal(d.headers["x-agentos-origin"], "agent");
    }
  }
  // Only the key in a query
  const d = decide(
    "system",
    "GET",
    `/api/link/inbox/approval/challenges?key=${key}&all=1`
  );
  assert.ok(d.ok && d.path.endsWith(`?key=${key}`));
  // A session's call can't reach the inbox; other paths aren't carried
  assert.deepEqual(
    decide("agent", "GET", `/api/link/inbox/approval/state`),
    upRefusal("not_allowed_from_machine")
  );
  for (const [method, p] of [
    ["GET", "/api/link/inbox/approval/keys"],
    ["GET", "/api/link/inbox/approval/log"],
    ["POST", `/api/link/inbox/approval/challenges/nothex/sign`],
    ["DELETE", `/api/link/inbox/approval/challenges/${id}`],
    ["POST", "/api/link/inbox/approval/challenges"],
  ])
    assert.equal(decide("system", method, p).ok, false, p);
  // Copies off still stops copies
  assert.deepEqual(
    decide("system", "POST", "/api/link/inbox/backup/sessions"),
    upRefusal("backup_off")
  );
});
