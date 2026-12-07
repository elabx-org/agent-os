import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addedLine,
  appendNote,
  byPosition,
  cleanName,
  cleanText,
  editedLine,
  firstMessage,
  groupByColumn,
  openCount,
  planCreate,
  planUpdate,
  reorder,
  stepIndex,
  todoLook,
  todosSubline,
  type ChatLook,
} from "../../lib/todos/rules";
import {
  APPEND_MAX,
  NOTES_MAX,
  TITLE_MAX,
  TODO_REFUSALS,
  type Todo,
  type TodoActor,
} from "../../lib/todos/types";
import { morePlaces, placesFor } from "../../lib/places";

const OWNER: TodoActor = { kind: "owner" };
const AGENT: TodoActor = {
  kind: "agent",
  sessionId: "s1",
  name: "Toolbar fix",
};
const OTHER: TodoActor = { kind: "agent", sessionId: "s2", name: "Other chat" };

function todo(over: Partial<Todo> = {}): Todo {
  return {
    id: "todo_0123456789ab",
    number: 1,
    title: "Toolbar stays above the fold",
    notes: "Check FoldMetrics.",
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
const started = (over: Partial<Todo> = {}) =>
  todo({
    state: "started",
    chat: {
      sessionId: "s1",
      target: "hub",
      name: "Toolbar fix",
      startedAt: 2000,
    },
    ...over,
  });

const refusalOf = (r: {
  ok: boolean;
  refusal?: { code: string; status: number };
}) => {
  assert.equal(r.ok, false);
  return r.refusal!;
};

test("cleanText: hidden and control characters go, lines stay in notes only", () => {
  assert.equal(cleanText("  a​b‮c\u0007d  ", false), "abcd");
  assert.equal(cleanText("one\ntwo\tthree", false), "one two three");
  assert.equal(
    cleanText("one\r\ntwo\r\n\n\n\nthree  ", true),
    "one\ntwo\n\nthree"
  );
  assert.equal(cleanText("tag\u{e0041}s", true), "tags");
  assert.equal(cleanName("x".repeat(300)).length, 120);
});

test("planCreate: a title, plain text kept as it is written", () => {
  const html = '<img src=x onerror="alert(1)"> **bold** $(rm -rf ~)';
  const r = planCreate(
    { title: html, notes: `<script>x</script>\n\`ls\`` },
    OWNER
  );
  assert.ok(r.ok);
  if (!r.ok) return;
  // Stored as text, not escaped or interpreted: the page draws it as text
  assert.equal(r.fields.title, html);
  assert.equal(r.fields.notes, "<script>x</script>\n`ls`");
  assert.equal(r.fields.machine, null);
  assert.equal(refusalOf(planCreate({ title: "  " }, OWNER)).code, "title");
  assert.equal(refusalOf(planCreate({}, OWNER)).code, "title");
  assert.equal(refusalOf(planCreate(null, OWNER)).code, "bad_body");
  assert.equal(refusalOf(planCreate([], OWNER)).code, "bad_body");
  assert.equal(refusalOf(planCreate({ title: 5 }, OWNER)).code, "bad_body");
  assert.equal(
    refusalOf(planCreate({ title: "a", extra: 1 }, OWNER)).code,
    "bad_body"
  );
});

test("planCreate: over-long text is refused, never cut", () => {
  const long = planCreate({ title: "x".repeat(TITLE_MAX + 1) }, AGENT);
  assert.equal(refusalOf(long).code, "too_long");
  assert.equal(refusalOf(long).status, 400);
  assert.ok(planCreate({ title: "x".repeat(TITLE_MAX) }, AGENT).ok);
  assert.equal(
    refusalOf(
      planCreate({ title: "a", notes: "n".repeat(NOTES_MAX + 1) }, AGENT)
    ).code,
    "too_long"
  );
  // Hidden characters don't count against it, but huge input is refused early
  assert.equal(
    refusalOf(planCreate({ title: "​".repeat(TITLE_MAX * 3) }, AGENT)).code,
    "too_long"
  );
});

test("planCreate: a chat can't set the state, the chat or the order", () => {
  for (const key of [
    "state",
    "done",
    "sessionId",
    "sessionTarget",
    "sessionName",
    "chat",
    "position",
    "createdBy",
    "startedAt",
    "doneAt",
  ]) {
    const r = refusalOf(planCreate({ title: "a", [key]: "x" }, AGENT));
    assert.equal(r.code, "agent_not_allowed", key);
    assert.equal(r.status, 403, key);
  }
  // The owner sending them is just a bad body: create takes none of them
  assert.equal(
    refusalOf(planCreate({ title: "a", state: "done" }, OWNER)).code,
    "bad_body"
  );
});

test("planCreate: machine and project shapes", () => {
  const r = planCreate(
    {
      title: "a",
      machine: "m_0123456789ab",
      projectId: "p1",
      projectName: " App \n",
    },
    AGENT
  );
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.fields.machine, "m_0123456789ab");
    assert.equal(r.fields.projectName, "App");
  }
  assert.ok(planCreate({ title: "a", machine: "hub" }, OWNER).ok);
  assert.equal(
    refusalOf(planCreate({ title: "a", machine: "; rm -rf /" }, OWNER)).code,
    "bad_body"
  );
  assert.equal(
    refusalOf(planCreate({ title: "a", projectId: "../../etc" }, OWNER)).code,
    "bad_body"
  );
});

test("planUpdate: a chat changes the words of a to-do that hasn't started", () => {
  const r = planUpdate(
    todo(),
    { title: "New", notes: "More", machine: "hub" },
    AGENT
  );
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.changes.title, "New");
  assert.equal(r.changes.notes, "More");
  assert.equal(r.changes.machine, "hub");
  // Marked as the chat's until the owner edits it
  assert.deepEqual(r.changes.editedBy, {
    sessionId: "s1",
    name: "Toolbar fix",
  });
  const mine = planUpdate(todo(), { title: "Mine" }, OWNER);
  assert.ok(mine.ok && mine.changes.editedBy === null);
});

test("planUpdate: a chat never sets the state, links a chat or reorders", () => {
  for (const body of [
    { state: "done" },
    { state: "started" },
    { done: true },
    { sessionId: "s9" },
    { sessionTarget: "hub" },
    { sessionName: "x" },
    { chat: { sessionId: "s9" } },
    { position: 0 },
    { createdBy: "you" },
    { title: "ok", state: "done" },
  ]) {
    for (const t of [todo(), started()]) {
      const r = refusalOf(planUpdate(t, body, AGENT));
      assert.equal(r.code, "agent_not_allowed", JSON.stringify(body));
      assert.equal(r.status, 403);
    }
  }
});

test("planUpdate: once started a chat can only add a note", () => {
  for (const body of [
    { title: "x" },
    { notes: "replaced" },
    { machine: "hub" },
    { projectId: "p1" },
    { appendNote: "ok", title: "x" },
  ]) {
    for (const t of [started(), todo({ state: "done" })]) {
      const r = refusalOf(planUpdate(t, body, AGENT));
      assert.equal(r.code, "started", JSON.stringify(body));
      assert.equal(r.status, 403);
    }
  }
  const r = planUpdate(started(), { appendNote: "Run #129 passed" }, AGENT);
  assert.ok(r.ok);
  if (r.ok)
    assert.equal(
      r.changes.notes,
      "Check FoldMetrics.\n\nToolbar fix: Run #129 passed"
    );
  // The owner may still fix the words of a started one
  assert.ok(planUpdate(started(), { title: "Better" }, OWNER).ok);
});

test("planUpdate: notes appended are capped, and over-long is refused", () => {
  assert.equal(
    refusalOf(
      planUpdate(todo(), { appendNote: "a".repeat(APPEND_MAX + 1) }, AGENT)
    ).code,
    "too_long"
  );
  const full = todo({ notes: "n".repeat(NOTES_MAX - 5) });
  assert.equal(
    refusalOf(planUpdate(full, { appendNote: "more words" }, AGENT)).code,
    "notes_full"
  );
  assert.equal(
    refusalOf(planUpdate(todo(), { appendNote: "   " }, AGENT)).code,
    "bad_body"
  );
  assert.equal(
    refusalOf(planUpdate(todo(), { appendNote: "a", notes: "b" }, OWNER)).code,
    "bad_body"
  );
  assert.equal(
    refusalOf(planUpdate(todo(), { title: "t".repeat(TITLE_MAX + 1) }, OWNER))
      .code,
    "too_long"
  );
  assert.equal(
    refusalOf(planUpdate(todo(), { title: "" }, OWNER)).code,
    "title"
  );
  assert.equal(refusalOf(planUpdate(todo(), {}, OWNER)).code, "bad_body");
  assert.equal(refusalOf(planUpdate(todo(), "x", OWNER)).code, "bad_body");
});

test("planUpdate: only the chat it started as asks to close it", () => {
  const ok = planUpdate(started(), { askToClose: true }, AGENT);
  assert.ok(ok.ok && ok.changes.askToClose === true);
  assert.equal(
    refusalOf(planUpdate(started(), { askToClose: true }, OTHER)).code,
    "not_yours"
  );
  assert.equal(
    refusalOf(planUpdate(started(), { askToClose: true }, OWNER)).code,
    "not_yours"
  );
  assert.equal(
    refusalOf(planUpdate(todo(), { askToClose: true }, AGENT)).code,
    "not_yours"
  );
  const nameless: TodoActor = {
    kind: "agent",
    sessionId: null,
    name: "a chat",
  };
  assert.equal(
    refusalOf(
      planUpdate(started({ chat: null }), { askToClose: true }, nameless)
    ).code,
    "not_yours"
  );
  assert.equal(
    refusalOf(planUpdate(started(), { askToClose: false }, AGENT)).code,
    "bad_body"
  );
});

test("planUpdate: the owner orders To do only", () => {
  const r = planUpdate(todo(), { position: 2 }, OWNER);
  assert.ok(r.ok && r.changes.position === 2);
  assert.equal(
    refusalOf(planUpdate(started(), { position: 0 }, OWNER)).code,
    "not_todo"
  );
  for (const position of [-1, 1.5, "1", 1e9])
    assert.equal(
      refusalOf(planUpdate(todo(), { position }, OWNER)).code,
      "bad_body"
    );
});

test("appendNote, reorder, stepIndex and byPosition", () => {
  assert.equal(appendNote("", "x", null), "x");
  assert.equal(appendNote("a", "x", "Chat"), "a\n\nChat: x");
  assert.deepEqual(reorder(["a", "b", "c"], "c", 0), ["c", "a", "b"]);
  assert.deepEqual(reorder(["a", "b", "c"], "a", 2), ["b", "c", "a"]);
  assert.deepEqual(reorder(["a", "b", "c"], "a", 99), ["b", "c", "a"]);
  assert.deepEqual(reorder(["a", "b", "c"], "b", -3), ["b", "a", "c"]);
  assert.deepEqual(reorder(["a", "b"], "z", 0), ["a", "b"]);
  assert.equal(stepIndex(["a", "b", "c"], "b", -1), 0);
  assert.equal(stepIndex(["a", "b", "c"], "b", 1), 2);
  assert.equal(stepIndex(["a", "b", "c"], "a", -1), null);
  assert.equal(stepIndex(["a", "b", "c"], "c", 1), null);
  assert.equal(stepIndex(["a"], "z", 1), null);
  const list = [
    { id: "c", position: 2, createdAt: 1 },
    { id: "a", position: 1, createdAt: 5 },
    { id: "b", position: 1, createdAt: 3 },
  ];
  assert.deepEqual(
    byPosition(list).map((x) => x.id),
    ["b", "a", "c"]
  );
});

test("firstMessage: the title, then the notes, after the project's own", () => {
  assert.equal(
    firstMessage({ title: " Fix it ", notes: "  Details\nhere " }),
    "Fix it\n\nDetails\nhere"
  );
  assert.equal(
    firstMessage({ title: "Only a title", notes: " " }),
    "Only a title"
  );
  assert.equal(
    firstMessage({ title: "T", notes: "N" }, "Project rules"),
    "Project rules\n\nT\n\nN"
  );
  assert.equal(firstMessage({ title: "T", notes: "" }, "  "), "T");
  // Text stays text: nothing is escaped or quoted for a shell
  assert.equal(
    firstMessage({ title: "$(whoami)", notes: "<b>x</b>" }),
    "$(whoami)\n\n<b>x</b>"
  );
});

test("addedLine and editedLine", () => {
  assert.equal(addedLine(todo()), "Added by you");
  assert.equal(
    addedLine(
      todo({ createdBy: { kind: "chat", sessionId: "s1", name: "Runs page" } })
    ),
    "Added by Runs page"
  );
  assert.equal(
    addedLine(todo({ createdBy: { kind: "chat", sessionId: null, name: "" } })),
    "Added by a chat"
  );
  assert.equal(editedLine(todo()), null);
  assert.equal(
    editedLine(
      todo({ editedBy: { sessionId: "s1", name: "Runs page", at: 1 } })
    ),
    "Edited by Runs page"
  );
});

test("todoLook: To do and Done are stored; started follows the chat", () => {
  const known = (over: Partial<ChatLook>): ChatLook => ({
    known: true,
    status: "idle",
    ...over,
  });
  assert.deepEqual(todoLook(todo(), null), {
    column: "todo",
    line: "No chat yet",
    tone: "quiet",
  });
  assert.equal(todoLook(todo({ state: "done" }), null).column, "done");
  // Done wins over whatever the chat does
  assert.equal(
    todoLook(started({ state: "done" }), known({ status: "running" })).column,
    "done"
  );
  // A started record with no chat is To do (never happens through the routes)
  assert.equal(todoLook(started({ chat: null }), null).column, "todo");
  assert.deepEqual(todoLook(started(), null), {
    column: "working",
    line: "Can't see the chat right now",
    tone: "quiet",
  });
  assert.equal(todoLook(started(), { known: false }).column, "working");
  assert.deepEqual(todoLook(started(), known({ gone: true })), {
    column: "review",
    line: "The chat was deleted",
    tone: "quiet",
  });
  assert.equal(
    todoLook(started(), known({ status: "waiting" })).column,
    "needs"
  );
  assert.equal(todoLook(started(), known({ status: "error" })).column, "needs");
  assert.equal(todoLook(started(), known({ limited: true })).column, "needs");
  const working = todoLook(
    started(),
    known({ status: "running", lastLine: "Editing‮ Graph.tsx\n" })
  );
  assert.deepEqual(working, {
    column: "working",
    line: "Editing Graph.tsx",
    tone: "work",
  });
  assert.equal(
    todoLook(started(), known({ status: "running" })).line,
    "Working"
  );
  // Busy beats failing checks: it may be fixing them
  assert.equal(
    todoLook(
      started(),
      known({
        status: "running",
        pull: { number: 3, state: "open", failed: 2 },
      })
    ).column,
    "working"
  );
  assert.deepEqual(
    todoLook(
      started(),
      known({ pull: { number: 3, state: "open", failed: 2 } })
    ),
    { column: "needs", line: "PR #3: 2 checks failed", tone: "bad" }
  );
  assert.equal(
    todoLook(
      started(),
      known({ pull: { number: 3, state: "open", failed: 1 } })
    ).line,
    "PR #3: 1 check failed"
  );
  assert.deepEqual(
    todoLook(started(), known({ pull: { number: 4, state: "merged" } })),
    { column: "review", line: "PR #4 merged. Mark done?", tone: "ok" }
  );
  assert.equal(
    todoLook(started(), known({ pull: { number: 5, state: "open" } })).line,
    "PR #5 ready"
  );
  assert.equal(
    todoLook(
      started(),
      known({ pull: { number: 5, state: "open", running: 1 } })
    ).line,
    "PR #5, checks running"
  );
  assert.equal(
    todoLook(started({ closeAsked: { at: 1, by: "Claude" } }), known({})).line,
    "Claude asks to close"
  );
  assert.deepEqual(todoLook(started(), known({ status: "dead" })), {
    column: "review",
    line: "Finished its turn",
    tone: "accent",
  });
  // A merged pull request asks; it never marks it done
  assert.notEqual(
    todoLook(started(), known({ pull: { number: 4, state: "merged" } })).column,
    "done"
  );
});

test("groupByColumn: To do in order, started newest first, done newest first", () => {
  const items = [
    todo({ id: "t2", position: 2 }),
    todo({ id: "t1", position: 1 }),
    started({
      id: "w1",
      chat: { sessionId: "a", target: "hub", name: null, startedAt: 10 },
    }),
    started({
      id: "w2",
      chat: { sessionId: "b", target: "hub", name: null, startedAt: 20 },
    }),
    todo({ id: "d1", state: "done", doneAt: 5 }),
    todo({ id: "d2", state: "done", doneAt: 9 }),
  ].map((t) => ({
    todo: t,
    look: todoLook(t, { known: true, status: "running" }),
  }));
  const g = groupByColumn(items);
  assert.deepEqual(
    g.todo.map((i) => i.todo.id),
    ["t1", "t2"]
  );
  assert.deepEqual(
    g.working.map((i) => i.todo.id),
    ["w2", "w1"]
  );
  assert.deepEqual(
    g.done.map((i) => i.todo.id),
    ["d2", "d1"]
  );
  assert.equal(g.needs.length + g.review.length, 0);
});

test("todosSubline and openCount", () => {
  assert.equal(
    todosSubline({ todo: 4, working: 2, needs: 2, review: 1, done: 5 }),
    "2 need you · 2 working · 1 to review · 4 to do"
  );
  assert.equal(
    todosSubline({ todo: 0, working: 0, needs: 1, review: 0, done: 0 }),
    "1 needs you"
  );
  assert.equal(
    todosSubline({ todo: 0, working: 0, needs: 0, review: 0, done: 3 }),
    "Nothing open"
  );
  assert.equal(openCount([todo(), started(), todo({ state: "done" })]), 2);
});

test("places: To-dos shows only with its flag, after Now, and More offers it", () => {
  const off = { runs: false, running: false, runners: false };
  assert.equal(
    placesFor(off, "sidebar").some((p) => p.id === "todos"),
    false
  );
  assert.deepEqual(
    placesFor({ ...off, todos: true }, "sidebar").map((p) => p.id),
    ["now", "todos", "all", "mocks"]
  );
  assert.ok(
    placesFor({ ...off, todos: true }, "palette").some((p) => p.id === "todos")
  );
  const more = (surface: "now" | "todos", todos: boolean) =>
    morePlaces({ surface, running: false, todos }).map((p) => p.id);
  assert.ok(!more("now", false).includes("todos"));
  assert.ok(more("now", true).includes("todos"));
  assert.ok(!more("todos", true).includes("todos"));
});

test("the refusal words say who may do what", () => {
  assert.match(TODO_REFUSALS.ownerOnly, /Only you/);
  assert.match(TODO_REFUSALS.agentField, /Only the user starts/);
});
