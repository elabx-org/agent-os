/**
 * Labs' Automations, the pure parts added with drafts: the sentence
 * parser, the templates, the notification choices (Title only included),
 * coming up, the hourly and interval schedules, and the Runs source.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { draftFromSentence, nameFrom } from "../../lib/automations/draft";
import { TEMPLATES, templateById } from "../../lib/automations/templates";
import {
  automationNotice,
  nothingToSay,
  promptToSend,
  pushAllowed,
  shouldTell,
  summaryLines,
} from "../../lib/automations/notify";
import { comingUp } from "../../lib/automations/coming";
import {
  nextRunAfter,
  parseSchedule,
  planCreate,
  planUpdate,
  scheduleText,
} from "../../lib/automations/rules";
import { chatEnd } from "../../lib/automations/runner";
import {
  NOTHING_MARKER,
  type Automation,
  type AutomationRun,
} from "../../lib/automations/types";
import {
  automationToRun,
  automationGraph,
  automationStepDetails,
} from "../../lib/runs/sources/automations";
import { triggerText, SOURCE_PLURAL } from "../../lib/runs/format";
import { outgoing, TITLE_ONLY_BODY } from "../../lib/push/send";
import { RUN_SOURCES } from "../../lib/runs/types";

const PROJECTS = [
  { id: "p1", name: "agent-os" },
  { id: "p2", name: "Website" },
];

// The sentence parser

test("draft: every weekday at 8, the rest is what it sends", () => {
  const d = draftFromSentence(
    "every weekday at 8 check the open pull requests and summarise"
  );
  assert.deepEqual(d.schedule, { kind: "weekdays", time: "08:00" });
  assert.equal(d.prompt, "Check the open pull requests and summarise.");
  assert.equal(d.name, "Check the open pull requests");
  assert.equal(d.projectId, null);
  assert.equal(d.notes[0], "Understood: Weekdays at 08:00.");
});

test("draft: every day, week on a day, Mondays, hour, N minutes", () => {
  const cases: [string, unknown][] = [
    ["every day at 08:30 tidy up", { kind: "daily", time: "08:30" }],
    ["daily at 9pm tidy up", { kind: "daily", time: "21:00" }],
    [
      "every week on Friday at 17:30 tidy up",
      { kind: "weekly", time: "17:30", day: 5 },
    ],
    ["on Mondays at 9 tidy up", { kind: "weekly", time: "09:00", day: 1 }],
    [
      "every Tuesday at noon tidy up",
      { kind: "weekly", time: "12:00", day: 2 },
    ],
    ["every hour tidy up", { kind: "hourly", time: "00:00" }],
    ["every hour at 15 past tidy up", { kind: "hourly", time: "00:15" }],
    [
      "every 30 minutes tidy up",
      { kind: "interval", time: "00:00", every: 30 },
    ],
    ["every 2 hours tidy up", { kind: "interval", time: "00:00", every: 120 }],
    ["every 60 minutes tidy up", { kind: "hourly", time: "00:00" }],
    [
      "every month on the 15th at 07:00 tidy up",
      { kind: "monthly", time: "07:00", day: 15 },
    ],
  ];
  for (const [sentence, schedule] of cases) {
    const d = draftFromSentence(sentence);
    assert.deepEqual(d.schedule, schedule, sentence);
    assert.equal(d.prompt, "Tidy up.", sentence);
    // Every schedule a draft makes is one the server takes
    assert.deepEqual(parseSchedule(d.schedule), d.schedule, sentence);
  }
});

test("draft: what it assumed or changed, said in plain words", () => {
  const fast = draftFromSentence("every 5 minutes ping the server");
  assert.deepEqual(fast.schedule, {
    kind: "interval",
    time: "00:00",
    every: 15,
  });
  assert.ok(fast.notes.some((n) => /most often/.test(n)));

  const noTime = draftFromSentence("every weekday check the build");
  assert.deepEqual(noTime.schedule, { kind: "weekdays", time: "09:00" });
  assert.ok(noTime.notes.includes("No time given, so 09:00."));

  const noDay = draftFromSentence("at 08:30 summarise yesterday's commits");
  assert.deepEqual(noDay.schedule, { kind: "daily", time: "08:30" });
  assert.ok(noDay.notes.includes("No days given, so every day."));

  const weekly = draftFromSentence("every week report the open issues");
  assert.deepEqual(weekly.schedule, { kind: "weekly", time: "09:00", day: 1 });
  assert.ok(weekly.notes.includes("No day given, so Mondays."));

  const late = draftFromSentence("every month on the 31st send a report");
  assert.equal(late.schedule?.day, 28);
});

test("draft: nothing understood stays in the text; a bad time too", () => {
  const none = draftFromSentence("remind me to drink water");
  assert.equal(none.schedule, null);
  assert.equal(none.prompt, "Remind me to drink water.");
  assert.equal(
    none.notes[0],
    "I didn't find when it runs. Pick it under When."
  );

  const bad = draftFromSentence("every day at 25:00 look at the queue");
  assert.match(bad.prompt, /25:00/);
  assert.ok(bad.notes.some((n) => /isn't a time I can read/.test(n)));
});

test("draft: a project named in the sentence is picked", () => {
  const d = draftFromSentence(
    "every weekday at 8 in agent-os check the failing tests",
    PROJECTS
  );
  assert.equal(d.projectId, "p1");
  assert.equal(d.prompt, "Check the failing tests.");
  assert.match(d.notes[0], /in agent-os/);
  // Named as part of the task: picked, and the words stay
  const kept = draftFromSentence(
    "on Mondays review the website analytics",
    PROJECTS
  );
  assert.equal(kept.projectId, "p2");
  assert.equal(kept.prompt, "Review the website analytics.");
  // Not a whole word: not that project
  assert.equal(
    draftFromSentence("daily check agent-osx builds", PROJECTS).projectId,
    null
  );
});

test("draft: never long, and a name from the task's first clause", () => {
  const d = draftFromSentence(`daily ${"x".repeat(5000)}`);
  assert.ok(d.prompt.length <= 4000);
  assert.ok(d.name.length <= 60);
  assert.equal(nameFrom("Look at CI, then fix it."), "Look at CI");
  assert.equal(draftFromSentence("").name, "");
});

// Templates

test("templates: each a draft the server takes, read-only in what it asks", () => {
  assert.ok(TEMPLATES.length >= 4);
  const ids = new Set(TEMPLATES.map((t) => t.id));
  assert.equal(ids.size, TEMPLATES.length);
  for (const t of TEMPLATES) {
    const plan = planCreate({
      name: t.name,
      prompt: t.prompt,
      projectId: "p1",
      schedule: t.schedule,
      notify: t.notify,
    });
    assert.ok(plan.ok, t.id);
    assert.equal(plan.ok && plan.fields.permission, "manual", t.id);
    assert.match(t.prompt, /Change nothing|Don't|don't/, t.id);
    assert.equal(templateById(t.id), t);
  }
  for (const want of [
    "morning-prs",
    "nightly-deps",
    "weekly-branches",
    "daily-failures",
  ])
    assert.ok(ids.has(want), want);
  assert.equal(templateById("nope"), null);
});

// Notification choices

test("notify: the choice is checked, saved as failed by default", () => {
  const good = {
    name: "N",
    prompt: "P",
    projectId: "p1",
    schedule: { kind: "daily", time: "08:00" },
  };
  const plain = planCreate(good);
  assert.ok(plain.ok && plain.fields.notify === "failed");
  for (const notify of ["never", "failed", "finished", "something"]) {
    const p = planCreate({ ...good, notify });
    assert.ok(p.ok && p.fields.notify === notify, notify);
  }
  const bad = planCreate({ ...good, notify: "always" });
  assert.ok(!bad.ok && bad.refusal.code === "notify");
  const up = planUpdate(
    { target: "hub", permission: "manual" },
    { notify: "never" }
  );
  assert.ok(up.ok && up.changes.notify === "never");
});

test("notify: who is told under each choice", () => {
  const said = "PR #12 waits on your review";
  // never
  for (const o of ["done", "failed", "skipped", "paused"] as const)
    assert.equal(shouldTell("never", o, said), false, o);
  // only when it fails
  assert.equal(shouldTell("failed", "done", said), false);
  assert.equal(shouldTell("failed", "failed", null), true);
  assert.equal(shouldTell("failed", "skipped", null), true);
  // when it finishes
  assert.equal(shouldTell("finished", "done", NOTHING_MARKER), true);
  assert.equal(shouldTell("finished", "failed", null), true);
  // only when it has something to say
  assert.equal(shouldTell("something", "done", said), true);
  assert.equal(shouldTell("something", "done", NOTHING_MARKER), false);
  assert.equal(
    shouldTell("something", "done", "**Nothing to report.**"),
    false
  );
  assert.equal(shouldTell("something", "done", ""), false);
  assert.equal(shouldTell("something", "done", null), false);
  assert.equal(shouldTell("something", "failed", null), true);
});

test("notify: the marker ask only when it matters; nothing-to-say spellings", () => {
  assert.equal(promptToSend("Check CI.", "failed"), "Check CI.");
  assert.match(promptToSend("Check CI.", "something"), /"Nothing to report"/);
  assert.ok(nothingToSay("  nothing to report  "));
  assert.ok(nothingToSay('"Nothing to report."'));
  assert.ok(nothingToSay("`Nothing to report`"));
  assert.ok(!nothingToSay("Nothing to report on CI, but PR #3 is stuck"));
});

test("notify: the push carries the name and the first lines of the summary", () => {
  const summary =
    "Three open PRs.\n\n#12 waits on you\n#14 failing checks\n#15 draft";
  const n = automationNotice("Morning PRs", "done", summary, {
    titleOnly: false,
    tried: false,
  });
  assert.equal(n.title, "Automation finished: Morning PRs");
  assert.equal(n.body, "Three open PRs.\n#12 waits on you\n#14 failing checks");
  assert.equal(summaryLines("a".repeat(500)).length, 240);
  const tried = automationNotice("Morning PRs", "failed", "Failed: no", {
    titleOnly: false,
    tried: true,
  });
  assert.equal(tried.title, "Automation failed: Morning PRs (tried by you)");
});

test("notify: Title only sends no summary text", () => {
  const summary = "Secret repo name: #12 waits on you";
  const n = automationNotice("Morning PRs", "done", summary, {
    titleOnly: true,
    tried: false,
  });
  assert.ok(!n.body.includes("Secret"));
  assert.equal(n.title, "Automation finished: Morning PRs");
  // And what leaves the server for ntfy or Apple, whatever it was given
  const out = outgoing(
    { kind: "finished", title: n.title, body: summary },
    true
  );
  assert.equal(out.body, TITLE_ONLY_BODY);
  assert.equal(out.title, "Automation finished: Morning PRs");
});

test("notify: the app's own switches still apply", () => {
  const on = { channels: true, finished: true, watching: false };
  assert.equal(pushAllowed("done", on), true);
  assert.equal(pushAllowed("done", { ...on, channels: false }), false);
  assert.equal(pushAllowed("done", { ...on, watching: true }), false);
  // "Chat finished" off: no finish, a failure still
  assert.equal(pushAllowed("done", { ...on, finished: false }), false);
  assert.equal(pushAllowed("failed", { ...on, finished: false }), true);
});

test("chatEnd: a turn done, gone, or a prompt for the owner", () => {
  assert.equal(chatEnd({ from: "running", to: "waiting" }), "done");
  assert.equal(chatEnd({ from: "running", to: "idle" }), "done");
  assert.equal(
    chatEnd({ from: "running", to: "waiting", promptUp: true }),
    null
  );
  assert.equal(chatEnd({ from: "waiting", to: "idle" }), null);
  assert.equal(chatEnd({ from: "running", to: "gone" }), "gone");
  assert.equal(chatEnd({ from: "waiting", to: "dead" }), "gone");
  assert.equal(chatEnd({ from: "idle", to: "running" }), null);
});

// Hourly and interval schedules

test("hourly and interval: their next slots, in the server's timezone", () => {
  const tz = "Europe/London";
  const at = Date.parse("2026-12-07T10:20:00Z");
  assert.equal(
    new Date(
      nextRunAfter({ kind: "hourly", time: "00:15" }, at, tz)!
    ).toISOString(),
    "2026-12-07T11:15:00.000Z"
  );
  assert.equal(
    new Date(
      nextRunAfter({ kind: "interval", time: "00:00", every: 45 }, at, tz)!
    ).toISOString(),
    "2026-12-07T10:30:00.000Z"
  );
  // Past the day's last slot: midnight
  assert.equal(
    new Date(
      nextRunAfter(
        { kind: "interval", time: "00:00", every: 720 },
        Date.parse("2026-12-07T12:00:00Z"),
        tz
      )!
    ).toISOString(),
    "2026-12-08T00:00:00.000Z"
  );
  assert.equal(
    scheduleText({ kind: "hourly", time: "00:15" }),
    "Every hour at 15 past"
  );
  assert.equal(
    scheduleText({ kind: "interval", time: "00:00", every: 90 }),
    "Every 1 hour 30 minutes"
  );
});

// Coming up

const auto = (
  id: string,
  name: string,
  over: Partial<Automation>
): Automation =>
  ({
    id,
    name,
    enabled: true,
    nextRunAt: null,
    schedule: { kind: "daily", time: "08:00" },
    ...over,
  }) as Automation;

test("comingUp: soonest first across automations, paused ones skipped", () => {
  const tz = "Europe/London";
  const now = Date.parse("2026-12-07T10:00:00Z"); // a Monday
  const list = [
    auto("a", "Daily", {
      schedule: { kind: "daily", time: "08:00" },
      nextRunAt: Date.parse("2026-12-08T08:00:00Z"),
    }),
    auto("b", "Hourly", {
      schedule: { kind: "hourly", time: "00:30" },
      nextRunAt: Date.parse("2026-12-07T10:30:00Z"),
    }),
    auto("c", "Paused", {
      enabled: false,
      nextRunAt: null,
    }),
    auto("d", "Paused itself", {
      enabled: false,
      pausedWhy: "Paused after 3 failures",
      nextRunAt: Date.parse("2026-12-07T10:10:00Z"),
    }),
    auto("e", "By hand", { schedule: { kind: "manual", time: "00:00" } }),
  ];
  const rows = comingUp(list, now, tz, 5);
  assert.deepEqual(
    rows.map((r) => [r.name, r.when]),
    [
      ["Hourly", "Today 10:30"],
      ["Hourly", "Today 11:30"],
      ["Hourly", "Today 12:30"],
      ["Hourly", "Today 13:30"],
      ["Hourly", "Today 14:30"],
    ]
  );
  const three = comingUp(
    list.filter((a) => a.id !== "b"),
    now,
    tz,
    3
  );
  assert.deepEqual(
    three.map((r) => [r.automationId, r.when]),
    [
      ["a", "Tomorrow 08:00"],
      ["a", "Wed 08:00"],
      ["a", "Thu 08:00"],
    ]
  );
  // Same time: by name
  const tie = comingUp(
    [
      auto("z", "Zed", { nextRunAt: Date.parse("2026-12-08T08:00:00Z") }),
      auto("y", "Alpha", { nextRunAt: Date.parse("2026-12-08T08:00:00Z") }),
    ],
    now,
    tz,
    2
  );
  assert.deepEqual(
    tie.map((r) => r.name),
    ["Alpha", "Zed"]
  );
  assert.deepEqual(comingUp([], now, tz), []);
});

// The Runs source

const run = (over: Partial<AutomationRun>): AutomationRun => ({
  id: 7,
  automationId: "auto_0123456789ab",
  via: "schedule",
  dueAt: 1000,
  startedAt: 1000,
  endedAt: 1500,
  state: "started",
  target: "hub",
  sessionId: "s-1",
  sessionName: "Morning PRs",
  line: "Chat started: Morning PRs",
  finishedAt: null,
  summary: null,
  ...over,
});
const hub = { id: "hub", name: "This server" };
const meta = { name: "Morning PRs", projectId: "p1", projectName: "agent-os" };

test("Runs: an automation run is its own kind, with who started it", () => {
  assert.ok((RUN_SOURCES as readonly string[]).includes("automation"));
  assert.equal(SOURCE_PLURAL.automation, "Automations");
  const working = automationToRun(run({}), meta, hub);
  assert.equal(working.id, "automation:7");
  assert.equal(working.source, "automation");
  assert.equal(working.state, "running");
  assert.equal(working.durationMs, null);
  assert.equal(working.where, "Its chat is working");
  assert.equal(triggerText(working.trigger!), "Started by: schedule");
  assert.deepEqual(working.actions.open, {
    kind: "session",
    sessionId: "s-1",
    machineId: null,
  });
  assert.deepEqual(working.project, { id: "p1", name: "agent-os" });

  const done = automationToRun(
    run({
      via: "now",
      state: "done",
      finishedAt: 61_000,
      line: "Finished",
      summary: "\nTwo PRs wait on you\nmore",
    }),
    meta,
    hub
  );
  assert.equal(done.state, "passed");
  assert.equal(done.durationMs, 60_000);
  assert.equal(done.detail, "Two PRs wait on you");
  assert.equal(triggerText(done.trigger!), "Tried by you");

  const failed = automationToRun(
    run({ state: "failed", sessionId: null, line: "Failed: no project" }),
    meta,
    hub
  );
  assert.equal(failed.state, "failed");
  assert.equal(failed.durationMs, 500);
  assert.equal(failed.actions.open, null);
  assert.equal(
    automationToRun(run({ state: "skipped" }), meta, hub).state,
    "cancelled"
  );
  const onMac = automationToRun(run({ target: "m_0123456789ab" }), null, {
    id: "m_0123456789ab",
    name: "Mac",
  });
  assert.equal(onMac.title, "Automation");
  assert.deepEqual(onMac.actions.open, {
    kind: "session",
    sessionId: "s-1",
    machineId: "m_0123456789ab",
  });
  const page = automationStepDetails(run({ via: "now", summary: "Hi" }));
  assert.equal(page.chat.sentences[0], "Tried by you, outside its schedule.");
  assert.deepEqual(page.chat.text, { label: "What it said", body: "Hi" });
  assert.equal(automationGraph(done).done, 1);
});
