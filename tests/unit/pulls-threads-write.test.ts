/**
 * Review threads: reply, resolve and reopen (lib/pulls/gh-write.ts,
 * lib/pulls/thread-rules.ts, lib/pulls/write.ts, POST /api/pulls/thread).
 * The exact GraphQL and its arguments; the reply's text passed as one
 * argument, never through a shell; the fresh read before anything is sent;
 * the guards (a chat 403, a machine 403, flag off 404); phone approval
 * shows the exact text. Everything goes through the recorded-answers seam
 * (AGENTOS_FAKE_GH_DIR): nothing reaches GitHub.
 */

import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac, generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-pulls-threads-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;
delete process.env.AGENTOS_DISABLE_TICKERS;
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
  assertWriteAllowed,
  buildWriteArgs,
  REPLY_MUTATION,
  RESOLVE_MUTATION,
  UNRESOLVE_MUTATION,
  WRITE_LIMITS,
} from "../../lib/pulls/gh-write";
import { buildArgs, runGhWrite } from "../../lib/pulls/gh";
import { parseThreads } from "../../lib/pulls/parse";
import { readThreadBody } from "../../lib/pulls/params";
import {
  replyProblem,
  threadGate,
  threadMismatch,
  THREAD_WRITES_MAX,
} from "../../lib/pulls/thread-rules";

const HOST = "agent.example.com";
const SLUG = "acme-labs/harbor";
const T1 = "PRRT_fake_1";
const T3 = "PRRT_fake_3";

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

// ---- the shapes, pure ----

describe("the thread writes' exact GraphQL and arguments", () => {
  test("reply, resolve and reopen are fixed lists, every value a -f field", () => {
    const text = "Thanks, fixed in 4a1b2c3.\n\n- `foldTop()` is read once";
    assert.deepEqual(buildWriteArgs.reply(T1, text), [
      "api",
      "graphql",
      "-f",
      "query=mutation($threadId:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$threadId,body:$body}){comment{id}}}",
      "-f",
      `threadId=${T1}`,
      "-f",
      `body=${text}`,
    ]);
    assert.deepEqual(buildWriteArgs.resolve(T1), [
      "api",
      "graphql",
      "-f",
      "query=mutation($threadId:ID!){resolveReviewThread(input:{threadId:$threadId}){thread{id isResolved}}}",
      "-f",
      `threadId=${T1}`,
    ]);
    assert.deepEqual(buildWriteArgs.unresolve(T1), [
      "api",
      "graphql",
      "-f",
      "query=mutation($threadId:ID!){unresolveReviewThread(input:{threadId:$threadId}){thread{id isResolved}}}",
      "-f",
      `threadId=${T1}`,
    ]);
    for (const a of [
      buildWriteArgs.reply(T1, text),
      buildWriteArgs.resolve(T1),
      buildWriteArgs.unresolve(T1),
    ]) {
      assert.doesNotThrow(() => assertWriteAllowed(a));
      // Never -F (which reads "@file" and turns digits into numbers)
      assert.ok(!a.includes("-F"));
    }
  });

  test("shell and gh syntax in a reply stays one plain argument", () => {
    const text =
      "$(rm -rf ~) `id` ; | && \"quoted\" 'single' @/etc/passwd --admin -F x=1";
    const args = buildWriteArgs.reply(T1, text);
    assert.equal(args.length, 8);
    assert.equal(args[7], `body=${text}`);
    assert.doesNotThrow(() => assertWriteAllowed(args));
  });

  test("bad ids and bad replies are refused when built", () => {
    for (const id of [
      "",
      "-x",
      "--admin",
      "a b",
      "a\nb",
      "@file",
      "x".repeat(300),
    ])
      assert.throws(() => buildWriteArgs.resolve(id), id);
    for (const text of ["", "   ", "a‮b", "a\rb", "a\u0000b", "x".repeat(4001)])
      assert.throws(() => buildWriteArgs.reply(T1, text));
  });

  test("the allowlist refuses anything but the exact shapes", () => {
    const reply = buildWriteArgs.reply(T1, "ok");
    const resolve = buildWriteArgs.resolve(T1);
    const cases: unknown[][] = [
      [...reply, "--paginate"],
      [...resolve, "-f", "x=y"],
      reply.map((a, i) => (i === 2 ? "-F" : a)),
      resolve.map((a, i) => (i === 4 ? "-F" : a)),
      reply.map((a, i) => (i === 3 ? `query=${RESOLVE_MUTATION}` : a)),
      resolve.map((a, i) => (i === 3 ? "query=mutation{deleteRepository}" : a)),
      resolve.map((a, i) => (i === 3 ? `${a} ` : a)),
      reply.map((a, i) => (i === 7 ? "body=a‮b" : a)),
      reply.map((a, i) => (i === 7 ? "body=a\rb" : a)),
      reply.map((a, i) => (i === 7 ? "body=a\u0000b" : a)),
      reply.map((a, i) => (i === 7 ? "text=hi" : a)),
      reply.map((a, i) => (i === 5 ? "threadId=a\nb" : a)),
      resolve.map((a, i) => (i === 5 ? "threadId=--admin" : a)),
      // The new line is only ever allowed in the reply's own text
      resolve.map((a, i) => (i === 5 ? `threadId=${T1}\n` : a)),
      ["api", "graphql", "-f", `query=${UNRESOLVE_MUTATION}`],
      ["api", "--method", "POST", "graphql", "-f", `query=${RESOLVE_MUTATION}`],
      buildArgs.threads(SLUG, 212),
    ];
    for (const c of cases)
      assert.throws(
        () => assertWriteAllowed(c),
        JSON.stringify(c).slice(0, 90)
      );
    assert.ok(REPLY_MUTATION.startsWith("mutation("));
  });

  test("replyProblem: empty, too long, hidden characters; new lines and tabs are fine", () => {
    assert.equal(replyProblem("ok\n\n\tindented"), null);
    assert.equal(replyProblem("x".repeat(4000)), null);
    assert.equal(
      replyProblem("😀".repeat(4000)),
      null,
      "characters, not bytes"
    );
    assert.equal(replyProblem(""), "empty");
    assert.equal(replyProblem(" \n "), "empty");
    assert.equal(replyProblem(null), "empty");
    assert.equal(replyProblem("x".repeat(4001)), "too_long");
    for (const c of ["‮", "​", "\u0007", "\r", "⁦", "﻿"])
      assert.equal(replyProblem(`a${c}b`), "hidden_chars", JSON.stringify(c));
  });
});

describe("the rules before a thread write", () => {
  const threads = [
    { id: T1, path: "app/a.ts", resolved: false },
    { id: T3, path: "app/b.ts", resolved: true },
  ];
  test("threadMismatch: each reason", () => {
    const b = (
      thread: string,
      p: string,
      action: "reply" | "resolve" | "unresolve"
    ) => ({
      thread,
      path: p,
      action,
    });
    assert.equal(threadMismatch(threads, b(T1, "app/a.ts", "reply")), null);
    assert.equal(threadMismatch(threads, b(T3, "app/b.ts", "reply")), null);
    assert.equal(threadMismatch(threads, b(T1, "app/a.ts", "resolve")), null);
    assert.equal(threadMismatch(threads, b(T3, "app/b.ts", "unresolve")), null);
    assert.equal(
      threadMismatch(threads, b("PRRT_gone", "app/a.ts", "reply")),
      "unknown_thread"
    );
    assert.equal(
      threadMismatch(threads, b(T1, "app/b.ts", "reply")),
      "path_changed"
    );
    assert.equal(
      threadMismatch(threads, b(T3, "app/b.ts", "resolve")),
      "already_resolved"
    );
    assert.equal(
      threadMismatch(threads, b(T1, "app/a.ts", "unresolve")),
      "not_resolved"
    );
  });
  test("threadGate: busy, and too_many at 30 in 10 minutes", () => {
    const now = 1_000_000_000;
    assert.equal(threadGate({ writing: true, threadTimes: [] }, now), "busy");
    const many = Array.from({ length: THREAD_WRITES_MAX }, (_, i) => now - i);
    assert.equal(
      threadGate({ writing: false, threadTimes: many }, now),
      "too_many"
    );
    assert.equal(
      threadGate({ writing: false, threadTimes: many.slice(1) }, now),
      null
    );
    assert.equal(
      threadGate(
        { writing: false, threadTimes: many.map((t) => t - 600_000) },
        now
      ),
      null
    );
  });
  test("readThreadBody: exactly the keys; text only for a reply", () => {
    const ok = {
      repo: SLUG,
      number: 212,
      thread: T1,
      path: "app/a.ts",
      action: "reply",
      text: "hi",
    };
    assert.deepEqual(readThreadBody(ok), ok);
    assert.deepEqual(readThreadBody({ ...ok, action: "resolve", text: null }), {
      ...ok,
      action: "resolve",
      text: null,
    });
    for (const bad of [
      { ...ok, extra: 1 },
      { ...ok, text: undefined },
      { ...ok, action: "resolve" },
      { ...ok, action: "reply", text: null },
      { ...ok, action: "delete" },
      { ...ok, thread: "-x" },
      { ...ok, path: "" },
      { ...ok, number: 0 },
      { ...ok, repo: "a/b/c" },
      null,
      [ok],
    ])
      assert.equal("error" in (readThreadBody(bad) as object), true);
  });
  test("listing: threads are read with file, line, resolved, outdated and comments", () => {
    const parsed = parseThreads(
      JSON.parse(
        fs.readFileSync(path.join(FIXTURES, "threads-212.json"), "utf8")
      )
    );
    assert.ok(parsed);
    const one = parsed.threads.find((t) => t.id === T1)!;
    assert.equal(one.path, "app/toolbar/Toolbar.tsx");
    assert.equal(one.line, 13);
    assert.equal(one.resolved, false);
    assert.equal(one.outdated, false);
    assert.deepEqual(
      one.comments.map((c) => c.author),
      ["river-dev", "harbor-owner"]
    );
    const two = parsed.threads.find((t) => t.id === "PRRT_fake_2")!;
    assert.equal(two.outdated, true);
    // Outdated: GitHub gives no line now, so the original one is kept
    assert.equal(two.line, 2);
    // Someone else's text stays text: the page renders it, nothing runs it
    assert.match(two.comments[0].body, /<img src=/);
    assert.equal(parsed.open, parsed.threads.filter((t) => !t.resolved).length);
  });
});

describe("a stand-in gh on PATH gets the reply as one argument, no shell", () => {
  const bin = path.join(tmp, "bin");
  const saved = {
    PATH: process.env.PATH,
    FAKE: process.env.AGENTOS_FAKE_GH_DIR,
  };
  before(() => {
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(
      path.join(bin, "gh"),
      `#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify(process.argv.slice(2)));\n`,
      { mode: 0o755 }
    );
    delete process.env.AGENTOS_FAKE_GH_DIR;
    process.env.PATH = `${bin}:${saved.PATH}`;
  });
  after(() => {
    process.env.PATH = saved.PATH;
    process.env.AGENTOS_FAKE_GH_DIR = saved.FAKE;
  });
  test("argv is exactly the list built", async () => {
    const text = 'line one\nline two; $(touch /tmp/nope) `x` "q"';
    const args = buildWriteArgs.reply(T1, text);
    const r = await runGhWrite(args, WRITE_LIMITS.thread);
    assert.equal(r.ok, true);
    assert.deepEqual(JSON.parse((r as { out: string }).out), args);
  });
});

// ---- the route, through the seam ----

let flags: typeof import("../../lib/flags");
let cache: typeof import("../../lib/pulls/cache");
let dbm: typeof import("../../lib/db");
let route: {
  POST: (r: Request) => Promise<Response>;
  GET: (r: Request) => Promise<Response>;
};

const project = path.join(tmp, "harbor");

function writeIndex(extra: unknown[] = []) {
  fs.copyFileSync(
    path.join(FIXTURES, "threads-212.json"),
    path.join(fake, "threads-212.json")
  );
  fs.writeFileSync(
    path.join(fake, "index.json"),
    JSON.stringify({
      calls: [
        { args: buildArgs.threads(SLUG, 212), out: "threads-212.json" },
        { args: buildWriteArgs.resolve(T1) },
        { args: buildWriteArgs.unresolve(T3) },
        {
          args: buildWriteArgs.reply(T1, "Signed out?"),
          code: 4,
          stderr: "To get started with GitHub CLI, please run:  gh auth login",
        },
        ...extra,
      ],
    })
  );
}

const writes = (): { args: string[] }[] =>
  fs.existsSync(path.join(fake, "writes.jsonl"))
    ? fs
        .readFileSync(path.join(fake, "writes.jsonl"), "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];

async function post(
  body: unknown,
  headers?: Record<string, string>
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await route.POST(
    new Request(`https://${HOST}/api/pulls/thread`, {
      method: "POST",
      headers: {
        ...(headers ?? (await owner())),
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    })
  );
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
  };
}

const reply = (text: string, over: Record<string, unknown> = {}) => ({
  repo: SLUG,
  number: 212,
  thread: T1,
  path: "app/toolbar/Toolbar.tsx",
  action: "reply",
  text,
  ...over,
});

before(async () => {
  fs.mkdirSync(project);
  execFileSync("git", ["init", "-q", project]);
  execFileSync("git", [
    "-C",
    project,
    "remote",
    "add",
    "origin",
    "https://github.com/acme-labs/harbor.git",
  ]);
  const log = console.log;
  console.log = () => {};
  try {
    dbm = await import("../../lib/db");
    dbm.getDb();
    flags = await import("../../lib/flags");
    cache = await import("../../lib/pulls/cache");
    route =
      (await import("../../app/api/pulls/thread/route")) as unknown as typeof route;
  } finally {
    console.log = log;
  }
  dbm
    .getDb()
    .prepare(
      `INSERT INTO projects (id, name, working_directory) VALUES ('p1', 'Harbor', ?)`
    )
    .run(project);
  console.error = () => {};
  console.log = () => {};
});

after(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  writeIndex();
  fs.rmSync(path.join(fake, "writes.jsonl"), { force: true });
  cache.resetPulls();
  flags.setFlags({ pullRequests: true, phoneApproval: false });
});

describe("POST /api/pulls/thread", () => {
  test("a reply sends exactly the reply list, after a fresh read", async () => {
    const text =
      "Memoised it.\n\n```ts\nconst top = useMemo(foldTop, []);\n```";
    writeIndex([{ args: buildWriteArgs.reply(T1, text) }]);
    const r = await post(reply(text));
    assert.equal(r.status, 200);
    assert.equal(r.body.state, "done");
    assert.equal(r.body.line, "Your reply is on GitHub.");
    assert.deepEqual(
      writes().map((w) => w.args),
      [buildWriteArgs.reply(T1, text)]
    );
  });

  test("resolve and reopen send their lists", async () => {
    const a = await post(reply("", { action: "resolve", text: null }));
    assert.equal(a.body.state, "done");
    assert.equal(a.body.line, "The thread is resolved on GitHub.");
    const b = await post(
      reply("", {
        thread: T3,
        path: "tests/toolbar.test.ts",
        action: "unresolve",
        text: null,
      })
    );
    assert.equal(b.body.state, "done");
    assert.equal(b.body.line, "The thread is open again on GitHub.");
    assert.deepEqual(
      writes().map((w) => w.args),
      [buildWriteArgs.resolve(T1), buildWriteArgs.unresolve(T3)]
    );
  });

  test("refused before sending: a thread that's gone, moved, or already in that state", async () => {
    const gone = await post(reply("hi", { thread: "PRRT_gone_9" }));
    assert.equal(gone.body.state, "refused");
    assert.equal(gone.body.reason, "unknown_thread");
    assert.equal(gone.body.sent, false);
    const moved = await post(reply("hi", { path: "app/other.ts" }));
    assert.equal(moved.body.reason, "path_changed");
    const again = await post(reply("", { action: "unresolve", text: null }));
    assert.equal(again.body.reason, "not_resolved");
    const done = await post(
      reply("", {
        thread: T3,
        path: "tests/toolbar.test.ts",
        action: "resolve",
        text: null,
      })
    );
    assert.equal(done.body.reason, "already_resolved");
    assert.deepEqual(writes(), []);
  });

  test("a reply with hidden characters, or empty, is refused with a plain line", async () => {
    for (const [text, reason] of [
      ["a‮b", "hidden_chars"],
      ["   ", "empty"],
      ["x".repeat(4001), "too_long"],
    ] as const) {
      const r = await post(reply(text));
      assert.equal(r.status, 400);
      assert.equal(r.body.reason, reason);
      assert.match(String(r.body.line), /\.$/);
    }
    assert.deepEqual(writes(), []);
  });

  test("gh not signed in: failed, in plain words", async () => {
    const r = await post(reply("Signed out?"));
    assert.equal(r.body.state, "failed");
    assert.equal(r.body.reason, "signed_out");
    assert.equal(
      r.body.line,
      "GitHub isn't signed in on this server, so nothing was sent."
    );
  });

  test("a chat, a linked machine, another site: 403 before any gh call", async () => {
    const me = await owner();
    const callers: Record<string, string>[] = [
      { ...me, "x-agentos-origin": "agent" },
      { ...me, "x-agentos-from-machine": "m_0123456789ab" },
      { ...me, "sec-fetch-site": "cross-site" },
      { host: "127.0.0.1:3011" },
    ];
    for (const who of callers) {
      const r = await post(reply("hi"), who);
      assert.equal(r.status, 403, JSON.stringify(who).slice(0, 60));
    }
    assert.deepEqual(writes(), []);
  });

  test("flag off: 404 on every method", async () => {
    flags.setFlags({ pullRequests: false });
    const r = await post(reply("hi"));
    assert.equal(r.status, 404);
    assert.equal(r.body.error, "not_found");
    const g = await route.GET(
      new Request(`https://${HOST}/api/pulls/thread`, {
        headers: await owner(),
      })
    );
    assert.equal(g.status, 404);
    assert.deepEqual(writes(), []);
  });

  test("phone approval: the phone is shown the reply exactly as it will be posted", async () => {
    const store = await import("../../lib/owner-approval/store");
    const db = dbm.getDb();
    const { publicKey } = generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
    });
    const jwk = publicKey.export({ format: "jwk" });
    const point = Buffer.concat([
      Buffer.from([4]),
      Buffer.from(jwk.x!, "base64url"),
      Buffer.from(jwk.y!, "base64url"),
    ]);
    store.addKey(db, {
      point,
      deviceName: "Test iPhone",
      test: false,
      approvedBy: null,
      now: Date.now(),
    });
    store.setMode(db, "on", Date.now(), { keyId: null, asker: null });
    flags.setFlags({ pullRequests: true, phoneApproval: true });
    try {
      const text = "Line one.\n\nLine **two**, with `code`.";
      const r = await post(reply(text));
      assert.equal(r.status, 428);
      assert.equal(r.body.error, "approval_needed");
      assert.equal(r.body.kind, "pull.reply");
      assert.equal(
        r.body.summary,
        `Post this reply as you on pull request #212 in acme-labs/harbor, on app/toolbar/Toolbar.tsx: ${text}`
      );
      const res = await post(reply("", { action: "resolve", text: null }));
      assert.equal(res.status, 428);
      assert.equal(res.body.kind, "pull.resolve");
      assert.deepEqual(writes(), []);
    } finally {
      store.setMode(db, "off", Date.now(), { keyId: null, asker: null });
      flags.setFlags({ phoneApproval: false });
    }
  });
});
