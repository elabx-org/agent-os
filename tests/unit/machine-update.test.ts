import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  decideUpdate,
  parseCommit,
  readRefusedUpdate,
  updateFacts,
  writeRefusedUpdate,
  clearRefusedUpdate,
  heldBackFrom,
  RETRY_MISSING_MS,
  type UpdateFacts,
} from "../../lib/link/update-rules";

const A = "a".repeat(40);
const B = "b".repeat(40);

const facts = (over: Partial<UpdateFacts> = {}): UpdateFacts => ({
  current: A,
  target: B,
  targetKnown: true,
  currentIsAncestor: false,
  targetIsAncestor: false,
  targetOnMain: false,
  forkIsAncestor: false,
  allowOlder: false,
  ...over,
});

test("a commit is exactly 40 lowercase hex characters", () => {
  assert.equal(parseCommit(A), A);
  for (const bad of [
    "",
    "A".repeat(40),
    "a".repeat(39),
    "a".repeat(41),
    `origin/${A}`,
    `refs/heads/${A}`,
    `-${A.slice(1)}`,
    `--upload-pack=${A}`,
    ` ${A}`,
    `${A}\n`,
    `${A};rm -rf ~`,
    "v0.5.0",
    "0.5.0",
    "HEAD",
    "main",
    `${A.slice(0, 39)}g`,
    null,
    undefined,
    40,
    [A],
  ]) {
    assert.equal(parseCommit(bad), null, JSON.stringify(bad));
  }
});

test("the same commit: nothing to do", () => {
  assert.deepEqual(decideUpdate(facts({ target: A })), { action: "same" });
});

test("a later commit on the same line: updates", () => {
  assert.deepEqual(decideUpdate(facts({ currentIsAncestor: true })), {
    action: "update",
    why: "descendant",
  });
});

test("an older commit: refused unless the owner asks on the machine", () => {
  const older = facts({ targetIsAncestor: true, targetOnMain: true });
  assert.deepEqual(decideUpdate(older), { action: "refuse", code: "older" });
  assert.deepEqual(decideUpdate({ ...older, allowOlder: true }), {
    action: "update",
    why: "owner_allowed",
  });
});

test("garbage or prefixed ids are refused, even with --allow-older", () => {
  for (const target of [
    "v0.5.0",
    `origin/${B}`,
    `--upload-pack=${B}`,
    `${B} `,
    B.toUpperCase(),
    B.slice(0, 7),
    {},
  ]) {
    assert.deepEqual(
      decideUpdate(facts({ target, allowOlder: true })),
      { action: "refuse", code: "bad_commit" },
      String(target)
    );
  }
});

test("not knowing the running commit refuses", () => {
  for (const current of [null, "", "garbage"]) {
    assert.deepEqual(
      decideUpdate(
        facts({ current, allowOlder: true, currentIsAncestor: true })
      ),
      { action: "refuse", code: "unknown_current" }
    );
  }
});

test("a commit that isn't on the pinned repository is refused, even with --allow-older", () => {
  assert.deepEqual(
    decideUpdate(
      facts({ targetKnown: false, currentIsAncestor: true, allowOlder: true })
    ),
    { action: "refuse", code: "not_in_repo" }
  );
});

test("another line: forward only onto the main line after where it left", () => {
  // A branch this machine followed, since merged (or dropped): main from
  // where the branch left it on is forward
  const back = { targetOnMain: true, forkIsAncestor: true };
  assert.deepEqual(decideUpdate(facts(back)), {
    action: "update",
    why: "main_after_branch",
  });
  // Its branch is gone from the repository (not in the clone): the same
  assert.deepEqual(decideUpdate(facts({ ...back, currentIsAncestor: null })), {
    action: "update",
    why: "main_after_branch",
  });
  for (const over of [
    // A sibling branch, however late its date: it may lack what runs here
    { targetOnMain: false, forkIsAncestor: true },
    { targetOnMain: null, forkIsAncestor: true },
    // Main from before this branch left it
    { targetOnMain: true, forkIsAncestor: false },
    { targetOnMain: true, forkIsAncestor: null },
    // An ancestor is older whatever else is said
    { targetOnMain: true, forkIsAncestor: true, targetIsAncestor: true },
  ]) {
    assert.deepEqual(
      decideUpdate(facts(over)),
      { action: "refuse", code: "older" },
      JSON.stringify(over)
    );
    assert.deepEqual(
      decideUpdate(facts({ ...over, allowOlder: true })),
      { action: "update", why: "owner_allowed" },
      JSON.stringify(over)
    );
  }
});

// --- updateFacts against real local repositories (no network) ---

function git(cwd: string, args: string[], env: Record<string, string> = {}) {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "init.defaultBranch=main",
      ...args,
    ],
    {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...env },
    }
  ).trim();
}

/** Commit times: T plus the given seconds */
const T = 1_700_000_000;

function commit(dir: string, name: string, at: number): string {
  fs.writeFileSync(path.join(dir, name), name);
  git(dir, ["add", name]);
  const date = `@${T + at} +0000`;
  git(dir, ["commit", "-q", "-m", name], {
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date,
  });
  return git(dir, ["rev-parse", "HEAD"]);
}

function repos() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-update-"));
  const origin = path.join(root, "origin");
  fs.mkdirSync(origin);
  git(origin, ["init", "-q"]);
  const c1 = commit(origin, "one", 1000);
  const c2 = commit(origin, "two", 2000);
  // A branch from c1, committed after c2
  git(origin, ["checkout", "-q", "-b", "side", c1]);
  const side = commit(origin, "side", 3000);
  // An old branch from c1, committed before c2
  git(origin, ["checkout", "-q", "-b", "old", c1]);
  const old = commit(origin, "old", 1500);
  git(origin, ["checkout", "-q", "main"]);
  const c3 = commit(origin, "three", 4000);
  // A commit on no branch: only in the origin's objects
  git(origin, ["checkout", "-q", "--detach", c3]);
  const loose = commit(origin, "loose", 5000);
  git(origin, ["checkout", "-q", "main"]);
  const running = path.join(root, "running");
  const clone = path.join(root, "clone");
  git(root, ["clone", "-q", origin, running]);
  git(running, ["checkout", "-q", c2]);
  git(root, ["clone", "-q", origin, clone]);
  return { root, running, clone, c1, c2, c3, side, old, loose };
}

test("updateFacts: what git says, decided", () => {
  const r = repos();
  try {
    const decide = (target: string, allowOlder = false) =>
      decideUpdate(updateFacts(r.running, r.clone, target, allowOlder));
    assert.deepEqual(decide(r.c2), { action: "same" });
    assert.deepEqual(decide(r.c3), { action: "update", why: "descendant" });
    assert.deepEqual(decide(r.c1), { action: "refuse", code: "older" });
    assert.deepEqual(decide(r.c1, true), {
      action: "update",
      why: "owner_allowed",
    });
    // Committed after the running commit, but branched before it: it
    // lacks c2, so it is going back whatever its date says
    assert.deepEqual(decide(r.side), { action: "refuse", code: "older" });
    assert.deepEqual(decide(r.old), { action: "refuse", code: "older" });
    assert.deepEqual(decide(r.loose, true), {
      action: "refuse",
      code: "not_in_repo",
    });
    assert.deepEqual(decide("f".repeat(40), true), {
      action: "refuse",
      code: "not_in_repo",
    });
    const facts = updateFacts(r.running, r.clone, r.c3, false);
    assert.equal(facts.current, r.c2);
    assert.equal(facts.currentIsAncestor, true);
    assert.equal(facts.targetIsAncestor, false);
  } finally {
    fs.rmSync(r.root, { recursive: true, force: true });
  }
});

test("updateFacts: a machine on a branch moves on to main, not to another branch", () => {
  const r = repos();
  try {
    // This machine followed the side branch (it left main at c1)
    const onSide = path.join(r.root, "on-side");
    git(r.root, ["clone", "-q", path.join(r.root, "origin"), onSide]);
    git(onSide, ["checkout", "-q", r.side]);
    const decide = (target: string, clone = r.clone) =>
      decideUpdate(updateFacts(onSide, clone, target, false));
    assert.deepEqual(decide(r.c3), {
      action: "update",
      why: "main_after_branch",
    });
    assert.deepEqual(decide(r.c2), {
      action: "update",
      why: "main_after_branch",
    });
    // Where it left main, before that, or another branch: going back
    assert.deepEqual(decide(r.c1), { action: "refuse", code: "older" });
    assert.deepEqual(decide(r.old), { action: "refuse", code: "older" });

    // The side branch was merged and deleted: a fresh clone doesn't have
    // the running commit, and the running copy still knows where it left
    const origin = path.join(r.root, "origin");
    git(origin, ["branch", "-q", "-D", "side"]);
    const fresh = path.join(r.root, "fresh");
    git(r.root, ["clone", "-q", "--no-local", origin, fresh]);
    const gone = updateFacts(onSide, fresh, r.c3, false);
    assert.equal(gone.currentIsAncestor, null);
    assert.deepEqual(decideUpdate(gone), {
      action: "update",
      why: "main_after_branch",
    });
    assert.deepEqual(decide(r.c1, fresh), { action: "refuse", code: "older" });
  } finally {
    fs.rmSync(r.root, { recursive: true, force: true });
  }
});

test("updateFacts never hands git a value that isn't a commit id", () => {
  const calls: string[][] = [];
  const fake = (_cwd: string, args: string[]) => {
    calls.push(args);
    return args[0] === "rev-parse"
      ? { code: 0, out: A }
      : { code: 0, out: "x" };
  };
  for (const target of [
    "--upload-pack=touch /tmp/x",
    `-c core.sshCommand=x`,
    `origin/${B}`,
    "$(id)",
  ]) {
    calls.length = 0;
    const result = decideUpdate(updateFacts("/r", "/c", target, true, fake));
    assert.deepEqual(result, { action: "refuse", code: "bad_commit" });
    for (const args of calls) {
      assert.ok(!args.includes(target), JSON.stringify(args));
    }
  }
  // A running copy git can't read: nothing more is asked
  calls.length = 0;
  const unread = updateFacts("/r", "/c", B, false, (_cwd, args) => {
    calls.push(args);
    return { code: 128, out: "" };
  });
  assert.deepEqual(decideUpdate(unread), {
    action: "refuse",
    code: "unknown_current",
  });
  assert.equal(calls.length, 1);
});

test("a refused commit is remembered, and a bad file is ignored", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-home-"));
  const before = process.env.AGENT_OS_HOME;
  process.env.AGENT_OS_HOME = dir;
  try {
    assert.equal(readRefusedUpdate(), null);
    writeRefusedUpdate(B, "older");
    assert.equal(readRefusedUpdate()?.sha, B);
    assert.equal(readRefusedUpdate()?.code, "older");
    fs.writeFileSync(
      path.join(dir, "update-refused.json"),
      JSON.stringify({ sha: "--x", code: "older" })
    );
    assert.equal(readRefusedUpdate(), null);
    fs.writeFileSync(path.join(dir, "update-refused.json"), "not json");
    assert.equal(readRefusedUpdate(), null);
    clearRefusedUpdate();
    assert.equal(fs.existsSync(path.join(dir, "update-refused.json")), false);
    clearRefusedUpdate();

    // Older stays refused; one that wasn't in the repository is tried
    // again after a while (it may be pushed later)
    const file = path.join(dir, "update-refused.json");
    const at = (code: string, when: number) =>
      fs.writeFileSync(file, JSON.stringify({ sha: B, code, at: when }));
    const now = 10 * RETRY_MISSING_MS;
    at("older", 0);
    assert.equal(readRefusedUpdate(now)?.code, "older");
    assert.equal(heldBackFrom(), B);
    at("not_in_repo", now - RETRY_MISSING_MS + 1000);
    assert.equal(readRefusedUpdate(now)?.code, "not_in_repo");
    assert.equal(heldBackFrom(), null);
    at("not_in_repo", now - RETRY_MISSING_MS);
    assert.equal(readRefusedUpdate(now), null);
    at("not_in_repo", now + 1000);
    assert.equal(readRefusedUpdate(now), null);
    fs.writeFileSync(file, JSON.stringify({ sha: B, code: "not_in_repo" }));
    assert.equal(readRefusedUpdate(now), null);
    writeRefusedUpdate("--x", "older");
    assert.equal(fs.readFileSync(file, "utf8").includes("--x"), false);
  } finally {
    if (before === undefined) delete process.env.AGENT_OS_HOME;
    else process.env.AGENT_OS_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- scripts/agentos-machine.sh update ---

const scripts = path.resolve(__dirname, "../../scripts");
const machineScript = path.join(scripts, "agentos-machine.sh");
const scriptText = fs.readFileSync(machineScript, "utf8");
const updateBody = (() => {
  const start = scriptText.indexOf("cmd_update() {");
  const end = scriptText.indexOf("\n}\n", start);
  assert.ok(start > 0 && end > start);
  return scriptText.slice(start, end);
})();

test("update refuses anything but one commit id (and --allow-older) before it fetches", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-home-"));
  try {
    for (const args of [
      [],
      ["--upload-pack=touch x"],
      [`origin/${B}`],
      [B.slice(0, 7)],
      [B.toUpperCase()],
      [`${B};id`],
      [B, "--force"],
      [B, "--allow-older", "x"],
      [B, "--allow-older=1"],
    ]) {
      const run = spawnSync("/bin/bash", [machineScript, "update", ...args], {
        env: { ...process.env, AGENT_OS_HOME: home },
        encoding: "utf8",
        timeout: 20_000,
      });
      assert.notEqual(run.status, 0, JSON.stringify(args));
      assert.match(
        run.stderr,
        /not a commit|Usage: agent-os link update/,
        JSON.stringify(args)
      );
      // Refused before the lock, the clone or anything else
      assert.deepEqual(
        fs.readdirSync(home).filter((name) => name !== "logs"),
        [],
        JSON.stringify(args)
      );
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

/**
 * Runs `agentos-machine.sh update ...` with git and the running copy's tsx
 * stubbed: nothing is fetched, and what update-check is handed is written
 * down, one argument per line
 */
function runUpdate(args: string[], gitCheckout = 0) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-run-"));
  const agentHome = path.join(root, ".agent-os");
  const bin = path.join(root, "bin");
  const calls = path.join(root, "calls");
  const tsxStub = path.join(agentHome, "repo", "node_modules", ".bin", "tsx");
  fs.mkdirSync(path.dirname(tsxStub), { recursive: true });
  fs.mkdirSync(bin);
  fs.writeFileSync(
    tsxStub,
    `#!/bin/sh\nprintf '%s\\n' "--" "$@" >>"${calls}"\nexit 1\n`,
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(bin, "git"),
    [
      "#!/bin/sh",
      'if [ "$1" = clone ]; then for a; do last=$a; done; mkdir -p "$last"; exit 0; fi',
      `if [ "$1" = -C ]; then exit ${gitCheckout}; fi`,
      "exit 99",
    ].join("\n") + "\n",
    { mode: 0o755 }
  );
  const run = spawnSync("/bin/bash", [machineScript, "update", ...args], {
    env: {
      ...process.env,
      HOME: root,
      AGENT_OS_HOME: agentHome,
      PATH: `${bin}:${process.env.PATH}`,
    },
    encoding: "utf8",
    timeout: 20_000,
  });
  let seen: string[][] = [];
  try {
    seen = fs
      .readFileSync(calls, "utf8")
      .split("--\n")
      .filter(Boolean)
      .map((call) => call.replace(/\n$/, "").split("\n"));
  } catch {
    // tsx never ran
  }
  const left = fs.readdirSync(agentHome).sort();
  fs.rmSync(root, { recursive: true, force: true });
  return { run, seen, left, agentHome };
}

test("update hands update-check exactly the commit and the clone (and --allow-older when asked)", () => {
  const plain = runUpdate([B]);
  assert.equal(plain.run.status, 1);
  assert.deepEqual(plain.seen, [
    [
      "scripts/agentos-link.ts",
      "update-check",
      B,
      path.join(plain.agentHome, "repo-next"),
    ],
  ]);
  // Refused: the clone and the lock are gone
  assert.deepEqual(plain.left, ["logs", "repo"]);

  const asked = runUpdate([B, "--allow-older"]);
  assert.equal(asked.run.status, 1);
  assert.deepEqual(asked.seen, [
    [
      "scripts/agentos-link.ts",
      "update-check",
      B,
      path.join(asked.agentHome, "repo-next"),
      "--allow-older",
    ],
  ]);
});

test("update remembers a commit the repository doesn't have", () => {
  const missing = runUpdate([B], 128);
  assert.equal(missing.run.status, 1);
  assert.deepEqual(missing.seen, [
    ["scripts/agentos-link.ts", "update-missing", B],
  ]);
  assert.deepEqual(missing.left, ["logs", "repo"]);
});

test("update fetches only the pinned repository, and asks before it installs", () => {
  assert.match(
    scriptText,
    /^REPO_URL="https:\/\/github\.com\/elabx-org\/agent-os\.git"$/m
  );
  assert.match(updateBody, /git clone -q "\$REPO_URL" repo-next/);
  assert.doesNotMatch(updateBody, /\beval\b|sh -c|bash -c/);
  const check = updateBody.indexOf("link_cli update-check");
  const install = updateBody.indexOf("npm install");
  assert.ok(check > 0 && install > check);
});

/** Packages with install scripts that an update doesn't run, and why */
const NOT_NEEDED: Record<string, string> = {
  esbuild:
    "its postinstall only checks and speeds up the binary; tsx finds @esbuild/<platform> without it",
  sharp:
    "its install only checks the prebuilt @img/sharp-<platform> package (and next uses sharp only when it's there)",
  "unrs-resolver": "dev only (eslint); its postinstall is a check",
  fsevents: "dev only (file watching in next dev); ships its built module",
};

test("an update runs only the install scripts it needs", () => {
  const lock = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, "../../package-lock.json"), "utf8")
  ) as { packages: Record<string, { hasInstallScript?: boolean }> };
  const withScripts = Object.entries(lock.packages)
    .filter(([key, value]) => key !== "" && value.hasInstallScript)
    .map(([key]) => key.replace(/^.*node_modules\//, ""));
  const allowed = scriptText.match(/^BUILD_DEPS="([^"]*)"$/m)?.[1].split(" ");
  assert.ok(allowed?.length);
  for (const name of allowed) {
    assert.ok(withScripts.includes(name), `${name} has no install script`);
  }
  for (const name of withScripts) {
    assert.ok(
      allowed.includes(name) || NOT_NEEDED[name],
      `${name} has an install script: add it to BUILD_DEPS in scripts/agentos-machine.sh, or say here why an update doesn't need it`
    );
  }

  const installs = updateBody.split("\n").filter((l) => /npm install/.test(l));
  assert.ok(installs.length > 0);
  for (const line of installs) {
    const runs = line.match(/npm install[^|]*/g) ?? [];
    for (const run of runs) assert.match(run, /--ignore-scripts\b/, line);
  }
  assert.match(updateBody, /npm rebuild --ignore-scripts=false \$BUILD_DEPS/);
  assert.doesNotMatch(scriptText, /^\s*npm ci\b/m);
});

test("a first install runs no package's install scripts either, only BUILD_DEPS's", () => {
  const first = fs.readFileSync(path.join(scripts, "link-machine.sh"), "utf8");
  const installs = first.split("\n").filter((l) => /npm install/.test(l));
  assert.ok(installs.length > 0);
  for (const line of installs) {
    const runs = line.match(/npm install[^|]*/g) ?? [];
    for (const run of runs) assert.match(run, /--ignore-scripts\b/, line);
  }
  assert.doesNotMatch(first, /^\s*npm ci\b/m);
  // The same list as an update's, read from agentos-machine.sh
  const read =
    /^\s*build_deps=\$\(sed -n '(.+)' scripts\/agentos-machine\.sh\)$/m.exec(
      first
    );
  assert.ok(read, "reads BUILD_DEPS from agentos-machine.sh");
  const got = execFileSync("sed", ["-n", read[1], machineScript], {
    encoding: "utf8",
  }).trim();
  assert.equal(got, scriptText.match(/^BUILD_DEPS="([^"]*)"$/m)?.[1]);
  assert.match(first, /npm rebuild --ignore-scripts=false \$build_deps/);
  const pkg = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, "../../package.json"), "utf8")
  ) as { scripts: Record<string, string> };
  assert.ok(first.includes(pkg.scripts.postinstall));
  assert.match(first, /require\("better-sqlite3"\).*require\("node-pty"\)/);
});

test("the update does what this repository's own postinstall does", () => {
  const pkg = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, "../../package.json"), "utf8")
  ) as { scripts: Record<string, string> };
  const lifecycle = Object.keys(pkg.scripts).filter((name) =>
    /^(pre|post)?install$|^prepare$/.test(name)
  );
  assert.deepEqual(lifecycle, ["postinstall"]);
  assert.ok(updateBody.includes(pkg.scripts.postinstall));
});

test("agent-os link update-check: goes on, stops or refuses, with the running copy's code", () => {
  const r = repos();
  const home = path.join(r.root, "home");
  const tsxBin = path.resolve(__dirname, "../../node_modules/.bin/tsx");
  const cli = path.join(scripts, "agentos-link.ts");
  const check = (...args: string[]) =>
    spawnSync(
      tsxBin,
      [
        "--tsconfig",
        path.resolve(__dirname, "../../tsconfig.json"),
        cli,
        "update-check",
        ...args,
      ],
      {
        // As agentos-machine.sh runs it: from the running copy
        cwd: r.running,
        env: { ...process.env, AGENT_OS_HOME: home },
        encoding: "utf8",
        timeout: 60_000,
      }
    );
  try {
    assert.equal(check(r.c3, r.clone).status, 0);
    assert.equal(check(r.c2, r.clone).status, 3);

    const older = check(r.c1, r.clone);
    assert.equal(older.status, 1);
    assert.match(older.stderr, /older than this machine/);
    assert.equal(readRefusedIn(home)?.sha, r.c1);

    const asked = check(r.c1, r.clone, "--allow-older");
    assert.equal(asked.status, 0);
    assert.match(asked.stdout, /as asked on this machine/);
    assert.equal(readRefusedIn(home), null);

    // Not on a branch: remembered for a while, so it isn't fetched again
    assert.equal(check(r.loose, r.clone, "--allow-older").status, 1);
    assert.deepEqual(
      { ...readRefusedIn(home), at: 0 },
      { sha: r.loose, code: "not_in_repo", at: 0 }
    );
    assert.equal(check(r.c3, r.clone, "--force").status, 1);
    assert.equal(check(`--upload-pack=${r.c3}`, r.clone).status, 1);
  } finally {
    fs.rmSync(r.root, { recursive: true, force: true });
  }
});

function readRefusedIn(home: string): { sha: string } | null {
  try {
    return JSON.parse(
      fs.readFileSync(path.join(home, "update-refused.json"), "utf8")
    ) as { sha: string };
  } catch {
    return null;
  }
}
