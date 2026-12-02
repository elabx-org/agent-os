/**
 * POST /api/runs/workflows: a server's workflow runs for the owner's page on
 * the hub, read through its relay. The owner only (never another machine's
 * session, an agent or a script), a small body, checked ids, and answers
 * that work on a linked machine.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// lib/db reads DB_PATH when it loads, so the env is set before the imports
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-runwf-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;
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
// A linked machine: its link.json names its hub
fs.writeFileSync(
  path.join(tmp, "link.json"),
  JSON.stringify({ hubUrl: "https://hub.example.com", name: "Mac" })
);

// The hub's host: the relay keeps it, and the Origin with it
const HOST = "hub.example.com";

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
  const { POST } = await import("../../app/api/runs/workflows/route");
  return POST(
    new Request(`https://${HOST}/api/runs/workflows`, {
      method: "POST",
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body),
    })
  ) as Promise<Response>;
}

const conv = "30000000-0000-4000-8000-000000000000";
const MIN = 60_000;

async function seed() {
  const { getDb } = await import("../../lib/db");
  const now = Date.now();
  getDb()
    .prepare(
      `INSERT INTO sessions (id, name, claude_session_id, working_directory, settled_at)
       VALUES ('mac-1', 'Main chat', ?, ?, ?)`
    )
    .run(conv, path.join(tmp, "work"), now);
  const dir = path.join(
    process.env.CLAUDE_CONFIG_DIR!,
    "projects",
    path.join(tmp, "work").replace(/[^a-zA-Z0-9]/g, "-")
  );
  const base = path.join(dir, conv);
  const wdir = path.join(base, "subagents", "workflows", "wf_mac");
  fs.mkdirSync(wdir, { recursive: true });
  fs.mkdirSync(path.join(base, "workflows"), { recursive: true });
  fs.writeFileSync(path.join(dir, `${conv}.jsonl`), "");
  fs.writeFileSync(
    path.join(wdir, "journal.jsonl"),
    [
      { type: "started", agentId: "a1", label: "Plan", phase: "Plan" },
      { type: "result", agentId: "a1", result: "Planned." },
      { type: "started", agentId: "a2", label: "Build", phase: "Build" },
      { type: "failed", agentId: "a2", error: "It broke" },
    ]
      .map((e) => JSON.stringify(e))
      .join("\n") + "\n"
  );
  fs.writeFileSync(
    path.join(base, "workflows", "wf_mac.json"),
    JSON.stringify({
      status: "failed",
      startTime: now - 10 * MIN,
      durationMs: 5 * MIN,
      workflowName: "mac-flow",
      logs: ["Starting", "Build failed"],
      workflowProgress: [
        { type: "workflow_phase", title: "Plan" },
        { type: "workflow_phase", title: "Build" },
        {
          type: "workflow_agent",
          agentId: "a1",
          label: "Plan",
          phaseTitle: "Plan",
          state: "done",
          startedAt: now - 10 * MIN,
          durationMs: MIN,
          promptPreview: "Plan the work",
          resultPreview: "Planned.",
        },
        {
          type: "workflow_agent",
          agentId: "a2",
          label: "Build",
          phaseTitle: "Build",
          state: "error",
          startedAt: now - 8 * MIN,
          durationMs: MIN,
          error: "It broke",
        },
      ],
    })
  );
}

test("only the owner's page: not another machine, an agent or a script", async () => {
  await seed();
  const list = { op: "list" };
  assert.equal(
    (
      await call(
        { ...(await owner()), "x-agentos-from-machine": "m_000000000001" },
        list
      )
    ).status,
    403
  );
  assert.equal(
    (await call({ ...(await owner()), "x-agentos-origin": "agent" }, list))
      .status,
    403
  );
  // A script on this machine: no proof, no Origin
  const script = await call({ host: "127.0.0.1:3011" }, list);
  assert.equal(script.status, 403);
  assert.equal(((await script.json()) as { error: string }).error, "user_only");
  // The proof cookie without a matching Origin (a same-origin GET's shape)
  const noOrigin = { ...(await owner()) } as Record<string, string>;
  delete noOrigin.origin;
  assert.equal((await call(noOrigin, list)).status, 403);
  // Another site
  assert.equal(
    (
      await call(
        { ...(await owner()), origin: "https://evil.example.com" },
        list
      )
    ).status,
    403
  );
});

test("bad bodies and ids are refused", async () => {
  const who = await owner();
  assert.equal((await call(who, "not json")).status, 400);
  assert.equal((await call(who, [1, 2])).status, 400);
  assert.equal((await call(who, { op: "delete" })).status, 400);
  assert.equal(
    (await call(who, { op: "list", pad: "x".repeat(3000) })).status,
    413
  );
  for (const bad of [
    { op: "page", sessionId: "../x", runId: "wf_mac" },
    { op: "page", sessionId: "mac-1", runId: "../../etc" },
    { op: "page", sessionId: "mac-1", runId: "wf_" },
    { op: "page", sessionId: 5, runId: "wf_mac" },
    { op: "page", sessionId: "s".repeat(101), runId: "wf_mac" },
    { op: "page" },
  ]) {
    assert.equal((await call(who, bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal(
    (await call(who, { op: "page", sessionId: "mac-1", runId: "wf_none" }))
      .status,
    404
  );
  assert.equal(
    (await call(who, { op: "page", sessionId: "nobody", runId: "wf_mac" }))
      .status,
    404
  );
});

test("on a linked machine: its workflows, and one in full", async () => {
  const who = await owner();
  const res = await call(who, { op: "list" });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const list = (await res.json()) as {
    v: number;
    runs: { id: string; sourceId: string; startedBy: { sessionId: string } }[];
  };
  assert.equal(list.v, 1);
  assert.deepEqual(
    list.runs.map((r) => [r.sourceId, r.startedBy.sessionId]),
    [["wf_mac", "mac-1"]]
  );

  const page = await call(who, {
    op: "page",
    sessionId: "mac-1",
    runId: "wf_mac",
  });
  assert.equal(page.status, 200);
  const body = (await page.json()) as {
    v: number;
    run: { sourceId: string; where: string };
    detail: {
      runId: string;
      status: string;
      phases: string[];
      agents: { agentId: string; state: string; error: string | null }[];
      notes: string[] | null;
    };
    session: { id: string; exists: boolean };
  };
  assert.equal(body.v, 1);
  assert.equal(body.run.sourceId, "wf_mac");
  assert.equal(body.run.where, "Failed at Build");
  assert.equal(body.detail.runId, "wf_mac");
  assert.equal(body.detail.status, "failed");
  assert.deepEqual(body.detail.phases, ["Plan", "Build"]);
  assert.deepEqual(
    body.detail.agents.map((a) => [a.agentId, a.state]),
    [
      ["a1", "passed"],
      ["a2", "failed"],
    ]
  );
  assert.deepEqual(body.session, { id: "mac-1", exists: true });

  // What the hub's page builds from it: the same graph a workflow here gets
  const { checkMachineWorkflowPage } =
    await import("../../lib/runs/machine-workflows");
  const built = checkMachineWorkflowPage(
    body,
    { machineId: "m_0123456789ab", sessionId: "mac-1", runId: "wf_mac" },
    { id: "m_0123456789ab", name: "Mac" },
    Date.now()
  )!;
  assert.ok(built);
  assert.deepEqual(
    built.graph.columns.map((c) => [c.name, c.steps.map((s) => s.id)]),
    [
      ["Plan", ["agent:a1"]],
      ["Build", ["agent:a2"]],
    ]
  );
  assert.equal(built.run.where, "Failed at Build");
});

test("it is not on the routes a session on the hub may call here", async () => {
  const { agentRoute } = await import("../../lib/link/agent-routes");
  assert.equal(agentRoute("POST", "/api/runs/workflows").ok, false);
});
