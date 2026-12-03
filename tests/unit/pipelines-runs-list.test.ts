/**
 * Runs keeps plain command runs listed however many pipeline steps there
 * are (lib/runs/server.ts commandRuns, lib/pipelines/store.ts
 * plainCommandIds): the steps are left out before the 200-row limit, not
 * after it. A chat's own pipeline runs are chosen before the limit too.
 */

import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-pllist-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home", ".agent-os");
process.env.HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });
const work = path.join(tmp, "work");
fs.mkdirSync(work, { recursive: true });

let db: import("better-sqlite3").Database;
let store: typeof import("../../lib/pipelines/store");
let server: typeof import("../../lib/runs/server");
let setFlags: (f: Record<string, boolean>) => void;

const STEPS = 4;
const RUNS = 60; // 240 step rows: more than the 200 the list reads

const text = JSON.stringify({
  version: 1,
  name: "Bench",
  steps: Array.from({ length: STEPS }, (_, i) => ({
    name: `S${i}`,
    run: "echo hi",
  })),
});

/** A finished command row, as lib/jobs stores one */
function commandRow(
  id: string,
  at: number,
  via: "user" | "chat",
  session: string | null
) {
  db.prepare(
    `INSERT INTO machine_jobs (id, role, kind, machine_id, title, task, state, via,
       origin_session, created_at, ended_at, end_reason)
     VALUES (?, 'sent', 'command', 'hub', 'echo', 'echo', 'done', ?, ?, ?, ?, 'exit')`
  ).run(id, via, session, at, at + 5);
}

function pipelineRun(at: number, session: string | null) {
  const id = `pl_${randomBytes(6).toString("hex")}`;
  store.insertRun(
    {
      id,
      project_id: "p1",
      file: "bench",
      name: "Bench",
      hash: "0".repeat(64),
      text,
      machine_id: "hub",
      code_from: JSON.stringify({ kind: "project", id: "p1", name: "proj" }),
      via: session ? "chat" : "user",
      origin_session: session,
      origin_name: session ? "Chat" : null,
      allowed_by: "confirmed",
      created_at: at,
      again_of: null,
    },
    Array.from({ length: STEPS }, () => ({ reserved: false }))
  );
  for (let i = 0; i < STEPS; i++) {
    const cid = `cmd_${randomBytes(6).toString("hex")}`;
    commandRow(cid, at + i * 10, session ? "chat" : "user", session);
    db.prepare(
      `UPDATE pipeline_steps SET state = 'started', cmd_id = ?, started_at = ?,
         ended_at = ? WHERE run_id = ? AND idx = ?`
    ).run(cid, at + i * 10, at + i * 10 + 5, id, i);
  }
  db.prepare(
    `UPDATE pipeline_runs SET state = 'passed', end_reason = 'passed',
       ended_at = ? WHERE id = ?`
  ).run(at + 100, id);
  return id;
}

const query = (sources: string[]) =>
  ({
    state: "all",
    sources,
    project: null,
    machine: null,
    session: null,
    limit: 200,
    before: null,
    fresh: true,
  }) as unknown as Parameters<typeof server.listRuns>[0];

before(async () => {
  const flags = await import("../../lib/flags");
  setFlags = flags.setFlags as typeof setFlags;
  setFlags({ runs: true, machines: false, pipelines: true });
  (globalThis as unknown as Record<string, unknown>).__agentosLinkHub = {
    presence: () => "offline",
    hasCap: () => null,
    tellAgents: () => {},
    tellUp: () => {},
  };
  db = (await import("../../lib/db")).getDb();
  store = await import("../../lib/pipelines/store");
  server = await import("../../lib/runs/server");
  db.prepare(
    `INSERT INTO projects (id, name, working_directory) VALUES ('p1', 'proj', ?)`
  ).run(work);
  db.prepare(
    `INSERT INTO sessions (id, name, project_id, working_directory) VALUES ('s1', 'Chat s1', 'p1', ?)`
  ).run(work);
  const t0 = Date.now() - 10_000_000;
  // The plain runs come first: every pipeline step is newer
  commandRow("cmd_00000000aaaa", t0, "user", null);
  commandRow("cmd_00000000bbbb", t0 + 1, "chat", "s1");
  const chatRun = pipelineRun(t0 + 2, "s1");
  for (let r = 0; r < RUNS; r++) pipelineRun(t0 + 1000 + r * 1000, null);
  (globalThis as unknown as Record<string, string>).__plChatRun = chatRun;
});

after(() => {
  const s = (
    globalThis as unknown as Record<string, { timer?: NodeJS.Timeout | null }>
  ).__agentosPipelines;
  if (s?.timer) clearInterval(s.timer);
});

test("plain command runs stay listed under more than 200 newer step rows", async () => {
  const all = await server.listRuns(query(["command"]), { all: true });
  const ids = all.runs.map((r) => r.sourceId);
  assert.ok(ids.includes("cmd_00000000aaaa"), "the owner's plain run");
  assert.ok(ids.includes("cmd_00000000bbbb"), "the chat's plain run");
  // No step is listed on its own
  assert.equal(all.runs.length, 2);
});

test("a chat sees its own plain command run under the same load", async () => {
  const mine = await server.listRuns(query(["command"]), {
    agentSession: "s1",
  });
  assert.deepEqual(
    mine.runs.map((r) => r.sourceId),
    ["cmd_00000000bbbb"]
  );
});

test("a chat's own pipeline run stays listed under 200 newer runs of others", async () => {
  const chatRun = (globalThis as unknown as Record<string, string>).__plChatRun;
  assert.equal(store.recentRuns(20).length, 20);
  assert.ok(!store.recentRuns(20).some((r) => r.id === chatRun));
  assert.deepEqual(
    store.recentRuns(20, "s1").map((r) => r.id),
    [chatRun]
  );
});

test("with Pipelines off the steps are plain command runs again", async () => {
  setFlags({ runs: true, machines: false, pipelines: false });
  try {
    const all = await server.listRuns(query(["command"]), { all: true });
    assert.equal(all.runs.length, 200);
  } finally {
    setFlags({ runs: true, machines: false, pipelines: true });
  }
});
