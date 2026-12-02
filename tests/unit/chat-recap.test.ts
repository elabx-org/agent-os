import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { buildRows } from "../../components/Chat/rows";
import { recapFor, workedText } from "../../components/Chat/recap";
import { newPartStart } from "../../lib/attention/rules";
import type { ChatItem } from "../../lib/claude-transcript";

const T0 = Date.parse("2026-12-02T09:00:00Z");
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();

let n = 0;
const id = () => `i${++n}`;
const user = (min: number, text = "do it"): ChatItem => ({
  kind: "user",
  id: id(),
  text,
  ts: at(min),
});
const says = (min: number, text = "Done."): ChatItem => ({
  kind: "assistant",
  id: id(),
  text,
  ts: at(min),
});
/** A tool call and, unless `result` is null, its result */
function tool(
  min: number,
  name: string,
  summary: string,
  result: Partial<Extract<ChatItem, { kind: "result" }>> | null = {}
): ChatItem[] {
  const callId = id();
  const call: ChatItem = {
    kind: "tool",
    id: callId,
    name,
    summary,
    ts: at(min),
  };
  if (result === null) return [call];
  return [
    call,
    {
      kind: "result",
      id: id(),
      toolUseId: callId,
      isError: false,
      preview: "",
      ...result,
    },
  ];
}

function recap(
  items: ChatItem[],
  seenMin: number,
  extra: Partial<Parameters<typeof recapFor>[0]> = {}
) {
  const { rows, results } = buildRows(items);
  const from = newPartStart(rows, T0 + seenMin * 60_000);
  return recapFor({ rows, results, from, status: "idle", ...extra });
}

const texts = (r: ReturnType<typeof recapFor>) => r.lines.map((l) => l.text);

describe("recap", () => {
  test("a short absence gives no card", () => {
    const r = recap([user(0), says(1), user(10), says(12)], 5);
    assert.equal(r.show, false);
    assert.equal(r.turns, 1);
  });

  test("nothing new, or never looked: no card", () => {
    const items = [user(0), says(30)];
    assert.equal(recap(items, 40).show, false);
    const { rows, results } = buildRows(items);
    assert.equal(recapFor({ rows, results, from: -1 }).show, false);
  });

  test("a long absence says what happened, in the chat's own words", () => {
    const items = [
      user(0, "old"),
      says(1),
      user(10, "build the thing"),
      ...tool(11, "Edit", "/src/a.ts", { added: 30, removed: 4 }),
      ...tool(12, "Edit", "/src/b.ts", { added: 90, removed: 34 }),
      ...tool(15, "Bash", "npm test", { preview: "# pass 46\n# fail 0" }),
      says(20),
      user(21, "and again"),
      ...tool(30, "Edit", "/src/c.ts", { added: 0, removed: 0 }),
      says(34, "Done."),
    ];
    const r = recap(items, 5, { status: "waiting" });
    assert.equal(r.show, true);
    assert.equal(r.turns, 2);
    assert.deepEqual(texts(r), [
      "Claude worked for 23 minutes over 2 turns",
      "Edited 3 files, +120 −38",
      "Tests passed, 46 tests",
      "Done. Waiting for your next message",
    ]);
  });

  test("a failure reads as failed, never as passed", () => {
    const items = [
      user(0),
      ...tool(1, "Bash", "npm test", { preview: "# pass 46\n# fail 0" }),
      ...tool(14, "Bash", "npm run build", {
        isError: true,
        preview: "Exit code 1\nerror: No such module 'FeatherCore'",
      }),
      says(15, "The build failed."),
    ];
    const r = recap(items, -1);
    const lines = texts(r);
    assert.ok(
      lines.includes("Build failed: No such module 'FeatherCore'"),
      lines.join(" | ")
    );
    assert.equal(r.lines.find((l) => l.text.startsWith("Build"))!.tone, "bad");
    // Failures come first
    assert.ok(
      lines.indexOf("Build failed: No such module 'FeatherCore'") <
        lines.indexOf("Tests passed, 46 tests")
    );
    assert.ok(!lines.some((l) => /Build (passed|finished)/.test(l)));
  });

  test("a failed edit with no later good one is said as failed", () => {
    const items = [
      user(0),
      ...tool(1, "Edit", "/a.ts", {
        isError: true,
        preview: "String not found",
      }),
      ...tool(12, "Edit", "/b.ts", { added: 1, removed: 1 }),
      says(13),
    ];
    const lines = texts(recap(items, -1));
    assert.ok(lines.includes("Edited 1 file, +1 −1"), lines.join(" | "));
    assert.ok(lines.includes("1 edit failed"));
  });

  test("still working", () => {
    const items = [
      user(0),
      ...tool(2, "Bash", "npm test", null),
      ...tool(12, "Read", "/a.ts", null),
    ];
    const r = recap(items, -1, { status: "running" });
    assert.deepEqual(texts(r).slice(-2), [
      "Running the tests",
      "Still working",
    ]);
  });

  test("waiting for permission, or for an answer", () => {
    const items = [user(0), says(11)];
    assert.equal(
      texts(recap(items, -1, { status: "waiting", asking: true })).at(-1),
      "Now waiting for your permission"
    );
    const ask = [
      user(0),
      says(5),
      ...tool(12, "AskUserQuestion", "Which?", null),
    ];
    assert.equal(
      texts(recap(ask, -1, { status: "waiting" })).at(-1),
      "Now waiting for your answer"
    );
    assert.equal(
      texts(recap(items, -1, { status: "idle", eventKind: "limited" })).at(-1),
      "Stopped at a usage limit"
    );
  });

  test("a truncated history says less", () => {
    const items = [
      says(0),
      ...tool(5, "Edit", "/a.ts", { added: 2, removed: 0 }),
      says(30),
    ];
    const r = recap(items, -100, { truncatedBefore: true, status: "idle" });
    assert.equal(r.show, true);
    assert.deepEqual(texts(r), [
      "More happened than is loaded here. Scroll up to read it all.",
      "Done. Waiting for your next message",
    ]);
  });

  test("edits whose counts are missing give no numbers", () => {
    const items = [
      user(0),
      ...tool(1, "Edit", "/a.ts", { added: 3, removed: 1 }),
      ...tool(2, "Write", "/b.ts", {}),
      says(15),
    ];
    const lines = texts(recap(items, -1));
    assert.ok(lines.includes("Edited 2 files"), lines.join(" | "));
  });

  test("worked time in words", () => {
    assert.equal(workedText(20_000), "under a minute");
    assert.equal(workedText(60_000), "1 minute");
    assert.equal(workedText(90 * 60_000), "90 minutes");
    assert.equal(workedText(100 * 60_000), "1 hour 40 minutes");
    assert.equal(workedText(120 * 60_000), "2 hours");
  });
  test("a file edited more than once: every change counts", () => {
    const items = [
      user(0),
      ...tool(1, "Edit", "/a.ts", { added: 100, removed: 50 }),
      says(2, "first"),
      user(3),
      ...tool(4, "Edit", "/a.ts", { added: 1, removed: 1 }),
      says(20),
    ];
    assert.ok(texts(recap(items, -1)).includes("Edited 1 file, +101 −51"));
  });

  test("a good edit then a failed one on the same file says both", () => {
    const items = [
      user(0),
      ...tool(1, "Edit", "/a.ts", { added: 40, removed: 2 }),
      says(2),
      user(3),
      ...tool(4, "Edit", "/a.ts", {
        isError: true,
        preview: "String not found",
      }),
      says(20),
    ];
    const lines = texts(recap(items, -1));
    assert.ok(lines.includes("Edited 1 file, +40 −2"), lines.join(" | "));
    assert.ok(lines.includes("1 edit failed"), lines.join(" | "));
  });

  test("a step with no result while waiting is never said as done", () => {
    const items = [
      user(0),
      says(5, "Let me run it"),
      ...tool(12, "Bash", "rm -rf build && npm run build", null),
    ];
    const lines = texts(recap(items, -1, { status: "waiting", asking: false }));
    assert.ok(!lines.some((l) => l.startsWith("Done")), lines.join(" | "));
    assert.equal(lines[lines.length - 1], "Now waiting for you");
  });

  test("a long wait inside a turn is not counted as work", () => {
    const items = [
      user(0),
      ...tool(1, "Bash", "npm run deploy", { preview: "ok" }),
      says(300, "Deployed"),
    ];
    assert.equal(recap(items, -1).show, false);
    const two = [
      user(0),
      ...tool(1, "Bash", "npm run deploy", { preview: "ok" }),
      says(300, "Deployed"),
      user(301),
      says(320),
    ];
    const first = texts(recap(two, -1))[0];
    assert.equal(
      first,
      "Claude worked for about 20 minutes over 2 turns, not counting long waits"
    );
  });

  test("a failed command the checks don't name is still said", () => {
    const items = [
      user(0),
      ...tool(1, "Bash", "swift build --product Feather", {
        isError: true,
        preview: "error: No such module 'FeatherCore'\nExit code 1",
      }),
      says(25, "It failed"),
    ];
    const lines = texts(recap(items, -1));
    const bad = lines.find((l) => l.includes("swift build"));
    assert.ok(bad, lines.join(" | "));
    assert.match(bad!, /failed/);
    assert.match(bad!, /FeatherCore/);
  });

  test("a command that failed and then worked is not said as failed", () => {
    const items = [
      user(0),
      ...tool(1, "Bash", "make all", { isError: true, preview: "boom" }),
      ...tool(20, "Bash", "make all", { preview: "ok" }),
      says(25),
    ];
    const lines = texts(recap(items, -1));
    assert.ok(!lines.some((l) => /failed/.test(l)), lines.join(" | "));
  });
});
