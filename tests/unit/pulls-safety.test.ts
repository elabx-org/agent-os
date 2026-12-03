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

/** The only two writes, and the only files allowed to name them */
const GH_WRITE = "lib/pulls/gh-write.ts";
const WRITE = "lib/pulls/write.ts";
const POST_ROUTES = [
  "app/api/pulls/approve/route.ts",
  "app/api/pulls/merge/route.ts",
];

describe("Pull requests writes to GitHub in exactly two ways, and runs no markup", () => {
  test("the files are there", () => {
    for (const f of [
      "lib/pulls/gh.ts",
      GH_WRITE,
      WRITE,
      "app/api/pulls/route.ts",
      "app/api/pulls/sheet/route.ts",
      ...POST_ROUTES,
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
      assert.doesNotMatch(
        s,
        /from ["'][^"']*markdown[^"']*["']/i,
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
    assert.match(s, /"--match-head-commit"/);
    // Named only in the refused set
    const lists = s.slice(
      s.indexOf("export const buildWriteArgs"),
      s.indexOf("const REFUSED")
    );
    for (const flag of ["--admin", "--auto", "-F", "--body", "--input"])
      assert.ok(!lists.includes(`"${flag}"`), flag);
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

  test("every GET route checks the guard first; exactly two POST routes, with the write guard", () => {
    const routes = all.filter((f) => f.startsWith("app/api/pulls/"));
    const posts = routes.filter((f) =>
      /export (async )?function POST/.test(text(f))
    );
    assert.deepEqual(posts.sort(), [...POST_ROUTES].sort());
    for (const f of routes) {
      const s = text(f);
      assert.ok(
        !/export (async )?function (PUT|PATCH|DELETE)/.test(s),
        `${f} has another method`
      );
      assert.ok(
        !/export (const|let|var) (GET|POST|PUT|PATCH|DELETE)\b/.test(s),
        f
      );
      if (POST_ROUTES.includes(f)) {
        assert.match(
          s,
          /export async function POST\(request: Request\) \{\n\s+const refused = pullsWriteGuard\(request\);\n\s+if \(refused\) return refused;/,
          f
        );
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
      /const notOwner = ownerProof\(request\);\n\s+if \(notOwner\) return notOwner;/
    );
  });

  test("only write.ts reaches the write function, and only the two POST routes reach write.ts", () => {
    const importsOf = (s: string) =>
      [...s.matchAll(/(?:from|import\()\s*["']([^"']+)["']/g)].map((m) => m[1]);
    for (const f of CODE) {
      const s = text(f);
      if (f !== "lib/pulls/gh.ts" && f !== WRITE)
        assert.ok(!/\brunGhWrite\b/.test(s), `${f} names runGhWrite`);
      if (f !== GH_WRITE && f !== WRITE)
        assert.ok(!/\bbuildWriteArgs\b/.test(s), `${f} names buildWriteArgs`);
      const imports = importsOf(s);
      if (!POST_ROUTES.includes(f))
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
    // The write file is imported by exactly those two
    const importers = CODE.filter((f) =>
      importsOf(text(f)).some((i) =>
        /(?:^|\/)pulls\/write$|^\.\/write$/.test(i)
      )
    );
    assert.deepEqual(importers.sort(), [...POST_ROUTES].sort());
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
