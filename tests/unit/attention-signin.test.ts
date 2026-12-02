// With sign-in set up, the owner's private note, pins and marks need the
// owner signed in: the per-boot proof cookie alone (which a process on this
// machine can get by a loopback "navigation") reads nothing and marks nothing
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-attn-signin-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;
process.env.OIDC_ISSUER = "https://auth.invalid";
process.env.OIDC_CLIENT_ID = "agent-os";
process.env.OIDC_CLIENT_SECRET = "test";
process.env.AGENT_OS_PUBLIC_URL = "https://agent.example.com";
process.env.AUTH_SECRET = "x".repeat(32);

test("signed-in server: the proof cookie alone reads no note, marks nothing read", async () => {
  const log = console.log;
  console.log = () => {};
  const dbm = await import("../../lib/db");
  dbm.getDb();
  const flags = await import("../../lib/flags");
  const store = await import("../../lib/attention/store");
  const note = await import("../../app/api/attention/note/route");
  const marks = await import("../../app/api/attention/route");
  const presence = await import("../../app/api/push/presence/route");
  const { userSecret, USER_PROOF_COOKIE } =
    await import("../../lib/user-proof");
  console.log = log;
  flags.setFlags({ newLook: true });
  store.setNote("", "s1", "deploy key is in ~/secret, check prod later");
  store.stampEvent("", "s1", "finished");
  const headers = {
    host: "127.0.0.1:3011",
    cookie: `${USER_PROOF_COOKIE}=${userSecret()}`,
  };

  const res = await note.GET(
    new Request("http://127.0.0.1:3011/api/attention/note?id=s1", { headers })
  );
  assert.equal(res.status, 403);
  const body = await res.json();
  assert.equal(body.reason, "no_session");
  assert.ok(!JSON.stringify(body).includes("deploy key"));

  const list = await marks.GET(
    new Request("http://127.0.0.1:3011/api/attention", { headers })
  );
  assert.equal(list.status, 403);

  const w = await marks.POST(
    new Request("http://127.0.0.1:3011/api/attention", {
      method: "POST",
      headers: {
        ...headers,
        origin: "http://127.0.0.1:3011",
        "content-type": "application/json",
      },
      body: JSON.stringify({ op: "read", id: "s1" }),
    })
  );
  assert.equal(w.status, 403);

  // Presence still works for what it did before; its `seen` is ignored
  const p = await presence.POST(
    new Request("http://127.0.0.1:3011/api/push/presence", {
      method: "POST",
      headers,
      body: JSON.stringify({
        clientId: "c1",
        sessionId: "s1",
        visible: true,
        seen: [{ machine: "", id: "s1" }],
      }),
    }) as never
  );
  assert.equal(p.status, 200);
  const mark = store.listMarks().find((m) => m.id === "s1");
  assert.equal(mark?.seenAt ?? null, null);
});
