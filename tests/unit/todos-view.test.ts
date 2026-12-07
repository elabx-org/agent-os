import { test } from "node:test";
import assert from "node:assert/strict";
import { isDay, planCreate, planUpdate, todoLook } from "../../lib/todos/rules";
import type { TodoLook } from "../../lib/todos/rules";
import type { Todo, TodoActor, TodoEvent } from "../../lib/todos/types";
import {
  activeFilters,
  changedWords,
  DEFAULT_FILTERS,
  dueTone,
  dueWords,
  eventWords,
  filterTodos,
  isOverdue,
  NO_PROJECT,
  nowTodoLine,
  nowTodos,
  numberScope,
  parseFilters,
  refNumber,
  sortTodos,
  timeline,
  todoRef,
} from "../../lib/todos/view";
import { matchTodos, findRowMeta } from "../../components/Search/find-sources";

const OWNER: TodoActor = { kind: "owner" };
const AGENT: TodoActor = { kind: "agent", sessionId: "s1", name: "Fix" };
const TODAY = "2026-12-07"; // a Monday

function todo(over: Partial<Todo> = {}): Todo {
  return {
    id: "todo_0123456789ab",
    number: 1,
    title: "Toolbar",
    notes: "",
    projectId: null,
    projectName: null,
    machine: null,
    state: "todo",
    priority: "none",
    due: null,
    createdBy: { kind: "you" },
    editedBy: null,
    chat: null,
    doneAt: null,
    closeAsked: null,
    position: 1,
    createdAt: 1000,
    updatedAt: 1000,
    ...over,
  };
}
const item = (t: Todo, column: TodoLook["column"] = "todo") => ({
  todo: t,
  look: { column, line: "x", tone: "quiet" } as TodoLook,
});

test("numbers: the project's name in any case is the scope; #12 and 12 are refs", () => {
  assert.equal(numberScope({ projectName: " Harbor " }), "harbor");
  assert.equal(numberScope({ projectName: null }), "");
  assert.equal(todoRef({ number: 12 }), "#12");
  assert.equal(todoRef({ number: 0 }), "");
  assert.equal(refNumber("#12"), 12);
  assert.equal(refNumber(" 12 "), 12);
  assert.equal(refNumber("#12a"), null);
  assert.equal(refNumber("ship"), null);
});

test("Find: #12 finds that to-do first; the row says its number", () => {
  const todos = [
    todo({ id: "a", number: 3, title: "Ship 12 things", updatedAt: 9 }),
    todo({ id: "b", number: 12, title: "Fix the dock", updatedAt: 1 }),
  ];
  const ids = (q: string) =>
    matchTodos(q, todos).map((r) => (r.kind === "todo" ? r.todo.id : ""));
  assert.deepEqual(ids("#12"), ["b"]);
  assert.deepEqual(ids("12"), ["b", "a"]);
  assert.deepEqual(ids("dock"), ["b"]);
  assert.equal(findRowMeta({ kind: "todo", todo: todos[1] }), "#12 · To do");
});

test("due words: plain, overdue said as days ago, this week by weekday", () => {
  assert.equal(dueWords("2026-12-07", TODAY), "Due today");
  assert.equal(dueWords("2026-12-08", TODAY), "Due tomorrow");
  assert.equal(dueWords("2026-12-06", TODAY), "Due yesterday");
  assert.equal(dueWords("2026-12-04", TODAY), "Due 3 days ago");
  assert.equal(dueWords("2026-12-11", TODAY), "Due Friday");
  assert.equal(dueWords("2026-12-20", TODAY), "Due 20 Dec");
  assert.equal(dueWords("2027-01-02", TODAY), "Due 2 Jan 2027");
  // Across a month end
  assert.equal(dueWords("2026-11-30", "2026-12-01"), "Due yesterday");
});

test("overdue: before today and not done; the tone says so", () => {
  assert.equal(isOverdue(todo({ due: "2026-12-06" }), TODAY), true);
  assert.equal(isOverdue(todo({ due: TODAY }), TODAY), false);
  assert.equal(
    isOverdue(todo({ due: "2026-12-01", state: "done" }), TODAY),
    false
  );
  assert.equal(isOverdue(todo(), TODAY), false);
  assert.equal(dueTone(todo({ due: "2026-12-01" }), TODAY), "bad");
  assert.equal(dueTone(todo({ due: TODAY }), TODAY), "warn");
  assert.equal(dueTone(todo({ due: "2026-12-09" }), TODAY), "quiet");
});

test("priority and due: set on create and edit by the owner, never by a chat", () => {
  const made = planCreate(
    { title: "A", priority: "high", due: "2026-12-10" },
    OWNER
  );
  assert.ok(made.ok);
  if (made.ok) {
    assert.equal(made.fields.priority, "high");
    assert.equal(made.fields.due, "2026-12-10");
  }
  const plain = planCreate({ title: "A" }, OWNER);
  assert.ok(plain.ok && plain.fields.priority === "none" && !plain.fields.due);
  for (const body of [
    { title: "A", priority: "soon" },
    { title: "A", due: "2026-02-30" },
    { title: "A", due: "tomorrow" },
    { title: "A", due: 5 },
  ]) {
    const r = planCreate(body, OWNER);
    assert.ok(!r.ok && r.refusal.code === "bad_body", JSON.stringify(body));
  }
  const byChat = planCreate({ title: "A", priority: "urgent" }, AGENT);
  assert.ok(!byChat.ok && byChat.refusal.status === 403);
  const edit = planUpdate(todo(), { priority: "low", due: null }, OWNER);
  assert.ok(edit.ok && edit.changes.priority === "low");
  assert.ok(edit.ok && edit.changes.due === null);
  const chatEdit = planUpdate(todo(), { due: "2026-12-10" }, AGENT);
  assert.ok(!chatEdit.ok && chatEdit.refusal.code === "agent_not_allowed");
  assert.equal(isDay("2028-02-29"), true);
  assert.equal(isDay("2027-02-29"), false);
});

test("sort: priority (urgent first, then sooner due), due (none last), number, newest", () => {
  const list = [
    item(todo({ id: "a", priority: "low", due: "2026-12-01", createdAt: 1 })),
    item(todo({ id: "b", priority: "urgent", due: null, createdAt: 2 })),
    item(
      todo({ id: "c", priority: "urgent", due: "2026-12-09", createdAt: 3 })
    ),
    item(todo({ id: "d", priority: "none", due: "2026-12-08", createdAt: 4 })),
  ];
  const ids = (s: Parameters<typeof sortTodos>[1]) =>
    sortTodos(list, s).map((i) => i.todo.id);
  assert.deepEqual(ids("order"), ["a", "b", "c", "d"]);
  assert.deepEqual(ids("priority"), ["c", "b", "a", "d"]);
  assert.deepEqual(ids("due"), ["a", "d", "c", "b"]);
  assert.deepEqual(ids("newest"), ["d", "c", "b", "a"]);
  const numbered = [
    item(todo({ id: "x", number: 2, projectName: "B" })),
    item(todo({ id: "y", number: 9, projectName: "A" })),
    item(todo({ id: "z", number: 1, projectName: "A" })),
  ];
  assert.deepEqual(
    sortTodos(numbered, "number").map((i) => i.todo.id),
    ["z", "y", "x"]
  );
});

test("filters: project, state, priority, due and text; stored filters are checked", () => {
  const list = [
    item(
      todo({
        id: "a",
        projectName: "Harbor",
        priority: "high",
        due: "2026-12-05",
        title: "Fix the dock",
      }),
      "working"
    ),
    item(todo({ id: "b", projectName: "harbor", due: "2026-12-09" })),
    item(todo({ id: "c", number: 7, notes: "Dock icons" }), "needs"),
    item(todo({ id: "d", due: "2026-12-30", state: "done" }), "done"),
  ];
  const ids = (over: Partial<typeof DEFAULT_FILTERS>) =>
    filterTodos(list, { ...DEFAULT_FILTERS, ...over }, TODAY).map(
      (i) => i.todo.id
    );
  assert.deepEqual(ids({}), ["a", "b", "c", "d"]);
  assert.deepEqual(ids({ project: "HARBOR" }), ["a", "b"]);
  assert.deepEqual(ids({ project: NO_PROJECT }), ["c", "d"]);
  assert.deepEqual(ids({ state: "needs" }), ["c"]);
  assert.deepEqual(ids({ priority: "high" }), ["a"]);
  assert.deepEqual(ids({ due: "overdue" }), ["a"]);
  assert.deepEqual(ids({ due: "week" }), ["b"]);
  assert.deepEqual(ids({ due: "none" }), ["c"]);
  assert.deepEqual(ids({ text: "dock" }), ["a", "c"]);
  assert.deepEqual(ids({ text: "#7" }), ["c"]);
  assert.equal(activeFilters(DEFAULT_FILTERS), 0);
  assert.equal(
    activeFilters({
      ...DEFAULT_FILTERS,
      project: "x",
      text: " a ",
      sort: "due",
    }),
    2
  );
  assert.deepEqual(parseFilters(null), DEFAULT_FILTERS);
  assert.deepEqual(
    parseFilters({ state: "nope", priority: "urgent", due: "week", sort: "x" }),
    { ...DEFAULT_FILTERS, priority: "urgent", due: "week" }
  );
});

test("timeline: stored events in order; older to-dos show what the record says", () => {
  const old = todo({
    createdBy: { kind: "chat", sessionId: "s9", name: "Planner" },
    createdAt: 10,
    chat: { sessionId: "s1", target: "hub", name: "Fix", startedAt: 30 },
    state: "done",
    doneAt: 50,
    closeAsked: { at: 40, by: "Fix" },
  });
  const derived = timeline(old, []);
  assert.deepEqual(
    derived.map((e) => [e.kind, e.at, e.by]),
    [
      ["created", 10, "Planner"],
      ["started", 30, "you"],
      ["close_asked", 40, "Fix"],
      ["done", 50, "you"],
    ]
  );
  assert.ok(derived.every((e) => e.derived));
  const stored: TodoEvent[] = [
    { kind: "created", at: 10, by: "you", detail: null },
    { kind: "started", at: 30, by: "you", detail: "Fix" },
    { kind: "asked", at: 35, by: "the chat", detail: "Which DB?" },
    { kind: "answered", at: 36, by: "you", detail: "Postgres" },
  ];
  const mixed = timeline(old, stored);
  assert.deepEqual(
    mixed.map((e) => e.kind),
    ["created", "started", "asked", "answered", "close_asked", "done"]
  );
  assert.deepEqual(mixed.map(eventWords), [
    "You added it",
    "You started it as Fix",
    "The chat asked: Which DB?",
    "You answered: Postgres",
    "Fix asked to close it",
    "You marked it done",
  ]);
  assert.equal(changedWords(["title"]), "the title");
  assert.equal(
    changedWords(["title", "notes", "due"]),
    "the title, the notes and the due date"
  );
  assert.equal(
    eventWords({ kind: "edited", at: 1, by: "Planner", detail: "the notes" }),
    "Planner changed the notes"
  );
});

test("Now: waiting for you, then overdue, then in progress; each once, never done", () => {
  const started = (id: string, at: number) =>
    todo({
      id,
      state: "started",
      chat: { sessionId: id, target: "hub", name: id, startedAt: at },
    });
  const rows = [
    {
      todo: started("w1", 1),
      look: todoLook(started("w1", 1), { known: true, status: "running" }),
    },
    {
      todo: started("n1", 2),
      look: todoLook(started("n1", 2), { known: true, status: "waiting" }),
    },
    {
      todo: { ...started("n2", 3), due: "2026-12-01" },
      look: todoLook(started("n2", 3), { known: true, status: "waiting" }),
    },
    {
      todo: todo({ id: "o1", due: "2026-12-06", priority: "high" }),
      look: todoLook(todo(), null),
    },
    {
      todo: todo({ id: "o2", due: "2026-12-02" }),
      look: todoLook(todo(), null),
    },
    { todo: todo({ id: "t1" }), look: todoLook(todo(), null) },
    {
      todo: todo({ id: "d1", state: "done", due: "2026-12-01" }),
      look: todoLook(todo({ state: "done" }), null),
    },
  ];
  const picked = nowTodos(rows, TODAY);
  assert.deepEqual(
    picked.map((r) => [r.item.todo.id, r.reason]),
    [
      ["n2", "needs"],
      ["n1", "needs"],
      ["o2", "overdue"],
      ["o1", "overdue"],
      ["w1", "working"],
    ]
  );
  assert.equal(rows[1].look.asking, true);
  assert.equal(nowTodoLine(picked[2], TODAY), "Due 5 days ago");
  assert.equal(nowTodoLine(picked[0], TODAY), "Waiting for your answer");
});
