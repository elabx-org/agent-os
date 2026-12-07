import { test } from "node:test";
import assert from "node:assert/strict";
import {
  afterRun,
  automationsSubline,
  callerRefusal,
  clockText,
  decideDue,
  groupOf,
  nextRunAfter,
  nextRuns,
  nextText,
  parseSchedule,
  planCreate,
  planUpdate,
  runNotice,
  scheduleText,
  startedLine,
  startsLeft,
  whenText,
  zonedInstant,
  zonedParts,
  type CallerFacts,
} from "../../lib/automations/rules";
import {
  AUTO_REFUSALS,
  FAILURES_TO_PAUSE,
  GRACE_MS,
  NAME_MAX,
  PROMPT_MAX,
  STARTS_PER_HOUR,
  type Schedule,
} from "../../lib/automations/types";

const LONDON = "Europe/London";
const NY = "America/New_York";
const iso = (t: number | null) =>
  t === null ? null : new Date(t).toISOString();

const owner: CallerFacts = {
  flagOn: true,
  machineMode: false,
  overLink: false,
  fromMachine: false,
  agent: false,
  owner: true,
  ownerRead: true,
};

test("callerRefusal: only the owner's page, reading included", () => {
  assert.equal(callerRefusal(owner, "read"), null);
  assert.equal(callerRefusal(owner, "write"), null);
  // Flag off, or a linked machine running AgentOS: as if it weren't there
  assert.equal(callerRefusal({ ...owner, flagOn: false }, "read")?.status, 404);
  assert.equal(
    callerRefusal({ ...owner, machineMode: true }, "write")?.status,
    404
  );
  // A linked machine, or anything over the link, even with the owner's proof
  for (const facts of [
    { ...owner, fromMachine: true },
    { ...owner, overLink: true },
  ]) {
    for (const need of ["read", "write"] as const) {
      const r = callerRefusal(facts, need);
      assert.equal(r?.status, 403);
      assert.equal(r?.code, "machine");
    }
  }
  // A chat, even one that forged the owner's proof
  for (const need of ["read", "write"] as const) {
    const r = callerRefusal({ ...owner, agent: true }, need);
    assert.equal(r?.status, 403);
    assert.equal(r?.code, "owner_only");
    assert.equal(r?.error, AUTO_REFUSALS.ownerOnly);
  }
  // No proof at all
  assert.equal(
    callerRefusal({ ...owner, owner: false, ownerRead: false }, "read")?.code,
    "user_only"
  );
  assert.equal(
    callerRefusal({ ...owner, owner: false }, "write")?.code,
    "user_only"
  );
});

const good = {
  name: "Morning pull request summary",
  prompt: "Look at every open pull request. Change nothing.",
  projectId: "p1",
  schedule: { kind: "weekdays", time: "08:00" },
};

test("planCreate: a good one, saved on, asks first by default", () => {
  const plan = planCreate(good);
  assert.ok(plan.ok);
  assert.deepEqual(plan.fields, {
    name: "Morning pull request summary",
    prompt: "Look at every open pull request. Change nothing.",
    target: "hub",
    projectId: "p1",
    projectName: null,
    schedule: { kind: "weekdays", time: "08:00" },
    permission: "manual",
    notify: "failed",
    enabled: true,
  });
  const edits = planCreate({
    ...good,
    permission: "acceptEdits",
    enabled: false,
  });
  assert.ok(edits.ok);
  assert.equal(edits.fields.permission, "acceptEdits");
  assert.equal(edits.fields.enabled, false);
});

test("planCreate: Full access is refused in every spelling", () => {
  for (const permission of [
    "bypassPermissions",
    "fullAccess",
    "full access",
    "Full_Access",
    "dangerously-skip-permissions",
    "yolo",
  ]) {
    const plan = planCreate({ ...good, permission });
    assert.ok(!plan.ok, permission);
    assert.equal(plan.refusal.code, "full_access", permission);
    assert.equal(plan.refusal.error, AUTO_REFUSALS.fullAccess);
  }
  for (const key of ["autoApprove", "fullAccess", "bypassPermissions"]) {
    const plan = planCreate({ ...good, [key]: true });
    assert.ok(!plan.ok, key);
    assert.equal(plan.refusal.code, "full_access", key);
  }
  // Auto, plan or anything unknown: not one an automation has
  for (const permission of ["auto", "plan", "", 3, null]) {
    const plan = planCreate({ ...good, permission });
    assert.ok(!plan.ok);
    assert.equal(plan.refusal.code, "permission");
  }
});

test("planCreate: a linked machine's run always asks first", () => {
  const machine = { ...good, target: "m_0123456789ab" };
  assert.ok(planCreate(machine).ok);
  const plan = planCreate({ ...machine, permission: "acceptEdits" });
  assert.ok(!plan.ok);
  assert.equal(plan.refusal.code, "machine_permission");
  // A made-up machine id
  const bad = planCreate({ ...good, target: "mac" });
  assert.ok(!bad.ok);
  assert.equal(bad.refusal.code, "target");
});

test("planCreate: what is needed, lengths and stray fields", () => {
  const missing = (field: string, code: string) => {
    const body: Record<string, unknown> = { ...good };
    delete body[field];
    const plan = planCreate(body);
    assert.ok(!plan.ok, field);
    assert.equal(plan.refusal.code, code, field);
  };
  missing("name", "name");
  missing("prompt", "prompt");
  missing("projectId", "project");
  missing("schedule", "schedule");
  const blank = planCreate({ ...good, name: "   " });
  assert.ok(!blank.ok);
  assert.equal(blank.refusal.code, "name");
  const longName = planCreate({ ...good, name: "x".repeat(NAME_MAX + 1) });
  assert.ok(!longName.ok);
  assert.equal(longName.refusal.code, "too_long");
  const longPrompt = planCreate({
    ...good,
    prompt: "y".repeat(PROMPT_MAX + 1),
  });
  assert.ok(!longPrompt.ok);
  assert.equal(longPrompt.refusal.code, "too_long");
  // Way over is refused before it is even cleaned
  const huge = planCreate({ ...good, prompt: "z".repeat(PROMPT_MAX * 3) });
  assert.ok(!huge.ok);
  assert.equal(huge.refusal.code, "too_long");
  const stray = planCreate({ ...good, state: "running" });
  assert.ok(!stray.ok);
  assert.equal(stray.refusal.code, "bad_body");
  const uncategorized = planCreate({ ...good, projectId: "uncategorized" });
  assert.ok(!uncategorized.ok);
  assert.equal(uncategorized.refusal.code, "project");
  for (const body of [null, [], "x", 3]) assert.ok(!planCreate(body).ok);
});

test("planCreate: HTML stays text, hidden characters go", () => {
  const plan = planCreate({
    ...good,
    name: "<b>Nightly</b>​ build",
    prompt: "Run <script>alert(1)</script> and tell me.\r\nThen stop.",
  });
  assert.ok(plan.ok);
  assert.equal(plan.fields.name, "<b>Nightly</b> build");
  assert.equal(
    plan.fields.prompt,
    "Run <script>alert(1)</script> and tell me.\nThen stop."
  );
});

test("planUpdate: checks the change against what is kept", () => {
  const current = { target: "m_0123456789ab", permission: "manual" as const };
  const raise = planUpdate(current, { permission: "acceptEdits" });
  assert.ok(!raise.ok);
  assert.equal(raise.refusal.code, "machine_permission");
  const full = planUpdate(
    { target: "hub", permission: "manual" },
    { permission: "bypassPermissions" }
  );
  assert.ok(!full.ok);
  assert.equal(full.refusal.code, "full_access");
  const empty = planUpdate(current, {});
  assert.ok(!empty.ok);
  const move = planUpdate(current, {
    target: "hub",
    permission: "acceptEdits",
  });
  assert.ok(move.ok);
  assert.deepEqual(move.changes, { target: "hub", permission: "acceptEdits" });
  const off = planUpdate(current, { enabled: false });
  assert.ok(off.ok);
  assert.deepEqual(off.changes, { enabled: false });
});

test("parseSchedule: the seven kinds and nothing else", () => {
  assert.deepEqual(parseSchedule({ kind: "daily", time: "01:30" }), {
    kind: "daily",
    time: "01:30",
  });
  assert.deepEqual(parseSchedule({ kind: "weekly", time: "09:00", day: 1 }), {
    kind: "weekly",
    time: "09:00",
    day: 1,
  });
  assert.deepEqual(parseSchedule({ kind: "monthly", time: "09:00", day: 28 }), {
    kind: "monthly",
    time: "09:00",
    day: 28,
  });
  assert.deepEqual(parseSchedule({ kind: "manual" }), {
    kind: "manual",
    time: "00:00",
  });
  assert.deepEqual(parseSchedule({ kind: "hourly", time: "00:15" }), {
    kind: "hourly",
    time: "00:15",
  });
  assert.deepEqual(parseSchedule({ kind: "interval", every: 30 }), {
    kind: "interval",
    time: "00:00",
    every: 30,
  });
  for (const bad of [
    { kind: "hourly", time: "08:00", every: 30 },
    { kind: "interval", every: 10 },
    { kind: "interval", every: 17 },
    { kind: "interval", every: 725 },
    { kind: "interval" },
    { kind: "daily", time: "08:00", every: 30 },
    { kind: "daily", time: "24:00" },
    { kind: "daily", time: "8:00" },
    { kind: "daily", time: "08:00", day: 1 },
    { kind: "weekly", time: "08:00" },
    { kind: "weekly", time: "08:00", day: 7 },
    { kind: "monthly", time: "08:00", day: 29 },
    { kind: "monthly", time: "08:00", day: 0 },
    { kind: "daily", time: "08:00", cron: "* * * * *" },
    "daily",
    null,
  ])
    assert.equal(parseSchedule(bad), null, JSON.stringify(bad));
});

test("scheduleText: plain words", () => {
  const t = (s: Schedule) => scheduleText(s);
  assert.equal(t({ kind: "daily", time: "01:30" }), "Every day at 01:30");
  assert.equal(t({ kind: "weekdays", time: "08:00" }), "Weekdays at 08:00");
  assert.equal(
    t({ kind: "weekly", time: "09:00", day: 1 }),
    "Mondays at 09:00"
  );
  assert.equal(
    t({ kind: "monthly", time: "09:00", day: 1 }),
    "1st of each month at 09:00"
  );
  assert.equal(
    t({ kind: "monthly", time: "09:00", day: 22 }),
    "22nd of each month at 09:00"
  );
  assert.equal(t({ kind: "manual", time: "00:00" }), "Only when you run it");
});

test("nextRunAfter: weekdays skip the weekend, in the server's timezone", () => {
  const s: Schedule = { kind: "weekdays", time: "08:00" };
  // Thu 3 Dec 2026, 09:00 London (GMT): Fri 08:00, then Mon 08:00
  const thu = Date.parse("2026-12-03T09:00:00Z");
  assert.equal(iso(nextRunAfter(s, thu, LONDON)), "2026-12-04T08:00:00.000Z");
  const fri = Date.parse("2026-12-04T08:00:00Z");
  assert.equal(iso(nextRunAfter(s, fri, LONDON)), "2026-12-07T08:00:00.000Z");
  // Strictly after: exactly at the slot gives the next one
  assert.deepEqual(nextRuns(s, thu, LONDON, 3).map(iso), [
    "2026-12-04T08:00:00.000Z",
    "2026-12-07T08:00:00.000Z",
    "2026-12-08T08:00:00.000Z",
  ]);
  // New York is five hours behind in December
  assert.equal(iso(nextRunAfter(s, thu, NY)), "2026-12-03T13:00:00.000Z");
  assert.equal(
    nextRunAfter({ kind: "manual", time: "00:00" }, thu, LONDON),
    null
  );
});

test("nextRunAfter: weekly and monthly", () => {
  const from = Date.parse("2026-12-03T09:00:00Z"); // a Thursday
  assert.equal(
    iso(nextRunAfter({ kind: "weekly", time: "10:00", day: 0 }, from, LONDON)),
    "2026-12-06T10:00:00.000Z"
  );
  assert.equal(
    iso(nextRunAfter({ kind: "monthly", time: "09:00", day: 1 }, from, LONDON)),
    "2027-01-01T09:00:00.000Z"
  );
  assert.equal(
    iso(nextRunAfter({ kind: "monthly", time: "09:00", day: 3 }, from, LONDON)),
    "2027-01-03T09:00:00.000Z"
  );
  assert.equal(
    iso(nextRunAfter({ kind: "monthly", time: "10:00", day: 3 }, from, LONDON)),
    "2026-12-03T10:00:00.000Z"
  );
});

test("nextRunAfter: through daylight saving (London and New York)", () => {
  const daily = (time: string): Schedule => ({ kind: "daily", time });
  // London, clocks forward 29 Mar 2026 01:00 GMT -> 02:00 BST
  const sat = Date.parse("2026-03-28T12:00:00Z");
  assert.equal(
    iso(nextRunAfter(daily("08:00"), sat, LONDON)),
    "2026-03-29T07:00:00.000Z"
  );
  // 01:30 doesn't happen that night: it runs as far past the gap, 02:30 BST
  assert.equal(
    iso(nextRunAfter(daily("01:30"), sat, LONDON)),
    "2026-03-29T01:30:00.000Z"
  );
  assert.equal(clockText(Date.parse("2026-03-29T01:30:00Z"), LONDON), "02:30");
  // Clocks back 25 Oct 2026 02:00 BST -> 01:00 GMT: 01:30 happens twice, the first runs
  const oct = Date.parse("2026-10-24T12:00:00Z");
  assert.equal(
    iso(nextRunAfter(daily("01:30"), oct, LONDON)),
    "2026-10-25T00:30:00.000Z"
  );
  // And the day after is back to GMT
  assert.equal(
    iso(
      nextRunAfter(daily("01:30"), Date.parse("2026-10-25T00:30:00Z"), LONDON)
    ),
    "2026-10-26T01:30:00.000Z"
  );
  // New York: forward 8 Mar 2026 02:00 EST -> 03:00 EDT
  const ny = Date.parse("2026-03-07T20:00:00Z");
  assert.equal(
    iso(nextRunAfter(daily("09:00"), ny, NY)),
    "2026-03-08T13:00:00.000Z"
  );
  assert.equal(
    iso(nextRunAfter(daily("02:30"), ny, NY)),
    "2026-03-08T07:30:00.000Z"
  );
  assert.equal(clockText(Date.parse("2026-03-08T07:30:00Z"), NY), "03:30");
});

test("zonedInstant and zonedParts agree", () => {
  const t = zonedInstant(2026, 7, 14, 18, 45, LONDON);
  assert.equal(iso(t), "2026-07-14T17:45:00.000Z");
  const p = zonedParts(t, LONDON);
  assert.deepEqual(
    [p.year, p.month, p.day, p.hour, p.minute, p.weekday],
    [2026, 7, 14, 18, 45, 2]
  );
  assert.equal(
    iso(zonedInstant(2026, 1, 1, 0, 0, "UTC")),
    "2026-01-01T00:00:00.000Z"
  );
});

test("whenText: today, tomorrow, this week, later", () => {
  const now = Date.parse("2026-12-03T09:00:00Z");
  assert.equal(
    whenText(Date.parse("2026-12-03T14:00:00Z"), now, LONDON),
    "Today 14:00"
  );
  assert.equal(
    whenText(Date.parse("2026-12-04T08:00:00Z"), now, LONDON),
    "Tomorrow 08:00"
  );
  assert.equal(
    whenText(Date.parse("2026-12-06T10:00:00Z"), now, LONDON),
    "Sun 10:00"
  );
  assert.equal(
    whenText(Date.parse("2027-01-01T09:00:00Z"), now, LONDON),
    "1 Jan 09:00"
  );
});

const auto = (over: Partial<Parameters<typeof decideDue>[0]> = {}) => ({
  enabled: true,
  nextRunAt: Date.parse("2026-12-04T08:00:00Z"),
  schedule: { kind: "weekdays", time: "08:00" } as Schedule,
  waitWhy: null as string | null,
  ...over,
});
const clear = { starting: false, block: null };

test("decideDue: nothing until due, off, or manual", () => {
  const before = Date.parse("2026-12-04T07:59:00Z");
  assert.deepEqual(decideDue(auto(), before, clear, LONDON), { do: "nothing" });
  const at = Date.parse("2026-12-04T08:00:00Z");
  assert.deepEqual(decideDue(auto({ enabled: false }), at, clear, LONDON), {
    do: "nothing",
  });
  assert.deepEqual(decideDue(auto({ nextRunAt: null }), at, clear, LONDON), {
    do: "nothing",
  });
});

test("decideDue: runs once, the next slot after now", () => {
  const at = Date.parse("2026-12-04T08:00:20Z");
  const step = decideDue(auto(), at, clear, LONDON);
  assert.equal(step.do, "run");
  assert.ok(step.do === "run" && !step.late);
  assert.ok(step.do === "run" && iso(step.next) === "2026-12-07T08:00:00.000Z");
});

test("decideDue: a missed slot runs late once within 2 hours, never as a burst", () => {
  // Back at 08:52 after being down: it runs once, late, and the next is Monday
  const back = Date.parse("2026-12-04T08:52:00Z");
  const step = decideDue(auto(), back, clear, LONDON);
  assert.ok(step.do === "run" && step.late);
  assert.ok(step.do === "run" && iso(step.next) === "2026-12-07T08:00:00.000Z");
  // Down for days: slots Mon to Thu are gone; one skip, saying why, and the
  // next is the first after now
  const longAgo = auto({ nextRunAt: Date.parse("2026-11-30T08:00:00Z") });
  const later = Date.parse("2026-12-04T12:00:00Z");
  const skip = decideDue(longAgo, later, clear, LONDON);
  assert.equal(skip.do, "skip");
  assert.ok(
    skip.do === "skip" &&
      skip.line === "Skipped: AgentOS wasn't running at 08:00"
  );
  assert.ok(
    skip.do === "skip" && iso(skip.next) === "2026-12-07T08:00:00.000Z"
  );
});

test("decideDue: waits while blocked, then skips after 2 hours, saying why", () => {
  const at = Date.parse("2026-12-04T08:30:00Z");
  assert.deepEqual(
    decideDue(
      auto(),
      at,
      { starting: false, block: "Mac Studio is offline" },
      LONDON
    ),
    { do: "wait", why: "Mac Studio is offline" }
  );
  assert.deepEqual(
    decideDue(auto(), at, { starting: true, block: null }, LONDON),
    {
      do: "wait",
      why: "The last run is still starting",
    }
  );
  const late = Date.parse("2026-12-04T08:00:00Z") + GRACE_MS + 1000;
  const step = decideDue(
    auto({ waitWhy: "Mac Studio is offline" }),
    late,
    { starting: false, block: "Mac Studio is offline" },
    LONDON
  );
  assert.ok(
    step.do === "skip" &&
      step.line === "Skipped after waiting 2 hours: Mac Studio is offline"
  );
});

test("startsLeft: the hourly cap counts starts and failures, not skips", () => {
  const now = Date.parse("2026-12-04T10:00:00Z");
  const runs = [
    ...Array.from({ length: STARTS_PER_HOUR - 2 }, () => ({
      startedAt: now - 10 * 60_000,
      state: "started" as const,
    })),
    { startedAt: now - 5 * 60_000, state: "failed" as const },
    { startedAt: now - 5 * 60_000, state: "skipped" as const },
    { startedAt: now - 2 * 3600_000, state: "started" as const },
  ];
  assert.equal(startsLeft(runs, now), 1);
  assert.equal(
    startsLeft([...runs, { startedAt: now, state: "starting" as const }], now),
    0
  );
  assert.equal(startsLeft([], now), STARTS_PER_HOUR);
});

test("afterRun: three failures in a row pause it; a start clears the count", () => {
  let a = { failures: 0, enabled: true, pausedWhy: null as string | null };
  for (let i = 1; i < FAILURES_TO_PAUSE; i++) {
    const r = afterRun(a, false, "registry timed out");
    assert.equal(r.paused, false);
    a = { failures: r.failures, enabled: r.enabled, pausedWhy: r.pausedWhy };
  }
  const third = afterRun(a, false, "registry timed out");
  assert.equal(third.paused, true);
  assert.equal(third.enabled, false);
  assert.equal(
    third.pausedWhy,
    "Paused after 3 failures in a row: registry timed out"
  );
  const ok = afterRun(
    { failures: 2, enabled: true, pausedWhy: null },
    true,
    null
  );
  assert.deepEqual(ok, {
    failures: 0,
    enabled: true,
    pausedWhy: null,
    paused: false,
  });
  // Off already (Run now of a paused one): counts, never pauses again
  const offRun = afterRun(
    { failures: 5, enabled: false, pausedWhy: "x" },
    false,
    "y"
  );
  assert.equal(offRun.paused, false);
});

test("lines and groups the page shows", () => {
  assert.equal(
    startedLine("Nightly build", null),
    "Chat started: Nightly build"
  );
  assert.equal(
    startedLine("Nightly build", {
      due: Date.parse("2026-11-27T08:00:00Z"),
      at: Date.parse("2026-11-27T08:52:00Z"),
      tz: LONDON,
    }),
    "Chat started: Nightly build. Missed 08:00, ran at 08:52"
  );
  assert.deepEqual(
    runNotice("Weekly check", "paused", "Paused after 3 failures in a row"),
    {
      title: "Automation paused: Weekly check",
      body: "Paused after 3 failures in a row. Turn it on again when it's fixed.",
    }
  );
  assert.equal(
    groupOf({ enabled: false, pausedWhy: "Paused after 3…" }),
    "needs"
  );
  assert.equal(groupOf({ enabled: false, pausedWhy: null }), "paused");
  assert.equal(groupOf({ enabled: true, pausedWhy: null }), "on");
  const now = Date.parse("2026-12-03T09:00:00Z");
  const base = {
    enabled: true,
    nextRunAt: Date.parse("2026-12-04T08:00:00Z"),
    waitWhy: null,
    running: false,
    schedule: { kind: "weekdays", time: "08:00" } as Schedule,
    pausedWhy: null,
  };
  assert.equal(nextText(base, now, LONDON), "Tomorrow 08:00");
  assert.equal(nextText({ ...base, enabled: false }, now, LONDON), "Paused");
  assert.equal(
    nextText({ ...base, running: true }, now, LONDON),
    "Starting now"
  );
  assert.equal(
    nextText({ ...base, waitWhy: "Mac Studio is offline" }, now, LONDON),
    "Waiting: Mac Studio is offline"
  );
  assert.equal(
    automationsSubline(
      [base, { ...base, enabled: false, nextRunAt: null }],
      now,
      LONDON
    ),
    "2 automations · 1 paused · next Tomorrow 08:00"
  );
});
