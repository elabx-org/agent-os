import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BLOCKED_MARKER,
  decideGoal,
  DONE_MARKER,
  durationText,
  endLine,
  goalNotice,
  inFullAccess,
  LOST_MS,
  nudgeText,
  nudgeTurn,
  PAUSED_BY_MESSAGE,
  planGoal,
  replyMarker,
  setRefusal,
  stopWhy,
  stripLine,
  type GoalChat,
  type GoalTranscript,
} from "../../lib/goals/rules";
import { GOAL_REFUSALS, GOAL_TEXT_MAX, type Goal } from "../../lib/goals/types";

const T0 = Date.parse("2026-12-04T10:00:00Z");
const MIN = 60_000;

const goal = (over: Partial<Goal> = {}): Goal => ({
  id: "goal_0123456789ab",
  sessionId: "s1",
  text: "Every layout test passes on closed and open Duo",
  maxTurns: 20,
  maxMs: 120 * MIN,
  usageCeiling: 80,
  state: "active",
  turnsSent: 0,
  lastSentAt: null,
  resumedAt: null,
  startedAt: T0,
  endedAt: null,
  stopKind: null,
  why: null,
  dismissed: false,
  updatedAt: T0,
  ...over,
});

const goodBody = {
  sessionId: "s1",
  text: "Every layout test passes",
  maxTurns: 20,
  maxMinutes: 120,
  usageCeiling: 80,
};

test("planGoal: a good one, and every limit out of range is refused", () => {
  const plan = planGoal(goodBody);
  assert.ok(plan.ok);
  assert.deepEqual(plan.fields, {
    sessionId: "s1",
    text: "Every layout test passes",
    maxTurns: 20,
    maxMs: 120 * MIN,
    usageCeiling: 80,
  });
  const refused = (body: Record<string, unknown>, code: string) => {
    const p = planGoal({ ...goodBody, ...body });
    assert.ok(!p.ok, JSON.stringify(body));
    assert.equal(p.refusal.code, code, JSON.stringify(body));
  };
  refused({ maxTurns: 0 }, "turns");
  refused({ maxTurns: 51 }, "turns");
  refused({ maxTurns: 2.5 }, "turns");
  refused({ maxTurns: "20" }, "turns");
  refused({ maxMinutes: 4 }, "minutes");
  refused({ maxMinutes: 481 }, "minutes");
  refused({ usageCeiling: 9 }, "ceiling");
  refused({ usageCeiling: 96 }, "ceiling");
  refused({ usageCeiling: 100 }, "ceiling");
  refused({ text: "   " }, "text");
  refused({ text: 3 }, "text");
  refused({ text: "x".repeat(GOAL_TEXT_MAX + 1) }, "too_long");
  refused({ text: "x".repeat(GOAL_TEXT_MAX * 3) }, "too_long");
  refused({ sessionId: "../etc" }, "bad_body");
  // Nothing else may ride along: no permission, no auto-answer
  refused({ permissionMode: "bypassPermissions" }, "bad_body");
  refused({ answerPrompts: true }, "bad_body");
  assert.ok(!planGoal(null).ok);
  assert.ok(!planGoal([]).ok);
});

test("planGoal: HTML stays text", () => {
  const plan = planGoal({
    ...goodBody,
    text: "<img src=x onerror=alert(1)> passes",
  });
  assert.ok(plan.ok);
  assert.equal(plan.fields.text, "<img src=x onerror=alert(1)> passes");
});

test("setRefusal: Claude chats here, never Full access, one goal at a time", () => {
  const ok = {
    exists: true,
    claude: true,
    fullAccess: false,
    ended: false,
    hasGoal: false,
  };
  assert.equal(setRefusal(ok), null);
  assert.equal(setRefusal({ ...ok, exists: false })?.code, "no_chat");
  assert.equal(setRefusal({ ...ok, claude: false })?.code, "not_claude");
  const full = setRefusal({ ...ok, fullAccess: true });
  assert.equal(full?.code, "full_access");
  assert.equal(full?.error, GOAL_REFUSALS.fullAccess);
  assert.equal(setRefusal({ ...ok, ended: true })?.code, "ended");
  assert.equal(setRefusal({ ...ok, hasGoal: true })?.code, "has_goal");
});

test("inFullAccess: now, waiting to apply, auto-approve or live", () => {
  assert.equal(inFullAccess({ permission_mode: "manual" }, null), false);
  assert.equal(
    inFullAccess({ permission_mode: "bypassPermissions" }, null),
    true
  );
  assert.equal(
    inFullAccess({ permission_pending: "bypassPermissions" }, null),
    true
  );
  assert.equal(inFullAccess({ auto_approve: 1 }, null), true);
  assert.equal(
    inFullAccess({ permission_mode: "manual" }, "bypassPermissions"),
    true
  );
});

test("nudgeText: the exact turn, with the goal fenced as text", () => {
  const text = nudgeText(goal(), 1);
  assert.equal(
    text,
    [
      "AgentOS goal, turn 1 of 20.",
      "The owner set this goal for this chat:",
      "```text",
      "Every layout test passes on closed and open Duo",
      "```",
      "Work toward it now.",
      "AgentOS sends the next turn each time you finish, at most 20 turns within 2 h.",
      `When the goal is fully met and you have checked it, end your reply with this line on its own: ${DONE_MARKER}`,
      `If you can't go on without the owner, say why and end your reply with this line on its own: ${BLOCKED_MARKER}`,
    ].join("\n")
  );
  assert.match(nudgeText(goal(), 6), /^AgentOS goal, turn 6 of 20\.\n/);
  assert.match(
    nudgeText(goal(), 6),
    /Carry on toward it from where you stopped\./
  );
  // A goal with backticks can't close the fence early
  const ticks = nudgeText(goal({ text: "make ``` and ```` work" }), 2);
  assert.match(ticks, /\n`````text\nmake ``` and ```` work\n`````\n/);
  assert.equal(nudgeTurn(text), 1);
  assert.equal(nudgeTurn(`Undo notice first\n${nudgeText(goal(), 7)}`), 7);
  assert.equal(nudgeTurn("please do turn 3 of 20"), null);
});

test("replyMarker: only as the last line, alone", () => {
  assert.equal(replyMarker(`All 46 pass.\n\n${DONE_MARKER}`), "done");
  assert.equal(replyMarker(`All pass.\n**${DONE_MARKER}**\n`), "done");
  assert.equal(replyMarker(`Need your login.\n${BLOCKED_MARKER}`), "blocked");
  assert.equal(replyMarker(`${DONE_MARKER}\nbut two still fail`), null);
  assert.equal(replyMarker(`I will say ${DONE_MARKER} when done`), null);
  assert.equal(replyMarker(`done: ${DONE_MARKER}`), null);
  assert.equal(replyMarker(DONE_MARKER.toLowerCase()), null);
  assert.equal(replyMarker(null), null);
  assert.equal(replyMarker(""), null);
});

const idle: GoalChat = "idle";
const ours = (
  turn: number,
  at: number,
  reply: string | null
): GoalTranscript => ({
  lastUser: { text: nudgeText(goal(), turn), at },
  reply,
});

test("decideGoal: the first turn once the chat is idle and usage is under the ceiling", () => {
  const g = goal();
  assert.deepEqual(decideGoal(g, "busy", undefined, undefined, T0 + MIN), {
    do: "nothing",
  });
  // Usage not read yet: nothing; read: send
  assert.deepEqual(decideGoal(g, idle, undefined, undefined, T0 + MIN), {
    do: "nothing",
  });
  assert.deepEqual(decideGoal(g, idle, undefined, 40, T0 + MIN), {
    do: "send",
    turn: 1,
  });
});

test("decideGoal: the next turn only after the chat answered the last one", () => {
  const g = goal({ turnsSent: 3, lastSentAt: T0 + 10 * MIN });
  // Ours is newest and answered, no marker: turn 4
  assert.deepEqual(
    decideGoal(
      g,
      idle,
      ours(3, T0 + 10 * MIN + 500, "Two left."),
      50,
      T0 + 20 * MIN
    ),
    { do: "send", turn: 4 }
  );
  // Ours is newest, no answer yet: wait
  assert.deepEqual(
    decideGoal(g, idle, ours(3, T0 + 10 * MIN, null), 50, T0 + 12 * MIN),
    { do: "nothing" }
  );
  // Ours isn't in the transcript yet (the older turn is newest): wait
  assert.deepEqual(
    decideGoal(g, idle, ours(2, T0 + 5 * MIN, "x"), 50, T0 + 11 * MIN),
    { do: "nothing" }
  );
  // Not there after 10 minutes: stop, never send again
  const lost = decideGoal(
    g,
    idle,
    ours(2, T0 + 5 * MIN, "x"),
    50,
    T0 + 10 * MIN + LOST_MS + 1
  );
  assert.equal(lost.do, "stop");
  assert.ok(lost.do === "stop" && lost.kind === "lost");
  assert.ok(
    lost.do === "stop" &&
      lost.why === "AgentOS couldn't confirm the chat got turn 3"
  );
});

test("decideGoal: every stop condition and its words", () => {
  const g = goal({ turnsSent: 3, lastSentAt: T0 + 10 * MIN });
  const answered = ours(3, T0 + 10 * MIN, "Fixed one.");
  const at = T0 + 20 * MIN;
  const stopOf = (step: ReturnType<typeof decideGoal>) => {
    assert.equal(step.do, "stop");
    return step.do === "stop" ? { kind: step.kind, why: step.why } : null;
  };
  assert.deepEqual(
    stopOf(
      decideGoal(g, idle, ours(3, T0 + 10 * MIN, `ok\n${DONE_MARKER}`), 50, at)
    ),
    {
      kind: "done",
      why: "the chat said the goal is met",
    }
  );
  assert.deepEqual(
    stopOf(
      decideGoal(
        g,
        idle,
        ours(3, T0 + 10 * MIN, `login?\n${BLOCKED_MARKER}`),
        50,
        at
      )
    ),
    {
      kind: "blocked",
      why: "the chat said it can't go on without you",
    }
  );
  assert.deepEqual(
    stopOf(
      decideGoal(
        goal({ turnsSent: 20, lastSentAt: T0 + 10 * MIN }),
        idle,
        ours(20, T0 + 10 * MIN, "x"),
        50,
        at
      )
    ),
    { kind: "turns", why: "it used all 20 turns" }
  );
  // The time limit, even while it works (it isn't interrupted, just not sent to)
  assert.deepEqual(
    stopOf(decideGoal(g, "busy", undefined, undefined, T0 + 120 * MIN)),
    {
      kind: "time",
      why: "it reached its time limit of 2 h",
    }
  );
  assert.deepEqual(stopOf(decideGoal(g, idle, answered, 80, at)), {
    kind: "usage",
    why: "your usage window reached 80%, the ceiling you set was 80%",
  });
  assert.deepEqual(stopOf(decideGoal(g, idle, answered, null, at)), {
    kind: "usage_unknown",
    why: "AgentOS couldn't read your usage, so it stopped rather than guess",
  });
  assert.deepEqual(stopOf(decideGoal(g, "asking", undefined, undefined, at)), {
    kind: "asking",
    why: "the chat is asking you something or needs a permission",
  });
  assert.deepEqual(stopOf(decideGoal(g, "limited", undefined, undefined, at)), {
    kind: "limited",
    why: "the chat hit a usage limit",
  });
  assert.deepEqual(
    stopOf(decideGoal(g, "full_access", undefined, undefined, at)),
    {
      kind: "full_access",
      why: "the chat is in Full access, which a goal never drives",
    }
  );
  assert.deepEqual(
    stopOf(decideGoal(g, "not_running", undefined, undefined, at)),
    {
      kind: "not_running",
      why: "the chat isn't running",
    }
  );
  assert.deepEqual(stopOf(decideGoal(g, "gone", undefined, undefined, at)), {
    kind: "gone",
    why: "the chat is gone",
  });
  assert.deepEqual(stopOf(decideGoal(g, idle, null, 50, at)), {
    kind: "no_transcript",
    why: "AgentOS couldn't read the chat's replies",
  });
  assert.equal(stopWhy("owner", g), "you ended it");
  assert.equal(
    stopWhy("send_failed", g),
    "AgentOS couldn't type the next turn into the chat"
  );
});

test("decideGoal: the owner's message goes first and pauses the goal", () => {
  const g = goal({ turnsSent: 3, lastSentAt: T0 + 10 * MIN });
  const theirs: GoalTranscript = {
    lastUser: { text: "Actually, skip the tabletop tests", at: T0 + 15 * MIN },
    reply: "Okay.",
  };
  assert.deepEqual(decideGoal(g, idle, theirs, 50, T0 + 16 * MIN), {
    do: "pause",
    why: PAUSED_BY_MESSAGE,
  });
  // Paused: nothing is sent, whatever the chat does
  const paused = goal({ ...g, state: "paused" });
  assert.deepEqual(decideGoal(paused, idle, theirs, 50, T0 + 17 * MIN), {
    do: "nothing",
  });
  // But a paused goal still ends at its time, or when the chat is gone
  assert.equal(
    decideGoal(paused, "busy", undefined, undefined, T0 + 121 * MIN).do,
    "stop"
  );
  assert.equal(
    decideGoal(paused, "gone", undefined, undefined, T0 + 17 * MIN).do,
    "stop"
  );
  // Resumed after that message: it carries on once the chat answered it
  const resumed = goal({ ...g, resumedAt: T0 + 18 * MIN });
  assert.deepEqual(decideGoal(resumed, idle, theirs, 50, T0 + 19 * MIN), {
    do: "send",
    turn: 4,
  });
  assert.deepEqual(
    decideGoal(resumed, idle, { ...theirs, reply: null }, 50, T0 + 19 * MIN),
    { do: "nothing" }
  );
  // Another message after the resume pauses it again
  const again: GoalTranscript = {
    lastUser: { text: "One more thing", at: T0 + 20 * MIN },
    reply: "Sure.",
  };
  assert.equal(decideGoal(resumed, idle, again, 50, T0 + 21 * MIN).do, "pause");
});

test("decideGoal: done, stopped and unknown states do nothing", () => {
  for (const state of ["done", "stopped"] as const)
    assert.deepEqual(
      decideGoal(goal({ state }), idle, undefined, 10, T0 + MIN),
      { do: "nothing" }
    );
});

test("strip, end line and notices", () => {
  const clock = () => "12:00";
  assert.equal(
    stripLine(goal({ turnsSent: 6 }), clock),
    "Goal · turn 6 of 20 · stops at 12:00 or 80% usage"
  );
  assert.equal(
    stripLine(goal(), clock),
    "Goal · starts when the chat is idle · stops at 12:00 or 80% usage"
  );
  assert.equal(
    stripLine(goal({ state: "paused", turnsSent: 2 }), clock),
    "Goal paused · turn 2 of 20 · stops at 12:00 or 80% usage"
  );
  assert.equal(
    endLine(goal({ state: "done", turnsSent: 3, endedAt: T0 + 18 * MIN })),
    "Goal reached · 18 min · 3 turns"
  );
  assert.equal(
    endLine(goal({ state: "stopped", turnsSent: 1, endedAt: T0 + 90 * MIN })),
    "Goal stopped · 1 h 30 min · 1 turn"
  );
  assert.deepEqual(
    goalNotice(
      goal({ turnsSent: 3 }),
      "Closed layout toolbar",
      { kind: "done", why: "" },
      T0 + 18 * MIN
    ),
    {
      title: "Goal reached: Closed layout toolbar",
      body: "Done in 18 min, 3 turns.",
    }
  );
  assert.deepEqual(
    goalNotice(
      goal({ turnsSent: 4 }),
      "Toolbar",
      {
        kind: "usage",
        why: "your usage window reached 81%, the ceiling you set was 80%",
      },
      T0 + 30 * MIN
    ),
    {
      title: "Goal stopped: Toolbar",
      body: "Your usage window reached 81%, the ceiling you set was 80%. After 30 min, 4 turns.",
    }
  );
  assert.equal(durationText(45 * MIN), "45 min");
  assert.equal(durationText(480 * MIN), "8 h");
});
