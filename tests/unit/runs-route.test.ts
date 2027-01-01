import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// lib/db reads DB_PATH when it loads, so the env is set before the imports
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-runs-"));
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

async function get(headers: Record<string, string>, query = "") {
  const { GET } = await import("../../app/api/runs/route");
  return GET(
    new Request(`https://${HOST}/api/runs${query}`, { headers })
  ) as Promise<Response>;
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

test("off with the flag: the route isn't there", async () => {
  await seed();
  const res = await get(await owner());
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error, "not_found");
});

test("on: only the user's page and sessions get past the door", async () => {
  const { setFlags } = await import("../../lib/flags");
  setFlags({ runs: true, machines: true });
  const plain = await get(script);
  assert.equal(plain.status, 403);
  assert.deepEqual(await plain.json(), {
    error: "user_only",
    reason: "no_proof",
  });
  // A session's tool that names no session of ours (one on a linked
  // machine comes as link:…)
  for (const tmux of ["claude-nobody", "link:m_000000000001:claude-s1"]) {
    const res = await get(await agent(tmux));
    assert.equal(res.status, 403);
  }
});

test("the user sees every run, newest first, with counts", async () => {
  const res = await get(await owner());
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const body = (await res.json()) as Body;
  const ids = body.runs.map((r) => r.id);
  for (const id of [
    "job:job_00000000000a",
    "job:job_00000000000b",
    "script:sr_one",
    "workflow:s1:wf_s1",
    "workflow:s2:wf_s2",
    "agent:bg-1",
    "command:cmd_00000000000c",
    "command:cmd_00000000000d",
  ]) {
    assert.ok(ids.includes(id), id);
  }
  assert.deepEqual(body.sources, {
    job: "ok",
    script: "ok",
    workflow: "ok",
    agent: "ok",
    command: "ok",
    // Labs' Pipelines is off here
    pipeline: "off",
    // So is Labs' Coordinator chats
    plan: "off",
    automation: "off",
    // And Labs' Research and Compare models
    research: "off",
    compare: "off",
  });
  // Nowhere has commands on
  assert.deepEqual((body as Body & { commands?: unknown }).commands, {
    targetsOn: 0,
  });
  assert.equal(body.counts.all, 8);
  assert.equal(body.counts.running, 2);
  assert.equal(body.counts.failed, 1);
  const failed = (await (
    await get(await owner(), "?state=failed")
  ).json()) as Body;
  assert.deepEqual(
    failed.runs.map((r) => r.id),
    ["job:job_00000000000b"]
  );
  // Counts stay over every state, so each segment shows its number
  assert.equal(failed.counts.all, 8);
  const paged = (await (await get(await owner(), "?limit=2")).json()) as Body;
  assert.equal(paged.runs.length, 2);
  assert.ok(paged.next);
});

test("a session sees only the runs it started, never scripts or agents", async () => {
  const res = await get(await agent("claude-s1"));
  assert.equal(res.status, 200);
  const body = (await res.json()) as Body;
  assert.deepEqual(body.runs.map((r) => r.id).sort(), [
    "command:cmd_00000000000c",
    "job:job_00000000000a",
    "workflow:s1:wf_s1",
  ]);
  assert.equal(body.sources.script, "off");
  assert.equal(body.sources.agent, "off");
  assert.equal(body.counts.all, 3);
  assert.equal("commands" in body, false);
  // Its filters narrow, never widen
  for (const query of [
    "?session=s2",
    "?source=script,agent",
    "?project=p1&source=job",
  ]) {
    const narrowed = (await (
      await get(await agent("claude-s1"), query)
    ).json()) as Body;
    assert.ok(
      narrowed.runs.every((r) => r.startedBy?.sessionId === "s1"),
      query
    );
  }
  const other = (await (
    await get(await agent("claude-s1"), "?session=s2")
  ).json()) as Body;
  assert.deepEqual(other.runs, []);
});

test("not on the link's list: a session elsewhere can't reach it", async () => {
  const src = fs.readFileSync(
    path.join(__dirname, "../../lib/link/agent-routes.ts"),
    "utf8"
  );
  assert.ok(!src.includes("/api/runs"));
});

test("a linked machine's frames up to the hub never reach it", async () => {
  // The rules the hub checks every frame from a machine against (lib/link/server.ts)
  const { decideUp, BASE_UP_RULES } = await import("../../lib/link/up");
  const { AGENT_UP_RULES } = await import("../../lib/link/up-agent-rules");
  const { BACKUP_UP_RULES } = await import("../../lib/link/up-backup-rules");
  const rules = [...BASE_UP_RULES, ...AGENT_UP_RULES, ...BACKUP_UP_RULES];
  const machine = {
    id: "m_000000000001",
    status: "approved",
    uses_hub: 1,
    backup: 1,
  } as never;
  for (const kind of ["agent", "system"]) {
    for (const method of ["GET", "POST"]) {
      for (const p of [
        "/api/runs",
        "/api/runs?state=all",
        "/m/m_000000000002/api/runs",
      ]) {
        const d = decideUp(
          rules,
          machine,
          { kind, method, path: p, headers: {} },
          { port: 1, proof: "x" }
        ) as { ok: boolean };
        assert.equal(d.ok, false, `${kind} ${method} ${p}`);
      }
    }
  }
});
