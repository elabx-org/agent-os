/**
 * Pipeline triggers' pure rules (lib/pipelines/triggers.ts): what a
 * trigger may be, which branches a pattern watches, that the first look
 * records without firing and a commit fires once, a waiting commit's wait
 * and skip, the cap, and the words the page shows.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  branchMatches,
  capLeft,
  cleanPerHour,
  cleanTriggerSpec,
  decideEvent,
  GRACE_MS,
  mergePending,
  observe,
  readSource,
  readSpec,
  sourceText,
  specText,
  stateLine,
  stateOf,
  triggerText,
} from "../../lib/pipelines/triggers";

const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);

test("a trigger from a body: the three kinds, strictly", () => {
  const ok = (raw: unknown) => {
    const got = cleanTriggerSpec(raw, "Europe/London");
    assert.ok(got.ok, JSON.stringify(raw));
    return got.ok ? got.spec : null;
  };
  assert.deepEqual(ok({ kind: "push" }), { kind: "push", branch: null });
  assert.deepEqual(ok({ kind: "push", branch: "release/*" }), {
    kind: "push",
    branch: "release/*",
  });
  assert.deepEqual(ok({ kind: "pull_request", base: "main" }), {
    kind: "pull_request",
    base: "main",
  });
  assert.deepEqual(
    ok({ kind: "schedule", when: { kind: "weekdays", time: "08:00" } }),
    {
      kind: "schedule",
      when: { kind: "weekdays", time: "08:00" },
      timezone: "Europe/London",
    }
  );
  assert.equal(
    (
      ok({
        kind: "schedule",
        when: { kind: "daily", time: "09:30" },
        timezone: "America/New_York",
      }) as { timezone: string }
    ).timezone,
    "America/New_York"
  );
  for (const bad of [
    null,
    [],
    "push",
    { kind: "webhook" },
    { kind: "push", branch: "../etc" },
    { kind: "push", branch: "-x" },
    { kind: "push", branch: "a b" },
    { kind: "push", branch: 7 },
    { kind: "push", extra: 1 },
    { kind: "pull_request", base: "rel/*" },
    { kind: "schedule", when: { kind: "manual", time: "00:00" } },
    { kind: "schedule", when: { kind: "daily", time: "25:00" } },
    {
      kind: "schedule",
      when: { kind: "daily", time: "08:00" },
      timezone: "Mars/Base",
    },
    { kind: "schedule", when: { kind: "daily", time: "08:00" }, on: true },
  ])
    assert.equal(cleanTriggerSpec(bad, "UTC").ok, false, JSON.stringify(bad));
});

test("a stored spec reads back the same", () => {
  for (const spec of [
    { kind: "push" as const, branch: "main" },
    { kind: "pull_request" as const, base: null },
    {
      kind: "schedule" as const,
      when: { kind: "weekly" as const, time: "07:15", day: 2 },
      timezone: "UTC",
    },
  ])
    assert.deepEqual(readSpec(spec.kind, specText(spec)), spec);
  assert.equal(readSpec("push", "not json"), null);
});

test("branch patterns: * stays in one part, ** crosses, else exact", () => {
  assert.ok(branchMatches("main", "main"));
  assert.ok(!branchMatches("main", "main2"));
  assert.ok(branchMatches("release/*", "release/1.2"));
  assert.ok(!branchMatches("release/*", "release/1/2"));
  assert.ok(branchMatches("release/**", "release/1/2"));
  assert.ok(branchMatches("feat-*", "feat-x"));
  assert.ok(!branchMatches("feat.*", "featx"));
});

test("the first look records every head and fires nothing", () => {
  const first = observe(
    {},
    false,
    [{ key: "b:main", sha: A, branch: "main" }],
    1
  );
  assert.deepEqual(first.events, []);
  assert.deepEqual(first.seen, { "b:main": A });
});

test("a new commit fires once; the same commit never again", () => {
  const seen = { "b:main": A };
  const next = observe(
    seen,
    true,
    [{ key: "b:main", sha: B, branch: "main" }],
    5
  );
  assert.equal(next.events.length, 1);
  assert.equal(next.events[0].sha, B);
  assert.equal(next.events[0].branch, "main");
  const again = observe(
    next.seen,
    true,
    [{ key: "b:main", sha: B, branch: "main" }],
    6
  );
  assert.deepEqual(again.events, []);
  // A pull request that closes and comes back with the same commit: no fire
  const closed = observe({ "pr:7": C }, true, [], 7);
  assert.deepEqual(closed.seen, { "pr:7": C });
  const back = observe(closed.seen, true, [{ key: "pr:7", sha: C, pr: 7 }], 8);
  assert.deepEqual(back.events, []);
});

test("waiting commits: one per branch or pull request, its newest", () => {
  const merged = mergePending(
    [{ key: "b:main", sha: A, at: 1, branch: "main" }],
    [
      { key: "b:main", sha: B, at: 2, branch: "main" },
      { key: "pr:3", sha: C, at: 2, pr: 3 },
    ]
  );
  assert.deepEqual(
    merged.map((e) => [e.key, e.sha]),
    [
      ["b:main", B],
      ["pr:3", C],
    ]
  );
});

test("a waiting commit runs, waits while blocked, and is skipped after 2 hours", () => {
  assert.deepEqual(decideEvent({ at: 0 }, 1000, null, null), { do: "run" });
  assert.deepEqual(decideEvent({ at: 0 }, 1000, "Mac is offline", null), {
    do: "wait",
    why: "Mac is offline",
  });
  const skip = decideEvent(
    { at: 0 },
    GRACE_MS + 1,
    null,
    "Mac Studio is offline"
  );
  assert.equal(skip.do, "skip");
  assert.match(
    (skip as { line: string }).line,
    /^Skipped after waiting 2 hours: Mac Studio is offline$/
  );
});

test("the hourly cap and its setting", () => {
  assert.equal(capLeft(5, 6), 1);
  assert.equal(capLeft(6, 6), 0);
  assert.equal(capLeft(9, 6), 0);
  assert.equal(cleanPerHour(6), 6);
  for (const bad of [0, 61, 2.5, "6", null])
    assert.equal(cleanPerHour(bad), null);
});

test("what a run says started it", () => {
  assert.equal(sourceText({ kind: "schedule" }), "schedule");
  assert.equal(
    sourceText({ kind: "push", branch: "main", sha: A }),
    "push to main aaaaaaa"
  );
  assert.equal(
    sourceText({ kind: "pull_request", pr: 12 }),
    "pull request #12"
  );
  const read = readSource(
    JSON.stringify({
      kind: "pull_request",
      pr: 12,
      sha: B,
      triggerId: "tr_x",
      text: "evil",
    })
  );
  // The text is always made here, never taken from the record
  assert.equal(read?.text, "pull request #12");
  assert.equal(readSource("nope"), null);
  assert.equal(readSource(JSON.stringify({ kind: "webhook" })), null);
});

test("the page's words: plain, and approval again when it changed", () => {
  assert.equal(
    triggerText({ kind: "push", branch: null }, "main"),
    "When main is pushed"
  );
  assert.equal(
    triggerText({ kind: "push", branch: "release/*" }),
    "When a branch matching release/* is pushed"
  );
  assert.equal(
    triggerText({ kind: "pull_request", base: "main" }),
    "When a pull request into main changes"
  );
  assert.equal(
    triggerText({
      kind: "schedule",
      when: { kind: "weekdays", time: "08:00" },
      timezone: "UTC",
    }),
    "Weekdays at 08:00 (UTC)"
  );
  assert.equal(
    stateOf({ enabled: true, pausedWhy: null, approved: false }),
    "needs_approval"
  );
  assert.equal(
    stateOf({ enabled: false, pausedWhy: "x", approved: true }),
    "paused"
  );
  assert.equal(
    stateOf({ enabled: false, pausedWhy: null, approved: true }),
    "off"
  );
  assert.match(
    stateLine({
      state: "needs_approval",
      pausedWhy: null,
      waitWhy: null,
      pollError: null,
      waiting: 0,
    })!,
    /^Needs your approval again/
  );
});
