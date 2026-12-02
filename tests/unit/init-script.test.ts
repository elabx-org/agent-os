import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  attachLines,
  backgroundJobId,
  cdLine,
  generateInitScript,
  shellIn,
  writeLaunchScript,
  writeShellScript,
} from "../../lib/init-script";
import { wrapWithBanner } from "../../lib/banner";

const ID = "66f433db-1097-4137-83a6-fa823fded280";

test("a Claude resume may be in Claude's background agents", () => {
  assert.equal(
    backgroundJobId(`claude --resume ${ID} --model sonnet`),
    "66f433db"
  );
  assert.equal(
    backgroundJobId(
      `claude --model sonnet --resume /x/.claude/projects/p/${ID}.jsonl`
    ),
    "66f433db"
  );
});

test("anything but a plain Claude resume isn't", () => {
  assert.equal(backgroundJobId("claude --model sonnet"), null);
  assert.equal(backgroundJobId(`claude --resume ${ID} --fork-session`), null);
  assert.equal(backgroundJobId(`codex resume ${ID}`), null);
  assert.equal(backgroundJobId(`claude-minimax --resume ${ID}`), null);
  assert.equal(backgroundJobId(`claude --continue 'about ${ID}'`), null);
});

test("a stopped job resumes here rather than attaching (Bring back here)", () => {
  const lines = attachLines(`claude --resume ${ID}`);
  assert.match(lines, /claude agents --json --all/);
  assert.match(lines, /""\|\*'"stopped"'\) ;;/);
  assert.match(lines, /claude attach [0-9a-f]{8} 2>\/dev\/null && exit 0/);
  assert.equal(attachLines("claude --model sonnet"), "");
});

test("a session's script goes into its own folder before the agent", () => {
  const script = generateInitScript(
    "claude --model sonnet",
    undefined,
    "/Users/someone/it's here/app"
  );
  const cd = script.indexOf(
    `cd -- '/Users/someone/it'\\''s here/app' 2>/dev/null || cd -- "$HOME" 2>/dev/null`
  );
  assert.ok(cd > 0, "the folder is quoted whole");
  assert.ok(cd < script.indexOf("exec claude --model sonnet"));
  // No folder known: as before
  assert.doesNotMatch(generateInitScript("claude"), /\ncd -- /);
});

test("the folder line: home for ~, nothing without a folder", () => {
  assert.equal(cdLine(undefined), "");
  assert.equal(cdLine(""), "");
  assert.match(cdLine("~/code"), /^cd -- '\/[^~]*\/code' /);
  assert.match(
    cdLine("/a/b"),
    /^cd -- '\/a\/b' 2>\/dev\/null \|\| cd -- "\$HOME" 2>\/dev\/null\n$/
  );
});

test("a shell session: the login shell, in its folder", () => {
  assert.equal(
    shellIn("/a/b c"),
    `cd -- '/a/b c' 2>/dev/null || cd -- "$HOME" 2>/dev/null; exec "\${SHELL:-/bin/sh}" -l`
  );
});

/** Runs `fn` with a temp folder of its own */
function inTemp<T>(fn: (dir: string) => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-launch-"));
  const saved = process.env.TMPDIR;
  process.env.TMPDIR = dir;
  try {
    return fn(dir);
  } finally {
    process.env.TMPDIR = saved;
    if (saved === undefined) delete process.env.TMPDIR;
  }
}
const made: string[] = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const scriptOf = (command: string) => command.replace(/^bash /, "");

test("launch scripts: random names, 0700 from the start, never over a file", () =>
  inTemp((dir) => {
    made.push(dir);
    const old = process.umask(0);
    let scripts: string[];
    try {
      scripts = [
        writeLaunchScript("init", "echo hi\n"),
        writeLaunchScript("init", "echo hi\n"),
        scriptOf(writeShellScript("/tmp")),
        scriptOf(wrapWithBanner("claude")),
      ];
    } finally {
      process.umask(old);
    }
    assert.equal(new Set(scripts).size, scripts.length);
    for (const file of scripts) {
      assert.equal(path.dirname(file), dir);
      assert.match(
        path.basename(file),
        /^agent-os-(init|shell)-[0-9a-f]{24}\.sh$/
      );
      assert.equal(fs.statSync(file).mode & 0o777, 0o700, file);
    }
    // One planted ahead under a guessed name is never written into
    const realWrite = fs.writeFileSync;
    const planted = path.join(dir, "planted.sh");
    fs.writeFileSync(planted, "theirs");
    const calls: unknown[] = [];
    (fs as { writeFileSync: unknown }).writeFileSync = (
      _file: string,
      data: string,
      options: unknown
    ) => {
      calls.push(options);
      return realWrite(planted, data, options as fs.WriteFileOptions);
    };
    try {
      assert.throws(() => writeLaunchScript("init", "mine"), {
        code: "EEXIST",
      });
    } finally {
      (fs as { writeFileSync: unknown }).writeFileSync = realWrite;
    }
    assert.equal(fs.readFileSync(planted, "utf8"), "theirs");
    assert.equal(calls.length, 1);
  }));
