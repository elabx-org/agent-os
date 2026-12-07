import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  findStacks,
  mergeWait,
  stackPlace,
  type StackPull,
} from "../../lib/pulls/stacks";
import {
  checksWords,
  placeText,
  reviewWords,
  stackHeader,
  stackInto,
  stackRoleLine,
} from "../../lib/pulls/stack-words";
import { actionsState } from "../../lib/pulls/sheet-words";
import { sheetStop, type SheetFacts } from "../../lib/pulls/write-rules";
import { stackedLine, stopLine, writeLine } from "../../lib/pulls/words";
import { stackBlocks, toRows } from "../../components/Pulls/filters";
import type { PullItem } from "../../lib/pulls/types";

const R = "acme-labs/harbor";
const pr = (
  number: number,
  branch: string,
  base: string,
  over: Partial<StackPull> = {}
): StackPull => ({ repo: R, number, branch, base, cross: false, ...over });

/** bottom #420 → main, #421 on it, #422 on #421, and lone #423 */
const THREE = [
  pr(422, "sync/status", "sync/send"),
  pr(423, "copy/welcome", "main"),
  pr(420, "sync/storage", "main"),
  pr(421, "sync/send", "sync/storage"),
];

const shape = (s: ReturnType<typeof findStacks>[number]) =>
  s.members.map((m) => [m.number, m.level, m.top, m.below]);

describe("finding stacks", () => {
  test("a chain of three, bottom first, with the lone one left out", () => {
    const stacks = findStacks(THREE);
    assert.equal(stacks.length, 1);
    const [s] = stacks;
    assert.equal(s.bottom, 420);
    assert.equal(s.base, "main");
    assert.equal(s.height, 3);
    assert.equal(s.splits, false);
    assert.deepEqual(shape(s), [
      [420, 1, 3, null],
      [421, 2, 3, 420],
      [422, 3, 3, 421],
    ]);
    assert.equal(stackPlace(stacks, R, 423), null);
    assert.equal(stackPlace(stacks, "ACME-LABS/Harbor", 421)?.member.level, 2);
  });

  test("no stacks without links; one pull request is never a stack", () => {
    assert.deepEqual(findStacks([]), []);
    assert.deepEqual(findStacks([pr(1, "a", "main")]), []);
    assert.deepEqual(findStacks([pr(1, "a", "main"), pr(2, "b", "main")]), []);
  });

  test("two on the same one: a tree that splits, each chain's own top", () => {
    const stacks = findStacks([
      pr(1, "base-work", "main"),
      pr(3, "right", "base-work"),
      pr(2, "left", "base-work"),
      pr(4, "left-more", "left"),
    ]);
    assert.equal(stacks.length, 1);
    const [s] = stacks;
    assert.equal(s.splits, true);
    assert.equal(s.height, 3);
    // Depth first, lower numbers first: 1, 2, 4, then 3
    assert.deepEqual(shape(s), [
      [1, 1, 3, null],
      [2, 2, 3, 1],
      [4, 3, 3, 2],
      [3, 2, 2, 1],
    ]);
    assert.deepEqual(s.members[0].above, [2, 3]);
  });

  test("a loop is no stack, and what hangs off a loop isn't either", () => {
    const stacks = findStacks([
      pr(1, "a", "b"),
      pr(2, "b", "a"),
      pr(3, "c", "a"),
      pr(10, "x", "main"),
      pr(11, "y", "x"),
    ]);
    assert.deepEqual(
      stacks.map((s) => s.bottom),
      [10]
    );
    // A pull request into its own branch is not its own stack
    assert.deepEqual(findStacks([pr(5, "same", "same")]), []);
  });

  test("a fork's branch is never the one below; a fork can sit on top", () => {
    const stacks = findStacks([
      pr(1, "feature", "main", { cross: true }),
      pr(2, "next", "feature"),
    ]);
    assert.deepEqual(stacks, [], "the fork's 'feature' lives in the fork");
    const onTop = findStacks([
      pr(1, "feature", "main"),
      pr(2, "feature", "feature", { cross: true }),
    ]);
    assert.deepEqual(
      onTop.map((s) => s.members.map((m) => m.number)),
      [[1, 2]]
    );
  });

  test("another repository's branch of the same name doesn't link", () => {
    const stacks = findStacks([
      pr(1, "sync/storage", "main", { repo: "acme-labs/feather" }),
      pr(2, "sync/send", "sync/storage"),
    ]);
    assert.deepEqual(stacks, []);
  });

  test("two open pull requests from one branch: the one below isn't clear, so no link", () => {
    const stacks = findStacks([
      pr(1, "feature", "main"),
      pr(2, "feature", "release"),
      pr(3, "next", "feature"),
    ]);
    assert.deepEqual(stacks, []);
  });

  test("the same pull request twice counts once; branch names match exactly", () => {
    const twice = findStacks([...THREE, pr(421, "sync/send", "sync/storage")]);
    assert.equal(twice[0].members.length, 3);
    assert.deepEqual(
      findStacks([pr(1, "Feature", "main"), pr(2, "next", "feature")]),
      []
    );
  });

  test("a long chain needs no deep call stack", () => {
    const long = Array.from({ length: 500 }, (_, i) =>
      pr(i + 1, `b${i + 1}`, i === 0 ? "main" : `b${i}`)
    );
    const [s] = findStacks(long.reverse());
    assert.equal(s.height, 500);
    assert.equal(s.members[0].top, 500);
    assert.equal(s.members[499].number, 500);
  });
});

describe("the merge rule: bottom first", () => {
  test("the bottom and a lone one can merge; the others wait", () => {
    assert.equal(mergeWait(THREE, THREE[2]), null);
    assert.equal(mergeWait(THREE, THREE[1]), null);
    assert.deepEqual(mergeWait(THREE, THREE[3]), { below: 420, bottom: 420 });
    assert.deepEqual(mergeWait(THREE, THREE[0]), { below: 421, bottom: 420 });
  });

  test("the pull request as just read wins over the list's copy", () => {
    // Retargeted onto main since the list was read: it can merge
    assert.equal(mergeWait(THREE, pr(422, "sync/status", "main")), null);
    // Not in the list at all, but going into #421's branch: it waits
    assert.deepEqual(mergeWait(THREE, pr(430, "extra", "sync/send")), {
      below: 421,
      bottom: 420,
    });
  });

  test("it holds where the stack isn't clear: a loop, or two from one branch", () => {
    const loop = [pr(1, "a", "b"), pr(2, "b", "a")];
    assert.deepEqual(mergeWait(loop, loop[0]), { below: 2, bottom: null });
    const two = [
      pr(1, "feature", "main"),
      pr(2, "feature", "release"),
      pr(3, "next", "feature"),
    ];
    assert.deepEqual(mergeWait(two, two[2]), { below: 1, bottom: null });
  });

  test("a fork's head of the same name doesn't hold it", () => {
    const list = [
      pr(1, "feature", "main", { cross: true }),
      pr(2, "next", "feature"),
    ];
    assert.equal(mergeWait(list, list[1]), null);
  });

  test("the sheet stops a merge that waits, before anything else; approve never", () => {
    const facts: SheetFacts = {
      action: "merge",
      open: true,
      isDraft: false,
      author: "river-dev",
      viewer: "harbor-owner",
      conflicts: true,
      base: "sync/send",
      settings: null,
      waits: { below: 421, bottom: 420 },
    };
    assert.equal(sheetStop(facts), "stacked");
    assert.equal(sheetStop({ ...facts, waits: null }), "conflicts");
    assert.equal(sheetStop({ ...facts, isDraft: true }), "draft");
    assert.equal(sheetStop({ ...facts, action: "approve" }), null);
  });

  test("the lines name the one to merge first, in plain words", () => {
    assert.equal(
      stopLine("merge", "stacked", "sync/send", { below: 421, bottom: 420 }),
      "It goes into the branch of #421, which isn't merged yet. Merge the bottom of the stack, #420, first."
    );
    assert.equal(
      stackedLine({ below: 420, bottom: 420 }),
      "It goes into the branch of #420, which isn't merged yet. Merge #420 first."
    );
    assert.equal(
      stackedLine({ below: 2, bottom: null }),
      "It goes into the branch of #2, which isn't merged yet. Merge that one first, or merge this one on GitHub."
    );
    assert.equal(
      writeLine("merge", { state: "refused", reason: "stacked" }, "x", {
        below: 421,
        bottom: 420,
      }),
      "It goes into the branch of #421, which isn't merged yet, so nothing was sent. Merge the bottom of the stack, #420, first."
    );
    for (const l of [stackedLine(null), stackedLine(null, false)])
      assert.match(l, /another open pull request/);
  });

  test("Merge is off beside it, with the reason; Approve stays", () => {
    const base = {
      prState: "open" as const,
      isDraft: false,
      mineWhy: null,
      conflicts: false,
      blockers: 1,
      base: "sync/send",
    };
    const st = actionsState({ ...base, waits: { below: 421, bottom: 420 } });
    assert.equal(st.merge, false);
    assert.equal(st.mergeMuted, false);
    assert.equal(st.approve, true);
    assert.deepEqual(st.lines, [stackedLine({ below: 421, bottom: 420 })]);
    // The stack's line, not conflicts with a branch that merges first anyway
    const both = actionsState({
      ...base,
      conflicts: true,
      waits: { below: 421, bottom: 420 },
    });
    assert.equal(both.lines.length, 1);
    const free = actionsState(base);
    assert.equal(free.merge, true);
    assert.equal(free.mergeMuted, true);
  });
});

describe("the list and the Stack section", () => {
  const item = (p: StackPull, updatedAt: number): PullItem => ({
    ...p,
    title: `Pull ${p.number}`,
    url: `https://github.com/${p.repo}/pull/${p.number}`,
    author: "river-dev",
    isDraft: false,
    headSha: "a".repeat(40),
    createdAt: 0,
    updatedAt,
    review: null,
    reviewRequested: false,
    mine: false,
    mineWhy: null,
    checks: { total: 0, failed: 0, running: 0, passed: 0 },
    chat: null,
  });
  const rows = toRows(
    THREE.map((p, i) => item(p, 100 - i)),
    new Map()
  );

  test("a stack's rows come together where its first one is, bottom first", () => {
    const blocks = stackBlocks(rows, rows);
    assert.deepEqual(
      blocks.map((b) =>
        b.kind === "row"
          ? b.row.item.number
          : b.rows.map((r) => [r.row.item.number, placeText(r.member)])
      ),
      [
        [
          [420, "1 of 3"],
          [421, "2 of 3"],
          [422, "3 of 3"],
        ],
        423,
      ]
    );
  });

  test("a filter that hides some keeps the stack's size and places", () => {
    const kept = rows.filter((r) => r.item.number === 422);
    const blocks = stackBlocks(rows, kept);
    assert.equal(blocks.length, 1);
    const b = blocks[0];
    assert.equal(b.kind, "stack");
    if (b.kind !== "stack") return;
    assert.equal(stackHeader(b.stack), "Stack of 3");
    assert.equal(stackInto(b.stack), "into main");
    assert.deepEqual(
      b.rows.map((r) => placeText(r.member)),
      ["3 of 3"]
    );
  });

  test("each one's role, checks and review in words", () => {
    const [s] = findStacks(THREE);
    assert.equal(
      stackRoleLine(s, s.members[0]),
      "This is the bottom of the stack: it goes into main, and 1 pull request goes into it. Merge it first."
    );
    assert.equal(
      stackRoleLine(s, s.members[2]),
      "This goes into the branch of #421. When #421 is merged and its branch deleted, GitHub moves this one onto the branch #421 went into."
    );
    const c = (failed: number, running: number, total: number) => ({
      checks: { failed, running, total, passed: total - failed - running },
    });
    assert.equal(checksWords(c(2, 1, 4)), "2 checks failing");
    assert.equal(checksWords(c(0, 1, 2)), "Checks running");
    assert.equal(checksWords(c(0, 0, 0)), "No checks");
    assert.equal(checksWords(c(0, 0, 2)), "Checks passed");
    assert.equal(reviewWords({ review: "review_required" }), "Review needed");
    assert.equal(reviewWords({ review: null }), null);
  });
});
