import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  assertAllowed,
  buildArgs,
  capOutput,
  classify,
  GH_LIMITS,
  failureLog,
  runGh,
  THREADS_QUERY,
} from "../../lib/pulls/gh";

const SLUG = "acme-labs/harbor";
const SHA = "0123456789abcdef0123456789abcdef01234567";

describe("buildArgs and the allowlist", () => {
  test("every argument list the reader builds is allowed", () => {
    for (const args of [
      buildArgs.viewer(),
      buildArgs.list(SLUG),
      buildArgs.view(SLUG, 212),
      buildArgs.threads(SLUG, 212),
      buildArgs.diff(SLUG, 1),
      buildArgs.checkRuns(SLUG, SHA),
      buildArgs.log(SLUG, "12345678901"),
    ]) {
      assert.doesNotThrow(() => assertAllowed(args), args.join(" "));
    }
  });

  test("buildArgs refuses bad parts", () => {
    assert.throws(() => buildArgs.list("acme/.."));
    assert.throws(() => buildArgs.list("-R/x"));
    assert.throws(() => buildArgs.list("a/b/c"));
    assert.throws(() => buildArgs.list("acme/harbor.git"));
    assert.throws(() => buildArgs.view(SLUG, 0));
    assert.throws(() => buildArgs.view(SLUG, 1.5));
    assert.throws(() => buildArgs.view(SLUG, -3));
    assert.throws(() => buildArgs.view(SLUG, 1e10));
    assert.throws(() => buildArgs.checkRuns(SLUG, "HEAD"));
    assert.throws(() => buildArgs.checkRuns(SLUG, SHA.toUpperCase()));
    assert.throws(() => buildArgs.log(SLUG, "1/../2"));
  });

  test("the threads call keeps owner and name as strings, only the number typed", () => {
    const a = buildArgs.threads(SLUG, 7);
    assert.deepEqual(a, [
      "api",
      "graphql",
      "-f",
      `query=${THREADS_QUERY}`,
      "-f",
      "owner=acme-labs",
      "-f",
      "name=harbor",
      "-F",
      "number=7",
    ]);
    assert.doesNotMatch(THREADS_QUERY, /mutation/i);
    assert.doesNotMatch(THREADS_QUERY, /[\r\n]/);
  });

  const refused: [string, unknown[]][] = [
    ["api -X POST", ["api", "-X", "POST", "repos/acme-labs/harbor/issues"]],
    ["api -XPOST", ["api", "-XPOST", "repos/acme-labs/harbor/issues"]],
    ["--method", ["api", "--method", "POST", "user"]],
    ["--method=", ["api", "user", "--method=PATCH"]],
    ["-H", ["api", "-H", "Accept: x", "user"]],
    ["--input", ["api", "--input", "/etc/passwd", "user"]],
    ["--paginate", ["api", "user", "--paginate"]],
    ["--jq", ["api", "user", "--jq", ".login"]],
    ["--template", ["api", "user", "--template", "{{.}}"]],
    ["--hostname", ["api", "user", "--hostname", "evil.example"]],
    [
      "graphql with another query",
      [
        "api",
        "graphql",
        "-f",
        "query=query{viewer{login}}",
        "-f",
        "owner=acme-labs",
        "-f",
        "name=harbor",
        "-F",
        "number=1",
      ],
    ],
    [
      "graphql mutation",
      [
        "api",
        "graphql",
        "-f",
        "query=mutation{addComment(input:{}){clientMutationId}}",
      ],
    ],
    [
      "graphql with an extra field",
      [...buildArgs.threads(SLUG, 1), "-f", "x=1"],
    ],
    [
      "graphql with -F owner (reads @files)",
      [
        "api",
        "graphql",
        "-f",
        `query=${THREADS_QUERY}`,
        "-F",
        "owner=acme-labs",
        "-f",
        "name=harbor",
        "-F",
        "number=1",
      ],
    ],
    ["api path outside the shapes", ["api", "repos/acme-labs/harbor/pulls/1"]],
    [
      "api path with ..",
      [
        "api",
        `repos/acme-labs/../commits/${SHA}/check-runs?per_page=100&filter=latest`,
      ],
    ],
    [
      "api path with another query",
      [
        "api",
        `repos/acme-labs/harbor/commits/${SHA}/check-runs?per_page=100&filter=all`,
      ],
    ],
    ["api user with more", ["api", "user", "-f", "a=b"]],
    ["pr merge", ["pr", "merge", "1", "-R", SLUG]],
    ["pr review", ["pr", "review", "1", "-R", SLUG, "--approve"]],
    ["pr comment", ["pr", "comment", "1", "-R", SLUG, "-b", "hi"]],
    ["pr create", ["pr", "create", "-R", SLUG]],
    ["pr close", ["pr", "close", "1", "-R", SLUG]],
    ["pr edit", ["pr", "edit", "1", "-R", SLUG]],
    ["pr checkout", ["pr", "checkout", "1", "-R", SLUG]],
    ["repo delete", ["repo", "delete", SLUG]],
    ["auth token", ["auth", "token"]],
    [
      "list with a different limit",
      [
        ...buildArgs.list(SLUG).slice(0, 7),
        "500",
        ...buildArgs.list(SLUG).slice(8),
      ],
    ],
    [
      "list with a slug containing ..",
      ["pr", "list", "-R", "acme/..", ...buildArgs.list(SLUG).slice(4)],
    ],
    [
      "view with a newline",
      ["pr", "view", "1\n", "-R", SLUG, "--json", "number"],
    ],
    ["NUL", ["api", "user\0"]],
    ["not strings", ["api", 1]],
    ["empty", []],
    ["git push", ["push"]],
  ];
  for (const [name, args] of refused) {
    test(`refuses ${name}`, () => {
      assert.throws(() => assertAllowed(args));
    });
  }
});

describe("classify", () => {
  const table: [Parameters<typeof classify>[0], string][] = [
    [{ spawnError: { code: "ENOENT" } }, "gh_missing"],
    [{ timedOut: true, code: null }, "timeout"],
    [{ overflow: true }, "too_large"],
    [{ code: 4, stderr: "" }, "signed_out"],
    [
      {
        code: 1,
        stderr: "To get started with GitHub CLI, please run:  gh auth login",
      },
      "signed_out",
    ],
    [
      { code: 1, stderr: "You are not logged in to any GitHub hosts" },
      "signed_out",
    ],
    [
      {
        code: 1,
        stderr: "HTTP 401: Bad credentials (https://api.github.com/user)",
      },
      "signed_out",
    ],
    [
      { code: 1, stderr: "API rate limit exceeded for user ID 1" },
      "rate_limited",
    ],
    [
      {
        code: 1,
        stderr:
          "GraphQL: Could not resolve to a Repository with the name 'a/b'",
      },
      "no_access",
    ],
    [{ code: 1, stderr: "HTTP 404: Not Found" }, "no_access"],
    [
      { code: 1, stderr: "HTTP 403: Resource not accessible by integration" },
      "no_access",
    ],
    [{ code: 1, stderr: "SAML enforcement" }, "no_access"],
    [{ code: 1, stderr: "something else" }, "failed"],
  ];
  for (const [input, want] of table) {
    test(`${JSON.stringify(input)} is ${want}`, () => {
      assert.equal(classify(input), want);
    });
  }

  test("the failure line names the call, never the repository", () => {
    assert.equal(
      failureLog(buildArgs.log("acme-secret/plans", "123"), "no_access", 403),
      "[pulls] gh log: no_access (HTTP 403)"
    );
    assert.equal(
      failureLog(buildArgs.list("acme-secret/plans"), "failed"),
      "[pulls] gh list: failed"
    );
  });
});

describe("caps", () => {
  const buf = Buffer.from("0123456789");
  test("head keeps everything under the cap", () => {
    assert.deepEqual(capOutput(buf, { ...GH_LIMITS.diff, capBytes: 20 }), {
      ok: true,
      out: "0123456789",
      cut: false,
    });
  });
  test("head over the cap fails when asked", () => {
    assert.deepEqual(capOutput(buf, { ...GH_LIMITS.list, capBytes: 4 }), {
      ok: false,
      problem: "too_large",
    });
  });
  test("head over the cap keeps the start when not failing", () => {
    assert.deepEqual(capOutput(buf, { ...GH_LIMITS.diff, capBytes: 4 }), {
      ok: true,
      out: "0123",
      cut: true,
    });
  });
  test("tail keeps the end", () => {
    assert.deepEqual(capOutput(buf, { ...GH_LIMITS.log, capBytes: 4 }), {
      ok: true,
      out: "6789",
      cut: true,
    });
  });
});

describe("the recorded answers seam", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-pulls-gh-"));
  const dir = path.join(tmp, "gh");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(tmp, "outside.json"), '{"login":"outside"}');
  fs.writeFileSync(path.join(dir, "user.json"), '{"login":"octo-owner"}');
  fs.writeFileSync(path.join(dir, "big.txt"), "x".repeat(100_000));
  fs.symlinkSync(path.join(tmp, "outside.json"), path.join(dir, "link.json"));
  const write = (calls: unknown[]) =>
    fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({ calls }));
  const saved = process.env.AGENTOS_FAKE_GH_DIR;
  const log = console.log;
  before(() => {
    process.env.AGENTOS_FAKE_GH_DIR = dir;
    console.log = () => {};
  });
  after(() => {
    console.log = log;
    if (saved === undefined) delete process.env.AGENTOS_FAKE_GH_DIR;
    else process.env.AGENTOS_FAKE_GH_DIR = saved;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test("matches the exact args", async () => {
    write([{ args: ["api", "user"], out: "user.json" }]);
    assert.deepEqual(await runGh(buildArgs.viewer(), GH_LIMITS.viewer), {
      ok: true,
      out: '{"login":"octo-owner"}',
      cut: false,
    });
  });
  test("an unmatched call fails", async () => {
    write([{ args: ["api", "user"], out: "user.json" }]);
    assert.deepEqual(await runGh(buildArgs.list(SLUG), GH_LIMITS.list), {
      ok: false,
      problem: "failed",
    });
  });
  test("cannot accept a call the allowlist refuses", async () => {
    write([{ args: ["pr", "merge", "1", "-R", SLUG], out: "user.json" }]);
    await assert.rejects(
      runGh(["pr", "merge", "1", "-R", SLUG], GH_LIMITS.list)
    );
  });
  test("an out with a slash or .. is refused", async () => {
    for (const out of ["../outside.json", "sub/user.json", ".."]) {
      write([{ args: ["api", "user"], out }]);
      assert.deepEqual(await runGh(buildArgs.viewer(), GH_LIMITS.viewer), {
        ok: false,
        problem: "failed",
      });
    }
  });
  test("a symlink out of the folder is refused", async () => {
    write([{ args: ["api", "user"], out: "link.json" }]);
    assert.deepEqual(await runGh(buildArgs.viewer(), GH_LIMITS.viewer), {
      ok: false,
      problem: "failed",
    });
  });
  test("missing, timeout, and a gh error code", async () => {
    write([
      { args: ["api", "user"], missing: true },
      { args: buildArgs.list(SLUG), timeout: true },
      {
        args: buildArgs.view(SLUG, 1),
        code: 1,
        stderr: "API rate limit exceeded",
      },
      { args: buildArgs.view(SLUG, 2), code: 4 },
    ]);
    assert.deepEqual(await runGh(buildArgs.viewer(), GH_LIMITS.viewer), {
      ok: false,
      problem: "gh_missing",
    });
    assert.deepEqual(await runGh(buildArgs.list(SLUG), GH_LIMITS.list), {
      ok: false,
      problem: "timeout",
    });
    assert.deepEqual(await runGh(buildArgs.view(SLUG, 1), GH_LIMITS.view), {
      ok: false,
      problem: "rate_limited",
    });
    assert.deepEqual(await runGh(buildArgs.view(SLUG, 2), GH_LIMITS.view), {
      ok: false,
      problem: "signed_out",
    });
  });
  test("the same caps as a real call", async () => {
    write([
      { args: ["api", "user"], out: "big.txt" },
      { args: buildArgs.log(SLUG, "9"), out: "big.txt" },
    ]);
    assert.deepEqual(await runGh(buildArgs.viewer(), GH_LIMITS.viewer), {
      ok: false,
      problem: "too_large",
    });
    const tail = await runGh(buildArgs.log(SLUG, "9"), {
      ...GH_LIMITS.log,
      capBytes: 10,
    });
    assert.deepEqual(tail, { ok: true, out: "x".repeat(10), cut: true });
  });
  test("a relative folder reads nothing", async () => {
    process.env.AGENTOS_FAKE_GH_DIR = "gh";
    try {
      assert.deepEqual(await runGh(buildArgs.viewer(), GH_LIMITS.viewer), {
        ok: false,
        problem: "failed",
      });
    } finally {
      process.env.AGENTOS_FAKE_GH_DIR = dir;
    }
  });
});

describe("the real runner, against a stand-in gh on PATH", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-pulls-ghbin-"));
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  // Prints what PULLS_FAKE_MODE says, so each case drives it
  fs.writeFileSync(
    path.join(bin, "gh"),
    `#!/usr/bin/env node
const mode = process.env.PULLS_FAKE_MODE;
if (mode === "args") { process.stdout.write(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), tty: process.env.GH_FORCE_TTY ?? null, prompt: process.env.GH_PROMPT_DISABLED })); }
else if (mode === "hang") { setTimeout(() => {}, 60000); }
else if (mode === "flood") { const s = "y".repeat(65536); const w = () => { while (process.stdout.write(s)); process.stdout.once("drain", w); }; w(); }
else if (mode === "signed-out") { process.stderr.write("You are not logged in to any GitHub hosts. To log in, run: gh auth login"); process.exit(4); }
else if (mode === "grandchild") { require("child_process").spawn("sleep", ["5"], { stdio: ["ignore", "inherit", "inherit"] }); setTimeout(() => {}, 60000); }
else if (mode === "not-found") { process.stderr.write("GraphQL: Could not resolve to a Repository with the name 'acme-secret/merger-plans-2027'. (HTTP 404)"); process.exit(1); }
else if (mode === "tail") { for (let i = 0; i < 5000; i++) process.stdout.write("line " + i + "\\n"); }
`,
    { mode: 0o755 }
  );
  const saved = {
    PATH: process.env.PATH,
    FAKE: process.env.AGENTOS_FAKE_GH_DIR,
  };
  const err = console.error;
  before(() => {
    delete process.env.AGENTOS_FAKE_GH_DIR;
    process.env.PATH = `${bin}:${saved.PATH}`;
    console.error = () => {};
  });
  after(() => {
    console.error = err;
    process.env.PATH = saved.PATH;
    delete process.env.PULLS_FAKE_MODE;
    if (saved.FAKE !== undefined) process.env.AGENTOS_FAKE_GH_DIR = saved.FAKE;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test("starts gh with the args, no shell, in the home folder, prompts off", async () => {
    process.env.PULLS_FAKE_MODE = "args";
    const r = await runGh(buildArgs.list(SLUG), GH_LIMITS.list);
    assert.equal(r.ok, true);
    const got = JSON.parse((r as { out: string }).out);
    assert.deepEqual(got.args, buildArgs.list(SLUG));
    assert.equal(fs.realpathSync(got.cwd), fs.realpathSync(os.homedir()));
    assert.equal(got.tty, null);
    assert.equal(got.prompt, "1");
  });
  test("a hung gh is killed at the time limit", async () => {
    process.env.PULLS_FAKE_MODE = "hang";
    const t = Date.now();
    const r = await runGh(buildArgs.viewer(), {
      ...GH_LIMITS.viewer,
      timeoutMs: 300,
    });
    assert.deepEqual(r, { ok: false, problem: "timeout" });
    assert.ok(Date.now() - t < 5000);
  });
  test("a gh that leaves a child holding its output still ends at the time limit", async () => {
    process.env.PULLS_FAKE_MODE = "grandchild";
    const t = Date.now();
    const r = await runGh(buildArgs.viewer(), {
      ...GH_LIMITS.viewer,
      timeoutMs: 400,
    });
    assert.deepEqual(r, { ok: false, problem: "timeout" });
    assert.ok(Date.now() - t < 2500, `took ${Date.now() - t}ms`);
  });
  test("a failed call logs its kind and problem, never the repository", async () => {
    process.env.PULLS_FAKE_MODE = "not-found";
    const logged: string[] = [];
    console.error = (...a: unknown[]) => void logged.push(a.join(" "));
    try {
      const r = await runGh(
        buildArgs.checkRuns("acme-secret/merger-plans-2027", SHA),
        GH_LIMITS.checkRuns
      );
      assert.equal(r.ok, false);
      await runGh(
        buildArgs.threads("acme-secret/merger-plans-2027", 3),
        GH_LIMITS.threads
      );
    } finally {
      console.error = () => {};
    }
    assert.equal(logged.length, 2);
    for (const line of logged) {
      assert.ok(!/merger|acme-secret|0123456789abcdef/.test(line), line);
    }
    assert.match(logged[0], /^\[pulls\] gh checkRuns: no_access \(HTTP 404\)$/);
    assert.match(logged[1], /^\[pulls\] gh threads: no_access \(HTTP 404\)$/);
  });
  test("an endless answer is stopped at the cap", async () => {
    process.env.PULLS_FAKE_MODE = "flood";
    assert.deepEqual(await runGh(buildArgs.viewer(), GH_LIMITS.viewer), {
      ok: false,
      problem: "too_large",
    });
    const diff = await runGh(buildArgs.diff(SLUG, 1), {
      ...GH_LIMITS.diff,
      capBytes: 100_000,
    });
    assert.equal(diff.ok, true);
    assert.equal((diff as { out: string }).out.length, 100_000);
    assert.equal((diff as { cut: boolean }).cut, true);
  });
  test("a log keeps its last bytes", async () => {
    process.env.PULLS_FAKE_MODE = "tail";
    const r = await runGh(buildArgs.log(SLUG, "1"), {
      ...GH_LIMITS.log,
      capBytes: 1000,
    });
    assert.equal(r.ok, true);
    const out = (r as { out: string }).out;
    assert.equal(Buffer.byteLength(out), 1000);
    assert.ok(out.endsWith("line 4999\n"));
  });
  test("signed out is read from the exit code", async () => {
    process.env.PULLS_FAKE_MODE = "signed-out";
    assert.deepEqual(await runGh(buildArgs.viewer(), GH_LIMITS.viewer), {
      ok: false,
      problem: "signed_out",
    });
  });
  test("no gh on PATH is gh_missing", async () => {
    process.env.PATH = tmp;
    try {
      assert.deepEqual(await runGh(buildArgs.viewer(), GH_LIMITS.viewer), {
        ok: false,
        problem: "gh_missing",
      });
    } finally {
      process.env.PATH = `${bin}:${saved.PATH}`;
    }
  });
});

describe("the read allowlist never lets gh api carry fields", () => {
  const S = "acme-labs/harbor";
  const J = `repos/${S}/actions/jobs/1234567890123456789`;
  test("an api call with a field is refused, whatever the path", () => {
    for (const args of [
      ["api", `${J}/rerun`, "-f", "enable_debug_logging=false"],
      ["api", `${J}/logs`, "-f", "a=b"],
      ["api", `${J}/logs`, "-F", "a=b"],
      ["api", `${J}/logs`, "--field", "a=b"],
      ["api", `${J}/logs`, "--raw-field=a=b"],
      ["api", `${J}/logs`, "-fa=b"],
      ["api", "user", "-f", "a=b"],
      ["pr", "view", "7", "-R", S, "-f", "a=b"],
    ])
      assert.throws(() => assertAllowed(args), /refused/, args.join(" "));
  });
  test("every api read is its path alone, or one of the two GraphQL reads", () => {
    const sha = "a".repeat(40);
    const lists = [
      buildArgs.viewer(),
      buildArgs.checkRuns(S, sha),
      buildArgs.log(S, "1"),
      buildArgs.log(S, "12345678901234567890"),
      buildArgs.threads(S, 7),
      buildArgs.repo(S, "main"),
    ];
    for (const a of lists) {
      assert.equal(a[0], "api");
      if (a[1] === "graphql") continue;
      assert.equal(a.length, 2, a.join(" "));
    }
  });
});
