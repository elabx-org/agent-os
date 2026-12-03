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

function files(dir: string): string[] {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) return [];
  const out: string[] = [];
  for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...files(rel));
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(rel);
  }
  return out;
}

const all = DIRS.flatMap(files);
const text = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8");

describe("nothing in Pull requests can write to GitHub or run markup", () => {
  test("the files are there", () => {
    assert.ok(all.includes("lib/pulls/gh.ts"));
    assert.ok(all.includes("app/api/pulls/route.ts"));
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
        "merge",
        "review",
        "comment",
        "create",
        "close",
        "edit",
        "ready",
        "reopen",
        "checkout",
        "lock",
      ]) {
        assert.doesNotMatch(
          s,
          new RegExp(`"pr",\\s*"${sub}"`),
          `${f} builds gh pr ${sub}`
        );
      }
      assert.doesNotMatch(s, /"auth",\s*"/, `${f} runs gh auth`);
      assert.doesNotMatch(s, /\bmutation\b/, `${f} has a GraphQL mutation`);
      if (f !== "lib/pulls/gh.ts") {
        // gh.ts names them only to refuse them (tests/unit/pulls-gh.test.ts)
        assert.ok(!s.includes('"-X"') && !s.includes('"--method"'), f);
        assert.ok(!/\bspawn\(/.test(s), `${f} starts a program`);
      }
      if (!["lib/pulls/gh.ts", "lib/pulls/remote.ts"].includes(f)) {
        assert.ok(!/child_process/.test(s), `${f} imports child_process`);
      }
    });
  }

  test("only gh.ts builds gh arguments", () => {
    for (const f of all) {
      if (f === "lib/pulls/gh.ts") continue;
      assert.doesNotMatch(text(f), /\["(?:api|pr)",/, f);
    }
  });

  test("the remote is read with git only, by argument list", () => {
    const s = text("lib/pulls/remote.ts");
    assert.match(s, /execFile\(\s*"git",/);
    assert.ok(!s.includes("exec("));
  });

  test("the seam is read in one place", () => {
    const users = all.filter((f) => text(f).includes("AGENTOS_FAKE_GH_DIR"));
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

  test("every route checks the guard first", () => {
    for (const f of all.filter((f) => f.startsWith("app/api/pulls/"))) {
      const s = text(f);
      assert.match(
        s,
        /export async function GET\(request: Request\) \{\n\s+const refused = pullsGuard\(request\);/,
        f
      );
      assert.ok(
        !/export (async )?function (POST|PUT|PATCH|DELETE)/.test(s),
        `${f} writes`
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
