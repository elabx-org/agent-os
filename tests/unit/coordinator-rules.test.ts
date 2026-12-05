import { test } from "node:test";
import assert from "node:assert/strict";
import {
  countsLine,
  deriveTask,
  pickStarts,
  planCreate,
  planFinished,
  planPatch,
  sizeLine,
  slotsOf,
  startLost,
  taskInputOf,
  taskPatch,
  tasksOf,
  workerPrompt,
  type MachineCheck,
  type WorkerLook,
} from "../../lib/coordinator/rules";
import {
  DONE_GRACE_MS,
  START_LOST_MS,
  STARTS_MAX,
  TASKS_MAX,
  WORKERS_MAX,
  type Plan,
  type PlanTask,
  type TaskState,
} from "../../lib/coordinator/types";

const owner = { kind: "owner" } as const;
const chat = { kind: "agent", sessionId: "s1" } as const;
const MAC = "m_0123456789ab";

function task(
  n: number,
  state: TaskState = "queued",
  extra: Partial<PlanTask> = {}
): PlanTask {
  return {
    id: `task_${String(n).padStart(12, "0")}`,
    planId: "plan_000000000001",
    position: n - 1,
    title: `Task ${n}`,
    text: `Do task ${n}`,
    machine: null,
    dependsOn: [],
    state,
    worker: null,
    line: null,
    result: null,
    startedAt: null,
    endedAt: null,
    stateAt: 0,
    updatedAt: 0,
    ...extra,
  };
}

const plan = (extra: Partial<Plan> = {}) => ({
  state: "running" as const,
  paused: false,
  slots: 2,
  starts: 0,
  ...extra,
});

const anywhere = { ok: true } as MachineCheck;
const ctx = (extra: Partial<Parameters<typeof pickStarts>[2]> = {}) => ({
  workingEverywhere: 0,
  machine: () => anywhere,
  ...extra,
});

// ---- validation ----

test("a task needs a title; its text defaults to the title and is cleaned", () => {
  assert.equal(taskInputOf({}).ok, false);
  assert.equal(taskInputOf({ title: "   " }).ok, false);
  assert.equal(taskInputOf({ title: "x".repeat(121) }).ok, false);
  const r = taskInputOf({ title: "  Fix\nthe  toolbar " });
  assert.ok(r.ok);
  assert.equal(r.value.title, "Fix the toolbar");
  assert.equal(r.value.text, "Fix the toolbar");
  assert.equal(r.value.machine, null);
  const long = taskInputOf({ title: "t", text: "y".repeat(4001) });
  assert.equal(long.ok, false);
});

test("a task's machine is this server or a linked machine's id, nothing else", () => {
  for (const m of [undefined, null, "", "hub"]) {
    const r = taskInputOf({ title: "t", machine: m });
    assert.ok(r.ok);
    assert.equal(r.value.machine, null);
  }
  const mac = taskInputOf({ title: "t", machine: MAC });
  assert.ok(mac.ok);
  assert.equal(mac.value.machine, MAC);
  for (const m of ["Mac Studio", "m_xyz", 3, "../etc"])
    assert.equal(taskInputOf({ title: "t", machine: m }).ok, false, String(m));
});

test("a task only follows tasks above it, so a plan never loops", () => {
  const ok = tasksOf([
    { title: "a" },
    { title: "b", after: [1] },
    { title: "c", after: [1, 2, 2] },
  ]);
  assert.ok(ok.ok);
  assert.deepEqual(ok.value[2].dependsOnNew, [0, 1]);
  assert.equal(tasksOf([{ title: "a", after: [1] }]).ok, false);
  assert.equal(tasksOf([{ title: "a" }, { title: "b", after: [3] }]).ok, false);
  assert.equal(tasksOf([{ title: "a", after: [0] }]).ok, false);
  assert.equal(tasksOf([{ title: "a", after: ["x"] }]).ok, false);
});

test("added tasks follow existing ones by number or id", () => {
  const existing = [task(1), task(2)];
  const r = tasksOf(
    [
      { title: "c", after: [2] },
      { title: "d", after: [existing[0].id, 3] },
    ],
    existing
  );
  assert.ok(r.ok);
  assert.deepEqual(r.value[0].dependsOnIds, [existing[1].id]);
  assert.deepEqual(r.value[1].dependsOnIds, [existing[0].id]);
  assert.deepEqual(r.value[1].dependsOnNew, [0]);
  const unknown = tasksOf(
    [{ title: "x", after: ["task_ffffffffffff"] }],
    existing
  );
  assert.equal(unknown.ok, false);
});

test("at most 20 tasks in a plan, and at least one", () => {
  assert.equal(tasksOf([]).ok, false);
  assert.equal(tasksOf("nope").ok, false);
  const many = Array.from({ length: TASKS_MAX }, (_, i) => ({
    title: `t${i}`,
  }));
  assert.ok(tasksOf(many).ok);
  const over = tasksOf([...many, { title: "one more" }]);
  assert.equal(over.ok, false);
  if (!over.ok) assert.equal(over.refusal.code, "too_many");
  const appended = tasksOf(
    [{ title: "x" }],
    Array.from({ length: TASKS_MAX }, (_, i) => task(i + 1))
  );
  assert.equal(appended.ok, false);
});

test("slots are 1 to 4", () => {
  assert.equal(slotsOf(0), null);
  assert.equal(slotsOf(1), 1);
  assert.equal(slotsOf(4), 4);
  assert.equal(slotsOf(5), null);
  assert.equal(slotsOf(2.5), null);
  assert.equal(slotsOf("2"), null);
});

test("a chat plans for itself only, at the usual slots", () => {
  const body = { title: "Ship it", tasks: [{ title: "a" }] };
  const mine = planCreate(body, chat);
  assert.ok(mine.ok);
  assert.equal(mine.value.sessionId, "s1");
  assert.equal(mine.value.slots, 2);
  const other = planCreate({ ...body, sessionId: "s2" }, chat);
  assert.equal(other.ok, false);
  if (!other.ok) assert.equal(other.refusal.code, "not_yours");
  const slots = planCreate({ ...body, slots: 4 }, chat);
  assert.equal(slots.ok, false);
  if (!slots.ok) assert.equal(slots.refusal.code, "owner_only");
  const unknown = planCreate(body, { kind: "agent", sessionId: null });
  assert.equal(unknown.ok, false);
});

test("the owner names the coordinator chat and may set slots", () => {
  const body = { title: "Ship it", tasks: [{ title: "a" }] };
  assert.equal(planCreate(body, owner).ok, false);
  const r = planCreate({ ...body, sessionId: "s9", slots: 3 }, owner);
  assert.ok(r.ok);
  assert.equal(r.value.sessionId, "s9");
  assert.equal(r.value.slots, 3);
  assert.equal(
    planCreate({ ...body, sessionId: "s9", slots: 9 }, owner).ok,
    false
  );
  assert.equal(planCreate({ ...body, sessionId: "a b" }, owner).ok, false);
});

test("pause, resume, stop and slots are the owner's; a chat may retitle", () => {
  for (const b of [{ action: "pause" }, { action: "stop" }, { slots: 3 }]) {
    const r = planPatch(b, chat);
    assert.equal(r.ok, false, JSON.stringify(b));
    if (!r.ok) assert.equal(r.refusal.code, "owner_only");
    assert.ok(planPatch(b, owner).ok, JSON.stringify(b));
  }
  assert.ok(planPatch({ title: "New name" }, chat).ok);
  assert.equal(planPatch({}, owner).ok, false);
  assert.equal(planPatch({ action: "delete" }, owner).ok, false);
  assert.equal(planPatch({ slots: 0 }, owner).ok, false);
});

test("a task's fields change only while it is queued", () => {
  const tasks = [task(1), task(2, "working")];
  assert.ok(taskPatch({ title: "x" }, tasks[0], tasks).ok);
  const r = taskPatch({ title: "x" }, tasks[1], tasks);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.refusal.code, "not_queued");
  assert.equal(taskPatch({ machine: MAC }, tasks[1], tasks).ok, false);
});

test("after in a change names only tasks above", () => {
  const tasks = [task(1), task(2), task(3)];
  const up = taskPatch({ after: [1, tasks[1].id] }, tasks[2], tasks);
  assert.ok(up.ok);
  assert.deepEqual(up.value.dependsOn, [tasks[0].id, tasks[1].id]);
  assert.equal(taskPatch({ after: [3] }, tasks[1], tasks).ok, false);
  assert.equal(taskPatch({ after: [2] }, tasks[1], tasks).ok, false);
  assert.equal(taskPatch({ after: [9] }, tasks[1], tasks).ok, false);
});

test("done for a started task, queued again for a stopped one", () => {
  const all = [
    task(1),
    task(2, "working"),
    task(3, "needs_you"),
    task(4, "stopped"),
    task(5, "done"),
  ];
  assert.equal(taskPatch({ state: "done" }, all[0], all).ok, false);
  assert.ok(taskPatch({ state: "done", result: "ok" }, all[1], all).ok);
  assert.ok(taskPatch({ state: "done" }, all[2], all).ok);
  assert.ok(taskPatch({ state: "done" }, all[3], all).ok);
  assert.equal(taskPatch({ state: "done" }, all[4], all).ok, false);
  assert.ok(taskPatch({ state: "queued" }, all[3], all).ok);
  assert.equal(taskPatch({ state: "queued" }, all[1], all).ok, false);
  assert.equal(taskPatch({ state: "working" }, all[0], all).ok, false);
});

test("removing: only queued or stopped tasks no other task follows", () => {
  const a = task(1);
  const b = task(2, "queued", { dependsOn: [a.id] });
  const c = task(3, "working");
  const all = [a, b, c];
  const followed = taskPatch({ remove: true }, a, all);
  assert.equal(followed.ok, false);
  if (!followed.ok) assert.equal(followed.refusal.code, "followed");
  assert.ok(taskPatch({ remove: true }, b, all).ok);
  assert.equal(taskPatch({ remove: true }, c, all).ok, false);
});

// ---- a worker's state ----

const working = task(1, "working", { startedAt: 1_000_000, line: null });
const at = (ms: number) => 1_000_000 + ms;

test("a worker's look: working, needs you, stopped, gone", () => {
  assert.deepEqual(
    deriveTask(working, { kind: "working", line: "Edit: notes.md" }, at(5000)),
    { state: "working", line: "Edit: notes.md" }
  );
  assert.deepEqual(
    deriveTask(
      working,
      { kind: "needs_you", line: "Wants permission: xcodebuild test" },
      at(5000)
    ),
    { state: "needs_you", line: "Wants permission: xcodebuild test" }
  );
  assert.deepEqual(
    deriveTask(working, { kind: "needs_you", line: null }, at(5000)),
    { state: "needs_you", line: "Waiting for you" }
  );
  assert.equal(
    deriveTask(working, { kind: "stopped" }, at(5000))?.state,
    "stopped"
  );
  assert.equal(
    deriveTask(working, { kind: "gone" }, at(5000))?.state,
    "stopped"
  );
});

test("nothing changes when the worker can't be read, or reads the same", () => {
  assert.equal(deriveTask(working, { kind: "unknown" }, at(5000)), null);
  const same = { ...working, line: "Edit: notes.md" };
  assert.equal(
    deriveTask(same, { kind: "working", line: "Edit: notes.md" }, at(5000)),
    null
  );
  const asked = task(1, "needs_you", { startedAt: 0, line: "Asks: which?" });
  assert.equal(
    deriveTask(asked, { kind: "needs_you", line: "Asks: which?" }, 10),
    null
  );
});

test("only started tasks follow their worker", () => {
  for (const s of ["queued", "done", "stopped"] as TaskState[])
    assert.equal(
      deriveTask(task(1, s), { kind: "working", line: "x" }, 0),
      null,
      s
    );
});

test("done once its worker is idle with a reply written after the task", () => {
  const idle = (repliedAt: number | null): WorkerLook => ({
    kind: "idle",
    replied: true,
    repliedAt,
    summary: "Release notes written, 38 lines.",
  });
  const done = deriveTask(working, idle(at(20_000)), at(DONE_GRACE_MS + 1));
  assert.deepEqual(done, {
    state: "done",
    line: null,
    result: "Release notes written, 38 lines.",
  });
  // A reply from before the task started is someone else's turn
  assert.equal(
    deriveTask(working, idle(at(-60_000)), at(DONE_GRACE_MS + 1))?.state,
    "working"
  );
  // In the first moments a quick "idle" isn't trusted
  assert.equal(
    deriveTask(working, idle(at(1000)), at(DONE_GRACE_MS - 1))?.state,
    "working"
  );
  // Idle with nothing said: its task hasn't gone in yet
  assert.equal(
    deriveTask(
      working,
      { kind: "idle", replied: false, repliedAt: null, summary: null },
      at(60_000)
    )?.line,
    "Starting"
  );
  // A worker that needed the owner finishes the same way
  const waited = { ...working, state: "needs_you" as const };
  assert.equal(
    deriveTask(waited, idle(null), at(DONE_GRACE_MS))?.state,
    "done"
  );
});

test("a start that never named its chat is given up after a while", () => {
  const claimed = task(1, "working", { startedAt: 0 });
  assert.equal(startLost(claimed, START_LOST_MS - 1), false);
  assert.equal(startLost(claimed, START_LOST_MS), true);
  assert.equal(
    startLost(
      { ...claimed, worker: { sessionId: "w", name: null } },
      START_LOST_MS * 2
    ),
    false
  );
});

// ---- what starts next ----

test("queued tasks start in order, up to the free slots", () => {
  const tasks = [task(1), task(2), task(3)];
  assert.deepEqual(pickStarts(plan(), tasks, ctx()).start, [
    tasks[0].id,
    tasks[1].id,
  ]);
  const one = [task(1, "working"), task(2), task(3)];
  const p = pickStarts(plan(), one, ctx());
  assert.deepEqual(p.start, [one[1].id]);
  assert.equal(p.wait, "The next task starts when a slot frees up.");
  const full = [task(1, "working"), task(2, "needs_you"), task(3)];
  assert.deepEqual(pickStarts(plan(), full, ctx()).start, []);
  assert.deepEqual(pickStarts(plan({ slots: 3 }), full, ctx()).start, [
    full[2].id,
  ]);
});

test("a task waits for the tasks it follows to be done", () => {
  const a = task(1, "working");
  const b = task(2, "queued", { dependsOn: [a.id] });
  const c = task(3);
  assert.deepEqual(pickStarts(plan(), [a, b, c], ctx()).start, [c.id]);
  const aDone = { ...a, state: "done" as const };
  assert.deepEqual(pickStarts(plan(), [aDone, b, c], ctx()).start, [
    b.id,
    c.id,
  ]);
  // A stopped task holds its followers until it is done or removed
  const aStopped = { ...a, state: "stopped" as const };
  assert.deepEqual(pickStarts(plan(), [aStopped, b], ctx()).start, []);
});

test("paused or ended plans start nothing", () => {
  const tasks = [task(1), task(2)];
  const paused = pickStarts(plan({ paused: true }), tasks, ctx());
  assert.deepEqual(paused.start, []);
  assert.equal(paused.wait, "Paused");
  assert.deepEqual(
    pickStarts(plan({ state: "stopped" }), tasks, ctx()).start,
    []
  );
  assert.deepEqual(pickStarts(plan({ state: "done" }), tasks, ctx()).start, []);
});

test("the server's worker cap and the plan's start cap hold", () => {
  const tasks = [task(1), task(2)];
  const busy = pickStarts(
    plan(),
    tasks,
    ctx({ workingEverywhere: WORKERS_MAX - 1 })
  );
  assert.deepEqual(busy.start, [tasks[0].id]);
  assert.match(busy.wait ?? "", /already working/);
  const used = pickStarts(plan({ starts: STARTS_MAX }), tasks, ctx());
  assert.deepEqual(used.start, []);
  assert.match(used.wait ?? "", /its limit/);
});

test("a machine offline waits; one that refuses chats stops its task", () => {
  const mac = task(1, "queued", { machine: MAC });
  const here = task(2);
  const offline = pickStarts(plan(), [mac, here], {
    workingEverywhere: 0,
    machine: () => ({ ok: false, wait: true, why: "Mac Studio is offline" }),
  });
  assert.deepEqual(offline.start, [here.id]);
  assert.deepEqual(offline.stop, []);
  assert.equal(offline.wait, "Mac Studio is offline");
  const refused = pickStarts(plan(), [mac, here], {
    workingEverywhere: 0,
    machine: () => ({
      ok: false,
      wait: false,
      why: "Mac Studio doesn't let chats here start sessions there",
    }),
  });
  assert.deepEqual(refused.start, [here.id]);
  assert.equal(refused.stop[0].id, mac.id);
  // This server's tasks never ask about a machine
  let asked = 0;
  pickStarts(plan(), [here], {
    workingEverywhere: 0,
    machine: () => {
      asked++;
      return anywhere;
    },
  });
  assert.equal(asked, 0);
});

// ---- words ----

test("the plan's head counts", () => {
  const tasks = [
    task(1, "done"),
    task(2, "needs_you"),
    task(3, "working"),
    task(4),
    task(5),
  ];
  assert.equal(
    countsLine(tasks),
    "1 done · 1 working · 1 needs you · 2 queued"
  );
  assert.equal(
    countsLine([task(1, "needs_you"), task(2, "needs_you")]),
    "2 need you"
  );
  assert.equal(sizeLine({ slots: 2, tasks } as Plan), "5 tasks · 2 at a time");
  assert.equal(planFinished([]), false);
  assert.equal(planFinished([task(1, "done"), task(2, "done")]), true);
  assert.equal(planFinished([task(1, "done"), task(2, "stopped")]), false);
});

test("a worker's first message names the coordinator and the owner's role", () => {
  const text = workerPrompt(
    { title: "Ship the closed layout fix" },
    { title: "Fix toolbar height", text: "Change FoldMetrics.", position: 0 },
    "Ship the closed layout fix"
  );
  assert.match(text, /coordinator chat "Ship the closed layout fix"/);
  assert.match(text, /task 1: Fix toolbar height/);
  assert.match(text, /The owner answers your permission requests/);
  assert.ok(text.endsWith("Change FoldMetrics."));
});
