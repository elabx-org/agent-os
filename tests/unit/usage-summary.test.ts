import { test } from "node:test";
import assert from "node:assert/strict";
import type { HourRow } from "../../lib/usage/scan";
import {
  addDays,
  dayHourReader,
  localDayHour,
  summarize,
  validTimeZone,
  weekdayOf,
  type ProjectOf,
} from "../../lib/usage/summary";

// Saturday 5 Dec 2026, noon UTC
const NOW = Date.parse("2026-12-05T12:00:00.000Z");
const H = 3600_000;

function row(
  iso: string,
  chat: string,
  cwd: string,
  model = "claude-opus-5-5",
  input = 1000,
  output = 100
): HourRow {
  return {
    hour: Math.floor(Date.parse(iso) / H) * H,
    cwd,
    model,
    chat,
    input,
    output,
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    messages: 1,
  };
}

const projectOf: ProjectOf = (cwd) =>
  cwd.startsWith("/work/harbor")
    ? { key: "p1", name: "Harbor", projectId: "p1" }
    : {
        key: `cwd:${cwd.split("/").pop()}`,
        name: cwd.split("/").pop()!,
        projectId: null,
      };

const ROWS: HourRow[] = [
  // chat a over two hours and two days: one chat
  row("2026-12-05T09:10:00Z", "a", "/work/harbor"),
  row("2026-12-05T10:10:00Z", "a", "/work/harbor/app"),
  row("2026-12-04T10:10:00Z", "a", "/work/harbor"),
  // chat b, a model with no price
  row("2026-12-04T23:30:00Z", "b", "/work/sandbox", "claude-future-9"),
  // chat c, 20 days ago
  row("2026-11-15T08:00:00Z", "c", "/work/sandbox", "claude-sonnet-4-6"),
  // 60 days ago: in the grid, not in 30 days
  row("2026-10-06T08:00:00Z", "d", "/work/harbor"),
  // 100 days ago: in neither
  row("2026-08-27T08:00:00Z", "e", "/work/harbor"),
];

test("calendar helpers", () => {
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
  assert.equal(weekdayOf("2026-12-05"), 6);
  assert.equal(validTimeZone("Europe/London"), "Europe/London");
  assert.equal(validTimeZone("Mars/Base"), null);
  assert.equal(validTimeZone(""), null);
  assert.equal(validTimeZone(5), null);
  assert.deepEqual(
    localDayHour(Date.parse("2026-12-04T23:30:00Z"), "Asia/Tokyo"),
    {
      day: "2026-12-05",
      hour: 8,
    }
  );
});

test("7 days: totals, one bar a day, chats counted once, projects mapped", () => {
  const s = summarize({
    rows: ROWS,
    range: "7d",
    now: NOW,
    timeZone: "UTC",
    projectOf,
  });
  assert.equal(s.from, "2026-11-29");
  assert.equal(s.to, "2026-12-05");
  assert.equal(s.days.length, 7);
  assert.equal(s.totals.chats, 2);
  assert.equal(s.totals.messages, 4);
  assert.equal(s.totals.tokens, 4400);
  // b's model has no price: its tokens are counted, not costed
  assert.equal(s.totals.unpriced, 1100);
  // 3 Opus 5.5 rows: (1000 * 4 + 100 * 20) / 1e6 each
  assert.ok(Math.abs(s.totals.cost - 0.018) < 1e-12);
  const dec5 = s.days.find((d) => d.day === "2026-12-05")!;
  assert.equal(dec5.chats, 1);
  assert.equal(dec5.tokens, 2200);
  assert.equal(s.days.find((d) => d.day === "2026-12-04")!.chats, 2);
  assert.equal(s.busiest?.day, "2026-12-05");
  assert.deepEqual(
    s.projects.map((p) => [p.name, p.tokens, p.chats, p.model, p.projectId]),
    [
      ["Harbor", 3300, 1, "claude-opus-5-5", "p1"],
      ["sandbox", 1100, 1, "claude-future-9", null],
    ]
  );
  assert.deepEqual(s.hours, []);
});

test("days follow the time zone asked for", () => {
  const s = summarize({
    rows: ROWS,
    range: "7d",
    now: NOW,
    timeZone: "Asia/Tokyo",
    projectOf,
  });
  // b at 23:30 UTC on the 4th is the 5th in Tokyo
  assert.equal(s.days.find((d) => d.day === "2026-12-05")!.chats, 2);
  assert.equal(s.days.find((d) => d.day === "2026-12-04")!.chats, 1);
});

test("today: hours so far; 30 days reaches back 30 calendar days", () => {
  const today = summarize({
    rows: ROWS,
    range: "today",
    now: NOW,
    timeZone: "UTC",
    projectOf,
  });
  assert.equal(today.days.length, 1);
  assert.equal(today.hours.length, 13);
  assert.equal(today.hours[9].tokens, 1100);
  assert.equal(today.hours[10].tokens, 1100);
  assert.equal(today.totals.chats, 1);

  const month = summarize({
    rows: ROWS,
    range: "30d",
    now: NOW,
    timeZone: "UTC",
    projectOf,
  });
  assert.equal(month.days.length, 30);
  assert.equal(month.from, "2026-11-06");
  assert.equal(month.totals.chats, 3);
});

test("the grid: 12 whole weeks from a Monday, later days marked, busiest weekday", () => {
  const s = summarize({
    rows: ROWS,
    range: "7d",
    now: NOW,
    timeZone: "UTC",
    projectOf,
  });
  const days = s.activity.days;
  assert.equal(days.length, 84);
  assert.equal(weekdayOf(days[0].day), 1);
  assert.equal(days[0].day, "2026-09-14");
  assert.deepEqual(
    days.filter((d) => d.future).map((d) => d.day),
    ["2026-12-06"]
  );
  assert.equal(days.find((d) => d.day === "2026-10-06")!.chats, 1);
  assert.equal(days.find((d) => d.day === "2026-12-04")!.chats, 2);
  assert.ok(!days.some((d) => d.day === "2026-08-27"));
  // Friday the 4th has 2 chats
  assert.equal(s.activity.busiestWeekday, 5);
});

test("nothing yet: zeros, no busiest day, no busiest weekday", () => {
  const s = summarize({
    rows: [],
    range: "30d",
    now: NOW,
    timeZone: "UTC",
    projectOf,
  });
  assert.equal(s.totals.tokens, 0);
  assert.equal(s.busiest, null);
  assert.equal(s.activity.busiestWeekday, null);
  assert.deepEqual(s.projects, []);
  assert.ok(s.days.every((d) => d.tokens === 0 && d.chats === 0));
});

test("the fast day lookup agrees with Intl hour by hour, across a clock change and half-hour zones", () => {
  for (const tz of [
    "Europe/London",
    "America/New_York",
    "Asia/Kolkata",
    "America/St_Johns",
    "Australia/Lord_Howe",
    "UTC",
  ]) {
    const read = dayHourReader(tz);
    // 20 Mar to 10 Apr 2026 and 20 Oct to 10 Nov 2026: both changes
    for (const from of [Date.UTC(2026, 2, 20), Date.UTC(2026, 9, 20)])
      for (let ms = from; ms < from + 21 * 24 * H; ms += H)
        assert.deepEqual(
          read(ms),
          localDayHour(ms, tz),
          `${tz} ${new Date(ms).toISOString()}`
        );
  }
});
