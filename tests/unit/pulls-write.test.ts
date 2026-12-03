import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  assertAllowed,
  buildArgs,
  callKind,
  REPO_QUERY,
  runGh,
  runGhWrite,
  GH_LIMITS,
} from "../../lib/pulls/gh";
import {
  assertWriteAllowed,
  buildWriteArgs,
  classifyWrite,
  WRITE_LIMITS,
} from "../../lib/pulls/gh-write";
import { parseRepoSettings } from "../../lib/pulls/parse";
import { isBranchName } from "../../lib/pulls/slug";

const SLUG = "acme-labs/harbor";
const SHA = "0123456789abcdef0123456789abcdef01234567";

describe("isBranchName", () => {
  for (const ok of [
    "main",
    "duo/closed-layout",
    "release-1.2",
    "a",
    "feat/x+y_z",
    "v1.0.0",
    "a".repeat(255),
  ]) {
    test(`takes ${ok.slice(0, 30)}`, () =>
      assert.equal(isBranchName(ok), true));
  }
  for (const bad of [
    "",
    "-x",
    "--admin",
    ".hidden",
    "/lead",
    "a..b",
    "a//b",
    "a@{1}",
    "end/",
    "end.",
    "x.lock",
    "x.lock/y",
    "has space",
    "semi;colon",
    "a\nb",
    "a\0b",
    "back\\slash",
    "q?",
    "a~1",
    "a^",
    "colon:x",
    "star*",
    "<b>",
    "a".repeat(256),
    "‮main",
  ]) {
    test(`refuses ${JSON.stringify(bad).slice(0, 30)}`, () =>
      assert.equal(isBranchName(bad), false));
  }
  test("refuses what isn't a string", () => {
    for (const v of [null, undefined, 1, ["main"], { a: 1 }])
      assert.equal(isBranchName(v), false);
  });
});

describe("buildWriteArgs", () => {
  test("approve is the REST reviews call pinned to the commit", () => {
    assert.deepEqual(buildWriteArgs.approve(SLUG, 401, SHA), [
      "api",
      "--method",
      "POST",
      `repos/${SLUG}/pulls/401/reviews`,
      "-f",
      `commit_id=${SHA}`,
      "-f",
      "event=APPROVE",
    ]);
  });
  for (const method of ["squash", "merge", "rebase"] as const) {
    test(`merge with ${method}, with and without deleting the branch`, () => {
      const base = [
        "pr",
        "merge",
        "401",
        "-R",
        SLUG,
        `--${method}`,
        "--match-head-commit",
        SHA,
      ];
      assert.deepEqual(
        buildWriteArgs.merge(SLUG, 401, SHA, method, false),
        base
      );
      assert.deepEqual(buildWriteArgs.merge(SLUG, 401, SHA, method, true), [
        ...base,
        "--delete-branch",
      ]);
    });
  }
  test("throws on a bad slug, number, commit or method", () => {
    const bad: (() => unknown)[] = [
      () => buildWriteArgs.approve("-R/x", 1, SHA),
      () => buildWriteArgs.approve("acme/..", 1, SHA),
      () => buildWriteArgs.approve(SLUG, 0, SHA),
      () => buildWriteArgs.approve(SLUG, 1.5, SHA),
      () => buildWriteArgs.approve(SLUG, 1_000_000_000, SHA),
      () => buildWriteArgs.approve(SLUG, 1, SHA.slice(1)),
      () => buildWriteArgs.approve(SLUG, 1, SHA.toUpperCase()),
      () => buildWriteArgs.approve(SLUG, 1, `${SHA.slice(1)}g`),
      () => buildWriteArgs.approve(SLUG, 1, `${SHA}0`),
      () => buildWriteArgs.merge(SLUG, 1, SHA, "admin" as "merge", false),
      () => buildWriteArgs.merge(SLUG, 1, SHA, "--admin" as "merge", false),
      () => buildWriteArgs.merge("a/b/c", 1, SHA, "squash", false),
    ];
    for (const f of bad) assert.throws(f);
  });
});

describe("the write allowlist", () => {
  const built = [
    buildWriteArgs.approve(SLUG, 401, SHA),
    buildWriteArgs.merge(SLUG, 401, SHA, "squash", false),
    buildWriteArgs.merge(SLUG, 401, SHA, "merge", true),
    buildWriteArgs.merge(SLUG, 7, SHA, "rebase", false),
  ];
  test("takes each built list", () => {
    for (const a of built) assert.doesNotThrow(() => assertWriteAllowed(a));
  });
  test("refuses each built list with any one element changed, removed or added", () => {
    for (const a of built) {
      for (let i = 0; i < a.length; i++) {
        const changed = [...a];
        changed[i] = `${changed[i]} `;
        assert.throws(() => assertWriteAllowed(changed), `change ${i}`);
        const removed = a.filter((_, k) => k !== i);
        // Removing --delete-branch is the other allowed shape
        if (a[i] !== "--delete-branch")
          assert.throws(() => assertWriteAllowed(removed), `remove ${i}`);
        for (const extra of [
          "--admin",
          "--auto",
          "--input",
          "-",
          "-H",
          "-X",
          "--delete-branch",
        ]) {
          const added = [...a.slice(0, i), extra, ...a.slice(i)];
          // Adding --delete-branch at the end of a merge without it is the
          // other allowed shape
          if (
            extra === "--delete-branch" &&
            a[0] === "pr" &&
            a.length === 8 &&
            i === 8
          )
            continue;
          assert.throws(
            () => assertWriteAllowed(added),
            `add ${extra} at ${i}`
          );
        }
      }
    }
  });
  test("refuses dangerous flags appended or swapped in", () => {
    const merge = buildWriteArgs.merge(SLUG, 401, SHA, "squash", false);
    const approve = buildWriteArgs.approve(SLUG, 401, SHA);
    const cases: string[][] = [
      [...merge, "--admin"],
      [...merge, "--auto"],
      [...merge.slice(0, 7), "--body", "x"],
      [...approve.slice(0, 7), "--input"],
      [...approve.slice(0, 6), "-F", "commit_id=@f"],
      ["api", "-X", "PUT", ...approve.slice(3)],
      ["api", "--method", "PUT", ...approve.slice(3)],
      ["api", "--method", "DELETE", ...approve.slice(3)],
      ["api", "--method=POST", "POST", ...approve.slice(3)],
      [...merge.slice(0, 5), "--admin", ...merge.slice(6)],
      [...approve.slice(0, 7), "event=REQUEST_CHANGES"],
      [...approve.slice(0, 7), "event=COMMENT"],
      [...approve.slice(0, 5), `commit_id=${SHA}`, "-F", "event=APPROVE"],
      [
        ...approve.slice(0, 3),
        `repos/${SLUG}/pulls/401/comments`,
        ...approve.slice(4),
      ],
      [
        ...approve.slice(0, 3),
        `repos/${SLUG}/pulls/401/merge`,
        ...approve.slice(4),
      ],
      ["pr", "close", ...merge.slice(2)],
      ["pr", "review", ...merge.slice(2)],
    ];
    for (const c of cases)
      assert.throws(() => assertWriteAllowed(c), c.join(" "));
  });
  test("refuses a long commit, an odd method, a slug starting with -, NUL and new lines", () => {
    const cases: unknown[][] = [
      [
        "pr",
        "merge",
        "1",
        "-R",
        SLUG,
        "--squash",
        "--match-head-commit",
        `${SHA}0`,
      ],
      ["pr", "merge", "1", "-R", SLUG, "--admin", "--match-head-commit", SHA],
      [
        "pr",
        "merge",
        "1",
        "-R",
        "-x/harbor",
        "--squash",
        "--match-head-commit",
        SHA,
      ],
      [
        "pr",
        "merge",
        "1",
        "-R",
        SLUG,
        "--squash",
        "--match-head-commit",
        `${SHA.slice(0, 39)}\0`,
      ],
      [
        "pr",
        "merge",
        "1\n",
        "-R",
        SLUG,
        "--squash",
        "--match-head-commit",
        SHA,
      ],
      [
        "api",
        "--method",
        "POST",
        `repos/-x/y/pulls/1/reviews`,
        "-f",
        `commit_id=${SHA}`,
        "-f",
        "event=APPROVE",
      ],
      [
        "api",
        "--method",
        "POST",
        `repos/${SLUG}/pulls/01/reviews`,
        "-f",
        `commit_id=${SHA}`,
        "-f",
        "event=APPROVE",
      ],
      [
        "api",
        "--method",
        "POST",
        `repos/${SLUG}/pulls/1/reviews`,
        "-f",
        `commit_id=${SHA}\n`,
        "-f",
        "event=APPROVE",
      ],
      [
        "api",
        "--method",
        "POST",
        `repos/${SLUG}/../x/pulls/1/reviews`,
        "-f",
        `commit_id=${SHA}`,
        "-f",
        "event=APPROVE",
      ],
      [
        "api",
        "--method",
        "POST",
        `repos/${SLUG}/pulls/1/reviews`,
        "-f",
        `commit_id=${SHA}`,
        "-f",
        1,
      ],
      [],
      "pr merge".split(" "),
    ];
    for (const c of cases)
      assert.throws(() => assertWriteAllowed(c), String(c));
  });
  test("refuses every read shape", () => {
    for (const a of [
      buildArgs.viewer(),
      buildArgs.list(SLUG),
      buildArgs.view(SLUG, 1),
      buildArgs.threads(SLUG, 1),
      buildArgs.repo(SLUG, "main"),
      buildArgs.diff(SLUG, 1),
      buildArgs.checkRuns(SLUG, SHA),
      buildArgs.log(SLUG, "123"),
    ])
      assert.throws(() => assertWriteAllowed(a), a.join(" "));
  });
  test("the read allowlist refuses every write shape", () => {
    for (const a of built) assert.throws(() => assertAllowed(a), a.join(" "));
  });
});

describe("the repository read", () => {
  test("is a read shape only byte for byte", () => {
    const a = buildArgs.repo(SLUG, "main");
    assert.deepEqual(a, [
      "api",
      "graphql",
      "-f",
      `query=${REPO_QUERY}`,
      "-f",
      "owner=acme-labs",
      "-f",
      "name=harbor",
      "-f",
      "base=main",
    ]);
    assert.doesNotThrow(() => assertAllowed(a));
    assert.doesNotThrow(() =>
      assertAllowed(buildArgs.repo(SLUG, "release/1.2"))
    );
    assert.ok(!/mutation/.test(REPO_QUERY));
    assert.match(REPO_QUERY, /^query\(/);
    const swapped = [...a];
    swapped[3] = `query=mutation{x}`;
    assert.throws(() => assertAllowed(swapped));
    const typed = [...a];
    typed[8] = "-F";
    assert.throws(() => assertAllowed(typed));
    for (const base of ["-x", "a..b", "x.lock", "a b", ""]) {
      const odd = [...a];
      odd[9] = `base=${base}`;
      assert.throws(() => assertAllowed(odd), base);
    }
  });
  test("a base that isn't a branch name throws when built", () => {
    for (const base of ["-x", "--admin", "a..b", "", "a\nb"])
      assert.throws(() => buildArgs.repo(SLUG, base));
  });
  test("call kinds name the call, never the repository", () => {
    assert.equal(callKind(buildArgs.repo(SLUG, "main")), "repo");
    assert.equal(callKind(buildArgs.threads(SLUG, 1)), "threads");
    assert.equal(callKind(buildWriteArgs.approve(SLUG, 1, SHA)), "approve");
    assert.equal(
      callKind(buildWriteArgs.merge(SLUG, 1, SHA, "squash", false)),
      "merge"
    );
  });
  test("parseRepoSettings", () => {
    const repo = (over: Record<string, unknown> = {}) => ({
      data: {
        repository: {
          viewerPermission: "WRITE",
          mergeCommitAllowed: true,
          squashMergeAllowed: true,
          rebaseMergeAllowed: false,
          deleteBranchOnMerge: false,
          mergeQueue: null,
          ...over,
        },
      },
    });
    assert.deepEqual(parseRepoSettings(repo()), {
      methods: ["squash", "merge"],
      deleteOnMerge: false,
      queue: false,
      permission: "write",
    });
    assert.equal(
      parseRepoSettings(repo({ mergeQueue: { id: "MQ_1" } }))?.queue,
      true
    );
    assert.equal(
      parseRepoSettings(repo({ viewerPermission: "READ" }))?.permission,
      "read"
    );
    assert.equal(
      parseRepoSettings(repo({ viewerPermission: "TRIAGE" }))?.permission,
      "read"
    );
    assert.equal(
      parseRepoSettings(repo({ viewerPermission: "ADMIN" }))?.permission,
      "write"
    );
    assert.equal(
      parseRepoSettings(repo({ viewerPermission: null }))?.permission,
      "unknown"
    );
    assert.deepEqual(
      parseRepoSettings(
        repo({
          mergeCommitAllowed: false,
          squashMergeAllowed: false,
          rebaseMergeAllowed: true,
        })
      )?.methods,
      ["rebase"]
    );
    for (const bad of [
      null,
      {},
      { data: null },
      { data: { repository: null } },
      repo({ squashMergeAllowed: "yes" }),
      repo({ deleteBranchOnMerge: 1 }),
      repo({ mergeQueue: "x" }),
      repo({ mergeQueue: undefined }),
    ])
      assert.equal(parseRepoSettings(bad), null, JSON.stringify(bad));
  });
});

describe("classifyWrite", () => {
  const table: [Parameters<typeof classifyWrite>[0], string][] = [
    [{ spawnError: { code: "ENOENT" } }, "gh_missing"],
    [{ timedOut: true }, "timeout"],
    [{ code: 4, stderr: "" }, "signed_out"],
    [{ code: 1, stderr: "HTTP 401: Bad credentials" }, "signed_out"],
    [
      {
        code: 1,
        stderr: "HTTP 403: API rate limit exceeded for user ID 1.",
      },
      "rate_limited",
    ],
    [
      {
        code: 1,
        stderr: "gh: Unprocessable Entity (HTTP 422)",
        stdout:
          '{"message":"Unprocessable Entity","errors":["Can not approve your own pull request"]}',
      },
      "own_pull",
    ],
    [
      {
        code: 1,
        stderr:
          "GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)",
      },
      "head_moved",
    ],
    [
      { code: 1, stderr: "GraphQL: The merge queue is required (enqueue)" },
      "merge_queue",
    ],
    [
      {
        code: 1,
        stderr: "GraphQL: Pull request is still a draft (mergePullRequest)",
      },
      "draft",
    ],
    [{ code: 1, stderr: "Pull request #1 was already merged" }, "not_open"],
    [
      {
        code: 1,
        stderr:
          "X Pull request acme-labs/harbor#406 is not mergeable: the base branch policy prohibits the merge.",
      },
      "rules",
    ],
    [
      {
        code: 1,
        stderr: 'GraphQL: Required status check "build" is expected.',
      },
      "rules",
    ],
    [
      {
        code: 1,
        stderr:
          "X Pull request acme-labs/harbor#405 is not mergeable: the merge commit cannot be cleanly created.",
      },
      "not_mergeable",
    ],
    [
      {
        code: 1,
        stderr:
          "GraphQL: harbor-owner does not have the correct permissions to execute `MergePullRequest` (mergePullRequest)",
      },
      "no_permission",
    ],
    [
      {
        code: 1,
        stderr: "gh: Resource not accessible by integration (HTTP 403)",
      },
      "no_permission",
    ],
    [{ code: 1, stderr: "something new" }, "failed"],
    [{ code: 1 }, "failed"],
  ];
  for (const [input, want] of table) {
    test(`${JSON.stringify(input).slice(0, 80)} is ${want}`, () => {
      assert.equal(classifyWrite(input), want);
    });
  }
});

describe("runGhWrite through the seam", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-pulls-write-"));
  const approve = buildWriteArgs.approve(SLUG, 401, SHA);
  const merge = buildWriteArgs.merge(SLUG, 405, SHA, "squash", false);
  const saved = process.env.AGENTOS_FAKE_GH_DIR;
  before(() => {
    fs.writeFileSync(
      path.join(tmp, "index.json"),
      JSON.stringify({
        calls: [
          { args: approve },
          {
            args: merge,
            code: 1,
            stderr:
              "X Pull request acme-labs/harbor#405 is not mergeable: the merge commit cannot be cleanly created.",
          },
        ],
      })
    );
    process.env.AGENTOS_FAKE_GH_DIR = tmp;
  });
  after(() => {
    if (saved === undefined) delete process.env.AGENTOS_FAKE_GH_DIR;
    else process.env.AGENTOS_FAKE_GH_DIR = saved;
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const lines = () =>
    fs.existsSync(path.join(tmp, "writes.jsonl"))
      ? fs
          .readFileSync(path.join(tmp, "writes.jsonl"), "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l))
      : [];

  test("records exactly what would have been sent, and answers from the index", async () => {
    const r = await runGhWrite(approve, WRITE_LIMITS.approve);
    assert.deepEqual(r, { ok: true, out: "" });
    const m = await runGhWrite(merge, WRITE_LIMITS.merge);
    assert.deepEqual(m, { ok: false, problem: "not_mergeable" });
    const got = lines();
    assert.equal(got.length, 2);
    assert.deepEqual(got[0].args, approve);
    assert.deepEqual(got[1].args, merge);
    assert.equal(
      fs.statSync(path.join(tmp, "writes.jsonl")).mode & 0o777,
      0o600
    );
  });
  test("a refused list is never recorded", async () => {
    const before = lines().length;
    await assert.rejects(() =>
      runGhWrite([...merge, "--admin"], WRITE_LIMITS.merge)
    );
    await assert.rejects(() =>
      runGhWrite(buildArgs.view(SLUG, 1), WRITE_LIMITS.merge)
    );
    assert.equal(lines().length, before);
  });
  test("runGh never takes a write", async () => {
    const before = lines().length;
    await assert.rejects(() => runGh(approve, GH_LIMITS.view));
    await assert.rejects(() => runGh(merge, GH_LIMITS.view));
    assert.equal(lines().length, before);
  });
  test("an unmatched write is failed, but still recorded", async () => {
    const other = buildWriteArgs.approve(SLUG, 999, SHA);
    const r = await runGhWrite(other, WRITE_LIMITS.approve);
    assert.deepEqual(r, { ok: false, problem: "failed" });
    assert.deepEqual(lines().at(-1).args, other);
  });
});

describe("runGhWrite against a stand-in gh on PATH", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-pulls-wbin-"));
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(
    path.join(bin, "gh"),
    `#!/usr/bin/env node
const mode = process.env.PULLS_FAKE_MODE;
if (mode === "args") { process.stdout.write(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), prompt: process.env.GH_PROMPT_DISABLED, repo: process.env.GH_REPO ?? null })); }
else if (mode === "hang") { setTimeout(() => {}, 60000); }
else if (mode === "own") { process.stdout.write('{"message":"Unprocessable Entity","errors":["Can not approve your own pull request"]}'); process.stderr.write("gh: Unprocessable Entity (HTTP 422)"); process.exit(1); }
else if (mode === "flood") { process.stdout.write("y".repeat(200000)); }
`,
    { mode: 0o755 }
  );
  const saved = {
    PATH: process.env.PATH,
    FAKE: process.env.AGENTOS_FAKE_GH_DIR,
    REPO: process.env.GH_REPO,
  };
  before(() => {
    delete process.env.AGENTOS_FAKE_GH_DIR;
    process.env.PATH = `${bin}:${saved.PATH}`;
    process.env.GH_REPO = "someone/else";
  });
  after(() => {
    process.env.PATH = saved.PATH;
    delete process.env.PULLS_FAKE_MODE;
    if (saved.FAKE !== undefined) process.env.AGENTOS_FAKE_GH_DIR = saved.FAKE;
    if (saved.REPO === undefined) delete process.env.GH_REPO;
    else process.env.GH_REPO = saved.REPO;
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  test("starts gh with the args, no shell, in the home folder, prompts off, no GH_REPO", async () => {
    process.env.PULLS_FAKE_MODE = "args";
    const args = buildWriteArgs.merge(SLUG, 401, SHA, "squash", true);
    const r = await runGhWrite(args, WRITE_LIMITS.merge);
    assert.equal(r.ok, true);
    const got = JSON.parse((r as { out: string }).out);
    assert.deepEqual(got.args, args);
    assert.equal(fs.realpathSync(got.cwd), fs.realpathSync(os.homedir()));
    assert.equal(got.prompt, "1");
    assert.equal(got.repo, null);
  });
  test("GitHub's REST error on stdout is read, never returned", async () => {
    process.env.PULLS_FAKE_MODE = "own";
    const r = await runGhWrite(
      buildWriteArgs.approve(SLUG, 401, SHA),
      WRITE_LIMITS.approve
    );
    assert.equal(r.ok, false);
    assert.equal((r as { problem: string }).problem, "own_pull");
    assert.ok(!JSON.stringify(r).includes("Unprocessable"));
  });
  test("a long answer is cut, not failed", async () => {
    process.env.PULLS_FAKE_MODE = "flood";
    const r = await runGhWrite(
      buildWriteArgs.approve(SLUG, 401, SHA),
      WRITE_LIMITS.approve
    );
    assert.equal(r.ok, true);
    assert.equal((r as { out: string }).out.length, 64 * 1024);
  });
  test("a hung gh is killed at the time limit, and the next write may run", async () => {
    process.env.PULLS_FAKE_MODE = "hang";
    const r = await runGhWrite(buildWriteArgs.approve(SLUG, 401, SHA), {
      ...WRITE_LIMITS.approve,
      timeoutMs: 200,
    });
    assert.deepEqual(r, { ok: false, problem: "timeout" });
    process.env.PULLS_FAKE_MODE = "args";
    const next = await runGhWrite(
      buildWriteArgs.approve(SLUG, 401, SHA),
      WRITE_LIMITS.approve
    );
    assert.equal(next.ok, true);
  });
  test("two at once: the second is refused", async () => {
    process.env.PULLS_FAKE_MODE = "hang";
    const first = runGhWrite(buildWriteArgs.approve(SLUG, 401, SHA), {
      ...WRITE_LIMITS.approve,
      timeoutMs: 300,
    });
    await assert.rejects(() =>
      runGhWrite(buildWriteArgs.approve(SLUG, 402, SHA), WRITE_LIMITS.approve)
    );
    assert.equal((await first).ok, false);
  });
});
