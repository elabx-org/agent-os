/**
 * Pipeline triggers on the hub (lib/pipelines/triggers-hub.ts and the
 * route app/api/pipelines/[file]/triggers), with a real git remote and
 * real short commands on this server: only the owner sets them (a chat is
 * refused on every path, and a chat's save can't carry them); the first
 * look records without firing; a pushed commit runs once, checked out
 * fresh at that commit; a pull request's new head runs once, recorded
 * with its number; a changed, unapproved file never fires; a schedule's
 * missed slot runs at most once, an offline machine is waited for then
 * skipped; the hourly cap; three failures pause it; flag off, nothing.
 */

import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-pltrig-"));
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
const remote = path.join(tmp, "remote.git");
const work = path.join(tmp, "work");
const dev = path.join(tmp, "dev");
const chatDir = path.join(tmp, "chat");

const HOST = "agent.example.com";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
  })
    .toString()
    .trim();

/** A commit on the remote's branch (from another clone): its sha */
function push(branch: string, text: string): string {
  git(dev, "checkout", "-q", "-B", branch, "origin/main");
  fs.writeFileSync(path.join(dev, "a.txt"), `${text}\n`);
  git(dev, "commit", "-qam", text);
  git(dev, "push", "-qf", "origin", `${branch}:${branch}`);
  return git(dev, "rev-parse", "HEAD");
}

type Hub = typeof import("../../lib/pipelines/triggers-hub");
let th: Hub;
let pl: typeof import("../../lib/pipelines/hub");
let tstore: typeof import("../../lib/pipelines/triggers-store");
let plStore: typeof import("../../lib/pipelines/store");
let cmd: typeof import("../../lib/commands/hub");
let tgit: typeof import("../../lib/pipelines/triggers-git");
let setFlags: (f: Record<string, boolean>) => void;
let db: import("better-sqlite3").Database;
let route: Record<
  string,
  (r: Request, c: { params: Promise<{ file: string }> }) => Promise<Response>
>;

const ctx = {
  hub: { id: "hub", name: "This server" },
  projectNames: new Map([["p1", "proj"]]),
};

let clock = Date.now();
const told: { title: string; body: string }[] = [];
let pulls: import("../../lib/pipelines/triggers-git").OpenPull[] = [];
let machineFact: import("../../lib/pipelines/triggers-hub").MachineFact | null =
  null;

function deps(): import("../../lib/pipelines/triggers-hub").TriggerDeps {
  return {
    now: () => clock,
    pollMs: () => 0,
    remoteHeads: (dir) => tgit.remoteHeads(dir),
    openPulls: async () => pulls,
    fetchRef: (dir, ref, id) => tgit.fetchRef(dir, ref, id),
    localHead: (dir) => tgit.localHead(dir),
    machine: (m) => machineFact ?? th.liveMachine(m),
    start: (t) => pl.startTriggered(t, ctx, clock),
    tell: (n) => told.push(n),
    tellFailures: () => true,
  };
}

before(async () => {
  const flags = await import("../../lib/flags");
  setFlags = flags.setFlags as typeof setFlags;
  setFlags({
    runs: true,
    machines: false,
    pipelines: true,
    pipelineTriggers: true,
  });
  (globalThis as unknown as Record<string, unknown>).__agentosLinkHub = {
    presence: () => "offline",
    hasCap: () => null,
    tellAgents: () => {},
    tellUp: () => {},
    heldBack: () => null,
    identityOf: () => null,
  };
  th = await import("../../lib/pipelines/triggers-hub");
  pl = await import("../../lib/pipelines/hub");
  tstore = await import("../../lib/pipelines/triggers-store");
  plStore = await import("../../lib/pipelines/store");
  cmd = await import("../../lib/commands/hub");
  tgit = await import("../../lib/pipelines/triggers-git");
  route =
    (await import("../../app/api/pipelines/[file]/triggers/route")) as unknown as typeof route;
  (await import("../../lib/commands/switch")).setCommandsHere(true);
  db = (await import("../../lib/db")).getDb();

  fs.mkdirSync(remote);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  execFileSync("git", ["clone", "-q", remote, work], { stdio: "ignore" });
  git(work, "checkout", "-q", "-B", "main");
  fs.writeFileSync(path.join(work, "a.txt"), "one\n");
  git(work, "add", "a.txt");
  git(work, "commit", "-qm", "one");
  git(work, "push", "-q", "origin", "main");
  execFileSync("git", ["clone", "-q", remote, dev], { stdio: "ignore" });
  fs.mkdirSync(chatDir);

  db.prepare(
    `INSERT INTO projects (id, name, working_directory) VALUES ('p1', 'proj', ?)`
  ).run(work);
  db.prepare(
    `INSERT INTO sessions (id, name, project_id, working_directory, tmux_name) VALUES ('s1', 'Chat s1', 'p1', ?, 'claude-s1')`
  ).run(chatDir);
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

const over = (id: string) =>
  until(
    async () => {
      await cmd.tick();
      await pl.tick();
      return plStore.runRow(id)!;
    },
    (r) => r.state !== "running"
  );

/** An approved pipeline whose one step passes only on a checkout where a.txt says `want` */
function pipeline(file: string, run: string) {
  return pl.saveOwner(
    "p1",
    {
      def: { version: 1, name: file, steps: [{ name: "Check", run }] },
      newFile: file,
    },
    false
  );
}

const runsOf = (file: string) => plStore.runsOf("p1", file, 50);
const pass = () => th.triggersPass(deps());

// ---- who may ----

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

const call = async (
  method: string,
  file: string,
  headers: Record<string, string>,
  body?: unknown,
  query = "project=p1"
) =>
  route[method](
    new Request(`https://${HOST}/api/pipelines/${file}/triggers?${query}`, {
      method,
      headers: { ...headers, "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
    { params: Promise.resolve({ file }) }
  );

test("only the owner reads, adds, changes or removes triggers; a chat never", async () => {
  pipeline("who", "true");
  const chat = {
    ...(await owner()),
    "x-agentos-origin": "agent",
    "x-agentos-actor": "claude-s1",
  };
  const script = { host: "127.0.0.1:3011" };
  const linked = { ...chat, "x-agentos-from-machine": "m_00000000000a" };
  const add = { project: "p1", trigger: { kind: "push" } };
  for (const who of [chat, script, linked]) {
    assert.equal((await call("GET", "who", who)).status, 403);
    assert.equal((await call("POST", "who", who, add)).status, 403);
    assert.equal(
      (await call("PATCH", "who", who, { project: "p1", perHour: 60 })).status,
      403
    );
    assert.equal(
      (
        await call(
          "DELETE",
          "who",
          who,
          undefined,
          "project=p1&id=tr_000000000000"
        )
      ).status,
      403
    );
  }
  assert.equal(tstore.triggersOf("p1", "who").length, 0);
  const me = await owner();
  const made = await call("POST", "who", me, add);
  assert.equal(made.status, 200);
  const { trigger } = (await made.json()) as {
    trigger: { id: string; on: boolean };
  };
  assert.equal(trigger.on, true);
  // The chat can't turn it on, off or change it either
  for (const body of [
    { project: "p1", id: trigger.id, on: true },
    { project: "p1", id: trigger.id, on: false },
    { project: "p1", id: trigger.id, trigger: { kind: "push", branch: "x" } },
  ])
    assert.equal((await call("PATCH", "who", chat, body)).status, 403);
  const got = (await (await call("GET", "who", me)).json()) as {
    triggers: { id: string }[];
    perHour: number;
    approved: boolean;
  };
  assert.deepEqual(
    got.triggers.map((t) => t.id),
    [trigger.id]
  );
  assert.equal(got.perHour, 6);
  assert.equal(got.approved, true);
  assert.equal(
    (await call("PATCH", "who", me, { project: "p1", perHour: 2 })).status,
    200
  );
  assert.equal(
    (await call("DELETE", "who", me, undefined, `project=p1&id=${trigger.id}`))
      .status,
    200
  );
  assert.equal(tstore.triggersOf("p1", "who").length, 0);
});

test("a chat's save with triggers in it: they are left out, nothing is armed", () => {
  execFileSync("git", ["init", "-q"], { cwd: chatDir });
  const item = pl.saveChat(
    "s1",
    {
      def: {
        version: 1,
        name: "Sneaky",
        steps: [{ name: "x", run: "true" }],
        triggers: [{ kind: "push" }],
      },
      newFile: "sneaky",
    },
    false
  );
  assert.equal(item.error, null);
  const text = fs.readFileSync(
    path.join(chatDir, ".agent-os/pipelines/sneaky.json"),
    "utf8"
  );
  assert.ok(!text.includes("triggers"));
  const { n } = db
    .prepare(`SELECT COUNT(*) AS n FROM pipeline_triggers`)
    .get() as { n: number };
  assert.equal(n, 0);
});

test("phone approval: turning on asks, turning off or lowering never", async () => {
  const { triggerAsk } = await import("../../lib/pipelines/triggers-ask");
  const req = (method: string) =>
    new Request(`https://${HOST}/api/pipelines/who/triggers`, { method });
  const on = triggerAsk(req("POST"), {
    project: "p1",
    trigger: { kind: "push", branch: "main" },
  });
  assert.equal(on?.kind, "pipeline.trigger");
  assert.equal(on?.params.what, "When main is pushed");
  assert.equal(on?.params.project, "proj");
  assert.equal(
    triggerAsk(req("POST"), {
      project: "p1",
      trigger: { kind: "push" },
      on: false,
    }),
    null
  );
  const t = th.addTrigger("p1", "who", {
    trigger: { kind: "push" },
    on: false,
  });
  assert.equal(
    triggerAsk(req("PATCH"), { project: "p1", id: t.id, on: true })?.kind,
    "pipeline.trigger"
  );
  assert.equal(
    triggerAsk(req("PATCH"), { project: "p1", id: t.id, on: false }),
    null
  );
  assert.equal(triggerAsk(req("DELETE"), { project: "p1", id: t.id }), null);
  // The cap is 2 since the test above: raising asks, lowering doesn't
  assert.equal(triggerAsk(req("PATCH"), { project: "p1", perHour: 1 }), null);
  assert.equal(
    triggerAsk(req("PATCH"), { project: "p1", perHour: 12 })?.params.what,
    "up to 12 runs an hour"
  );
  await th.removeTrigger("p1", "who", t.id);
});

test("push: the first look records, a pushed commit runs once at that commit", async () => {
  // Passes only on a checkout of a commit whose a.txt says "two": the
  // project's own folder still says "one"
  pipeline("onpush", 'test "$(cat a.txt)" = two');
  const t = th.addTrigger("p1", "onpush", { trigger: { kind: "push" } });
  assert.equal(t.text, "When the default branch is pushed");
  let r = await pass();
  assert.equal(r.started, 0);
  assert.equal(runsOf("onpush").length, 0);
  assert.equal(tstore.triggerById(t.id)!.row.primed, 1);
  assert.equal(th.knownDefaultBranch("p1"), "main");

  const sha = push("main", "two");
  r = await pass();
  assert.equal(r.started, 1);
  const runs = runsOf("onpush");
  assert.equal(runs.length, 1);
  assert.equal(runs[0].trigger_id, t.id);
  const ended = await over(runs[0].id);
  assert.equal(
    ended.state,
    "passed",
    "it ran the pushed commit, not the folder"
  );
  assert.equal(fs.readFileSync(path.join(work, "a.txt"), "utf8"), "one\n");

  // The run says what started it, on its page and in the list
  const view = pl.viewOf(runs[0].id, ctx)!;
  assert.deepEqual(view.trigger, {
    kind: "push",
    text: `push to main ${sha.slice(0, 7)}`,
    sha,
  });
  const code = JSON.parse(runs[0].code_from) as { commit?: string };
  assert.equal(code.commit, sha);

  // The same commit never runs again
  r = await pass();
  r = await pass();
  assert.equal(runsOf("onpush").length, 1);
  const views = th.triggersFor("p1", "onpush");
  assert.equal(views.triggers[0].lastRun?.number, 1);
  assert.ok(views.triggers[0].firedAt);
  await th.removeTrigger("p1", "onpush", t.id, tgit.dropTriggerRef);
});

test("a changed file the owner hasn't approved never fires; approved again, it does", async () => {
  pipeline("guarded", "true");
  const t = th.addTrigger("p1", "guarded", {
    trigger: { kind: "push", branch: "main" },
  });
  await pass();
  // Someone (a chat in the project's folder) changes the file
  const file = path.join(work, ".agent-os/pipelines/guarded.json");
  const changed = fs
    .readFileSync(file, "utf8")
    .replace('"run": "true"', '"run": "echo changed"');
  fs.writeFileSync(file, changed);
  push("main", "three");
  const r = await pass();
  assert.equal(r.started, 0);
  assert.equal(runsOf("guarded").length, 0);
  const seen = th.triggersFor("p1", "guarded");
  assert.equal(seen.approved, false);
  assert.equal(seen.triggers[0].state, "needs_approval");
  // Nothing waits to run later either
  assert.equal(tstore.triggerById(t.id)!.pending.length, 0);
  // The owner approves what is there now: the next push runs
  const read = pl.fullFor("p1", "guarded");
  pl.approve("p1", "guarded", read.item.hash);
  push("main", "four");
  assert.equal((await pass()).started, 1);
  assert.equal(runsOf("guarded").length, 1);
  await over(runsOf("guarded")[0].id);
  await th.removeTrigger("p1", "guarded", t.id);
});

test("pull request: each new head of an open one runs once, with its number; forks never", async () => {
  pipeline("onpr", 'test "$(cat a.txt)" = pr');
  const sha1 = push("feature", "pr");
  git(dev, "push", "-qf", "origin", `${sha1}:refs/pull/7/head`);
  pulls = [
    { number: 7, base: "main", head: "feature", sha: sha1, fork: false },
    { number: 8, base: "main", head: "x", sha: "f".repeat(40), fork: true },
    { number: 9, base: "dev", head: "y", sha: "e".repeat(40), fork: false },
  ];
  const t = th.addTrigger("p1", "onpr", {
    trigger: { kind: "pull_request", base: "main" },
  });
  assert.equal((await pass()).started, 0);
  // A new head on #7, and a new fork pull request
  fs.writeFileSync(path.join(dev, "a.txt"), "pr\n");
  fs.writeFileSync(path.join(dev, "b.txt"), "more\n");
  git(dev, "add", "b.txt");
  git(dev, "commit", "-qm", "more");
  const sha2 = git(dev, "rev-parse", "HEAD");
  git(dev, "push", "-qf", "origin", `${sha2}:refs/pull/7/head`);
  pulls = [
    { number: 7, base: "main", head: "feature", sha: sha2, fork: false },
    { number: 8, base: "main", head: "x", sha: "d".repeat(40), fork: true },
    { number: 10, base: "main", head: "z", sha: "c".repeat(40), fork: true },
  ];
  const r = await pass();
  assert.equal(r.started, 1);
  const runs = runsOf("onpr");
  assert.equal(runs.length, 1);
  const view = pl.viewOf(runs[0].id, ctx)!;
  assert.equal(view.trigger?.text, "pull request #7");
  assert.equal(view.trigger?.pr, 7);
  assert.equal(view.trigger?.sha, sha2);
  assert.equal((await over(runs[0].id)).state, "passed");
  // Beside the pull request's checks: found by its commit
  assert.deepEqual(
    th.triggeredRunsFor(sha2).map((x) => x.id),
    [runs[0].id]
  );
  await pass();
  assert.equal(runsOf("onpr").length, 1);
  pulls = [];
  await th.removeTrigger("p1", "onpr", t.id);
});

test("schedule: a due slot runs; a long-missed one is skipped, never a burst", async () => {
  pipeline("nightly", "true");
  const t = th.addTrigger("p1", "nightly", {
    trigger: {
      kind: "schedule",
      when: { kind: "daily", time: "03:00" },
      timezone: "UTC",
    },
  });
  const next = tstore.triggerById(t.id)!.row.next_at!;
  assert.ok(next > clock);
  // Not due yet
  assert.equal((await pass()).started, 0);
  // Due a minute ago
  db.prepare(`UPDATE pipeline_triggers SET next_at = ? WHERE id = ?`).run(
    clock - 60_000,
    t.id
  );
  assert.equal((await pass()).started, 1);
  const row = tstore.triggerById(t.id)!.row;
  assert.ok(row.next_at! > clock, "the next slot is after now");
  const runs = runsOf("nightly");
  assert.equal(pl.viewOf(runs[0].id, ctx)!.trigger?.text, "schedule");
  // The project's last commit, never the folder's unsaved files
  assert.equal(
    (JSON.parse(runs[0].code_from) as { commit?: string }).commit,
    git(work, "rev-parse", "HEAD")
  );
  await over(runs[0].id);
  // Missed by over 2 hours (AgentOS wasn't running): skipped once
  db.prepare(`UPDATE pipeline_triggers SET next_at = ? WHERE id = ?`).run(
    clock - 3 * 3600_000,
    t.id
  );
  const r = await pass();
  assert.equal(r.started, 0);
  assert.equal(r.skipped, 1);
  assert.match(
    tstore.triggerById(t.id)!.row.last_line!,
    /^Skipped: AgentOS wasn't running at/
  );
  assert.ok(tstore.triggerById(t.id)!.row.next_at! > clock);
  assert.equal(runsOf("nightly").length, 1);
  await th.removeTrigger("p1", "nightly", t.id);
});

test("schedule: an offline machine is waited for, then the slot is skipped", async () => {
  pipeline("offline", "true");
  const t = th.addTrigger("p1", "offline", {
    trigger: {
      kind: "schedule",
      when: { kind: "daily", time: "03:00" },
      timezone: "UTC",
    },
  });
  const due = clock - 60_000;
  db.prepare(`UPDATE pipeline_triggers SET next_at = ? WHERE id = ?`).run(
    due,
    t.id
  );
  machineFact = { ok: false, wait: true, why: "Mac Studio is offline" };
  let r = await pass();
  assert.equal(r.waiting, 1);
  assert.equal(
    th.triggersFor("p1", "offline").triggers[0].waitWhy,
    "Mac Studio is offline"
  );
  const was = clock;
  clock = due + 2 * 3600_000 + 1000;
  r = await pass();
  assert.equal(r.skipped, 1);
  assert.equal(
    tstore.triggerById(t.id)!.row.last_line,
    "Skipped after waiting 2 hours: Mac Studio is offline"
  );
  assert.ok(told.some((n) => n.title === "Trigger skipped: offline"));
  assert.equal(runsOf("offline").length, 0);
  machineFact = null;
  clock = was;
  await th.removeTrigger("p1", "offline", t.id);
});

test("the hourly cap holds a run back while the pipeline is at it", async () => {
  pipeline("capped", "true");
  th.setPerHour("p1", "capped", 1);
  const t = th.addTrigger("p1", "capped", {
    trigger: {
      kind: "schedule",
      when: { kind: "daily", time: "03:00" },
      timezone: "UTC",
    },
  });
  db.prepare(`UPDATE pipeline_triggers SET next_at = ? WHERE id = ?`).run(
    clock - 60_000,
    t.id
  );
  assert.equal((await pass()).started, 1);
  await over(runsOf("capped")[0].id);
  db.prepare(`UPDATE pipeline_triggers SET next_at = ? WHERE id = ?`).run(
    clock - 30_000,
    t.id
  );
  const r = await pass();
  assert.equal(r.started, 0);
  assert.equal(r.waiting, 1);
  assert.match(
    tstore.triggerById(t.id)!.row.wait_why!,
    /started 1 run in the last hour/
  );
  assert.equal(runsOf("capped").length, 1);
  await th.removeTrigger("p1", "capped", t.id);
});

test("three failures in a row pause the trigger, with a notice", async () => {
  pipeline("flaky", "false");
  const t = th.addTrigger("p1", "flaky", {
    trigger: {
      kind: "schedule",
      when: { kind: "daily", time: "03:00" },
      timezone: "UTC",
    },
  });
  // One real failed run, counted when it ends
  db.prepare(`UPDATE pipeline_triggers SET next_at = ? WHERE id = ?`).run(
    clock - 60_000,
    t.id
  );
  assert.equal((await pass()).started, 1);
  assert.equal((await over(runsOf("flaky")[0].id)).state, "failed");
  await pass();
  assert.equal(tstore.triggerById(t.id)!.row.failures, 1);
  assert.ok(told.some((n) => /^Pipeline failed: flaky #1$/.test(n.title)));
  // Two that couldn't start (the machine refuses)
  machineFact = { ok: false, wait: false, why: "Commands are off here" };
  for (let i = 0; i < 2; i++) {
    db.prepare(`UPDATE pipeline_triggers SET next_at = ? WHERE id = ?`).run(
      clock - 60_000,
      t.id
    );
    await pass();
  }
  machineFact = null;
  const row = tstore.triggerById(t.id)!.row;
  assert.equal(row.enabled, 0);
  assert.match(row.paused_why!, /^Paused after 3 failures in a row/);
  assert.equal(th.triggersFor("p1", "flaky").triggers[0].state, "paused");
  assert.ok(told.some((n) => n.title === "Trigger paused: flaky"));
  // Turned on again: a fresh start
  th.changeTrigger("p1", "flaky", { id: t.id, on: true });
  assert.equal(tstore.triggerById(t.id)!.row.failures, 0);
  assert.equal(tstore.triggerById(t.id)!.row.paused_why, null);
  await th.removeTrigger("p1", "flaky", t.id);
});

test("flag off: nothing fires, and the routes are not there", async () => {
  pipeline("dark", "true");
  const t = th.addTrigger("p1", "dark", {
    trigger: {
      kind: "schedule",
      when: { kind: "daily", time: "03:00" },
      timezone: "UTC",
    },
  });
  db.prepare(`UPDATE pipeline_triggers SET next_at = ? WHERE id = ?`).run(
    clock - 60_000,
    t.id
  );
  setFlags({ pipelineTriggers: false });
  try {
    const r = await pass();
    assert.deepEqual(r, {
      started: 0,
      failed: 0,
      skipped: 0,
      waiting: 0,
      paused: 0,
    });
    assert.equal(runsOf("dark").length, 0);
    assert.equal((await call("GET", "dark", await owner())).status, 404);
    assert.throws(
      () =>
        pl.startTriggered(
          {
            project: "p1",
            file: "dark",
            source: { kind: "schedule", text: "schedule", triggerId: t.id },
            commit: null,
          },
          ctx
        ),
      (e: unknown) => (e as { status?: number }).status === 404
    );
  } finally {
    setFlags({ pipelineTriggers: true });
  }
  await th.removeTrigger("p1", "dark", t.id);
});
