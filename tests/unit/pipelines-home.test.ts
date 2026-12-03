/**
 * The second slice on the hub, with real short commands on this server:
 * the steps of one run share one copy of the code (a step sees what the
 * steps before it made, the copy goes after a pass and is kept after a
 * failure), "run again from a step" (carried steps, taken once, refused
 * once gone), a machine project's start (the checks in order), and that no
 * chat and no request can bind a command run to a copy.
 */

import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-plhome-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home", ".agent-os");
process.env.HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });
const work = path.join(tmp, "work");
fs.mkdirSync(work, { recursive: true });
const allow = path.join(tmp, "allow");

let pl: typeof import("../../lib/pipelines/hub");
let cmd: typeof import("../../lib/commands/hub");
let store: typeof import("../../lib/pipelines/store");
let spaces: typeof import("../../lib/pipelines/space-store");
let workDir: () => string;
let setFlags: (f: Record<string, boolean>) => void;
let db: import("better-sqlite3").Database;
let R: typeof import("../../lib/pipelines/types").PIPELINE_REFUSALS;

const ctx = {
  hub: { id: "hub", name: "This server" },
  projectNames: new Map([["p1", "proj"]]),
};
const M = "m_0123456789ab";
const caps: { has: boolean | null; presence: string } = {
  has: true,
  presence: "online",
};

before(async () => {
  const flags = await import("../../lib/flags");
  setFlags = flags.setFlags as typeof setFlags;
  setFlags({ runs: true, machines: true, pipelines: true });
  (globalThis as unknown as Record<string, unknown>).__agentosLinkHub = {
    presence: () => caps.presence,
    hasCap: (_id: string, cap: string) => (cap === "pipe1" ? caps.has : true),
    tellAgents: () => {},
    tellUp: () => {},
  };
  pl = await import("../../lib/pipelines/hub");
  cmd = await import("../../lib/commands/hub");
  store = await import("../../lib/pipelines/store");
  spaces = await import("../../lib/pipelines/space-store");
  workDir = (await import("../../lib/jobs/runner")).workDir;
  R = (await import("../../lib/pipelines/types")).PIPELINE_REFUSALS;
  (await import("../../lib/commands/switch")).setCommandsHere(true);
  db = (await import("../../lib/db")).getDb();
  db.prepare(
    `INSERT INTO projects (id, name, working_directory) VALUES ('p1', 'proj', ?)`
  ).run(work);
  db.prepare(
    `INSERT INTO sessions (id, name, project_id, working_directory) VALUES ('s1', 'Chat', 'p1', ?)`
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
  // An unsaved file: the copy has it
  fs.writeFileSync(path.join(work, "unsaved.txt"), "draft\n");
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
const over = (id: string) =>
  until(
    async () => (await round(), store.runRow(id)!),
    (r) => r.state !== "running"
  );
const idOf = (runId: string) => runId.replace(/^pipeline:/, "");
const plDirs = () =>
  fs.existsSync(workDir())
    ? fs.readdirSync(workDir()).filter((n) => /^pl_[0-9a-f]{12}$/.test(n))
    : [];
const refused =
  (status: number, text?: string | RegExp) =>
  (e: unknown): boolean => {
    const err = e as { status?: number; message?: string };
    assert.equal(err.status, status, err.message);
    if (typeof text === "string") assert.equal(err.message, text);
    else if (text) assert.match(err.message ?? "", text);
    return true;
  };

const threeSteps = (name: string) => ({
  version: 1,
  name,
  steps: [
    {
      name: "Install",
      run: "mkdir -p tools && printf '#!/bin/sh\\necho built > out/app.txt\\n' > tools/mk && chmod +x tools/mk && test -f unsaved.txt",
    },
    { name: "Build", run: "mkdir -p out && ./tools/mk" },
    { name: "Test", run: `test -f '${allow}' && grep -q built out/app.txt` },
  ],
});

test("three steps share one copy: each sees what the one before made; the copy goes after a pass", async () => {
  fs.writeFileSync(allow, "");
  const item = pl.saveOwner("p1", { def: threeSteps("Shared") }, false);
  const view = pl.startOwner(
    { project: "p1", file: item.file, hash: item.hash },
    ctx
  );
  assert.equal(view.pipeline?.space, "shared");
  const row = await over(idOf(view.id));
  assert.equal(row.state, "passed", JSON.stringify(store.stepRows(row.id)));
  const s = store.stepRows(row.id);
  assert.deepEqual(
    s.map((x) => cmd.commandView(x.cmd_id!)?.state),
    ["done", "done", "done"]
  );
  assert.deepEqual(
    s.map((x) => spaces.spaceStepOf(x.cmd_id!)?.mode),
    ["make", "use", "use"]
  );
  assert.deepEqual(
    s.map((x) => x.name),
    ["Install", "Build", "Test"]
  );
  await until(
    () => [spaces.spaceRecord(row.id)?.state, plDirs().length] as const,
    ([state, n]) => state === "gone" && n === 0
  );
  await until(
    () => store.runRow(row.id)!,
    (r) => r.space_told === 1 && r.space_until === 0
  );
  // Nothing of it stays in the project's own folder
  assert.ok(!fs.existsSync(path.join(work, "out")));
  assert.ok(!fs.existsSync(path.join(work, "tools")));
});

let failedId = "";
let failedHash = "";

test("a failed run's copy is kept; run again from the failed step carries the steps before it", async () => {
  fs.rmSync(allow, { force: true });
  const item = pl.saveOwner("p1", { def: threeSteps("Again") }, false);
  failedHash = item.hash;
  const view = pl.startOwner(
    { project: "p1", file: item.file, hash: item.hash },
    ctx
  );
  const row = await over(idOf(view.id));
  failedId = row.id;
  assert.equal(row.state, "failed");
  assert.equal(row.failed_step, 2);
  const told = await until(
    () => store.runRow(row.id)!,
    (r) => r.space_told === 1
  );
  assert.ok((told.space_until ?? 0) > Date.now());
  assert.equal(spaces.spaceRecord(row.id)?.state, "kept");
  assert.equal(plDirs().length, 1);
  const v = pl.viewOf(row.id, ctx)!;
  assert.deepEqual(v.pipeline?.againFrom?.index, 2);
  assert.equal(v.pipeline?.againFrom?.name, "Test");
  assert.equal(v.pipeline?.copyGone, false);

  // Only from the step it stopped at, with the same version
  await assert.rejects(
    pl.startAgainFrom({ again: row.id, hash: item.hash, from: 1 }, ctx),
    refused(400, R.again_from_step)
  );
  await assert.rejects(
    pl.startAgainFrom({ again: row.id, hash: "0".repeat(64), from: 2 }, ctx),
    refused(409, R.changed)
  );
  fs.writeFileSync(allow, "");
  const again = await pl.startAgainFrom(
    { again: row.id, hash: item.hash, from: 2 },
    ctx
  );
  assert.equal(again.pipeline?.fromStep, 2);
  assert.equal(
    again.pipeline?.steps[0].line,
    `Kept from #${row.number}. It doesn't run again.`
  );
  assert.equal(again.pipeline?.steps[0].carriedFrom, row.number);
  const next = await over(idOf(again.id));
  assert.equal(next.state, "passed");
  const ns = store.stepRows(next.id);
  assert.deepEqual(
    ns.map((x) => x.state),
    ["carried", "carried", "started"]
  );
  const old = store.stepRows(row.id);
  assert.deepEqual(
    ns.map((x) => x.carried_cmd),
    [old[0].cmd_id, old[1].cmd_id, null]
  );
  assert.equal(spaces.spaceStepOf(ns[2].cmd_id!)?.mode, "adopt");
  assert.equal(store.runRow(row.id)?.space_taken, next.id);
  await until(
    () => plDirs().length,
    (n) => n === 0
  );
  // Taken once only
  await assert.rejects(
    pl.startAgainFrom({ again: row.id, hash: item.hash, from: 2 }, ctx),
    refused(409, R.copy_taken(row.number))
  );
  // A passed run can't
  await assert.rejects(
    pl.startAgainFrom({ again: next.id, hash: item.hash, from: 2 }, ctx),
    refused(409, R.again_from_state)
  );
});

test("an expired kept copy: refused as gone, and the run says so", async () => {
  fs.rmSync(allow, { force: true });
  const item = pl.saveOwner("p1", { def: threeSteps("Expired") }, false);
  const view = pl.startOwner(
    { project: "p1", file: item.file, hash: item.hash },
    ctx
  );
  const row = await over(idOf(view.id));
  await until(
    () => store.runRow(row.id)!,
    (r) => r.space_told === 1
  );
  spaces.setSpace(row.id, { keep_until: Date.now() - 1 });
  await assert.rejects(
    pl.startAgainFrom({ again: row.id, hash: item.hash, from: 2 }, ctx),
    refused(409, R.copy_gone(row.number))
  );
  const v = pl.viewOf(row.id, ctx)!;
  assert.equal(v.pipeline?.againFrom, null);
  assert.equal(v.pipeline?.copyGone, true);
  // The sweep removes it
  const { sweepSpaces } = await import("../../lib/pipelines/space");
  await sweepSpaces();
  assert.equal(spaces.spaceRecord(row.id)?.state, "gone");
  assert.equal(plDirs().length, 0);
});

test("the sweep removes an orphaned copy folder", async () => {
  const dir = path.join(workDir(), "pl_0123456789ab");
  fs.mkdirSync(path.join(dir, "x"), { recursive: true });
  const { sweepSpaces } = await import("../../lib/pipelines/space");
  await sweepSpaces();
  assert.ok(!fs.existsSync(dir));
});

test("the sweep never touches a command run's folder of a project named pl", async () => {
  // A plain command run's (or a job's) folder is <slug>-<12 hex>; a repo
  // named "pl" gives exactly pl-<12 hex>
  const dir = path.join(workDir(), "pl-3301a6f4e03d");
  fs.mkdirSync(path.join(dir, "x"), { recursive: true });
  fs.writeFileSync(path.join(dir, "README"), "hi\n");
  const { sweepSpaces } = await import("../../lib/pipelines/space");
  await sweepSpaces();
  assert.ok(fs.existsSync(path.join(dir, "README")));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a step's progress words reach the owner's page only, never a chat", async () => {
  const item = pl.saveChat(
    "s1",
    {
      def: {
        version: 1,
        name: "Progress",
        steps: [
          {
            name: "Build",
            run: "echo \"CompileSwift normal arm64 (in target 'Feather' from project 'P')\"; sleep 4",
          },
        ],
      },
    },
    false
  );
  const view = pl.startChat("s1", { file: item.file }, ctx);
  const id = view.id;
  const owner = await until(
    async () => {
      await round();
      return pl.listPipelineRuns(ctx).find((r) => r.id === id)!;
    },
    (r) => r.pipeline?.steps[0]?.progress?.doing === "Compiling Feather"
  );
  assert.equal(owner.pipeline?.steps[0]?.line, "Compiling Feather");
  const chat = pl
    .listPipelineRuns(ctx, { session: "s1" })
    .find((r) => r.id === id)!;
  assert.equal(chat.pipeline?.steps[0]?.progress, null);
  assert.doesNotMatch(chat.pipeline?.steps[0]?.line ?? "", /Compiling|Feather/);
  assert.equal(pl.viewOf(idOf(id), ctx)?.pipeline?.steps[0]?.progress, null);
  await over(idOf(id));
});

test("no request or chat binds a command run to a copy without a live claimed step", () => {
  const ask = {
    run: failedId,
    idx: 2,
    mode: "use" as const,
    from: null,
    key: { project: "p1", file: "again", hash: failedHash },
    home: false as const,
  };
  assert.throws(
    () =>
      cmd.createCommand({
        machine: "hub",
        command: "cat /etc/hostname",
        code: { project: "p1" },
        via: "user",
        space: ask,
      }),
    refused(409, R.couldnt_start)
  );
  assert.throws(
    () =>
      cmd.createCommand({
        chat: "s1",
        machine: "hub",
        command: "ls",
        via: "chat",
        space: { ...ask, run: "pl_ffffffffffff" },
      }),
    refused(409, R.couldnt_start)
  );
});

test("a chat's start ignores again, from, home and text", () => {
  // A chat can't name another run or a machine project: its own folder's file only
  assert.throws(
    () =>
      pl.startChat("s1", { file: "nothing-here" } as { file: unknown }, ctx),
    refused(404)
  );
});

const sha = (t: string) => createHash("sha256").update(t).digest("hex");
const homeText = JSON.stringify({
  version: 1,
  name: "Mac build",
  steps: [{ name: "Build", run: "swift build" }],
});

test("a machine project's start: the checks, in order", () => {
  const good = {
    home: M,
    project: "ios-app",
    projectName: "iOS app",
    file: "mac-build",
    hash: sha(homeText),
    text: homeText,
  };
  // No such machine
  assert.throws(() => pl.startHome(good, ctx), refused(409));
  db.prepare(
    `INSERT INTO machines (id, name, public_key, status, created_at, agents, commands) VALUES (?, 'Mac Studio', 'k1', 'approved', 1, 1, 1)`
  ).run(M);
  const bad: [
    Partial<typeof good> & Record<string, unknown>,
    number,
    string | RegExp,
  ][] = [
    [{ home: "m_bad" }, 409, /No machine/],
    [{ project: "../x" }, 400, R.which_project],
    [{ projectName: "‮" }, 400, R.which_project],
    [{ projectName: 5 as unknown as string }, 400, R.which_project],
    [{ file: "Bad/File" }, 400, R.bad_file],
    [{ hash: "0".repeat(64) }, 409, R.changed],
    [{ text: homeText + " " }, 409, R.changed],
    [{ text: "{", hash: sha("{") }, 409, /JSON/],
    [
      {
        text: JSON.stringify({
          version: 1,
          name: "x",
          steps: [{ name: "s", uses: "screenshots" }],
        }),
        hash: sha(
          JSON.stringify({
            version: 1,
            name: "x",
            steps: [{ name: "s", uses: "screenshots" }],
          })
        ),
      },
      409,
      R.no_commands,
    ],
  ];
  for (const [over, status, text] of bad) {
    assert.throws(
      () => pl.startHome({ ...good, ...over }, ctx),
      refused(status, text),
      JSON.stringify(over)
    );
  }
  const elsewhere = JSON.stringify({
    version: 1,
    name: "x",
    machine: "This server",
    steps: [{ name: "s", run: "ls" }],
  });
  assert.throws(
    () => pl.startHome({ ...good, text: elsewhere, hash: sha(elsewhere) }, ctx),
    refused(409, R.home_machine("This server", "Mac Studio"))
  );
  caps.has = false;
  assert.throws(
    () => pl.startHome(good, ctx),
    refused(409, R.home_old("Mac Studio"))
  );
  caps.has = true;
  caps.presence = "offline";
  assert.throws(
    () => pl.startHome(good, ctx),
    refused(409, /can't be reached/)
  );
  caps.presence = "online";
  setFlags({ runs: false, machines: true, pipelines: true });
  assert.throws(() => pl.startHome(good, ctx), refused(404));
  setFlags({ runs: true, machines: true, pipelines: true });
});
