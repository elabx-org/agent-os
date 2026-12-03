/**
 * POST /api/runs/pipelines on a linked machine (its own projects'
 * pipelines for the owner's page, through the hub's relay): the guard order
 * (another machine's session or any agent first, then hub mode, then this
 * machine's own Labs, then the owner's proof), the ops, the approval rule,
 * and that the route is on no agent list. Also the hub-only inbox route for
 * a run's copy of the code.
 */

import test, { before } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-plrelay-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "aos");
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });
process.env.HOME = path.join(tmp, "home");
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, "claude");
for (const key of [
  "OIDC_ISSUER",
  "OIDC_CLIENT_ID",
  "OIDC_CLIENT_SECRET",
  "AGENT_OS_PUBLIC_URL",
  "AUTH_SECRET",
]) {
  delete process.env[key];
}
const linkFile = path.join(tmp, "aos", "link.json");
const asMachine = () =>
  fs.writeFileSync(
    linkFile,
    JSON.stringify({ hubUrl: "https://hub.example.com", name: "Mac" })
  );
asMachine();
const HOST = "hub.example.com";
const proj = path.join(tmp, "proj");
fs.mkdirSync(path.join(proj, ".agent-os", "pipelines"), { recursive: true });

let setFlags: (f: Record<string, boolean>) => void;
before(async () => {
  setFlags = (await import("../../lib/flags")).setFlags as typeof setFlags;
  setFlags({ runs: true, pipelines: true });
  const db = (await import("../../lib/db")).getDb();
  db.prepare(
    `INSERT INTO projects (id, name, working_directory) VALUES ('p1', 'iOS app', ?)`
  ).run(proj);
});

async function owner(): Promise<Record<string, string>> {
  const { userSecret, USER_PROOF_COOKIE } =
    await import("../../lib/user-proof");
  return {
    host: HOST,
    origin: `https://${HOST}`,
    "sec-fetch-site": "same-origin",
    "content-type": "application/json",
    cookie: `${USER_PROOF_COOKIE}=${userSecret()}`,
  };
}

async function call(headers: Record<string, string>, body: unknown) {
  const { POST } = await import("../../app/api/runs/pipelines/route");
  const res = (await POST(
    new Request(`https://${HOST}/api/runs/pipelines`, {
      method: "POST",
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body),
    })
  )) as Response;
  return { status: res.status, body: await res.json(), res };
}

const text = JSON.stringify({
  version: 1,
  name: "Mac build",
  steps: [{ name: "Build", run: "swift build" }],
});
const sha = (t: string) => createHash("sha256").update(t).digest("hex");

test("guards in order: agents and other machines first, then hub mode, then Labs, then proof", async () => {
  const o = await owner();
  // An agent, even with the owner's cookie
  let r = await call({ ...o, "x-agentos-origin": "agent" }, { op: "projects" });
  assert.equal(r.status, 403);
  assert.equal(r.body.error, "user_only");
  r = await call(
    { ...o, "x-agentos-from-machine": "m_0123456789ab" },
    { op: "projects" }
  );
  assert.equal(r.status, 403);
  // This machine's own Labs off: 404 with off
  setFlags({ runs: true, pipelines: false });
  r = await call(o, { op: "projects" });
  assert.deepEqual([r.status, r.body.off], [404, true]);
  setFlags({ runs: false, pipelines: true });
  r = await call(o, { op: "projects" });
  assert.deepEqual([r.status, r.body.off], [404, true]);
  setFlags({ runs: true, pipelines: true });
  // No proof
  r = await call(
    { host: HOST, "content-type": "application/json" },
    { op: "projects" }
  );
  assert.equal(r.status, 403);
  assert.equal(r.body.error, "user_only");
  // Another site
  r = await call(
    {
      ...o,
      origin: "https://evil.example.com",
      "sec-fetch-site": "cross-site",
    },
    {
      op: "projects",
    }
  );
  assert.equal(r.status, 403);
  // The hub itself: not here
  fs.rmSync(linkFile);
  r = await call(o, { op: "projects" });
  assert.equal(r.status, 404);
  assert.equal(r.body.off, undefined);
  asMachine();
});

test("the ops: projects, list, one, approve (now or the text shown), save", async () => {
  const o = await owner();
  let r = await call(o, { op: "projects" });
  assert.equal(r.status, 200);
  assert.equal(r.res.headers.get("cache-control"), "no-store");
  assert.deepEqual(r.body, { v: 1, projects: [{ id: "p1", name: "iOS app" }] });
  fs.writeFileSync(
    path.join(proj, ".agent-os", "pipelines", "mac-build.json"),
    text
  );
  r = await call(o, { op: "list", project: "p1" });
  assert.equal(r.body.v, 1);
  assert.equal(r.body.list.pipelines[0].approval, "new");
  assert.equal(r.body.list.pipelines[0].hash, sha(text));
  r = await call(o, { op: "one", project: "p1", file: "mac-build" });
  assert.equal(r.body.full.text, text);
  // Approve: the wrong hash is refused
  r = await call(o, {
    op: "approve",
    project: "p1",
    file: "mac-build",
    hash: "0".repeat(64),
  });
  assert.equal(r.status, 409);
  r = await call(o, {
    op: "approve",
    project: "p1",
    file: "mac-build",
    hash: sha(text),
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.item.approval, "approved");
  // The file changed: the earlier text the owner was shown can be approved again
  const next = text.replace("swift build", "swift build -c release");
  fs.writeFileSync(
    path.join(proj, ".agent-os", "pipelines", "mac-build.json"),
    next
  );
  r = await call(o, {
    op: "approve",
    project: "p1",
    file: "mac-build",
    hash: sha(text),
    text,
  });
  assert.equal(r.status, 200);
  // A text that doesn't hash to it: refused
  r = await call(o, {
    op: "approve",
    project: "p1",
    file: "mac-build",
    hash: sha(text),
    text: next,
  });
  assert.equal(r.status, 409);
  const store = await import("../../lib/pipelines/store");
  assert.equal(store.isApproved("p1", "mac-build", sha(text)), true);
  assert.equal(store.isApproved("p1", "mac-build", sha(next)), false);
  // Save: a new file, approved here
  r = await call(o, {
    op: "save",
    project: "p1",
    def: {
      version: 1,
      name: "Lint",
      steps: [{ name: "Lint", run: "swiftlint" }],
    },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.item.file, "lint");
  assert.equal(r.body.item.approval, "approved");
  // Unknown project, op, bad file
  r = await call(o, { op: "list", project: "../p1" });
  assert.equal(r.status, 404);
  r = await call(o, { op: "steal" });
  assert.equal(r.status, 400);
  r = await call(o, { op: "one", project: "p1", file: "../../etc/passwd" });
  assert.equal(r.status, 400);
});

test("the route is on no agent list", async () => {
  const { AGENT_ROUTES, agentRoute } =
    await import("../../lib/link/agent-routes");
  assert.ok(
    !AGENT_ROUTES.some((r) => JSON.stringify(r).includes("runs/pipelines"))
  );
  assert.equal(agentRoute("POST", "/api/runs/pipelines").ok, false);
});

test("the inbox route for a run's copy answers only the hub", async () => {
  const route =
    await import("../../app/api/link/inbox/job/pipeline/[id]/route");
  const ctx = { params: Promise.resolve({ id: "pl_0123456789ab" }) };
  const o = await owner();
  const get = (await route.GET(
    new Request(`https://${HOST}/api/link/inbox/job/pipeline/pl_0123456789ab`, {
      headers: o,
    }),
    ctx
  )) as Response;
  assert.ok(
    get.status === 401 || get.status === 403 || get.status === 404,
    String(get.status)
  );
  const del = (await route.DELETE(
    new Request(
      `https://${HOST}/api/link/inbox/job/pipeline/pl_0123456789ab?keep=0`,
      {
        method: "DELETE",
        headers: o,
      }
    ),
    ctx
  )) as Response;
  assert.ok(
    del.status === 401 || del.status === 403 || del.status === 404,
    String(del.status)
  );
});
