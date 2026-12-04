import assert from "node:assert/strict";
import { test } from "node:test";
import {
  approvalLine,
  filterProjectRows,
  instructionCount,
  keptFileNames,
  latestRunByProject,
  projectFilters,
  projectNeeds,
  pullsByProject,
  sessionCounts,
  sessionsLine,
  sidebarProjectSection,
  suggestionsLine,
  type FilterableRow,
} from "../../lib/projects-view";

const p = (
  id: string,
  over: Partial<{
    name: string;
    pinned: boolean;
    sort_order: number;
    is_uncategorized: boolean;
    updated_at: string;
  }> = {}
) => ({
  id,
  name: id,
  pinned: false,
  sort_order: 0,
  is_uncategorized: false,
  updated_at: "2026-11-01 10:00:00",
  ...over,
});

const s = (
  project_id: string | null,
  updated_at: string,
  conductor_session_id: string | null = null
) => ({ project_id, updated_at, conductor_session_id });

test("sidebarProjectSection: pinned projects in the owner's order", () => {
  const section = sidebarProjectSection(
    [
      p("b", { pinned: true, sort_order: 2 }),
      p("a", { pinned: true, sort_order: 1 }),
      p("c"),
    ],
    []
  );
  assert.equal(section?.title, "Pinned projects");
  assert.equal(section?.pinned, true);
  assert.deepEqual(
    section?.projects.map((x) => x.id),
    ["a", "b"]
  );
});

test("sidebarProjectSection: none pinned, the three most recently used", () => {
  const section = sidebarProjectSection(
    [p("a"), p("b"), p("c"), p("d"), p("none", { is_uncategorized: true })],
    [
      s("a", "2026-12-01 09:00:00"),
      s("c", "2026-12-03 09:00:00"),
      s("d", "2026-12-02T09:00:00Z"),
      // A worker's activity is its conductor's, not the project's
      s("b", "2026-12-04 09:00:00", "conductor"),
      s("none", "2026-12-05 09:00:00"),
    ]
  );
  assert.equal(section?.title, "Recent projects");
  assert.equal(section?.pinned, false);
  assert.deepEqual(
    section?.projects.map((x) => x.id),
    ["c", "d", "a"]
  );
});

test("sidebarProjectSection: never used falls back to the project's own time", () => {
  const section = sidebarProjectSection(
    [
      p("old", { updated_at: "2026-01-01 00:00:00" }),
      p("new", { updated_at: "2026-06-01 00:00:00" }),
    ],
    []
  );
  assert.deepEqual(
    section?.projects.map((x) => x.id),
    ["new", "old"]
  );
});

test("sidebarProjectSection: nothing to list", () => {
  assert.equal(
    sidebarProjectSection([p("u", { is_uncategorized: true })], []),
    null
  );
});

test("sessionCounts: live sessions, working and waiting, workers left out", () => {
  const counts = sessionCounts(
    [
      { id: "1", project_id: "a", conductor_session_id: null },
      { id: "2", project_id: "a", conductor_session_id: null },
      { id: "3", project_id: "a", conductor_session_id: null },
      { id: "4", project_id: "a", conductor_session_id: "1" },
      { id: "5", project_id: null, conductor_session_id: null },
      { id: "6", project_id: "a", conductor_session_id: null },
    ],
    {
      "1": { status: "running" },
      "2": { status: "waiting" },
      "3": { status: "idle" },
      "4": { status: "running" },
      "5": { status: "idle" },
      "6": { status: "dead" },
    },
    new Set(["2"])
  );
  assert.deepEqual(counts.a, { open: 3, working: 1, needs: 1 });
  assert.deepEqual(counts.uncategorized, { open: 1, working: 0, needs: 0 });
});

test("sessionsLine: plain words for each case", () => {
  assert.equal(sessionsLine({ open: 0, working: 0, needs: 0 }), "No sessions");
  assert.equal(
    sessionsLine({ open: 1, working: 0, needs: 0 }),
    "1 session · Idle"
  );
  assert.equal(
    sessionsLine({ open: 3, working: 2, needs: 0 }),
    "3 sessions · 2 working"
  );
  assert.equal(
    sessionsLine({ open: 3, working: 1, needs: 2 }),
    "3 sessions · 2 need you · 1 working"
  );
});

const row = (
  target: string | null,
  name: string,
  open: number
): FilterableRow => ({
  machine: { target, name },
  counts: { open, working: 0, needs: 0 },
});

test("projectFilters: All, With sessions, then one per other machine", () => {
  const rows = [
    row(null, "Unraid", 1),
    row("m_mac", "Mac Studio", 0),
    row("m_mac", "Mac Studio", 2),
    row("hub", "Server", 0),
  ];
  assert.deepEqual(
    projectFilters(rows).map((f) => [f.id, f.label]),
    [
      ["all", "All"],
      ["sessions", "With sessions"],
      ["on:m_mac", "On Mac Studio"],
      ["on:hub", "On Server"],
    ]
  );
  assert.deepEqual(
    projectFilters([row(null, "Unraid", 0)]).map((f) => f.id),
    ["all", "sessions"]
  );
});

test("filterProjectRows: each filter, and a stale machine keeps all", () => {
  const rows = [
    row(null, "Unraid", 1),
    row("m_mac", "Mac Studio", 0),
    row("m_mac", "Mac Studio", 2),
  ];
  assert.equal(filterProjectRows(rows, "all").length, 3);
  assert.equal(filterProjectRows(rows, "sessions").length, 2);
  assert.equal(filterProjectRows(rows, "on:m_mac").length, 2);
  assert.equal(filterProjectRows(rows, "on:gone").length, 3);
});

test("latestRunByProject: the newest per project", () => {
  const runs = [
    { id: "1", project: { id: "a" }, startedAt: 10 },
    { id: "2", project: { id: "a" }, startedAt: 30 },
    { id: "3", project: { id: "b" }, startedAt: 20 },
    { id: "4", project: null, startedAt: 40 },
  ];
  const latest = latestRunByProject(runs);
  assert.equal(latest.get("a")?.id, "2");
  assert.equal(latest.get("b")?.id, "3");
  assert.equal(latest.size, 2);
});

test("pullsByProject: through each repository's projects, any case", () => {
  const pulls = [
    { repo: "Org/App", number: 1 },
    { repo: "org/app", number: 2 },
    { repo: "org/other", number: 3 },
  ];
  const map = pullsByProject(
    [
      { slug: "org/app", projects: [{ id: "a" }, { id: "b" }] },
      { slug: "org/other", projects: [{ id: "a" }] },
    ],
    pulls
  );
  assert.deepEqual(
    map.get("a")?.map((x) => x.number),
    [1, 2, 3]
  );
  assert.deepEqual(
    map.get("b")?.map((x) => x.number),
    [1, 2]
  );
  assert.equal(map.get("c"), undefined);
});

test("instructionCount: lines with words, headings left out", () => {
  assert.equal(instructionCount(null), 0);
  assert.equal(instructionCount(""), 0);
  assert.equal(
    instructionCount("# Rules\n\n- Use tabs\n- Plain words\n  \nTest first"),
    3
  );
});

test("projectNeeds: sessions, pipelines, review asked, suggestions", () => {
  const needs = projectNeeds({
    waiting: [{ id: "s1", title: "PR auto-fix" }],
    pipelines: [
      { file: "build", name: "Build", approval: "approved", error: null },
      { file: "ios", name: "iOS build", approval: "changed", error: null },
      { file: "new", name: null, approval: "new", error: null },
      { file: "bad", name: "Bad", approval: "chat", error: "Not JSON" },
    ],
    pulls: [
      { repo: "o/r", number: 268, title: "Approve", reviewRequested: true },
      { repo: "o/r", number: 279, title: "Mine", reviewRequested: false },
    ],
    suggestions: 1,
  });
  assert.deepEqual(needs, [
    { kind: "session", id: "s1", title: "PR auto-fix" },
    {
      kind: "pipeline",
      file: "ios",
      name: "iOS build",
      line: "Changed, needs your approval",
    },
    {
      kind: "pipeline",
      file: "new",
      name: "new",
      line: "Needs your approval",
    },
    { kind: "pull", repo: "o/r", number: 268, title: "Approve" },
    { kind: "instructions", count: 1 },
  ]);
  assert.deepEqual(
    projectNeeds({ waiting: [], pipelines: [], pulls: [], suggestions: 0 }),
    []
  );
});

test("approvalLine and suggestionsLine", () => {
  assert.equal(
    approvalLine({ file: "a", name: null, approval: "approved", error: null }),
    "Approved"
  );
  assert.equal(
    approvalLine({ file: "a", name: null, approval: "new", error: "x" }),
    "Can't be used"
  );
  assert.equal(suggestionsLine(1), "1 suggestion to review");
  assert.equal(suggestionsLine(2), "2 suggestions to review");
});

test("keptFileNames: the first three files, misses left out", () => {
  assert.deepEqual(keptFileNames(null), []);
  assert.deepEqual(
    keptFileNames({
      items: [
        { n: 1, name: "a.png", kind: "file" },
        { path: "gone.txt", why: "missing" },
        { n: 2, name: "b.log", kind: "file" },
        { n: 3, name: "out", kind: "folder" },
        { n: 4, name: "d.txt", kind: "file" },
      ],
    }),
    ["a.png", "b.log", "out"]
  );
});
