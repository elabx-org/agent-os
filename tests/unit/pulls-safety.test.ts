import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  FLAG_DEFAULTS,
  FLAG_LABELS,
  FLAG_NAMES,
  TICKER_FLAGS,
} from "../../lib/flag-names";

const ROOT = path.join(__dirname, "../..");
const DIRS = ["lib/pulls", "app/api/pulls", "components/Pulls"];

function files(dir: string, ext = /\.(ts|tsx)$/): string[] {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) return [];
  const out: string[] = [];
  for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== "node_modules" && !e.name.startsWith("."))
        out.push(...files(rel, ext));
    } else if (ext.test(e.name)) out.push(rel);
  }
  return out;
}

const all = DIRS.flatMap((d) => files(d));
const text = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8");

/** Everything that could reach a write: the app's code, not its tests */
const CODE = [
  ...["lib", "app", "components", "data", "stores", "hooks"].flatMap((d) =>
    files(d)
  ),
  ...files("scripts", /\.(ts|tsx|js|mjs|cjs)$/),
  "server.ts",
].filter((f) => fs.existsSync(path.join(ROOT, f)));

/** The only writes, and the only files allowed to name them */
const GH_WRITE = "lib/pulls/gh-write.ts";
const WRITE = "lib/pulls/write.ts";
const POST_ROUTES = [
  "app/api/pulls/approve/route.ts",
  "app/api/pulls/merge/route.ts",
];
/** Reply, resolve and reopen on a review thread: a write with a longer body */
const THREAD_ROUTES = ["app/api/pulls/thread/route.ts"];
/** The owner's auto-fix switch: a POST that writes nothing to GitHub */
const SWITCH_ROUTES = ["app/api/pulls/autofix/route.ts"];
/** "Run checks on <machine>": a POST that writes nothing to GitHub */
const RUN_ROUTES = ["app/api/pulls/run-checks/route.ts"];
/** The one file that renders GitHub's text as markdown, through the app's own safe renderer */
const MARKDOWN_OK = "components/Pulls/PullThreads.tsx";
/** The three review thread mutations, named only in gh-write.ts */
const MUTATIONS = [
  "addPullRequestReviewThreadReply",
  "resolveReviewThread",
  "unresolveReviewThread",
];

describe("Pull requests writes to GitHub only in its few fixed ways, and runs no markup", () => {
  test("the files are there", () => {
    for (const f of [
      "lib/pulls/gh.ts",
      GH_WRITE,
      WRITE,
      "app/api/pulls/route.ts",
      "app/api/pulls/sheet/route.ts",
      ...POST_ROUTES,
      ...THREAD_ROUTES,
      ...RUN_ROUTES,
    ])
      assert.ok(all.includes(f), f);
  });

  for (const f of all) {
    test(f, () => {
      const s = text(f);
      for (const bad of [
        "dangerouslySetInnerHTML",
        "<img",
        "<iframe",
        "innerHTML",
        "agentosNative",
        "shell: true",
        "execSync",
      ]) {
        assert.ok(!s.includes(bad), `${f} has ${bad}`);
      }
      // Only the threads' comments, and only through the app's renderer
      // (components/Markdown.tsx: raw HTML stays text, images are links)
      const md = [...s.matchAll(/from ["']([^"']*markdown[^"']*)["']/gi)].map(
        (m) => m[1]
      );
      assert.deepEqual(
        md,
        f === MARKDOWN_OK ? ["@/components/Markdown"] : [],
        "no markdown"
      );
      assert.doesNotMatch(
        s,
        /from ["'](?:@\/lib|\.\.(?:\/\.\.)*(?:\/lib)?)\/(?:pr|github)["']/,
        "no import of lib/pr.ts or lib/github.ts"
      );
      for (const sub of [
        "review",
        "comment",
        "create",
        "close",
        "edit",
        "ready",
        "reopen",
        "checkout",
        "lock",
        "unlock",
        "update-branch",
      ]) {
        assert.doesNotMatch(
          s,
          new RegExp(`"pr",\\s*"${sub}"`),
          `${f} builds gh pr ${sub}`
        );
      }
      if (f !== GH_WRITE)
        assert.doesNotMatch(s, /"pr",\s*"merge"/, `${f} builds gh pr merge`);
      assert.doesNotMatch(s, /"auth",\s*"/, `${f} runs gh auth`);
      if (f !== GH_WRITE)
        assert.doesNotMatch(s, /\bmutation\b/, `${f} has a GraphQL mutation`);
      if (f.startsWith("lib/pulls/"))
        assert.doesNotMatch(s, /"(?:PUT|PATCH|DELETE)"/, `${f} names a method`);
      if (f !== "lib/pulls/gh.ts" && f !== GH_WRITE) {
        // gh.ts names them only to refuse them; gh-write.ts has the one POST
        assert.ok(!s.includes('"-X"') && !s.includes('"--method"'), f);
      }
      if (f !== "lib/pulls/gh.ts")
        assert.ok(!/\bspawn\(/.test(s), `${f} starts a program`);
      if (!["lib/pulls/gh.ts", "lib/pulls/remote.ts"].includes(f)) {
        assert.ok(!/child_process/.test(s), `${f} imports child_process`);
      }
    });
  }

  test("gh-write.ts has exactly one POST, the reviews call, and no auto or admin in a list", () => {
    const s = text(GH_WRITE);
    assert.equal(s.match(/"--method",\s*"POST"/g)?.length, 1);
    assert.equal(s.match(/"pr",\s*"merge"/g)?.length, 1);
    assert.match(s, /`repos\/\$\{slug\}\/pulls\/\$\{n\}\/reviews`/);
    assert.match(s, /"event=APPROVE"/);
    // The one review event: never changes requested, a comment or a dismissal
    assert.deepEqual(s.match(/event=\w*/g), ["event=APPROVE"]);
    for (const f of all)
      assert.ok(
        !/REQUEST_CHANGES|"COMMENT"|event=COMMENT|dismissals/.test(text(f)),
        f
      );
    assert.match(s, /"--match-head-commit"/);
    // Named only in the refused set
    const lists = s.slice(
      s.indexOf("export const buildWriteArgs"),
      s.indexOf("const REFUSED")
    );
    for (const flag of ["--admin", "--auto", "-F", "--body", "--input"])
      assert.ok(!lists.includes(`"${flag}"`), flag);
  });

  test("gh-write.ts holds exactly the three review thread mutations, and nothing else does", () => {
    const s = text(GH_WRITE);
    const named = [...s.matchAll(/\bmutation\([^)]*\)\{(\w+)\(/g)].map(
      (m) => m[1]
    );
    assert.deepEqual(named.sort(), [...MUTATIONS].sort());
    assert.equal(s.match(/\bmutation\b/g)?.length, 3);
    for (const f of CODE) {
      if (f === GH_WRITE) continue;
      for (const m of MUTATIONS)
        assert.ok(!text(f).includes(`${m}(`), `${f} names ${m}`);
    }
  });

  test("the read side builds only reads: its builders, its refused flags and its words", async () => {
    const gh = await import("../../lib/pulls/gh");
    // A new builder in the read file is a new call: it must be added here
    assert.deepEqual(Object.keys(gh.buildArgs).sort(), [
      "checkRuns",
      "diff",
      "job",
      "list",
      "log",
      "repo",
      "threads",
      "view",
      "viewer",
    ]);
    const S = "acme-labs/harbor";
    const SHA = "a".repeat(40);
    const built = [
      gh.buildArgs.viewer(),
      gh.buildArgs.list(S),
      gh.buildArgs.view(S, 7),
      gh.buildArgs.threads(S, 7),
      gh.buildArgs.diff(S, 7),
      gh.buildArgs.checkRuns(S, SHA),
      gh.buildArgs.log(S, "123"),
      gh.buildArgs.job(S, "123"),
      gh.buildArgs.repo(S, "main"),
    ];
    const METHOD_WORDS = new Set([
      "-X",
      "--method",
      "--input",
      "--field",
      "POST",
      "PUT",
      "PATCH",
      "DELETE",
    ]);
    for (const args of built) {
      // -F only for the threads' number, which it reads as an Int
      args.forEach((a, i) => {
        if (a === "-F") assert.match(args[i + 1] ?? "", /^number=[1-9]\d*$/);
      });
      for (const a of args)
        assert.ok(
          !METHOD_WORDS.has(a) && !/^(?:-X|--method|--input|--field)/.test(a),
          `a read names ${a}`
        );
      gh.assertAllowed(args);
    }
    // Any method, on any path, is refused by the read allowlist
    const paths = [
      `repos/${S}/actions/jobs/123/rerun`,
      `repos/${S}/actions/runs/123/rerun-failed-jobs`,
      `repos/${S}/pulls/7/merge`,
      `repos/${S}/pulls/7/reviews`,
      `repos/${S}/pulls/7/requested_reviewers`,
      `repos/${S}/pulls/7/update-branch`,
      `repos/${S}/issues/7/comments`,
      `repos/${S}/issues/7/labels`,
      `repos/${S}/git/refs/heads/x`,
      `repos/${S}/commits/${SHA}/check-runs?per_page=100&filter=latest`,
      "graphql",
    ];
    for (const p of paths)
      for (const method of ["POST", "PUT", "PATCH", "DELETE"])
        for (const shape of [
          ["api", "--method", method, p],
          ["api", "-X", method, p],
          ["api", `--method=${method}`, p],
          ["api", `-X${method}`, p],
          ["api", p, "--method", method],
          ["api", p, "-X", method],
          ["api", p, "--input", "-"],
          ["api", p, "-F", "body=@x"],
        ])
          assert.throws(() => gh.assertAllowed(shape), JSON.stringify(shape));
    // The read file names a method flag only to refuse it (and once to put
    // a name on an approve in a log line), and no HTTP method at all
    const s = text("lib/pulls/gh.ts");
    assert.doesNotMatch(
      s,
      /"(?:POST|PUT|PATCH|DELETE)"/,
      "gh.ts names a method"
    );
    // The refused set and its startsWith; "--method" also in callKind
    assert.equal(s.match(/"-X"/g)?.length, 2, '"-X" only where refused');
    assert.equal(
      s.match(/"--method"/g)?.length,
      3,
      '"--method" only where refused and in callKind'
    );
    const refusedSet = s.slice(
      s.indexOf("const REFUSED = new Set(["),
      s.indexOf("]);", s.indexOf("const REFUSED = new Set(["))
    );
    for (const flag of ["-X", "--method", "--input", "-H", "--hostname"])
      assert.ok(refusedSet.includes(`"${flag}"`), `${flag} stays refused`);
    for (const prefix of ["-X", "--method", "--input"])
      assert.match(
        s,
        new RegExp(`s\\.startsWith\\("${prefix}"\\)`),
        `${prefix}… stays refused`
      );
  });

  test("only gh.ts and gh-write.ts build gh arguments", () => {
    for (const f of all) {
      if (f === "lib/pulls/gh.ts" || f === GH_WRITE) continue;
      assert.doesNotMatch(text(f), /\[\s*"(?:api|pr)",/, f);
    }
  });

  test("the remote is read with git only, by argument list", () => {
    const s = text("lib/pulls/remote.ts");
    assert.match(s, /execFile\(\s*"git",/);
    assert.ok(!s.includes("exec("));
  });

  test("the seam is read in one place", () => {
    const users = CODE.filter((f) => text(f).includes("AGENTOS_FAKE_GH_DIR"));
    assert.deepEqual(users, ["lib/pulls/gh.ts"]);
    for (const f of ["Dockerfile", "docker-compose.yml", "server.ts"]) {
      const p = path.join(ROOT, f);
      if (fs.existsSync(p))
        assert.ok(
          !fs.readFileSync(p, "utf8").includes("AGENTOS_FAKE_GH_DIR"),
          f
        );
    }
  });

  test("the routes are not on the link's lists", () => {
    for (const f of [
      "lib/link/agent-routes.ts",
      "lib/link/up-agent-rules.ts",
    ]) {
      const p = path.join(ROOT, f);
      if (fs.existsSync(p))
        assert.ok(!fs.readFileSync(p, "utf8").includes("/api/pulls"), f);
    }
  });

  test("every GET route checks the guard first; two write POST routes and the auto-fix switch, with the write guard", () => {
    const routes = all.filter((f) => f.startsWith("app/api/pulls/"));
    // A write is wrapped by phone approval's gate (lib/owner-approval/gate.ts)
    const WRAPPED = "export const POST = ownerApproved(handlePost);";
    const posts = routes.filter(
      (f) =>
        /export (async )?function POST/.test(text(f)) ||
        text(f).includes(WRAPPED)
    );
    assert.deepEqual(
      posts.sort(),
      [...POST_ROUTES, ...THREAD_ROUTES, ...SWITCH_ROUTES, ...RUN_ROUTES].sort()
    );
    // The new routes answer every other method with pullsOnly, which does
    // nothing but 404 (flag off) or 405: exactly that, and nothing else
    const OWN_POST = [
      ...POST_ROUTES,
      ...THREAD_ROUTES,
      ...SWITCH_ROUTES,
      ...RUN_ROUTES,
    ];
    const NEW_ROUTES = [...OWN_POST, "app/api/pulls/sheet/route.ts"];
    for (const f of routes) {
      const s = text(f);
      assert.ok(
        !/export (async )?function (PUT|PATCH|DELETE|OPTIONS)/.test(s),
        `${f} has another method`
      );
      const aliases = [
        ...s.matchAll(/export (?:const|let|var) (\w+)\b[^\n]*/g),
      ].filter((m) => m[1] !== "dynamic" && m[0] !== WRAPPED);
      if (!NEW_ROUTES.includes(f)) {
        assert.deepEqual(aliases, [], f);
      } else {
        const own = OWN_POST.includes(f) ? "POST" : "GET";
        const others = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]
          .filter((m) => m !== own)
          .sort();
        assert.deepEqual(aliases.map((m) => m[1]).sort(), others, f);
        for (const m of aliases)
          assert.equal(m[0], `export const ${m[1]} = otherMethod;`, f);
        assert.match(
          s,
          new RegExp(`\nconst otherMethod = pullsOnly\\("${own}"\\);\n`),
          f
        );
      }
      if (POST_ROUTES.includes(f)) {
        assert.match(
          s,
          /\nasync function handlePost\(request: Request\) \{\n\s+const refused = pullsWriteGuard\(request\);\n\s+if \(refused\) return refused;/,
          f
        );
        assert.ok(!/export (async )?function GET/.test(s), `${f} also reads`);
      } else if (THREAD_ROUTES.includes(f)) {
        assert.match(
          s,
          /\nasync function handlePost\(request: Request\) \{\n\s+const refused = pullsWriteGuard\(request, \{ max: THREAD_BODY_MAX \}\);\n\s+if \(refused\) return refused;/,
          f
        );
        assert.ok(!/export (async )?function GET/.test(s), `${f} also reads`);
      } else if (RUN_ROUTES.includes(f)) {
        // The owner's proof as for a write, then the pipeline start's own check
        assert.match(
          s,
          /\nasync function handlePost\(request: Request\) \{\n\s+const refused = pullsWriteGuard\(request, \{ signIn: false \}\);\n\s+if \(refused\) return refused;\n\s+const who = pipelineCaller\(request, \{ write: true, userOnly: true \}\);\n\s+if \("no" in who\) return who.no;/,
          f
        );
        assert.ok(!/export (async )?function GET/.test(s), `${f} also reads`);
      } else if (SWITCH_ROUTES.includes(f)) {
        // The owner's proof as for a write; only the sign-in waits for "on"
        assert.match(
          s,
          /\nasync function handlePost\(request: Request\) \{\n\s+const refused = pullsWriteGuard\(request, \{ signIn: false \}\);\n\s+if \(refused\) return refused;/,
          f
        );
        assert.match(s, /if \(body\.on && !writeSignIn\(\)\)/, f);
        assert.ok(!/export (async )?function GET/.test(s), `${f} also reads`);
      } else {
        assert.match(
          s,
          /export async function GET\(request: Request\) \{\n\s+const refused = pullsGuard\(request\);/,
          f
        );
      }
    }
    assert.match(
      text("app/api/pulls/sheet/route.ts"),
      /const viaLink = notOverLink\(request\);\n\s+if \(viaLink\) return viaLink;/
    );
  });

  test("only write.ts reaches the write function, and only the write POST routes reach write.ts", () => {
    const importsOf = (s: string) =>
      [...s.matchAll(/(?:from|import\()\s*["']([^"']+)["']/g)].map((m) => m[1]);
    for (const f of CODE) {
      const s = text(f);
      if (f !== "lib/pulls/gh.ts" && f !== WRITE)
        assert.ok(!/\brunGhWrite\b/.test(s), `${f} names runGhWrite`);
      if (f !== GH_WRITE && f !== WRITE)
        assert.ok(!/\bbuildWriteArgs\b/.test(s), `${f} names buildWriteArgs`);
      const imports = importsOf(s);
      if (!POST_ROUTES.includes(f) && !THREAD_ROUTES.includes(f))
        assert.ok(
          !imports.some((i) => /(?:^|\/)pulls\/write$|^\.\/write$/.test(i)),
          `${f} imports lib/pulls/write`
        );
      if (f !== "lib/pulls/gh.ts" && f !== WRITE)
        assert.ok(
          !imports.some((i) => /(?:^|\/)gh-write$/.test(i)),
          `${f} imports gh-write`
        );
    }
    // The write file is imported by exactly those
    const importers = CODE.filter((f) =>
      importsOf(text(f)).some((i) =>
        /(?:^|\/)pulls\/write$|^\.\/write$/.test(i)
      )
    );
    assert.deepEqual(
      importers.sort(),
      [...POST_ROUTES, ...THREAD_ROUTES].sort()
    );
  });

  test("nothing else names the write routes: no MCP tool, no notification, no link", () => {
    for (const f of CODE) {
      const s = text(f);
      if (/\/api\/pulls\/(?:approve|merge)\b/.test(s))
        assert.ok(
          f === "data/pulls.ts" || POST_ROUTES.includes(f),
          `${f} names a write route`
        );
    }
    const mcp = path.join(ROOT, "scripts/agentos-mcp.mjs");
    if (fs.existsSync(mcp))
      assert.ok(!fs.readFileSync(mcp, "utf8").includes("/api/pulls"));
    const notify = CODE.filter((f) =>
      /^lib\/(?:.*\/)?(?:notif|push|ntfy)[^/]*$|^lib\/(?:push|notif)[^/]*\//.test(
        f
      )
    );
    for (const f of notify)
      assert.ok(!text(f).includes("/api/pulls"), `${f} names /api/pulls`);
    for (const f of CODE.filter((f) => f.startsWith("lib/link/")))
      assert.ok(!/\/api\/pulls\/(?:approve|merge|sheet)/.test(text(f)), f);
  });

  test("the link word and a machine's answer can't reach a write", () => {
    for (const f of [
      "lib/link/pulls-word.ts",
      "lib/pulls/machines.ts",
      "lib/pulls/on-machine.ts",
    ]) {
      const p = path.join(ROOT, f);
      if (!fs.existsSync(p)) continue;
      const s = fs.readFileSync(p, "utf8");
      assert.doesNotMatch(
        s,
        /from ["'][^"']*(?:\/write|gh-write|write-rules|\/sheet|\/gh)["']/,
        `${f} imports a write`
      );
      assert.ok(
        !/\b(?:approve|merge)Pull\b|runGhWrite|buildWriteArgs/.test(s),
        f
      );
    }
  });
});

describe("the Labs flag", () => {
  test("off by default, labelled, and no ticker", () => {
    assert.ok((FLAG_NAMES as readonly string[]).includes("pullRequests"));
    assert.equal(FLAG_DEFAULTS.pullRequests, false);
    assert.equal(FLAG_LABELS.pullRequests.label, "Pull requests");
    assert.ok(!TICKER_FLAGS.includes("pullRequests"));
  });
});
