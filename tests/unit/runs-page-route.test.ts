import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// lib/db reads DB_PATH when it loads, so the env is set before the imports
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-runpage-"));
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

/** A session's tool: the MCP server marks it and names its tmux session */
const agent = async (tmux: string) => ({
  ...(await owner()),
  "x-agentos-origin": "agent",
  "x-agentos-actor": tmux,
});
/** A script on this machine (curl on loopback): no proof cookie */
const script = { host: "127.0.0.1:3011" };

async function page(headers: Record<string, string>, id: string) {
  const { GET } = await import("../../app/api/runs/[id]/route");
  return GET(new Request(`https://${HOST}/api/runs/${id}`, { headers }), {
    params: Promise.resolve({ id }),
  }) as Promise<Response>;
}

interface Body {
  runs: {
    id: string;
    source: string;
    startedBy: { sessionId: string } | null;
  }[];
  counts: { all: number; running: number; failed: number; waiting: number };
  sources: Record<string, string>;
  next: string | null;
  error?: string;
}

const MIN = 60_000;

async function seed() {
  const { getDb } = await import("../../lib/db");
  const db = getDb();
  const now = Date.now();
  db.prepare(
    `INSERT INTO projects (id, name, working_directory) VALUES ('p1', 'agent-os', ?)`
  ).run(path.join(tmp, "work"));
  // s1 and s2: settled, so their transcripts are found without tmux
  for (const id of ["s1", "s2"]) {
    db.prepare(
      `INSERT INTO sessions (id, name, project_id, claude_session_id, working_directory, settled_at)
       VALUES (?, ?, 'p1', ?, ?, ?)`
    ).run(id, `Chat ${id}`, conv(id), path.join(tmp, "work"), now);
  }
  const job = db.prepare(
    `INSERT INTO machine_jobs (id, role, machine_id, origin_session, origin_name, project_id,
       title, task, state, created_at, started_at, ended_at)
     VALUES (?, 'sent', 'm_000000000001', ?, ?, 'p1', ?, 'do it', ?, ?, ?, ?)`
  );
  job.run(
    "job_00000000000a",
    "s1",
    "Chat s1",
    "Build on the Mac",
    "running",
    now - 5 * MIN,
    now - 4 * MIN,
    null
  );
  job.run(
    "job_00000000000b",
    "s2",
    "Chat s2",
    "Test on the Mac",
    "failed",
    now - 9 * MIN,
    now - 9 * MIN,
    now - 8 * MIN
  );
  // Command runs: one a chat started here, one the user did
  const command = db.prepare(
    `INSERT INTO machine_jobs (id, role, kind, machine_id, origin_session, origin_name, project_id,
       title, task, command, via, state, exit_code, end_reason, created_at, started_at, ended_at)
     VALUES (?, 'sent', 'command', 'hub', ?, ?, 'p1', ?, '', ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  command.run(
    "cmd_00000000000c",
    "s1",
    "Chat s1",
    "Run the tests",
    "npm test",
    "chat",
    "done",
    0,
    "exit",
    now - 12 * MIN,
    now - 12 * MIN,
    now - 11 * MIN
  );
  command.run(
    "cmd_00000000000d",
    null,
    null,
    "Lint",
    "npm run lint",
    "user",
    "stopped",
    null,
    "cancelled",
    now - 14 * MIN,
    now - 14 * MIN,
    now - 13 * MIN
  );
  db.prepare(
    `INSERT INTO script_runs (id, project_id, script_id, command, status, exit_code, log_path, started_at, finished_at)
     VALUES ('sr_one', 'p1', 'test', 'npm test', 'passed', 0, '/nowhere.log', ?, ?)`
  ).run(now - 20 * MIN, now - 19 * MIN);
  // Workflows: one in each chat's transcript folder
  for (const id of ["s1", "s2"]) {
    const dir = path.join(
      process.env.CLAUDE_CONFIG_DIR!,
      "projects",
      path.join(tmp, "work").replace(/[^a-zA-Z0-9]/g, "-")
    );
    fs.mkdirSync(
      path.join(dir, conv(id), "subagents", "workflows", `wf_${id}`),
      {
        recursive: true,
      }
    );
    fs.mkdirSync(path.join(dir, conv(id), "workflows"), { recursive: true });
    fs.writeFileSync(path.join(dir, `${conv(id)}.jsonl`), "");
    fs.writeFileSync(
      path.join(
        dir,
        conv(id),
        "subagents",
        "workflows",
        `wf_${id}`,
        "journal.jsonl"
      ),
      ""
    );
    fs.writeFileSync(
      path.join(dir, conv(id), "workflows", `wf_${id}.json`),
      JSON.stringify({ status: "completed", workflowName: `Flow ${id}` })
    );
  }
  // Background agents: the CLI's list, as its own cache holds it
  (globalThis as Record<string, unknown>).__agentosBgAgents = {
    promise: Promise.resolve([
      {
        id: "bg-1",
        name: "Tidy the docs",
        cwd: path.join(tmp, "work"),
        state: "working",
        sessionId: "x",
        startedAt: now - MIN,
      },
    ]),
    at: Date.now() + 3_600_000,
  };
}

const conv = (id: string) =>
  `${id === "s1" ? "1" : "2"}0000000-0000-4000-8000-000000000000`;

interface Page {
  run: { id: string; where: string; state: string };
  graph: { columns: { id: string; steps: { id: string }[] }[]; where: string };
  summary: { headline: string; shape: string | null } | null;
  steps: Record<string, { sentences: string[]; prompt?: string | null }>;
  tail: string[] | null;
  earlier: { runId: string }[];
  usual: { ms: number; n: number } | null;
  session: { id: string; exists: boolean } | null;
  logKind: string | null;
  jobChat?: { machineId: string; sessionId: string } | null;
  kept: { state: string } | null;
  error?: string;
}

async function failedCommand() {
  const { getDb } = await import("../../lib/db");
  const { logPath } = await import("../../lib/commands/log-store");
  const now = Date.now();
  getDb()
    .prepare(
      `INSERT INTO machine_jobs (id, role, kind, machine_id, origin_session, origin_name, project_id,
         title, task, command, via, state, exit_code, end_reason, end_stage, log_meta,
         created_at, sent_at, setup_at, started_at, ended_at)
       VALUES ('cmd_00000000000e', 'sent', 'command', 'hub', 's1', 'Chat s1', 'p1', 'Run the tests', '',
         'npm test', 'chat', 'failed', 1, 'exit', 'run', ?, ?, ?, ?, ?, ?)`
    )
    .run(
      JSON.stringify({ dropped: 0, cutAt: null, final: true }),
      now - 3 * MIN,
      now - 3 * MIN,
      now - 3 * MIN,
      now - 3 * MIN,
      now - 2 * MIN
    );
  fs.mkdirSync(path.dirname(logPath("cmd_00000000000e")), { recursive: true });
  const lines = [];
  for (let i = 0; i < 50; i++) lines.push(`line ${i}`);
  lines.push(
    "FAIL src/a.test.ts",
    "  ● adds up",
    "Tests: 1 failed, 3 passed, 4 total"
  );
  fs.writeFileSync(logPath("cmd_00000000000e"), lines.join("\n") + "\n");
}

test("off with the flag: not there for anyone", async () => {
  await seed();
  await failedCommand();
  const res = await page(await owner(), "command:cmd_00000000000c");
  assert.equal(res.status, 404);
});

test("only the user's page: not a chat, a script or a linked machine", async () => {
  const { setFlags } = await import("../../lib/flags");
  setFlags({ runs: true, machines: true });
  const id = "command:cmd_00000000000c";
  assert.equal((await page(script, id)).status, 403);
  assert.equal((await page(await agent("claude-s1"), id)).status, 403);
  assert.equal(
    (
      await page(
        { ...(await owner()), "x-agentos-from-machine": "m_000000000001" },
        id
      )
    ).status,
    403
  );
});

test("bad ids are refused; an unknown one is not found", async () => {
  const who = await owner();
  for (const id of [
    "nope",
    "command:../x",
    "command%3A..%2F..%2Fetc",
    "job:job_x",
    "workflow:s1",
    "workflow:s1:../wf",
    "script:SR_ONE",
    "command:" + "a".repeat(400),
  ]) {
    const res = await page(who, encodeURIComponent(id).replace(/%25/g, "%"));
    assert.equal(res.status, 400, id);
  }
  const res = await page(who, "command:cmd_ffffffffffff");
  assert.equal(res.status, 404);
  assert.equal(((await res.json()) as Page).error, "No such run");
});

test("a failed command: its stages, a summary, its last lines, its chat and earlier runs", async () => {
  const res = await page(
    await owner(),
    encodeURIComponent("command:cmd_00000000000e")
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const p = (await res.json()) as Page;
  assert.equal(p.run.state, "failed");
  assert.deepEqual(
    p.graph.columns.map((c) => c.id),
    ["queue", "send", "setup", "run"]
  );
  assert.equal(p.summary?.shape, "tests");
  assert.equal(p.tail?.length, 30);
  assert.equal(p.tail?.at(-1), "Tests: 1 failed, 3 passed, 4 total");
  assert.deepEqual(p.session, { id: "s1", exists: true });
  assert.equal(p.logKind, "command");
  assert.equal(p.kept?.state, "none");
  // The passed run of the same command on the same machine
  assert.deepEqual(
    p.earlier.map((e) => e.runId),
    ["command:cmd_00000000000c"]
  );
  assert.equal(p.usual, null);
  assert.ok(p.steps.queue);
});

test("a job, a script, a background agent and a workflow", async () => {
  const who = await owner();
  const job = (await (await page(who, "job:job_00000000000b")).json()) as Page;
  assert.equal(job.run.state, "failed");
  // A row from before its stages were stored: one step for its send and work
  assert.ok(job.steps.ready);
  assert.equal(job.logKind, null);
  assert.deepEqual(job.session, { id: "s2", exists: true });
  // Its own session on the machine isn't known: no "Open its chat"
  assert.equal(job.jobChat, null);
  const { getDb } = await import("../../lib/db");
  getDb()
    .prepare(`UPDATE machine_jobs SET job_session = ? WHERE id = ?`)
    .run("sess-on-mac", "job_00000000000b");
  const withChat = (await (
    await page(who, "job:job_00000000000b")
  ).json()) as Page;
  assert.deepEqual(withChat.jobChat, {
    machineId: "m_000000000001",
    sessionId: "sess-on-mac",
  });
  const s = (await (await page(who, "script:sr_one")).json()) as Page;
  assert.equal(s.run.where, "Passed");
  assert.equal(s.logKind, "script");
  const a = (await (await page(who, "agent:bg-1")).json()) as Page;
  assert.equal(a.run.state, "running");
  assert.equal(a.session, null);
  const w = await page(who, encodeURIComponent("workflow:s1:wf_s1"));
  assert.equal(w.status, 200);
  const wf = (await w.json()) as Page;
  assert.equal(wf.run.id, "workflow:s1:wf_s1");
  assert.deepEqual(wf.session, { id: "s1", exists: true });
  assert.equal(
    (await page(who, encodeURIComponent("workflow:s1:wf_none"))).status,
    404
  );
});

test("a failed workflow says the same where it stands in the list and on its page", async () => {
  const dir = path.join(
    process.env.CLAUDE_CONFIG_DIR!,
    "projects",
    path.join(tmp, "work").replace(/[^a-zA-Z0-9]/g, "-")
  );
  // A run of its own: a finished run's read is kept once made
  const runDir = path.join(
    dir,
    conv("s2"),
    "subagents",
    "workflows",
    "wf_s2fail"
  );
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(
    path.join(runDir, "journal.jsonl"),
    `${JSON.stringify({ type: "started", agentId: "a1", label: "Plan it", phase: "Plan" })}\n` +
      `${JSON.stringify({ type: "result", agentId: "a1", result: "ok" })}\n` +
      `${JSON.stringify({ type: "started", agentId: "a2", label: "Engine", phase: "Build engine" })}\n` +
      `${JSON.stringify({ type: "failed", agentId: "a2" })}\n`
  );
  fs.writeFileSync(
    path.join(dir, conv("s2"), "workflows", "wf_s2fail.json"),
    JSON.stringify({
      status: "failed",
      workflowName: "Flow s2",
      phases: [{ title: "Plan" }, { title: "Build engine" }],
    })
  );
  const { listRuns } = await import("../../lib/runs/server");
  // Whatever an earlier test read is forgotten
  const g = globalThis as Record<string, unknown>;
  delete g.__agentosRunWorkflows;
  delete g.__agentosRunReads;
  const list = await listRuns(
    {
      state: "all",
      sources: ["workflow"],
      project: null,
      machine: null,
      session: null,
      limit: 200,
      before: null,
      fresh: true,
    } as Parameters<typeof listRuns>[0],
    { all: true }
  );
  const row = list.runs.find((r) => r.id === "workflow:s2:wf_s2fail")!;
  const p = (await (
    await page(await owner(), encodeURIComponent("workflow:s2:wf_s2fail"))
  ).json()) as Page;
  assert.equal(p.run.where, "Failed at Build engine");
  assert.equal(row.where, p.run.where);
});
