import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  parsePermissionPrompt,
  promptFingerprint,
  promptKey,
  samePromptText,
} from "../../lib/permission-prompt";
import { paneSeen, readPane, type PromptSeen } from "../../lib/status-detector";
import { WatchTracker, type PromptEvent } from "../../lib/session-watch";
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

/** Real Claude Code's edit prompt; its question wraps at phone width */
const EDIT_WIDE = [
  "────────────────────────────────────────────────────────────────────────────────",
  " Edit file",
  " components/Attention/SnoozedSettings.tsx",
  "╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
  " 144  -  old",
  " 144  +  new",
  "╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
  " Do you want to make this edit to SnoozedSettings.tsx?",
  " ❯ 1. Yes",
  "   2. Yes, allow all edits during this session (shift+tab)",
  "   3. No, and tell Claude what to do differently (esc)",
  "",
  " Esc to cancel",
];
const EDIT_NARROW = [
  "──────────────────────────────────────────",
  " Edit file",
  " components/Attention/SnoozedSettings.tsx",
  "╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
  " 144  -  old",
  " 144  +  new",
  "╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
  " Do you want to make this edit to",
  " SnoozedSettings.tsx?",
  " ❯ 1. Yes",
  "   2. Yes, allow all edits during this",
  "      session (shift+tab)",
  "   3. No, and tell Claude what to do",
  "      differently (esc)",
  "",
  " Esc to cancel",
];

/** A screen that wraps at column 0 (no indent), which the parser can't read */
function hardWrapped(lines: string[], width: number): string[] {
  return lines.flatMap((l) => {
    const rows: string[] = [];
    for (let i = 0; i < Math.max(1, l.length); i += width)
      rows.push(l.slice(i, i + width));
    return rows;
  });
}

describe("prompt key", () => {
  test("the same prompt re-wrapped by a resize keeps its key", () => {
    assert.ok(parsePermissionPrompt(PROMPT, 120));
    assert.ok(parsePermissionPrompt(NARROW, 40));
    assert.equal(promptKey(PROMPT), promptKey(NARROW));
  });

  test("a question that wraps keeps its key (its rows move between fields)", () => {
    const wide = parsePermissionPrompt(EDIT_WIDE, 1000)!;
    const narrow = parsePermissionPrompt(EDIT_NARROW, 1000)!;
    // The parse itself differs with the width; the key must not
    assert.notEqual(wide.question, narrow.question);
    assert.equal(promptKey(EDIT_WIDE), promptKey(EDIT_NARROW));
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
    assert.equal(promptKey(PROMPT), promptKey(moved));
  });

  test("another command or another edit is another key", () => {
    const other = PROMPT.map((l) => l.replace("touch", "rm"));
    assert.notEqual(promptKey(PROMPT), promptKey(other));
    const edit = EDIT_WIDE.map((l) => l.replace("+  new", "+  newer"));
    assert.notEqual(promptKey(EDIT_WIDE), promptKey(edit));
  });

  test("text above the prompt block and a missing footer", () => {
    assert.equal(promptKey(["above", ...PROMPT.slice(1)]), promptKey(PROMPT));
    assert.equal(promptKey(PROMPT.slice(0, -1)), null);
    assert.equal(promptKey(["I made the file.", "", "> "]), null);
  });

  test("it is a 16-hex key, not the plain fingerprint", () => {
    const key = promptKey(PROMPT)!;
    assert.match(key, /^[0-9a-f]{16}$/);
    assert.notEqual(
      key,
      promptFingerprint(parsePermissionPrompt(PROMPT, 120)!)
    );
  });
});

describe("paneSeen: a prompt the parser loses at a narrow width", () => {
  const wide = PROMPT.join("\n");
  const squeezed = hardWrapped(PROMPT, 30).join("\n");
  const seen = paneSeen(wide, true, null)!;

  test("the column-0 wrap is not parsed, but its block is the same prompt", () => {
    assert.equal(readPane(squeezed).prompt, null);
    assert.equal(promptKey(squeezed.split("\n")), promptKey(PROMPT));
  });

  test("parsed: the key of the screen", () => {
    assert.equal(seen.key, promptKey(PROMPT));
  });

  test("not parsed, nothing read before: no prompt (nothing hashed)", () => {
    assert.equal(paneSeen(squeezed, false, null), null);
  });

  test("not parsed but the same block as last read: still up, same key", () => {
    assert.equal(paneSeen(squeezed, false, seen)?.key, seen.key);
  });

  test("not parsed and another block, or none: no prompt", () => {
    const other = hardWrapped(
      PROMPT.map((l) => l.replace("touch", "rm")),
      30
    ).join("\n");
    assert.equal(paneSeen(other, false, seen), null);
    assert.equal(paneSeen("I made the file.\n\n> ", false, seen), null);
  });
});

describe("paneSeen: a prompt taller than its pane", () => {
  // An edit with a 24-line diff, wrapped with an indent as Claude Code does
  const diff = Array.from(
    { length: 24 },
    (_, i) =>
      ` ${100 + i}  +  const value${i} = computeSomethingRatherLong(input${i}, options); // line ${i}`
  );
  const block = (width: number, name = "SnoozedSettings.tsx"): string[] => {
    const rows = [
      "─".repeat(width),
      " Edit file",
      ` components/Attention/${name}`,
      "╌".repeat(width - 2),
      ...diff,
      "╌".repeat(width - 2),
      ` Do you want to make this edit to ${name}?`,
      " ❯ 1. Yes",
      "   2. Yes, allow all edits during this session (shift+tab)",
      "   3. No, and tell Claude what to do differently (esc)",
      "",
      " Esc to cancel",
    ];
    const out: string[] = [];
    for (const row of rows) {
      if (row.length <= width) {
        out.push(row);
        continue;
      }
      const indent = row.match(/^\s*/)![0].length + 3;
      out.push(row.slice(0, width));
      for (let rest = row.slice(width); rest; rest = rest.slice(width - indent))
        out.push(" ".repeat(indent) + rest.slice(0, width - indent));
    }
    return out;
  };
  const screen = (width: number, height: number, name?: string): string =>
    ["earlier conversation", "⏺ I'll edit the file.", ...block(width, name)]
      .slice(-height)
      .join("\n");

  test("its block hashes differently once its top is cut off", () => {
    assert.notEqual(
      promptKey(screen(120, 40).split("\n")),
      promptKey(screen(60, 40).split("\n"))
    );
  });

  test("cut by a narrower or a shorter pane, and whole again: one key", () => {
    let seen = paneSeen(screen(120, 40), true, null)!;
    const key = seen.key;
    for (const [w, h] of [
      [60, 40],
      [120, 8],
      [160, 50],
      [120, 40],
      [60, 20],
    ]) {
      const s = screen(w, h);
      seen = paneSeen(s, !!readPane(s).prompt, seen)!;
      assert.equal(seen.key, key, `${w}x${h}`);
    }
  });

  test("first read cut, then whole: one key", () => {
    const cut = paneSeen(screen(60, 40), true, null)!;
    assert.equal(paneSeen(screen(160, 50), true, cut)?.key, cut.key);
  });

  test("another prompt gets its own key, cut or whole", () => {
    const seen = paneSeen(screen(120, 40), true, null)!;
    assert.notEqual(
      paneSeen(screen(120, 40, "RowMarks.tsx"), true, seen)?.key,
      seen.key
    );
    assert.notEqual(
      paneSeen(screen(60, 40, "RowMarks.tsx"), true, seen)?.key,
      seen.key
    );
  });

  test("a few characters at the end of a prompt are not that prompt", () => {
    assert.equal(samePromptText("x".repeat(40) + "3.No", "3.No"), false);
    assert.equal(samePromptText("abc", "abc"), true);
  });

  test("the watch announces it once while it is read at three sizes", () => {
    const tracker = new WatchTracker();
    const events: string[] = [];
    let now = 0;
    let seen: PromptSeen | null = null;
    const poll = (status: "running" | "waiting", content?: string) => {
      seen = content
        ? paneSeen(content, !!readPane(content).prompt, seen)
        : null;
      const out: PromptEvent[] = [];
      const edge = tracker.observe(
        "claude-s1",
        status,
        (now += 3000),
        seen?.key ?? null,
        out
      );
      if (edge) events.push(`edge:${edge.to}:${edge.promptUp}`);
      for (const event of out) events.push(`prompt:${event.kind}`);
    };
    for (let i = 0; i < 3; i++) poll("running");
    for (const [w, h] of [
      [120, 40],
      [60, 40],
      [120, 8],
      [120, 40],
    ])
      for (let i = 0; i < 3; i++) poll("waiting", screen(w, h));
    assert.deepEqual(events, ["edge:waiting:true"]);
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
