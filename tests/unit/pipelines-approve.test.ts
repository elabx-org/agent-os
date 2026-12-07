/**
 * An approve step on the hub (lib/pipelines/hub.ts answerApprove) with
 * real short commands on this server: the run waits in "Waiting for you"
 * until the owner approves (it goes on) or rejects it ("You rejected it");
 * nobody answers in time ("Nobody answered in time"); a chat can never
 * answer, not even its own run's question (POST /api/pipeline-runs/[id];
 * phone approval's mapping is in owner-approval-actions.test.ts);
 * an agent step on this server itself is refused plainly; and a step's
 * JUnit report read into the run page.
 */

import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-plapprove-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home", ".agent-os");
process.env.HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });
for (const key of [
  "OIDC_ISSUER",
  "OIDC_CLIENT_ID",
  "OIDC_CLIENT_SECRET",
  "AGENT_OS_PUBLIC_URL",
  "AUTH_SECRET",
]) {
  delete process.env[key];
}
const work = path.join(tmp, "work");
fs.mkdirSync(work, { recursive: true });

const HOST = "agent.example.com";

let pl: typeof import("../../lib/pipelines/hub");
let cmd: typeof import("../../lib/commands/hub");
let store: typeof import("../../lib/pipelines/store");
let W: typeof import("../../lib/pipelines/extra-steps");
let route: Record<
  string,
  (
    r: Request,
    c: { params: Promise<Record<string, string>> }
  ) => Promise<Response>
>;
let db: import("better-sqlite3").Database;

const ctx = {
  hub: { id: "hub", name: "This server" },
  projectNames: new Map([["p1", "proj"]]),
};

before(async () => {
  const flags = await import("../../lib/flags");
  (flags.setFlags as (f: Record<string, boolean>) => void)({
    runs: true,
    machines: false,
    pipelines: true,
  });
  (globalThis as unknown as Record<string, unknown>).__agentosLinkHub = {
    presence: () => "offline",
    hasCap: () => null,
    tellAgents: () => {},
    tellUp: () => {},
    heldBack: () => null,
    identityOf: () => null,
  };
  pl = await import("../../lib/pipelines/hub");
  cmd = await import("../../lib/commands/hub");
  store = await import("../../lib/pipelines/store");
  W = await import("../../lib/pipelines/extra-steps");
  route =
    (await import("../../app/api/pipeline-runs/[id]/route")) as unknown as typeof route;
  (await import("../../lib/commands/switch")).setCommandsHere(true);
  db = (await import("../../lib/db")).getDb();
  db.prepare(
    `INSERT INTO projects (id, name, working_directory) VALUES ('p1', 'proj', ?)`
  ).run(work);
  db.prepare(
    `INSERT INTO sessions (id, name, project_id, working_directory, tmux_name) VALUES ('s1', 'Chat s1', 'p1', ?, 'claude-s1')`
  ).run(work);
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
      {
        cwd: work,
      }
    );
  git("init", "-q");
  fs.writeFileSync(path.join(work, "a.txt"), "one\n");
  git("add", "a.txt");
  git("commit", "-qm", "one");
});

after(() => {
  pl.stopTicker();
  const s = (
    globalThis as unknown as Record<string, { timer?: NodeJS.Timeout | null }>
  ).__agentosCommands;
  if (s?.timer) clearInterval(s.timer);
});

async function until<T>(
  read: () => T | Promise<T>,
  ok: (v: T) => boolean,
  ms = 40_000
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`never: ${JSON.stringify(v)}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}
const round = async () => {
  await cmd.tick();
  await pl.tick();
};
const idOf = (runId: string) => runId.replace(/^pipeline:/, "");
const steps = (id: string) => store.stepRows(id);

let n = 0;
function start(extra: unknown[] = []) {
  const item = pl.saveOwner(
    "p1",
    {
      def: {
        version: 1,
        name: `Ship ${n++}`,
        steps: [
          { name: "Build", run: "echo build" },
          { name: "Ship it", approve: "Send this build out?", hours: 2 },
          { name: "After", run: "echo after" },
          ...extra,
        ],
      },
    },
    false
  );
  const view = pl.startOwner(
    { project: "p1", file: item.file, hash: item.hash },
    ctx
  );
  return { id: idOf(view.id), file: item.file };
}
const asking = (id: string) =>
  until(
    async () => (await round(), steps(id)[1]),
    (s) => s.state === "asking"
  );
const over = (id: string) =>
  until(
    async () => (await round(), store.runRow(id)!),
    (r) => r.state !== "running"
  );

async function owner(): Promise<Record<string, string>> {
  const { userSecret, USER_PROOF_COOKIE } =
    await import("../../lib/user-proof");
  return {
    host: HOST,
    origin: `https://${HOST}`,
    "sec-fetch-site": "same-origin",
    cookie: `${USER_PROOF_COOKIE}=${userSecret()}`,
    "content-type": "application/json",
  };
}
const post = (id: string, headers: Record<string, string>, body: unknown) =>
  route.POST(
    new Request(`https://${HOST}/api/pipeline-runs/${id}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) }
  );

test("approved: the run waits for you, then goes on", async () => {
  const { id, file } = start();
  await asking(id);
  const view = pl.viewOf(id, ctx)!;
  assert.equal(view.state, "waiting");
  assert.equal(view.where, "Waiting for you at Ship it");
  const f = view.pipeline!.steps[1];
  assert.equal(f.state, "waiting");
  assert.equal(f.question, "Send this build out?");
  assert.ok(f.asking && f.asking.until > Date.now());
  assert.equal(f.line, W.APPROVE_WORDS.waiting("Send this build out?"));
  // The step after it waits too
  await round();
  assert.equal(steps(id)[2].state, "waiting");
  // The owner's answer, through the route
  const res = await post(id, await owner(), {
    step: 1,
    answer: "approve",
    file,
    project: "p1",
  });
  assert.equal(res.status, 200);
  const row = await over(id);
  assert.equal(row.state, "passed");
  assert.deepEqual(
    steps(id).map((s) => s.state),
    ["started", "answered", "started"]
  );
  assert.equal(
    pl.viewOf(id, ctx)!.pipeline!.steps[1].line,
    W.APPROVE_WORDS.approved
  );
  // Answered once: not again
  const again = await post(id, await owner(), {
    step: 1,
    answer: "approve",
    file,
    project: "p1",
  });
  assert.equal(again.status, 409);
});

test("rejected: the run fails with 'You rejected it'", async () => {
  const { id, file } = start();
  await asking(id);
  pl.answerApprove(id, { step: 1, answer: "reject", file, project: "p1" }, ctx);
  const row = await over(id);
  assert.equal(row.state, "failed");
  assert.equal(row.failed_step, 1);
  const s = steps(id);
  assert.equal(s[1].state, "refused");
  assert.equal(s[1].error, "You rejected it");
  assert.equal(s[2].state, "not_run");
  assert.equal(pl.viewOf(id, ctx)!.where, "Failed at Ship it");
});

test("nobody answers in time: the run fails with 'Nobody answered in time'", async () => {
  const { id } = start();
  const s = await asking(id);
  // Its two hours have passed
  db.prepare(
    `UPDATE pipeline_steps SET started_at = ? WHERE run_id = ? AND idx = 1`
  ).run((s.started_at ?? Date.now()) - 2 * 3_600_000 - 1000, id);
  const row = await over(id);
  assert.equal(row.state, "failed");
  assert.equal(steps(id)[1].error, "Nobody answered in time");
});

test("a chat can never answer it, nor an approval for another pipeline", async () => {
  const { id, file } = start();
  await asking(id);
  const chat = {
    ...(await owner()),
    "x-agentos-origin": "agent",
    "x-agentos-actor": "claude-s1",
  };
  const refused = await post(id, chat, {
    step: 1,
    answer: "approve",
    file,
    project: "p1",
  });
  assert.equal(refused.status, 403);
  // No proof at all
  const script = await post(
    id,
    { host: "127.0.0.1:3011" },
    { step: 1, answer: "approve", file, project: "p1" }
  );
  assert.ok(
    script.status === 401 || script.status === 403,
    String(script.status)
  );
  // The owner, naming another pipeline: refused, nothing answered
  assert.throws(
    () =>
      pl.answerApprove(
        id,
        { step: 1, answer: "approve", file: "other", project: "p1" },
        ctx
      ),
    (e: unknown) => (e as { status: number }).status === 409
  );
  assert.throws(
    () =>
      pl.answerApprove(
        id,
        { step: 2, answer: "approve", file, project: "p1" },
        ctx
      ),
    (e: unknown) => (e as { status: number }).status === 409
  );
  assert.throws(
    () =>
      pl.answerApprove(
        id,
        { step: 1, answer: "maybe", file, project: "p1" },
        ctx
      ),
    (e: unknown) => (e as { status: number }).status === 400
  );
  assert.equal(steps(id)[1].state, "asking");
  await pl.stopRun(id, undefined, ctx);
  assert.equal(steps(id)[1].state, "not_run");
});

test("an agent step on this server itself is refused plainly", async () => {
  const item = pl.saveOwner(
    "p1",
    {
      def: {
        version: 1,
        name: `Agent ${n++}`,
        steps: [{ name: "Fix", agent: "Fix the tests." }],
      },
    },
    false
  );
  assert.throws(
    () =>
      pl.startOwner({ project: "p1", file: item.file, hash: item.hash }, ctx),
    (e: unknown) =>
      (e as { message: string }).message === W.AGENT_WORDS.not_linked
  );
});

test("a step's test report: counts on the run page, the failing tests in its line", async () => {
  const xml =
    '<testsuite name="login"><testcase name="keeps the name" time="0.2"/><testcase name="rejects a bad password" time="0.4"><failure message="expected 401"/></testcase></testsuite>';
  const item = pl.saveOwner(
    "p1",
    {
      def: {
        version: 1,
        name: `Tests ${n++}`,
        steps: [
          {
            name: "Test",
            run: `mkdir -p test-results && printf '%s' '${xml}' > test-results/unit.xml && exit 1`,
          },
        ],
      },
    },
    false
  );
  const view = pl.startOwner(
    { project: "p1", file: item.file, hash: item.hash },
    ctx
  );
  const id = idOf(view.id);
  await over(id);
  const f = await until(
    async () => (await round(), pl.viewOf(id, ctx)!.pipeline!.steps[0]),
    (s) => !!s.tests
  );
  assert.equal(f.state, "failed");
  assert.equal(f.tests!.passed, 1);
  assert.equal(f.tests!.failed, 1);
  assert.equal(f.tests!.failures[0].message, "expected 401");
  assert.deepEqual(f.tests!.files, ["test-results/unit.xml"]);
  assert.equal(f.line, "1 test failed: rejects a bad password");
});
