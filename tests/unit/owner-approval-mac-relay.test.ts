/**
 * On a linked Mac: the AgentOS Mac app's relay to the hub's approval inbox
 * (app/api/approvals/hub/*, lib/owner-approval/hub-relay.ts). Only a caller
 * on this machine by a loopback name on this port, with the owner's page
 * proof, never a chat or a request that came down the link; not linked,
 * the app is told to approve for this machine's own AgentOS.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-macrelay-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;
process.env.PORT = "3011";
for (const key of [
  "OIDC_ISSUER",
  "OIDC_CLIENT_ID",
  "OIDC_CLIENT_SECRET",
  "AGENT_OS_PUBLIC_URL",
  "AUTH_SECRET",
]) {
  delete process.env[key];
}

const LOCAL = "127.0.0.1:3011";
const KEY = "a".repeat(32);
const ID = "0".repeat(32);

async function proof(): Promise<Record<string, string>> {
  const { userSecret, USER_PROOF_COOKIE } =
    await import("../../lib/user-proof");
  return {
    host: LOCAL,
    origin: `http://${LOCAL}`,
    "sec-fetch-site": "same-origin",
    cookie: `${USER_PROOF_COOKIE}=${userSecret()}`,
  };
}

function req(
  method: string,
  url: string,
  headers: Record<string, string>,
  body?: unknown
): Request {
  return new Request(`http://${headers.host ?? LOCAL}${url}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

async function routes() {
  return {
    state: await import("../../app/api/approvals/hub/state/route"),
    enrol: await import("../../app/api/approvals/hub/enrol/route"),
    list: await import("../../app/api/approvals/hub/challenges/route"),
    one: await import("../../app/api/approvals/hub/challenges/[id]/route"),
    sign: await import("../../app/api/approvals/hub/challenges/[id]/sign/route"),
    deny: await import("../../app/api/approvals/hub/challenges/[id]/deny/route"),
  };
}

test("not linked: the app approves for this machine's own AgentOS", async () => {
  const r = await routes();
  const res = await r.state.GET(
    req("GET", "/api/approvals/hub/state", await proof())
  );
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { mode: "local" });
  // The relay itself isn't there
  const enrol = await r.enrol.POST(
    req("POST", "/api/approvals/hub/enrol", await proof(), {
      publicKey: "x",
    })
  );
  assert.equal(enrol.status, 404);
});

test("linked: only this machine by its own name, with the owner's proof", async () => {
  const { writeLinkConfig } = await import("../../lib/link/machine");
  writeLinkConfig({
    hubUrl: "https://hub.example.com",
    name: "Mac Studio",
  } as Parameters<typeof writeLinkConfig>[0]);
  const r = await routes();
  const calls = (headers: Record<string, string>) => [
    () =>
      r.state.GET(req("GET", `/api/approvals/hub/state?key=${KEY}`, headers)),
    () =>
      r.enrol.POST(
        req("POST", "/api/approvals/hub/enrol", headers, {
          publicKey: "BAAA",
          deviceName: "Mac",
        })
      ),
    () =>
      r.list.GET(
        req("GET", `/api/approvals/hub/challenges?key=${KEY}`, headers)
      ),
    () =>
      r.one.GET(
        req("GET", `/api/approvals/hub/challenges/${ID}?key=${KEY}`, headers),
        ctx(ID)
      ),
    () =>
      r.sign.POST(
        req("POST", `/api/approvals/hub/challenges/${ID}/sign`, headers, {
          keyId: KEY,
          signature: "MEUC",
        }),
        ctx(ID)
      ),
    () =>
      r.deny.POST(
        req("POST", `/api/approvals/hub/challenges/${ID}/deny`, headers, {
          keyId: KEY,
        }),
        ctx(ID)
      ),
  ];
  const own = await proof();
  // Another name (the hub's, a rebinding page's), or another port
  for (const host of ["hub.example.com", "evil.example:3011", "127.0.0.1:4000"])
    for (const call of calls({ ...own, host, origin: `http://${host}` })) {
      const res = await call();
      assert.equal(res.status, 403, host);
      assert.equal((await res.json()).code, "local_only");
    }
  // A chat on this machine, or no proof
  const refusedHeaders: Record<string, string>[] = [
    { ...own, "x-agentos-origin": "agent" },
    { host: LOCAL },
    { ...own, cookie: "" },
  ];
  for (const headers of refusedHeaders)
    for (const call of calls(headers)) assert.equal((await call()).status, 403);
  // The owner's own call: here the link is down, said plainly
  const state = await (await calls(own)[0]()).json();
  assert.equal(state.mode, "hub");
  assert.equal(state.connected, false);
  for (const call of calls(own).slice(1)) {
    const res = await call();
    assert.equal(res.status, 503);
    assert.equal((await res.json()).code, "not_linked");
  }
  // Bad ids and bodies never go up
  const bad = await r.sign.POST(
    req("POST", `/api/approvals/hub/challenges/nothex/sign`, own, {
      keyId: KEY,
      signature: "MEUC",
    }),
    ctx("nothex")
  );
  assert.equal(bad.status, 400);
  const noKey = await r.list.GET(
    req("GET", `/api/approvals/hub/challenges?key=../keys`, own)
  );
  assert.equal(noKey.status, 400);
});

test("the relay sends up only to the approval inbox", async () => {
  const { approvalToHub } = await import("../../lib/link/machine");
  for (const p of [
    "/api/link/inbox/backup/sessions",
    "/api/approvals/keys",
    "/api/link/inbox/approval/../backup/sessions",
  ])
    await assert.rejects(approvalToHub({ method: "GET", path: p }));
});
