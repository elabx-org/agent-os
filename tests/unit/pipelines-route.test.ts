/**
 * The pipeline routes (app/api/pipelines/*, app/api/pipeline-runs/*) for
 * every kind of caller: the owner's page with its proof, the owner's page
 * with a stale proof, another site, a chat here, another chat, a script
 * with no proof, a session on a linked machine, and all of them with
 * Pipelines off, Runs off and on a linked machine (404).
 */

import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-plroute-"));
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
const other = path.join(tmp, "other");
fs.mkdirSync(work, { recursive: true });
fs.mkdirSync(other, { recursive: true });

const HOST = "agent.example.com";
const MAC = "m_00000000000a";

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
const stale = {
  host: HOST,
  origin: `https://${HOST}`,
  "sec-fetch-site": "same-origin",
  cookie: "agentos_user_proof=nope",
};
const crossSite = async () => ({
  ...(await owner()),
  origin: "https://evil.example",
  "sec-fetch-site": "cross-site",
});
const chat = async (tmux: string) => ({
  ...(await owner()),
  "x-agentos-origin": "agent",
  "x-agentos-actor": tmux,
});
const script = { host: "127.0.0.1:3011" };
const linked = async () => ({
  ...(await chat("claude-s1")),
  "x-agentos-from-machine": MAC,
});

type Handler = (
  r: Request,
  c?: { params: Promise<Record<string, string>> }
) => Promise<Response>;
type Route = Record<string, Handler>;
let list: Route;
let one: Route;
let runs: Route;
let run: Route;
let setFlags: (f: Record<string, boolean>) => void;
let R: typeof import("../../lib/pipelines/types").PIPELINE_REFUSALS;

before(async () => {
  const flags = await import("../../lib/flags");
  setFlags = flags.setFlags as typeof setFlags;
  (globalThis as unknown as Record<string, unknown>).__agentosLinkHub = {
    presence: () => "offline",
    hasCap: () => null,
    tellAgents: () => {},
    tellUp: () => {},
    heldBack: () => null,
    identityOf: () => null,
  };
  list = (await import("../../app/api/pipelines/route")) as unknown as Route;
  one =
    (await import("../../app/api/pipelines/[file]/route")) as unknown as Route;
  runs =
    (await import("../../app/api/pipeline-runs/route")) as unknown as Route;
  run =
    (await import("../../app/api/pipeline-runs/[id]/route")) as unknown as Route;
  R = (await import("../../lib/pipelines/types")).PIPELINE_REFUSALS;
  (await import("../../lib/commands/switch")).setCommandsHere(true);
  const db = (await import("../../lib/db")).getDb();
  db.prepare(
    `INSERT INTO projects (id, name, working_directory) VALUES ('p1', 'proj', ?)`
  ).run(work);
  db.prepare(
    `INSERT INTO projects (id, name, working_directory) VALUES ('p2', 'other', ?)`
  ).run(other);
  for (const id of ["s1", "s2"]) {
    db.prepare(
      `INSERT INTO sessions (id, name, project_id, working_directory, tmux_name) VALUES (?, ?, 'p1', ?, ?)`
    ).run(id, `Chat ${id}`, work, `claude-${id}`);
  }
  for (const dir of [work, other]) {
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
        {
          cwd: dir,
        }
      );
    git("init", "-q");
    fs.writeFileSync(path.join(dir, "a.txt"), "one\n");
    git("add", "a.txt");
    git("commit", "-qm", "one");
  }
  // Another project's file: a chat in p1 must never see it
  fs.mkdirSync(path.join(other, ".agent-os", "pipelines"), { recursive: true });
  fs.writeFileSync(
    path.join(other, ".agent-os", "pipelines", "secret.json"),
    JSON.stringify({
      version: 1,
      name: "Secret",
      steps: [{ name: "A", run: "echo a" }],
    })
  );
});

after(async () => {
  (await import("../../lib/pipelines/hub")).stopTicker();
  const s = (
    globalThis as unknown as Record<string, { timer?: NodeJS.Timeout | null }>
  ).__agentosCommands;
  if (s?.timer) clearInterval(s.timer);
});

const req = (
  url: string,
  headers: Record<string, string>,
  method = "GET",
  body?: unknown
) =>
  new Request(`https://${HOST}${url}`, {
    method,
    headers: { ...headers, "content-type": "application/json" },
    body:
      body === undefined
        ? undefined
        : typeof body === "string"
          ? body
          : JSON.stringify(body),
  });
const p = (params: Record<string, string>) => ({
  params: Promise.resolve(params),
});
const json = async (r: Response) => (await r.json()) as Record<string, unknown>;
const def = (name: string, run = "echo hi") => ({
  version: 1,
  name,
  steps: [{ name: "Say", run }],
});

/** Every route once, as `who` */
async function everyRoute(who: Record<string, string>): Promise<number[]> {
  return [
    (await list.GET(req("/api/pipelines?project=p1", who))).status,
    (
      await list.POST(
        req("/api/pipelines", who, "POST", { project: "p1", def: def("X") })
      )
    ).status,
    (await one.GET(req("/api/pipelines/x?project=p1", who), p({ file: "x" })))
      .status,
    (
      await one.PUT(
        req("/api/pipelines/x", who, "PUT", {
          project: "p1",
          def: def("X"),
          baseHash: "0".repeat(64),
        }),
        p({ file: "x" })
      )
    ).status,
    (
      await one.POST(
        req("/api/pipelines/x", who, "POST", {
          op: "approve",
          project: "p1",
          hash: "0",
        }),
        p({ file: "x" })
      )
    ).status,
    (
      await runs.POST(
        req("/api/pipeline-runs", who, "POST", {
          project: "p1",
          file: "x",
          hash: "0",
        })
      )
    ).status,
    (
      await run.DELETE(
        req("/api/pipeline-runs/pl_000000000000", who, "DELETE"),
        p({ id: "pl_000000000000" })
      )
    ).status,
  ];
}

test("off: Pipelines off, Runs off, or on a linked machine, every route is not there", async () => {
  const callers = [
    await owner(),
    await chat("claude-s1"),
    script,
    await linked(),
    stale,
  ];
  setFlags({ runs: true, pipelines: false });
  for (const who of callers)
    assert.deepEqual(
      await everyRoute(who),
      [404, 404, 404, 404, 404, 404, 404]
    );
  // Pipelines needs Runs
  setFlags({ runs: false, pipelines: true });
  for (const who of callers)
    assert.deepEqual(
      await everyRoute(who),
      [404, 404, 404, 404, 404, 404, 404]
    );
  // A linked machine's own AgentOS
  setFlags({ runs: true, pipelines: true });
  const { writeLinkConfig, linkConfigPath } =
    await import("../../lib/link/machine");
  writeLinkConfig({ hubUrl: "https://hub.example", name: "Mac" });
  try {
    for (const who of callers)
      assert.deepEqual(
        await everyRoute(who),
        [404, 404, 404, 404, 404, 404, 404]
      );
  } finally {
    fs.rmSync(linkConfigPath(), { force: true });
  }
  // Nothing was written
  assert.equal(fs.existsSync(path.join(work, ".agent-os")), false);
});

test("on: a session on a linked machine, a script, another site and a stale proof are refused", async () => {
  setFlags({ runs: true, pipelines: true });
  const fromMachine = await everyRoute(await linked());
  assert.deepEqual(fromMachine, [403, 403, 403, 403, 403, 403, 403]);
  assert.deepEqual(
    await everyRoute(script),
    [403, 403, 403, 403, 403, 403, 403]
  );
  assert.deepEqual(
    await everyRoute(await crossSite()),
    [403, 403, 403, 403, 403, 403, 403]
  );
  // A stale proof: reads too need the page's proof
  assert.deepEqual(
    await everyRoute(stale),
    [403, 403, 403, 403, 403, 403, 403]
  );
  const body = await json(
    await list.POST(
      req("/api/pipelines", stale, "POST", { project: "p1", def: def("X") })
    )
  );
  assert.equal(body.error, "user_only");
  // A chat with no session behind its actor
  const nobody = await chat("claude-nobody");
  assert.equal(
    (await json(await list.GET(req("/api/pipelines", nobody)))).error,
    "Which session?"
  );
  assert.equal(fs.existsSync(path.join(work, ".agent-os")), false);
});

test("the owner's page: save (approves), list, read, edit, approve, run, stop", async () => {
  setFlags({ runs: true, pipelines: true });
  const who = await owner();
  const saved = await list.POST(
    req("/api/pipelines", who, "POST", {
      project: "p1",
      def: def("Owner one", "sleep 20"),
    })
  );
  assert.equal(saved.status, 200);
  assert.equal(saved.headers.get("cache-control"), "no-store");
  const item = (await json(saved)).item as {
    file: string;
    hash: string;
    approval: string;
  };
  assert.equal(item.approval, "approved");
  // Bad input says which field
  const bad = await list.POST(
    req("/api/pipelines", who, "POST", {
      project: "p1",
      def: { version: 1, name: "<x>", steps: [] },
    })
  );
  assert.equal(bad.status, 400);
  assert.equal((await json(bad)).field, "name");
  assert.equal(
    (
      await list.POST(
        req("/api/pipelines", who, "POST", { project: "nope", def: def("Y") })
      )
    ).status,
    404
  );
  // A body over 64 KiB
  assert.equal(
    (
      await list.POST(
        req(
          "/api/pipelines",
          who,
          "POST",
          JSON.stringify({
            project: "p1",
            def: def("Z"),
            pad: "x".repeat(70_000),
          })
        )
      )
    ).status,
    413
  );
  assert.equal(
    (await list.POST(req("/api/pipelines", who, "POST", "not json"))).status,
    400
  );
  // List and read
  const listed = await json(
    await list.GET(req("/api/pipelines?project=p1", who))
  );
  assert.equal(listed.folder, "ok");
  assert.equal((listed.pipelines as unknown[]).length, 1);
  assert.equal(
    (await list.GET(req("/api/pipelines?project=nope", who))).status,
    404
  );
  assert.equal(
    (await list.GET(req("/api/pipelines?project=../x", who))).status,
    404
  );
  const full = await json(
    await one.GET(
      req(`/api/pipelines/${item.file}?project=p1`, who),
      p({ file: item.file })
    )
  );
  assert.match(full.text as string, /"Owner one"/);
  assert.equal(
    (
      await one.GET(
        req("/api/pipelines/..%2Fx?project=p1", who),
        p({ file: "../x" })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await one.GET(
        req("/api/pipelines/Bad?project=p1", who),
        p({ file: "Bad" })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await one.GET(
        req("/api/pipelines/nope?project=p1", who),
        p({ file: "nope" })
      )
    ).status,
    404
  );
  // Edit: only from the version opened
  const stalePut = await one.PUT(
    req(`/api/pipelines/${item.file}`, who, "PUT", {
      project: "p1",
      def: def("Owner one", "echo 2"),
      baseHash: "0".repeat(64),
    }),
    p({ file: item.file })
  );
  assert.equal(stalePut.status, 409);
  assert.equal((await json(stalePut)).conflict, "changed");
  const edited = await json(
    await one.PUT(
      req(`/api/pipelines/${item.file}`, who, "PUT", {
        project: "p1",
        def: def("Owner one", "sleep 21"),
        baseHash: item.hash,
      }),
      p({ file: item.file })
    )
  );
  const now = edited.item as { hash: string };
  // Approve: only the version shown
  assert.equal(
    (
      await one.POST(
        req(`/api/pipelines/${item.file}`, who, "POST", {
          op: "approve",
          project: "p1",
          hash: "0".repeat(64),
        }),
        p({ file: item.file })
      )
    ).status,
    409
  );
  assert.equal(
    (
      await one.POST(
        req(`/api/pipelines/${item.file}`, who, "POST", { op: "nope" }),
        p({ file: item.file })
      )
    ).status,
    400
  );
  // Run: the hash must be the bytes read now
  const mismatch = await runs.POST(
    req("/api/pipeline-runs", who, "POST", {
      project: "p1",
      file: item.file,
      hash: item.hash,
    })
  );
  assert.equal(mismatch.status, 409);
  assert.equal((await json(mismatch)).error, R.changed);
  const started = await runs.POST(
    req("/api/pipeline-runs", who, "POST", {
      project: "p1",
      file: item.file,
      hash: now.hash,
    })
  );
  assert.equal(started.status, 200);
  const view = (await json(started)).run as {
    id: string;
    sourceId: string;
    source: string;
  };
  assert.equal(view.source, "pipeline");
  // Stop it
  const stopped = await run.DELETE(
    req(`/api/pipeline-runs/${view.sourceId}`, who, "DELETE"),
    p({ id: view.sourceId })
  );
  assert.equal(stopped.status, 200);
  assert.equal(
    ((await json(stopped)).run as { state: string }).state,
    "cancelled"
  );
  assert.equal(
    (
      await run.DELETE(
        req("/api/pipeline-runs/pl_000000000000", who, "DELETE"),
        p({ id: "pl_000000000000" })
      )
    ).status,
    404
  );
  assert.equal(
    (
      await run.DELETE(
        req("/api/pipeline-runs/x", who, "DELETE"),
        p({ id: "x" })
      )
    ).status,
    404
  );
  // Again: the stored version, with its hash
  assert.equal(
    (
      await runs.POST(
        req("/api/pipeline-runs", who, "POST", { again: view.sourceId })
      )
    ).status,
    409
  );
  const again = await runs.POST(
    req("/api/pipeline-runs", who, "POST", {
      again: view.sourceId,
      hash: now.hash,
    })
  );
  assert.equal(again.status, 200);
  const againId = ((await json(again)).run as { sourceId: string }).sourceId;
  await run.DELETE(
    req(`/api/pipeline-runs/${againId}`, who, "DELETE"),
    p({ id: againId })
  );
});

test("chats: their own folder only, never approve, never another chat's run", async () => {
  setFlags({ runs: true, pipelines: true });
  const s1 = await chat("claude-s1");
  const s2 = await chat("claude-s2");
  // Approval and the full read are the owner's
  const one1 = await one.POST(
    req("/api/pipelines/x", s1, "POST", {
      op: "approve",
      project: "p1",
      hash: "0",
    }),
    p({ file: "x" })
  );
  assert.equal(one1.status, 403);
  assert.equal((await json(one1)).error, "user_only");
  assert.equal(
    (await one.GET(req("/api/pipelines/x?project=p1", s1), p({ file: "x" })))
      .status,
    403
  );
  // Its own folder whatever ?project says
  const mine = await json(await list.GET(req("/api/pipelines?project=p2", s1)));
  assert.deepEqual(mine.project, { id: "p1", name: "proj" });
  assert.ok(
    !(mine.pipelines as { file: string }[]).some((x) => x.file === "secret")
  );
  // A chat's save is its own; another chat can't run it
  const saved = await json(
    await list.POST(
      req("/api/pipelines", s2, "POST", {
        def: def("Chat two", "sleep 20"),
        project: "p2",
      })
    )
  );
  const item = saved.item as {
    file: string;
    mayStart: string;
    approval: string;
  };
  assert.equal(item.mayStart, "own");
  assert.equal(item.approval, "chat");
  assert.ok(
    fs.existsSync(
      path.join(work, ".agent-os", "pipelines", `${item.file}.json`)
    )
  );
  assert.ok(
    !fs.existsSync(
      path.join(other, ".agent-os", "pipelines", `${item.file}.json`)
    )
  );
  const refused = await runs.POST(
    req("/api/pipeline-runs", s1, "POST", { file: item.file })
  );
  assert.equal(refused.status, 403);
  assert.equal((await json(refused)).error, R.not_approved("Chat two"));
  // The owner's start body from a chat is just a file name: the hash means nothing
  const own = await runs.POST(
    req("/api/pipeline-runs", s2, "POST", {
      file: "Chat two",
      project: "p2",
      hash: "x",
    })
  );
  assert.equal(own.status, 200);
  const id = ((await json(own)).run as { sourceId: string }).sourceId;
  // Another chat can't stop it
  const other1 = await run.DELETE(
    req(`/api/pipeline-runs/${id}`, s1, "DELETE"),
    p({ id })
  );
  assert.equal(other1.status, 403);
  assert.equal((await json(other1)).error, R.other_chat);
  assert.equal(
    (await run.DELETE(req(`/api/pipeline-runs/${id}`, s2, "DELETE"), p({ id })))
      .status,
    200
  );
  // A chat's "again" is just a start by name: it has no "again"
  assert.equal(
    (
      await runs.POST(
        req("/api/pipeline-runs", s2, "POST", { again: id, hash: "0" })
      )
    ).status,
    400
  );
});
