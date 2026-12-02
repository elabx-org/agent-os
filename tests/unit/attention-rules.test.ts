import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  isSnoozed,
  isUnread,
  newPartStart,
  onScreenSessions,
  quietKind,
  snoozeHoldVerdict,
  snoozeLong,
  snoozeShort,
  snoozeState,
  unreadReason,
} from "../../lib/attention/rules";
import {
  checkedTimes,
  isMarkId,
  isMarkMachine,
  markKey,
  splitMarkKey,
  type AttentionMark,
} from "../../lib/attention/types";

const mark = (over: Partial<AttentionMark> = {}): AttentionMark => ({
  machine: "",
  id: "s1",
  seenAt: null,
  unreadAt: null,
  eventAt: null,
  eventKind: null,
  asking: false,
  snoozedAt: null,
  snoozeUntil: null,
  pinned: false,
  hasNote: false,
  pinCount: 0,
  ...over,
});

describe("unread", () => {
  test("no mark, nothing happened, or on screen: not unread", () => {
    assert.equal(isUnread(null, false), false);
    assert.equal(isUnread(mark(), false), false);
    assert.equal(isUnread(mark({ eventAt: 10 }), true), false);
  });
  test("an event after the last look is unread", () => {
    assert.equal(isUnread(mark({ eventAt: 10, seenAt: 5 }), false), true);
    assert.equal(isUnread(mark({ eventAt: 10, seenAt: 10 }), false), false);
    assert.equal(isUnread(mark({ eventAt: 10 }), false), true);
  });
  test("Mark as unread stands until a later look", () => {
    assert.equal(isUnread(mark({ seenAt: 20, unreadAt: 30 }), false), true);
    assert.equal(isUnread(mark({ seenAt: 40, unreadAt: 30 }), false), false);
  });
  test("the reason in words", () => {
    assert.equal(
      unreadReason(mark({ eventAt: 10, eventKind: "finished" })),
      "Finished a turn"
    );
    assert.equal(
      unreadReason(mark({ eventAt: 10, eventKind: "needsYou" })),
      "Needs you"
    );
    assert.equal(
      unreadReason(mark({ eventAt: 10, eventKind: "limited" })),
      "Hit a usage limit"
    );
    assert.equal(
      unreadReason(mark({ eventAt: 5, seenAt: 8, unreadAt: 9 })),
      "Marked unread"
    );
    assert.equal(unreadReason(mark({ eventAt: 5, seenAt: 8 })), null);
  });
});

describe("snooze", () => {
  const now = 1_000_000;
  test("a snooze with no end lasts until it is ended", () => {
    assert.equal(isSnoozed(mark({ snoozedAt: 1 }), now), true);
    assert.equal(snoozeState(mark({ snoozedAt: 1 }), now, "idle"), "snoozed");
  });
  test("a snooze past its end has ended by itself", () => {
    const m = mark({ snoozedAt: 1, snoozeUntil: now });
    assert.equal(isSnoozed(m, now), false);
    assert.equal(snoozeState(m, now, "waiting"), "none");
    assert.equal(
      isSnoozed(mark({ snoozedAt: 1, snoozeUntil: now + 1 }), now),
      true
    );
  });
  test("a prompt that is up passes over it", () => {
    const m = mark({ snoozedAt: 1, asking: true });
    assert.equal(snoozeState(m, now, "waiting"), "passed");
    // Answered and working again: quiet once more
    assert.equal(snoozeState(m, now, "running"), "snoozed");
    assert.equal(
      snoozeState(mark({ snoozedAt: 1 }), now, "waiting"),
      "snoozed"
    );
  });
  test("which kinds a snooze quiets", () => {
    for (const k of ["finished", "limited", "resumed", "settled"])
      assert.equal(quietKind(k), true, k);
    for (const k of [
      "needsYou",
      "agentNeedsYou",
      "fromMachine",
      "test",
      "agentFinished",
    ])
      assert.equal(quietKind(k), false, k);
    // The full-access safety notice is a "finished" that always tells
    assert.equal(quietKind("finished", true), false);
  });
  test("the hold verdict", () => {
    const snoozed = mark({ snoozedAt: 1 });
    const v = (over: Partial<Parameters<typeof snoozeHoldVerdict>[0]>) =>
      snoozeHoldVerdict({
        flagOn: true,
        mark: snoozed,
        kind: "finished",
        now,
        ...over,
      });
    assert.equal(v({}), true);
    assert.equal(v({ flagOn: false }), false);
    assert.equal(v({ kind: "needsYou" }), false);
    assert.equal(v({ alwaysTell: true }), false);
    assert.equal(v({ mark: null }), false);
    assert.equal(
      v({ mark: mark({ snoozedAt: 1, snoozeUntil: now - 1 }) }),
      false
    );
  });
  test("its words", () => {
    assert.equal(
      snoozeShort(mark({ snoozeUntil: null }), 0, "UTC"),
      "Until you end it"
    );
    assert.equal(
      snoozeLong(
        mark({ snoozeUntil: Date.parse("1970-01-01T15:00:00Z") }),
        0,
        "UTC"
      ),
      "Snoozed until 3:00 pm"
    );
  });
});

describe("on screen", () => {
  const base = {
    visible: true,
    covered: false,
    viewMode: "chat",
    focused: "a",
  };
  test("the focused pane's chat or terminal counts", () => {
    assert.deepEqual(onScreenSessions(base), ["a"]);
    assert.deepEqual(onScreenSessions({ ...base, viewMode: "terminal" }), [
      "a",
    ]);
    assert.deepEqual(onScreenSessions({ ...base, viewMode: "changes" }), []);
  });
  test("a hidden page or a covering page counts nothing", () => {
    assert.deepEqual(onScreenSessions({ ...base, visible: false }), []);
    assert.deepEqual(
      onScreenSessions({ ...base, covered: true, others: ["b"] }),
      []
    );
  });
  test("other drawn panes, once each, at most eight", () => {
    const others = ["a", "b", null, "c", "d", "e", "f", "g", "h", "i"];
    const out = onScreenSessions({ ...base, others });
    assert.equal(out.length, 8);
    assert.deepEqual(out.slice(0, 3), ["a", "b", "c"]);
  });
});

describe("new part start", () => {
  const rows = [
    { kind: "user", ts: "2026-12-02T10:00:00Z" },
    { kind: "tools", tools: [{ ts: "2026-12-02T10:05:00Z" }] },
    { kind: "assistant", ts: "2026-12-02T10:10:00Z" },
  ];
  test("the first row newer than the look", () => {
    assert.equal(newPartStart(rows, Date.parse("2026-12-02T10:01:00Z")), 1);
    assert.equal(newPartStart(rows, Date.parse("2026-12-02T09:00:00Z")), 0);
    assert.equal(newPartStart(rows, Date.parse("2026-12-02T11:00:00Z")), 3);
    assert.equal(newPartStart(rows, null), -1);
  });
});

describe("keys and input", () => {
  test("keys never collide across machines", () => {
    assert.equal(markKey("", "abc"), "abc");
    assert.equal(markKey("m_0123456789ab", "abc"), "m_0123456789ab:abc");
    assert.deepEqual(splitMarkKey("hub:abc"), { machine: "hub", id: "abc" });
    assert.deepEqual(splitMarkKey("abc"), { machine: "", id: "abc" });
  });
  test("ids and machines", () => {
    assert.ok(isMarkId("9f1c-ab_2"));
    assert.ok(!isMarkId("a/b"));
    assert.ok(!isMarkId("x".repeat(81)));
    assert.ok(!isMarkId(""));
    for (const m of ["", "hub", "m_0123456789ab"])
      assert.ok(isMarkMachine(m), m);
    for (const m of ["m_0123", "HUB", "m_0123456789ag", null, 3])
      assert.ok(!isMarkMachine(m), String(m));
  });
  test("snooze times stay in their ranges", () => {
    assert.deepEqual(checkedTimes({ evening: "18:00", morning: "08:00" }), {
      evening: "18:00",
      morning: "08:00",
    });
    assert.equal(checkedTimes({ evening: "14:59", morning: "08:00" }), null);
    assert.equal(checkedTimes({ evening: "18:00", morning: "11:01" }), null);
    assert.equal(checkedTimes({ evening: "6pm", morning: "08:00" }), null);
    assert.equal(checkedTimes(null), null);
  });
});
