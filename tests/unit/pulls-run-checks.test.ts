/**
 * "Run checks on <machine>" (lib/pulls/run-checks.ts, POST
 * /api/pulls/run-checks, GET /api/pulls/pipelines) and "Why local and
 * GitHub checks differ" (lib/pulls/differ.ts, lib/pulls/differ-read.ts,
 * GET /api/pulls/differ). A real git remote and real short commands on
 * this server, as the pipeline trigger tests have them; GitHub only
 * through the recorded-answers seam. The approved pipeline starts at the
 * pull request's head, fetched as a trigger fetches it, as a clean
 * checkout; a fork never runs; the run shows under the pull request's
 * Local runs; the difference note lists only what both sides report.
 */

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-pulls-runchk-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home", ".agent-os");
process.env.HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });
delete process.env.AGENTOS_MACHINE_MODE;
process.env.OIDC_ISSUER = "https://auth.invalid";
process.env.OIDC_CLIENT_ID = "agent-os";
process.env.OIDC_CLIENT_SECRET = "test";
process.env.AGENT_OS_PUBLIC_URL = "https://agent.example.com";
const AUTH_SECRET = "s".repeat(40);
process.env.AUTH_SECRET = AUTH_SECRET;

const FIXTURES = path.join(__dirname, "../fixtures/pulls/gh");
const fake = path.join(tmp, "gh");
fs.mkdirSync(fake);
process.env.AGENTOS_FAKE_GH_DIR = fake;

import {
  differenceLines,
  differingRun,
  githubResult,
  NO_DIFFERENCE,
  platformFacts,
  runnerFacts,
  type SideFacts,
} from "../../lib/pulls/differ";
import { readRunChecksBody } from "../../lib/pulls/params";

const HOST = "agent.example.com";
const SLUG = "acme-labs/harbor";
const remote = path.join(tmp, "remote.git");
const work = path.join(tmp, "work");
const dev = path.join(tmp, "dev");
const ghProject = path.join(tmp, "harbor-gh");

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
  })
    .toString()
    .trim();

function signedIn(): string {
  const body = Buffer.from(
    JSON.stringify({
      sub: "owner",
      name: "Owner",
      exp: Math.floor(Date.now() / 1000) + 86400,
    })
  ).toString("base64url");
  const mac = createHmac("sha256", AUTH_SECRET)
    .update(body)
    .digest("base64url");
  return `agentos_session=${body}.${mac}`;
}

async function owner(): Promise<Record<string, string>> {
  const { userSecret, USER_PROOF_COOKIE } =
    await import("../../lib/user-proof");
  return {
    host: HOST,
    origin: `https://${HOST}`,
    "sec-fetch-site": "same-origin",
    cookie: `${USER_PROOF_COOKIE}=${userSecret()}; ${signedIn()}`,
  };
}

// ---- the note, pure ----

const side = (over: Partial<SideFacts>): SideFacts => ({
  name: "GitHub",
  result: "failed",
  commit: null,
  os: null,
  arch: null,
  versions: null,
  steps: null,
  ...over,
});

describe("the difference note: concrete differences only", () => {
  test("nothing both sides report differs: the plain line", () => {
    assert.deepEqual(
      differenceLines(side({}), side({ name: "Mac Studio", result: "passed" })),
      [NO_DIFFERENCE]
    );
    // One side not reporting something is not a difference
    assert.deepEqual(
      differenceLines(
        side({ os: "Linux", commit: "a".repeat(40) }),
        side({ name: "Mac Studio", result: "passed", commit: null })
      ),
      [NO_DIFFERENCE]
    );
  });
  test("a different commit, system, processor and tool versions", () => {
    const lines = differenceLines(
      side({
        commit: "a".repeat(40),
        os: "Linux",
        arch: "x64",
        versions: { node: "20.11.0", npm: "10.2.4" },
      }),
      side({
        name: "Mac Studio",
        result: "passed",
        commit: "b".repeat(40),
        os: "macOS",
        arch: "arm64",
        versions: { node: "22.3.0", npm: "10.2.4", bun: "1.1" },
      })
    );
    assert.deepEqual(lines, [
      "Different commit: GitHub ran aaaaaaa, Mac Studio ran bbbbbbb.",
      "Different system: GitHub's runner is Linux, Mac Studio is macOS.",
      "Different processor: GitHub's runner is x64, Mac Studio is arm64.",
      "node 20.11.0 on GitHub, 22.3.0 on Mac Studio.",
    ]);
  });
  test("steps only on one side, and which step failed where", () => {
    const lines = differenceLines(
      side({
        steps: [
          { name: "Set up job", state: "passed" },
          { name: "Install", state: "passed" },
          { name: "Test", state: "failed" },
          { name: "Upload", state: "skipped" },
          { name: "Complete job", state: "passed" },
        ],
      }),
      side({
        name: "Mac Studio",
        result: "passed",
        steps: [
          { name: "install", state: "passed" },
          { name: "Test", state: "passed" },
          { name: "Lint", state: "passed" },
        ],
      })
    );
    assert.deepEqual(lines, [
      "Only on GitHub: “Upload”.",
      "Only on Mac Studio: “Lint”.",
      "“Test” failed on GitHub and passed on Mac Studio.",
    ]);
  });
  test("the local side failing: where, and the twin that didn't run", () => {
    const lines = differenceLines(
      side({
        result: "passed",
        steps: [
          { name: "Build", state: "passed", group: "ci" },
          { name: "Test", state: "skipped", group: "ci" },
        ],
      }),
      side({
        name: "This server",
        result: "failed",
        steps: [
          { name: "Build", state: "failed" },
          { name: "Test", state: "failed" },
        ],
      })
    );
    assert.deepEqual(lines, [
      "“Build” failed on This server and passed on GitHub.",
      "“Test” failed on This server and didn't run on GitHub.",
    ]);
  });
  test("runner labels and machines name the system only when they say it", () => {
    assert.deepEqual(runnerFacts(["ubuntu-latest"]), {
      os: "Linux",
      arch: null,
    });
    assert.deepEqual(runnerFacts(["ubuntu-24.04-arm"]), {
      os: "Linux",
      arch: "arm64",
    });
    assert.deepEqual(runnerFacts(["self-hosted", "macOS", "ARM64"]), {
      os: "macOS",
      arch: "arm64",
    });
    assert.deepEqual(runnerFacts(["windows-2022"]), {
      os: "Windows",
      arch: null,
    });
    // macos-14 runs on Apple silicon, but the label doesn't say so: no guess
    assert.deepEqual(runnerFacts(["macos-14"]), { os: "macOS", arch: null });
    assert.deepEqual(runnerFacts(["my-runner"]), { os: null, arch: null });
    assert.deepEqual(platformFacts("darwin", "arm64"), {
      os: "macOS",
      arch: "arm64",
    });
    assert.deepEqual(platformFacts("linux", null), { os: "Linux", arch: null });
    assert.deepEqual(platformFacts("aix", "ppc64"), { os: null, arch: null });
  });
  test("shown only when both ended on the head commit and differ", () => {
    const run = (state: string, startedAt = 1) => ({
      id: `pipeline:pl_${state}${startedAt}`,
      title: "Checks",
      machine: "This server",
      state: state as "passed",
      startedAt,
      durationMs: 1,
      unsaved: 0,
    });
    const failed = [{ state: "failed" as const }, { state: "passed" as const }];
    const passed = [{ state: "passed" as const }];
    assert.equal(githubResult(failed), "failed");
    assert.equal(githubResult(passed), "passed");
    assert.equal(
      githubResult([{ state: "running" }, { state: "failed" }]),
      null
    );
    assert.equal(githubResult([]), null);
    const local = (runs: ReturnType<typeof run>[], match = "commit") => ({
      state: "ok" as const,
      match: match as "commit",
      runs,
    });
    assert.equal(differingRun(failed, local([run("passed")]))?.state, "passed");
    assert.equal(differingRun(passed, local([run("failed")]))?.state, "failed");
    assert.equal(differingRun(passed, local([run("passed")])), null);
    assert.equal(differingRun(failed, local([run("running")])), null);
    assert.equal(differingRun(failed, local([run("passed")], "branch")), null);
    assert.equal(differingRun(failed, { state: "off" }), null);
    // The newest ended run decides
    assert.equal(
      differingRun(
        failed,
        local([run("passed", 1), run("failed", 5), run("running", 9)])
      ),
      null
    );
  });
});

describe("readRunChecksBody", () => {
  const ok = {
    repo: SLUG,
    number: 212,
    head: "a".repeat(40),
    project: "p1",
    file: "checks",
    hash: "b".repeat(64),
  };
  test("exactly the keys", () => {
    assert.deepEqual(readRunChecksBody(ok), ok);
    for (const bad of [
      { ...ok, extra: true },
      { ...ok, head: "a".repeat(39) },
      { ...ok, file: "../x" },
      { ...ok, hash: "x" },
      { ...ok, project: "a b" },
      { ...ok, number: -1 },
    ])
      assert.equal("error" in (readRunChecksBody(bad) as object), true);
  });
});

// ---- on this server ----

type Pl = typeof import("../../lib/pipelines/hub");
let pl: Pl;
let plStore: typeof import("../../lib/pipelines/store");
let cmd: typeof import("../../lib/commands/hub");
let flags: typeof import("../../lib/flags");
let rc: typeof import("../../lib/pulls/run-checks");
let cache: typeof import("../../lib/pulls/cache");
let server: typeof import("../../lib/pulls/server");
let differRead: typeof import("../../lib/pulls/differ-read");
let tgit: typeof import("../../lib/pipelines/triggers-git");
const routes: Record<
  string,
  {
    GET?: (r: Request) => Response | Promise<Response>;
    POST?: (r: Request) => Response | Promise<Response>;
  }
> = {};

let head = "";
let pipelineHash = "";
const known = new Map([[SLUG.toLowerCase(), SLUG]]);
const deps = () => ({
  fetchHead: (dir: string, n: number) => tgit.fetchPullHead(dir, n),
  projects: async () => [{ id: "p1", name: "proj" }],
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

/** The recorded answers: #212 at `sha`, #213 from a fork */
function record(sha: string) {
  const view = JSON.parse(
    fs.readFileSync(path.join(FIXTURES, "view-212.json"), "utf8")
  );
  view.headRefOid = sha;
  fs.writeFileSync(path.join(fake, "view-212.json"), JSON.stringify(view));
  fs.writeFileSync(
    path.join(fake, "view-213.json"),
    JSON.stringify({ ...view, number: 213, isCrossRepository: true })
  );
  fs.writeFileSync(
    path.join(fake, "view-214.json"),
    JSON.stringify({ ...view, number: 214, state: "CLOSED" })
  );
  fs.copyFileSync(
    path.join(FIXTURES, "checkruns-212.json"),
    path.join(fake, "checkruns.json")
  );
  for (const id of ["9000000001", "9000000002"]) {
    const job = JSON.parse(
      fs.readFileSync(path.join(FIXTURES, `job-${id}.json`), "utf8")
    );
    job.head_sha = sha;
    fs.writeFileSync(path.join(fake, `job-${id}.json`), JSON.stringify(job));
  }
  const { buildArgs } = gh;
  fs.writeFileSync(
    path.join(fake, "index.json"),
    JSON.stringify({
      calls: [
        { args: buildArgs.view(SLUG, 212), out: "view-212.json" },
        { args: buildArgs.view(SLUG, 213), out: "view-213.json" },
        { args: buildArgs.view(SLUG, 214), out: "view-214.json" },
        { args: buildArgs.checkRuns(SLUG, sha), out: "checkruns.json" },
        {
          args: buildArgs.job(SLUG, "9000000001"),
          out: "job-9000000001.json",
        },
        {
          args: buildArgs.job(SLUG, "9000000002"),
          out: "job-9000000002.json",
        },
      ],
    })
  );
}
let gh: typeof import("../../lib/pulls/gh");

before(async () => {
  flags = await import("../../lib/flags");
  flags.setFlags({
    runs: true,
    machines: false,
    pipelines: true,
    pipelineTriggers: false,
    pullRequests: true,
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
  plStore = await import("../../lib/pipelines/store");
  cmd = await import("../../lib/commands/hub");
  rc = await import("../../lib/pulls/run-checks");
  cache = await import("../../lib/pulls/cache");
  server = await import("../../lib/pulls/server");
  differRead = await import("../../lib/pulls/differ-read");
  tgit = await import("../../lib/pipelines/triggers-git");
  gh = await import("../../lib/pulls/gh");
  routes["/api/pulls/run-checks"] =
    await import("../../app/api/pulls/run-checks/route");
  routes["/api/pulls/pipelines"] =
    await import("../../app/api/pulls/pipelines/route");
  routes["/api/pulls/differ"] =
    await import("../../app/api/pulls/differ/route");
  (await import("../../lib/commands/switch")).setCommandsHere(true);
  const db = (await import("../../lib/db")).getDb();

  fs.mkdirSync(remote);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  execFileSync("git", ["clone", "-q", remote, work], { stdio: "ignore" });
  git(work, "checkout", "-q", "-B", "main");
  fs.writeFileSync(path.join(work, "a.txt"), "main\n");
  git(work, "add", "a.txt");
  git(work, "commit", "-qm", "one");
  git(work, "push", "-q", "origin", "main");
  // The pull request's head: only on the remote, never in the project's folder
  execFileSync("git", ["clone", "-q", remote, dev], { stdio: "ignore" });
  git(dev, "checkout", "-q", "-B", "feature", "origin/main");
  fs.writeFileSync(path.join(dev, "a.txt"), "pr\n");
  git(dev, "commit", "-qam", "pr");
  head = git(dev, "rev-parse", "HEAD");
  git(dev, "push", "-qf", "origin", `${head}:refs/pull/212/head`);
  // A second project whose origin is GitHub's: the repository is known here
  fs.mkdirSync(ghProject);
  execFileSync("git", ["init", "-q", ghProject]);
  execFileSync("git", [
    "-C",
    ghProject,
    "remote",
    "add",
    "origin",
    "https://github.com/acme-labs/harbor.git",
  ]);
  db.prepare(
    `INSERT INTO projects (id, name, working_directory) VALUES ('p1', 'proj', ?), ('p2', 'Harbor', ?)`
  ).run(work, ghProject);
  const saved = pl.saveOwner(
    "p1",
    {
      def: {
        version: 1,
        name: "Checks",
        steps: [{ name: "Check", run: 'test "$(cat a.txt)" = pr' }],
      },
      newFile: "checks",
    },
    false
  );
  pipelineHash = saved.hash;
  record(head);
  console.log = () => {};
  console.error = () => {};
});

after(() => {
  pl.stopTicker();
  const s = (
    globalThis as unknown as Record<string, { timer?: NodeJS.Timeout | null }>
  ).__agentosCommands;
  if (s?.timer) clearInterval(s.timer);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const body = (over: Record<string, unknown> = {}) => ({
  repo: SLUG,
  number: 212,
  head,
  project: "p1",
  file: "checks",
  hash: pipelineHash,
  ...over,
});

describe("run checks on a machine", () => {
  test("a fork's pull request is refused before anything is fetched", async () => {
    let fetched = 0;
    const before = plStore.runsOf("p1", "checks", 50).length;
    const a = await rc.runChecks(body({ number: 213 }), known, {
      ...deps(),
      fetchHead: async (dir, n) => {
        fetched++;
        return tgit.fetchPullHead(dir, n);
      },
    });
    assert.equal(a.status, 403);
    assert.deepEqual(a.body, {
      state: "refused",
      line: "This pull request is from a fork. AgentOS never runs a fork's code on your machines.",
    });
    assert.equal(fetched, 0);
    assert.equal(plStore.runsOf("p1", "checks", 50).length, before);
  });

  test("refused: a moved head, a closed one, a changed pipeline, another project", async () => {
    const moved = await rc.runChecks(
      body({ head: "f".repeat(40) }),
      known,
      deps()
    );
    assert.equal((moved.body as { state: string }).state, "refused");
    assert.match((moved.body as { line: string }).line, /newer commit/);
    const closed = await rc.runChecks(body({ number: 214 }), known, deps());
    assert.match((closed.body as { line: string }).line, /isn't open/);
    const changed = await rc.runChecks(
      body({ hash: "0".repeat(64) }),
      known,
      deps()
    );
    assert.match((changed.body as { line: string }).line, /changed since/);
    const other = await rc.runChecks(body({ project: "p2" }), known, deps());
    assert.equal(other.status, 404);
    assert.equal(plStore.runsOf("p1", "checks", 50).length, 0);
  });

  test("starts the approved pipeline at the pull request's head, a clean checkout, and shows under Local runs", async () => {
    // Unsaved work in the project's folder never goes with it
    fs.writeFileSync(path.join(work, "a.txt"), "unsaved\n");
    const a = await rc.runChecks(body(), known, deps());
    assert.equal(a.status, 200);
    const started = a.body as { state: string; runId: string; line: string };
    assert.equal(started.state, "started");
    assert.match(started.line, /^Started Checks( #\d+)? on This server\.$/);
    const rows = plStore.runsOf("p1", "checks", 50);
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.equal(`pipeline:${row.id}`, started.runId);
    assert.equal(JSON.parse(row.code_from).commit, head);
    assert.equal(row.trigger_id ?? null, null, "no trigger: no cap, no count");
    assert.equal(row.allowed_by, "approved");
    const source = JSON.parse(row.source!);
    assert.equal(source.pr, 212);
    assert.equal(source.sha, head);
    assert.equal(source.by, "owner");
    // The commit is kept in the project's repository under its own ref
    assert.equal(git(work, "rev-parse", "refs/agent-os/pulls/212"), head);
    assert.equal((await over(row.id)).state, "passed");
    fs.writeFileSync(path.join(work, "a.txt"), "main\n");
    // The pull request's Local runs: this run, on this commit, with status
    const local = server.localRuns(head, null, 212);
    assert.equal(local.state, "ok");
    if (local.state !== "ok") return;
    assert.equal(local.match, "commit");
    assert.equal(local.runs[0].id, started.runId);
    assert.equal(local.runs[0].state, "passed");
    assert.equal(local.runs[0].trigger, "you, for pull request #212");
    // The last pick is kept for the project
    assert.equal(rc.lastPick("p1"), "checks");
  });

  test("why they differ: GitHub failed, the run here passed, from what both report", async () => {
    cache.resetPulls();
    const d = await differRead.pullDiffer(SLUG, 212);
    assert.equal(d.state, "ok");
    if (d.state !== "ok") return;
    assert.equal(d.differ, true);
    assert.equal(d.local?.machine, "This server");
    const here = platformFacts(process.platform, os.arch());
    const expected = [
      ...(here.os && here.os !== "Linux"
        ? [
            `Different system: GitHub's runner is Linux, This server is ${here.os}.`,
          ]
        : []),
      "Only on GitHub: “Run actions/checkout@v4” in build, “Install” in build, “Test” in build, “Lint” in lint.",
      "Only on This server: “Check”.",
      "“Test” in build failed on GitHub.",
    ];
    assert.deepEqual(d.lines, expected);
  });

  test("the routes: a chat 403, flag off 404, Pipelines off says so", async () => {
    const me = await owner();
    const post = (headers: Record<string, string>) =>
      routes["/api/pulls/run-checks"].POST!(
        new Request(`https://${HOST}/api/pulls/run-checks`, {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify(body()),
        })
      );
    const get = (p: string, headers: Record<string, string>) =>
      routes[p].GET!(
        new Request(`https://${HOST}${p}?repo=${SLUG}&number=212`, { headers })
      );
    const chats: Record<string, string>[] = [
      { ...me, "x-agentos-origin": "agent", "x-agentos-actor": "claude-s1" },
      { ...me, "x-agentos-from-machine": "m_0123456789ab" },
      { host: "127.0.0.1:3011" },
    ];
    const runs = plStore.runsOf("p1", "checks", 50).length;
    for (const who of chats) {
      assert.equal((await post(who)).status, 403);
      assert.equal((await get("/api/pulls/pipelines", who)).status, 403);
      assert.equal((await get("/api/pulls/differ", who)).status, 403);
    }
    flags.setFlags({ pullRequests: false });
    assert.equal((await post(me)).status, 404);
    assert.equal((await get("/api/pulls/pipelines", me)).status, 404);
    assert.equal((await get("/api/pulls/differ", me)).status, 404);
    flags.setFlags({ pullRequests: true, pipelines: false });
    // pipelineCaller: the same check as starting a run from the owner's page
    assert.equal((await post(me)).status, 404);
    const off = await get("/api/pulls/pipelines", me);
    assert.equal(off.status, 200);
    assert.deepEqual(await off.json(), { state: "off" });
    flags.setFlags({ pipelines: true });
    assert.equal(plStore.runsOf("p1", "checks", 50).length, runs);
  });

  test("the pipelines list: only approved ones, of projects whose folder is the repository", async () => {
    // p2's folder is GitHub's harbor but holds no pipeline; p1's folder
    // points elsewhere, so it isn't offered here
    const list = await rc.pullPipelines(SLUG, 212);
    assert.equal(list.state, "ok");
    if (list.state !== "ok") return;
    assert.deepEqual(list.projects, [{ id: "p2", name: "Harbor" }]);
    assert.deepEqual(list.pipelines, []);
    assert.equal(list.fork, false);
    assert.equal(list.open, true);
    assert.equal(list.headSha, head);
  });
});
