import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { buildRows, type Row } from "../../components/Chat/rows";
import {
  FIND_CAP,
  findMatches,
  findStatus,
  fold,
  keepCurrent,
  matchRanges,
  plainMarkdown,
  rowText,
  step,
  updateIndex,
} from "../../components/Chat/find-model";
import type { ChatItem } from "../../lib/claude-transcript";

const ts = "2026-12-02T09:00:00Z";
let n = 0;
const user = (text: string): ChatItem => ({
  kind: "user",
  id: `u${++n}`,
  text,
  ts,
});
const says = (text: string): ChatItem => ({
  kind: "assistant",
  id: `a${++n}`,
  text,
  ts,
});

function find(items: ChatItem[], query: string) {
  const { rows, results } = buildRows(items);
  const index = updateIndex(null, rows, results);
  return { rows, results, index, ...findMatches(index, rows, query) };
}

describe("what is searched", () => {
  test("case and accents fold", () => {
    assert.equal(fold("Café ÉCOLE"), "cafe ecole");
    assert.equal(find([says("The Café is open")], "cafe").matches.length, 1);
    assert.equal(find([says("the cafe")], "CAFÉ").matches.length, 1);
  });

  test("the owner's text without the blocks AgentOS added", () => {
    const text =
      '[AgentOS: the user undid turn 3; files were restored]\n[AgentOS: attached session "build"]\nsecret summary words\n[AgentOS: end of attached session "build"]\nplease fix the login';
    const { rows, results } = buildRows([user(text)]);
    const shown = rowText(rows[0], results);
    assert.ok(shown.includes("please fix the login"));
    assert.ok(!shown.includes("undid"));
    assert.equal(find([user(text)], "undid").matches.length, 0);
    assert.equal(find([user(text)], "secret summary").matches.length, 0);
  });

  test("Claude's text without Markdown marks", () => {
    assert.equal(
      plainMarkdown(
        "## Plan\nUse **bold** and `code`, see [the docs](https://x.io/y)"
      ),
      "Plan\nUse bold and code, see the docs"
    );
    assert.equal(
      find([says("see [the docs](https://example.com)")], "example").matches
        .length,
      0
    );
    assert.equal(
      find([says("a **bold** word")], "bold word").matches.length,
      1
    );
  });

  test("a tool step is searched as its plain line, not its raw output", () => {
    const items: ChatItem[] = [
      { kind: "tool", id: "t1", name: "Bash", summary: "npm run build", ts },
      {
        kind: "result",
        id: "r1",
        toolUseId: "t1",
        isError: true,
        preview:
          "Exit code 1\nerror: No such module 'FeatherCore'\nrawonlyword",
      },
    ];
    assert.equal(find(items, "build failed").matches.length, 1);
    assert.equal(find(items, "featurecore").matches.length, 0);
    assert.equal(find(items, "rawonlyword").matches.length, 0);
  });
});

describe("matching", () => {
  test("no match, one, several in a row, and the cap", () => {
    assert.equal(find([says("hello")], "zz").matches.length, 0);
    assert.equal(find([says("hello")], "he").matches.length, 1);
    const several = find([says("ab ab ab"), says("ab")], "ab");
    assert.deepEqual(
      several.matches.map((m) => [m.rowId.slice(0, 1), m.n]),
      [
        ["a", 0],
        ["a", 1],
        ["a", 2],
        ["a", 0],
      ]
    );
    const lots = find([says("xy ".repeat(3000))], "xy");
    assert.equal(lots.matches.length, FIND_CAP);
    assert.equal(lots.capped, true);
    assert.equal(findStatus(lots, 2, "xy"), "3 of the latest 2,000");
  });

  test("past the cap, the newest matches are the ones kept", () => {
    const rows = [says("xy ".repeat(3000)), says("the newest xy")];
    const r = find(rows, "xy");
    assert.equal(r.capped, true);
    assert.equal(r.matches.length, FIND_CAP);
    const last = r.matches[r.matches.length - 1];
    assert.equal(last.n, 0);
    assert.notEqual(last.rowId, r.matches[0].rowId);
    // In order, and the oldest of the first row are the ones left out
    assert.equal(r.matches[0].n, 3000 - (FIND_CAP - 1));
    assert.equal(r.matches[FIND_CAP - 2].n, 2999);
  });

  test("under two characters searches nothing", () => {
    assert.equal(find([says("a a a")], "a").matches.length, 0);
    assert.equal(findStatus({ matches: [], capped: false }, -1, "a"), "");
  });

  test("the status line", () => {
    assert.equal(
      findStatus({ matches: [], capped: false }, -1, "zz"),
      "No matches"
    );
    assert.equal(
      findStatus({ matches: [{ rowId: "a", n: 0 }], capped: false }, 0, "zz"),
      "1 match"
    );
  });

  test("stepping wraps round", () => {
    assert.equal(step(3, 2, 1), 0);
    assert.equal(step(3, 0, -1), 2);
    assert.equal(step(3, -1, -1), 2);
    assert.equal(step(0, 0, 1), -1);
  });

  test("the current match survives new output", () => {
    const items = [says("needle one"), says("needle two")];
    const first = find(items, "needle");
    const current = first.matches[1];
    const more = find([...items, says("needle three")], "needle");
    // Rebuilt rows get fresh ids in this test, so match by the same ids
    const kept = keepCurrent(
      [...first.matches, { rowId: "new", n: 0 }],
      current
    );
    assert.equal(kept, 1);
    assert.equal(more.matches.length, 3);
    assert.equal(keepCurrent([], current), -1);
  });

  test("the index reuses unchanged rows", () => {
    const { rows, results } = buildRows([says("one"), says("two")]);
    const a = updateIndex(null, rows, results);
    const b = updateIndex(a, rows, results);
    assert.equal(a.get(rows[0].id), b.get(rows[0].id));
  });

  test("ranges in the original text, accents and all", () => {
    assert.deepEqual(matchRanges("Un café, un CAFE", "cafe"), [
      [3, 7],
      [12, 16],
    ]);
  });

  test("fast on a long chat: 6,000 rows under 50 ms", () => {
    const items: ChatItem[] = [];
    for (let i = 0; i < 3000; i++) {
      items.push(user(`question ${i} about the login screen and haptics`));
      items.push(
        says(`Here is **answer** ${i}: change \`LoginView\` and run the tests.`)
      );
    }
    const { rows, results } = buildRows(items);
    const index = updateIndex(null, rows, results);
    const t = performance.now();
    const r = findMatches(index, rows as Row[], "loginview");
    const ms = performance.now() - t;
    assert.equal(r.matches.length, FIND_CAP);
    const all = findMatches(index, rows as Row[], "question 2999");
    assert.equal(all.matches.length, 1);
    assert.ok(ms < 50, `${ms} ms`);
    // Appending output re-indexes only what is new
    const t2 = performance.now();
    updateIndex(index, rows, results);
    assert.ok(performance.now() - t2 < 50);
  });
});
