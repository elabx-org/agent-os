import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  parsePermissionPrompt,
  promptFingerprint,
  promptKey,
} from "../../lib/permission-prompt";
import { readPane } from "../../lib/status-detector";
import { agentOnce, BLOCKED_FALLBACK } from "../../lib/push/agent-once";

const PROMPT = [
  "some output",
  "────────────────────────────────────────",
  " Bash command",
  "",
  "   touch /config/workspace/a-really-long-path/with-many-parts/inbox-test.txt",
  "   Create empty file",
  "",
  " Do you want to proceed?",
  " ❯ 1. Yes",
  "   2. Yes, and don't ask again for touch commands in /config/workspace",
  "   3. No, and tell Claude what to do differently (esc)",
  "",
  " Esc to cancel · Tab to amend",
];

/** The same prompt drawn in a narrower pane: Claude Code's indented wraps */
const NARROW = [
  "some output",
  "──────────────────────────────",
  " Bash command",
  "",
  "   touch /config/workspace/a-really-long-path/with-many-parts/inbox-test.txt",
  "   Create empty file",
  "",
  " Do you want to proceed?",
  " ❯ 1. Yes",
  "   2. Yes, and don't ask again for touch",
  "      commands in /config/workspace",
  "   3. No, and tell Claude what to do",
  "      differently (esc)",
  "",
  " Esc to cancel · Tab to amend",
];

describe("prompt key", () => {
  test("the same prompt re-wrapped by a resize keeps its key", () => {
    const wide = parsePermissionPrompt(PROMPT, 120)!;
    const narrow = parsePermissionPrompt(NARROW, 40)!;
    assert.ok(wide && narrow);
    assert.equal(promptKey(wide), promptKey(narrow));
  });

  test("the cursor on another option keeps the key", () => {
    const moved = PROMPT.map((l) =>
      l === " ❯ 1. Yes"
        ? "   1. Yes"
        : l.startsWith("   3.")
          ? l.replace("   3.", " ❯ 3.")
          : l
    );
    const a = parsePermissionPrompt(PROMPT, 120)!;
    const b = parsePermissionPrompt(moved, 120)!;
    assert.notEqual(a.selected, b.selected);
    assert.equal(promptKey(a), promptKey(b));
  });

  test("another command is another key", () => {
    const other = PROMPT.map((l) => l.replace("touch", "rm"));
    assert.notEqual(
      promptKey(parsePermissionPrompt(PROMPT, 120)!),
      promptKey(parsePermissionPrompt(other, 120)!)
    );
  });

  test("it is a 16-hex fingerprint, not the plain fingerprint", () => {
    const p = parsePermissionPrompt(PROMPT, 120)!;
    assert.match(promptKey(p), /^[0-9a-f]{16}$/);
    assert.notEqual(promptKey(p), promptFingerprint(p));
  });
});

describe("readPane: one parse for status and prompt", () => {
  test("a prompt is waiting, with the prompt", () => {
    const read = readPane(PROMPT.join("\n"));
    assert.equal(read.waiting, true);
    assert.ok(read.prompt);
    assert.equal(read.prompt.title, "Bash command");
  });

  test("a plain reply is no prompt", () => {
    const read = readPane("I made the file.\n\n> ");
    assert.equal(read.waiting, false);
    assert.equal(read.prompt, null);
  });

  test("the recorded permission screen reads as a prompt", () => {
    const file = path.join(
      __dirname,
      "fixtures",
      "screens",
      "claude-permission.ansi"
    );
    // eslint-disable-next-line no-control-regex
    const plain = fs
      .readFileSync(file, "utf8")
      .replace(/\x1b\[[\d;?]*[A-Za-z]/g, "");
    const read = readPane(plain);
    assert.equal(read.waiting, true);
    assert.equal(read.prompt?.title, "Bash command");
  });

  test("question screens are not permission prompts (as today)", () => {
    const dir = path.join(__dirname, "fixtures", "ask-screen");
    for (const name of fs.readdirSync(dir)) {
      const read = readPane(fs.readFileSync(path.join(dir, name), "utf8"));
      assert.equal(read.prompt, null, name);
    }
  });
});

describe("background agents: needs you once per request", () => {
  test("blocked for the first time announces", () => {
    assert.deepEqual(agentOnce("blocked", "working", "t1", undefined), {
      announce: true,
      next: "t1",
    });
  });

  test("still blocked on the same request: nothing", () => {
    assert.deepEqual(agentOnce("blocked", "blocked", "t1", "t1"), {
      announce: false,
      next: "t1",
    });
  });

  test("blocked, worked and blocked again between two lists: one more", () => {
    assert.deepEqual(agentOnce("blocked", "blocked", "t2", "t1"), {
      announce: true,
      next: "t2",
    });
  });

  test("an unreadable conversation keeps today's rule", () => {
    assert.equal(
      agentOnce("blocked", "working", null, undefined).announce,
      true
    );
    assert.deepEqual(agentOnce("blocked", "blocked", null, BLOCKED_FALLBACK), {
      announce: false,
      next: BLOCKED_FALLBACK,
    });
  });

  test("a key read in place of the fallback is taken silently", () => {
    assert.deepEqual(agentOnce("blocked", "blocked", "t1", BLOCKED_FALLBACK), {
      announce: false,
      next: "t1",
    });
  });

  test("the learning pass (before = blocked, nothing announced) is silent", () => {
    assert.deepEqual(agentOnce("blocked", "blocked", "t1", undefined), {
      announce: false,
      next: "t1",
    });
  });

  test("any other state forgets it", () => {
    assert.deepEqual(agentOnce("working", "blocked", null, "t1"), {
      announce: false,
      next: undefined,
    });
  });
});

describe("answered goes to the hub once per needs you it was told", () => {
  test("only after a needs you, and once", async () => {
    const { HubAsked } = await import("../../lib/push/hub-asked");
    const asked = new HubAsked();
    // An ordinary turn start: the hub was never told
    assert.equal(asked.answered("s1"), false);
    asked.told("finished", "s1");
    assert.equal(asked.answered("s1"), false);
    asked.told("needsYou", "s1");
    asked.told("needsYou", undefined);
    assert.equal(asked.answered("s1"), true);
    // The edge to running and the prompt going: one answered between them
    assert.equal(asked.answered("s1"), false);
    asked.told("agentNeedsYou", "s2");
    assert.equal(asked.answered("s2"), false);
  });
});
