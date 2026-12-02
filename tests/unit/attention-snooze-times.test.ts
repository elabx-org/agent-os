import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  clockText,
  snoozeChoices,
  snoozeEndText,
  snoozeChip,
  dayTimeText,
  zonedTime,
} from "../../lib/attention/rules";

const Z = (iso: string) => Date.parse(iso);
const byId = (choices: ReturnType<typeof snoozeChoices>) =>
  Object.fromEntries(choices.map((c) => [c.id, c]));

describe("snoozeChoices", () => {
  test("Europe/London on the day summer time starts", () => {
    // 09:00 BST
    const now = Z("2026-03-29T08:00:00Z");
    const c = byId(snoozeChoices(now, "Europe/London"));
    assert.equal(c.hour.until, now + 3_600_000);
    assert.equal(c.evening.until, Z("2026-03-29T17:00:00Z"));
    assert.equal(c.evening.label, "Until this evening (6:00 pm)");
    assert.equal(c.morning.until, Z("2026-03-30T07:00:00Z"));
    assert.equal(c.morning.label, "Until tomorrow morning (8:00 am)");
    assert.equal(c.forever.until, null);
  });

  test("Europe/London the night before summer time starts", () => {
    const now = Z("2026-03-28T22:00:00Z");
    const c = byId(snoozeChoices(now, "Europe/London"));
    assert.equal(c.evening, undefined);
    assert.equal(c.morning.until, Z("2026-03-29T07:00:00Z"));
  });

  test("Europe/London the night before summer time ends", () => {
    const now = Z("2026-10-24T21:00:00Z"); // 22:00 BST
    const c = byId(snoozeChoices(now, "Europe/London"));
    assert.equal(c.morning.until, Z("2026-10-25T08:00:00Z")); // 08:00 GMT
  });

  test("America/Los_Angeles on both change days", () => {
    // 21:00 PST, 7 March; the morning after is in PDT
    let c = byId(
      snoozeChoices(Z("2026-03-08T05:00:00Z"), "America/Los_Angeles")
    );
    assert.equal(c.morning.until, Z("2026-03-08T15:00:00Z"));
    // 20:00 PDT, 31 October; the morning after is in PST
    c = byId(snoozeChoices(Z("2026-11-01T03:00:00Z"), "America/Los_Angeles"));
    assert.equal(c.morning.until, Z("2026-11-01T16:00:00Z"));
    // The evening of the change day itself, from 10:00 PST
    c = byId(snoozeChoices(Z("2026-11-01T18:00:00Z"), "America/Los_Angeles"));
    assert.equal(c.evening.until, Z("2026-11-02T02:00:00Z"));
  });

  test("Asia/Kolkata, half an hour off the hour", () => {
    const now = Z("2026-12-02T04:30:00Z"); // 10:00 IST
    const c = byId(snoozeChoices(now, "Asia/Kolkata"));
    assert.equal(c.evening.until, Z("2026-12-02T12:30:00Z"));
    assert.equal(c.morning.until, Z("2026-12-03T02:30:00Z"));
  });

  test("at 2 am the morning is the same day: 'this morning'", () => {
    const now = Z("2026-12-02T02:00:00Z");
    const c = byId(snoozeChoices(now, "Europe/London"));
    assert.equal(c.morning.label, "Until this morning (8:00 am)");
    assert.equal(c.morning.until, Z("2026-12-02T08:00:00Z"));
    assert.ok(c.evening);
  });

  test("the evening is offered only while it is an hour or more away", () => {
    assert.ok(byId(snoozeChoices(Z("2026-12-02T17:00:00Z"), "UTC")).evening);
    assert.equal(
      byId(snoozeChoices(Z("2026-12-02T17:01:00Z"), "UTC")).evening,
      undefined
    );
  });

  test("the owner's own times", () => {
    const c = byId(
      snoozeChoices(Z("2026-12-02T09:00:00Z"), "UTC", {
        evening: "20:30",
        morning: "07:15",
      })
    );
    assert.equal(c.evening.label, "Until this evening (8:30 pm)");
    assert.equal(c.evening.until, Z("2026-12-02T20:30:00Z"));
    assert.equal(c.morning.until, Z("2026-12-03T07:15:00Z"));
  });

  test("an unknown zone falls back to UTC", () => {
    const c = byId(snoozeChoices(Z("2026-12-02T09:00:00Z"), "Not/AZone"));
    assert.equal(c.evening.until, Z("2026-12-02T18:00:00Z"));
  });
});

describe("snooze times in words", () => {
  test("clockText", () => {
    assert.equal(clockText(0), "12:00 am");
    assert.equal(clockText(12 * 60), "12:00 pm");
    assert.equal(clockText(15 * 60 + 5), "3:05 pm");
  });
  test("today, tomorrow and later", () => {
    const now = Z("2026-12-02T10:00:00Z");
    assert.equal(
      snoozeEndText(Z("2026-12-02T15:00:00Z"), now, "UTC"),
      "3:00 pm"
    );
    assert.equal(
      snoozeEndText(Z("2026-12-03T08:00:00Z"), now, "UTC"),
      "tomorrow, 8:00 am"
    );
    assert.equal(
      snoozeEndText(Z("2026-12-05T08:00:00Z"), now, "UTC"),
      "Sat 5 Dec, 8:00 am"
    );
    // In the owner's zone, not the server's
    assert.equal(
      snoozeEndText(Z("2026-12-02T15:00:00Z"), now, "Asia/Kolkata"),
      "8:30 pm"
    );
  });
  test("the narrow row's chip", () => {
    const now = Z("2026-12-02T10:00:00Z");
    const at = (iso: string) => ({ snoozeUntil: Z(iso) });
    assert.equal(snoozeChip(at("2026-12-02T15:00:00Z"), now, "UTC"), "3 pm");
    assert.equal(snoozeChip(at("2026-12-02T15:23:00Z"), now, "UTC"), "3:23 pm");
    assert.equal(
      snoozeChip(at("2026-12-03T08:00:00Z"), now, "UTC"),
      "Thu 8 am"
    );
    assert.equal(snoozeChip({ snoozeUntil: null }, now, "UTC"), "");
  });
  test("a pinned message's day and time", () => {
    const now = Z("2026-12-02T10:00:00Z");
    assert.equal(dayTimeText(Z("2026-12-02T08:05:00Z"), now, "UTC"), "8:05 am");
    assert.equal(
      dayTimeText(Z("2026-12-01T14:24:00Z"), now, "UTC"),
      "yesterday, 2:24 pm"
    );
    assert.equal(
      dayTimeText(Z("2026-11-30T14:24:00Z"), now, "UTC"),
      "30 Nov, 2:24 pm"
    );
    assert.equal(
      dayTimeText(Z("2025-11-30T14:24:00Z"), now, "UTC"),
      "30 Nov 2025, 2:24 pm"
    );
  });
  test("zonedTime round-trips a London summer evening", () => {
    assert.equal(
      zonedTime(2026, 7, 1, 18 * 60, "Europe/London"),
      Z("2026-07-01T17:00:00Z")
    );
  });
});
