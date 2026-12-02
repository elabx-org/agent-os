import test from "node:test";
import assert from "node:assert/strict";
import {
  compareRuns,
  countRuns,
  countsLine,
  decodeCursor,
  durationText,
  emptyQuery,
  encodeCursor,
  filterRuns,
  fullWhenText,
  groupByProject,
  groupRuns,
  pageRuns,
  parseRunQuery,
  projectForCwd,
  runDuration,
  runQueryString,
  runStateWord,
  scopeRuns,
  sqliteTime,
  whenText,
} from "../../lib/runs/format";
import type { RunState, RunView } from "../../lib/runs/types";

const run = (over: Partial<RunView> & { id: string }): RunView => ({
  where: "",
  source: "job",
  sourceId: over.id,
  title: "A run",
  detail: null,
  state: "passed",
  startedAt: 1_000,
  endedAt: 2_000,
  durationMs: 1_000,
  machine: { id: "hub", name: "Unraid" },
  project: null,
  startedBy: null,
  actions: { open: null, cancel: null, again: null },
  ...over,
});

test("parseRunQuery takes what it knows and drops the rest", () => {
  assert.deepEqual(parseRunQuery(new URLSearchParams("")), emptyQuery());
  const q = parseRunQuery(
    new URLSearchParams(
      "state=failed&source=job,nope,agent,job&project=p1&machine=hub&session=s1&limit=999"
    )
  );
  assert.equal(q.state, "failed");
  assert.deepEqual(q.sources, ["job", "agent"]);
  assert.equal(q.project, "p1");
  assert.equal(q.machine, "hub");
  assert.equal(q.session, "s1");
  assert.equal(q.limit, 200);
  const odd = parseRunQuery(
    new URLSearchParams("state=everything&limit=-4&project=a%20b&before=junk")
  );
  assert.equal(odd.state, "all");
  assert.equal(odd.limit, 50);
  assert.equal(odd.project, null);
  assert.equal(odd.before, null);
});

test("a cursor goes there and back, and the query string round-trips", () => {
  const c = encodeCursor({ startedAt: 1732000000000, id: "workflow:s1:wf_a" });
  assert.deepEqual(decodeCursor(c), {
    at: 1732000000000,
    id: "workflow:s1:wf_a",
  });
  assert.equal(decodeCursor("12~"), null);
  assert.equal(decodeCursor(null), null);
  const q = {
    ...emptyQuery(),
    state: "running" as const,
    sources: ["script" as const],
    limit: 10,
    before: { at: 5, id: "job:job_0123456789ab" },
  };
  assert.deepEqual(parseRunQuery(new URLSearchParams(runQueryString(q))), q);
});

test("runs sort newest first, ties by id", () => {
  const runs = [
    run({ id: "a", startedAt: 1 }),
    run({ id: "c", startedAt: 3 }),
    run({ id: "b", startedAt: 3 }),
  ].sort(compareRuns);
  assert.deepEqual(
    runs.map((r) => r.id),
    ["c", "b", "a"]
  );
});

test("filters: running holds queued, counts ignore the state", () => {
  const states: RunState[] = [
    "queued",
    "running",
    "waiting",
    "passed",
    "failed",
    "cancelled",
  ];
  const runs = states.map((state, i) =>
    run({
      id: `r${i}`,
      state,
      source: i % 2 ? "script" : "job",
      project: i < 3 ? { id: "p1", name: "One" } : null,
      startedBy: i === 0 ? { sessionId: "s1", name: "Chat" } : null,
    })
  );
  const q = emptyQuery();
  assert.deepEqual(
    filterRuns(runs, { ...q, state: "running" }).map((r) => r.state),
    ["queued", "running"]
  );
  assert.deepEqual(
    filterRuns(runs, { ...q, state: "waiting" }).map((r) => r.id),
    ["r2"]
  );
  assert.deepEqual(
    filterRuns(runs, { ...q, sources: ["script"] }).map((r) => r.id),
    ["r1", "r3", "r5"]
  );
  assert.equal(filterRuns(runs, { ...q, project: "p1" }).length, 3);
  assert.equal(filterRuns(runs, { ...q, machine: "m_x" }).length, 0);
  assert.deepEqual(
    filterRuns(runs, { ...q, session: "s1" }).map((r) => r.id),
    ["r0"]
  );
  assert.deepEqual(countRuns(scopeRuns(runs, { ...q, state: "failed" })), {
    all: 6,
    running: 2,
    failed: 1,
    waiting: 1,
  });
});

test("pages follow the cursor through ties without repeats", () => {
  const runs = [5, 5, 5, 4, 3, 3, 1].map((at, i) =>
    run({ id: `r${i}`, startedAt: at })
  );
  const seen: string[] = [];
  let before: { at: number; id: string } | null = null;
  for (let n = 0; n < 10; n++) {
    const page = pageRuns(runs, { limit: 2, before });
    seen.push(...page.runs.map((r) => r.id));
    if (!page.next) break;
    before = decodeCursor(page.next);
  }
  assert.deepEqual(seen, ["r2", "r1", "r0", "r3", "r5", "r4", "r6"]);
  assert.equal(pageRuns([], { limit: 5, before: null }).next, null);
  assert.equal(pageRuns(runs, { limit: 7, before: null }).next, null);
});

test("state words and durations in plain words", () => {
  assert.equal(runStateWord("waiting"), "Waiting for you");
  assert.equal(runStateWord("cancelled"), "Cancelled");
  assert.equal(durationText(400), "Under a second");
  assert.equal(durationText(45_000), "45s");
  assert.equal(durationText(134_000), "2m 14s");
  assert.equal(durationText(3_780_000), "1h 3m");
  const live = run({
    id: "x",
    state: "running",
    durationMs: null,
    endedAt: null,
    startedAt: 1_000,
  });
  assert.equal(runDuration(live, 61_000), 60_000);
  assert.equal(
    runDuration(run({ id: "y", durationMs: null, state: "passed" }), 9),
    null
  );
  assert.equal(
    countsLine({ all: 5, running: 1, failed: 1, waiting: 1 }),
    "1 running · 1 failed · 1 waiting for you"
  );
  assert.equal(
    countsLine({ all: 5, running: 0, failed: 0, waiting: 0 }),
    "Nothing running"
  );
});

test("whenText reads like a person would say it", () => {
  const now = new Date(2026, 11, 2, 15, 0).getTime(); // a Wednesday
  assert.equal(whenText(now - 20_000, now), "Just now");
  assert.equal(whenText(now - 5 * 60_000, now), "5m ago");
  assert.equal(whenText(now - 3 * 3_600_000, now), "3h ago");
  assert.equal(
    whenText(new Date(2026, 11, 1, 23, 0).getTime(), now),
    "Yesterday"
  );
  assert.equal(whenText(new Date(2026, 10, 30, 9, 0).getTime(), now), "Mon");
  assert.equal(whenText(new Date(2026, 10, 12, 9, 0).getTime(), now), "12 Nov");
  assert.equal(
    whenText(new Date(2025, 10, 12, 9, 0).getTime(), now),
    "12 Nov 2025"
  );
  assert.equal(
    fullWhenText(new Date(2026, 11, 2, 14, 2).getTime(), now),
    "Wed 2 Dec, 14:02"
  );
});

test("groups sit where their newest run is, no project too", () => {
  const groups = groupByProject([
    run({ id: "a", project: { id: "p2", name: "Two" } }),
    run({ id: "b" }),
    run({ id: "c", project: { id: "p1", name: "One" } }),
    run({ id: "d", project: { id: "p2", name: "Two" } }),
  ]);
  assert.deepEqual(
    groups.map((g) => [g.name, g.runs.map((r) => r.id)]),
    [
      ["Two", ["a", "d"]],
      ["No project", ["b"]],
      ["One", ["c"]],
    ]
  );
  // The newest run of all is outside any project: its group comes first
  assert.deepEqual(
    groupByProject([
      run({ id: "w", state: "waiting" }),
      run({ id: "x", project: { id: "p1", name: "One" } }),
    ]).map((g) => g.name),
    ["No project", "One"]
  );
});

test("unfiltered, runs still going sit on top whatever their project", () => {
  const one = { id: "p1", name: "One" };
  const groups = groupRuns(
    [
      run({ id: "new", project: one }),
      run({ id: "old", project: one, startedAt: 10 }),
      run({ id: "going", state: "running", project: one }),
      run({ id: "queued", state: "queued" }),
      // The reviewer's case: no project, older than fifty finished runs
      run({ id: "asks", state: "waiting", startedAt: 5 }),
      run({ id: "loose" }),
    ],
    true
  );
  assert.deepEqual(
    groups.map((g) => [g.name, g.live ?? null, g.runs.map((r) => r.id)]),
    [
      ["Waiting for you", "waiting", ["asks"]],
      ["Running", "running", ["going", "queued"]],
      ["One", null, ["new", "old"]],
      ["No project", null, ["loose"]],
    ]
  );
  // Nothing going: no empty group on top
  assert.deepEqual(
    groupRuns([run({ id: "a" })], true).map((g) => g.name),
    ["No project"]
  );
  // Narrowed to a state, the segment says it: by project alone
  assert.deepEqual(
    groupRuns([run({ id: "w", state: "waiting", project: one })], false).map(
      (g) => [g.name, g.live ?? null]
    ),
    [["One", null]]
  );
});

test("a fresh ask survives the query string, and only as 1", () => {
  assert.equal(runQueryString({ limit: 5, fresh: true }), "limit=5&fresh=1");
  assert.equal(runQueryString({ limit: 5 }), "limit=5");
  assert.equal(parseRunQuery(new URLSearchParams("fresh=1")).fresh, true);
  assert.equal(
    "fresh" in parseRunQuery(new URLSearchParams("fresh=true")),
    false
  );
});

test("projectForCwd takes the deepest folder, slashes and ~ aside", () => {
  const projects = [
    { id: "root", name: "Root", working_directory: "/work" },
    { id: "app", name: "App", working_directory: "/work/app/" },
    { id: "home", name: "Home", working_directory: "~/code" },
    { id: "tilde", name: "Tilde", working_directory: "~" },
  ];
  assert.equal(projectForCwd("/work/app/src", projects)?.id, "app");
  assert.equal(projectForCwd("/work/app", projects)?.id, "app");
  assert.equal(projectForCwd("/work/apple", projects)?.id, "root");
  assert.equal(
    projectForCwd("/home/me/code/x", projects, "/home/me")?.id,
    "home"
  );
  assert.equal(projectForCwd("/elsewhere", projects), null);
  assert.equal(projectForCwd("", projects), null);
});

test("SQLite's datetime text is UTC", () => {
  assert.equal(sqliteTime("2026-12-02 10:00:00"), Date.UTC(2026, 11, 2, 10));
  assert.equal(
    sqliteTime("2026-12-02T10:00:00.000Z"),
    Date.UTC(2026, 11, 2, 10)
  );
  assert.equal(sqliteTime(5), 5);
  assert.equal(sqliteTime("soon"), null);
  assert.equal(sqliteTime(null), null);
});
