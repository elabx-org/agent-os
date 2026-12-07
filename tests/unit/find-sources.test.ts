import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FIND_CAP,
  findGroups,
  findSourcesOn,
  machineCountLine,
  matchAutomations,
  matchElsewhere,
  matchPipelines,
  matchPulls,
  matchRuns,
  matchTodos,
  textRank,
  type FindFlags,
  type FindRow,
} from "../../components/Search/find-sources";
import {
  EMPTY_SECTIONS,
  paletteRows,
  resultKey,
  resultRowCount,
  withFindGroups,
} from "../../components/Search/palette-model";
import { findSteps } from "../../components/Search/open-result";
import type { RunView } from "../../lib/runs/types";
import type { PullItem } from "../../lib/pulls/types";
import type { Todo } from "../../lib/todos/types";
import type { Automation } from "../../lib/automations/types";
import type { PipelineListItem } from "../../lib/pipelines/types";
import type { Session } from "../../lib/db";

const off: FindFlags = {
  runs: false,
  pipelines: false,
  pullRequests: false,
  todos: false,
  automations: false,
  machines: false,
};

const list = (s: Set<string>) => [...s].sort().join(" ");

test("findSourcesOn: each source only with its own switch", () => {
  assert.equal(list(findSourcesOn(off, true)), "");
  assert.equal(list(findSourcesOn({ ...off, runs: true }, true)), "runs");
  assert.equal(
    list(findSourcesOn({ ...off, pullRequests: true, todos: true }, true)),
    "pulls todos"
  );
  assert.equal(
    list(findSourcesOn({ ...off, automations: true }, true)),
    "automations"
  );
  assert.equal(
    list(findSourcesOn({ ...off, machines: true }, true)),
    "elsewhere"
  );
});

test("findSourcesOn: pipelines need Runs and Pipelines, on the hub", () => {
  assert.equal(list(findSourcesOn({ ...off, pipelines: true }, true)), "");
  assert.equal(
    list(findSourcesOn({ ...off, runs: true, pipelines: true }, true)),
    "pipelines runs"
  );
  assert.equal(
    list(findSourcesOn({ ...off, runs: true, pipelines: true }, false)),
    "runs"
  );
});

test("textRank: a word start, then inside, then every word anywhere", () => {
  assert.equal(textRank("dep", ["Deploy the site"]), 0);
  assert.equal(textRank("site", ["Deploy the site"]), 0);
  assert.equal(textRank("plo", ["Deploy the site"]), 1);
  assert.equal(textRank("site main", ["Deploy the site", "main"]), 2);
  assert.equal(textRank("zzz", ["Deploy the site", "main"]), null);
  assert.equal(textRank("  ", ["anything"]), null);
});

const run = (id: string, over: Partial<RunView> = {}): RunView => ({
  id,
  source: "command",
  sourceId: id,
  title: `Run ${id}`,
  detail: null,
  where: "Passed",
  state: "passed",
  startedAt: 1000,
  endedAt: 2000,
  durationMs: 1000,
  machine: { id: "hub", name: "Server" },
  project: null,
  startedBy: null,
  actions: { open: null, cancel: null, again: null },
  ...over,
});

test("matchRuns: by title, step, status or project, newest first", () => {
  const runs = [
    run("a", { title: "Build app", startedAt: 1 }),
    run("b", { title: "Build site", startedAt: 3 }),
    run("c", {
      title: "Release",
      source: "pipeline",
      startedAt: 2,
      state: "failed",
      pipeline: {
        steps: [{ name: "Screenshots" }],
      } as unknown as RunView["pipeline"],
    }),
    run("d", { title: "Lint", project: { id: "p", name: "feather" } }),
  ];
  const ids = (rows: FindRow[]) =>
    rows.map((r) => (r.kind === "run" ? r.run.id : "?")).join(" ");
  assert.equal(ids(matchRuns("build", runs)), "b a");
  assert.equal(ids(matchRuns("screen", runs)), "c");
  assert.equal(ids(matchRuns("failed", runs)), "c");
  assert.equal(ids(matchRuns("feather", runs)), "d");
});

const pull = (n: number, over: Partial<PullItem> = {}): PullItem =>
  ({
    repo: "elabx/agent-os",
    number: n,
    title: `PR ${n}`,
    branch: `branch-${n}`,
    updatedAt: n,
    ...over,
  }) as PullItem;

test("matchPulls: the number first (#212 or 212), then title, branch, project", () => {
  const pulls = [
    pull(212, { title: "Find everything" }),
    pull(300, { title: "Fix 212 crash" }),
    pull(5, { branch: "p12-find-dock" }),
  ];
  const project = () => "agent-os";
  const nums = (rows: FindRow[]) =>
    rows.map((r) => (r.kind === "pull" ? r.pull.number : 0)).join(" ");
  assert.equal(nums(matchPulls("#212", pulls, project)), "212");
  assert.equal(nums(matchPulls("212", pulls, project)), "212 300");
  assert.equal(nums(matchPulls("find", pulls, project)), "212 5");
  assert.equal(
    nums(matchPulls("agent-os", pulls, project)).split(" ").length,
    3
  );
});

test("matchTodos and matchAutomations: by title or name, done to-dos last", () => {
  const todos = [
    { id: "1", title: "Ship the dock", state: "done", updatedAt: 5 },
    { id: "2", title: "Ship Find", state: "todo", updatedAt: 1 },
  ] as Todo[];
  assert.deepEqual(
    matchTodos("ship", todos).map((r) => (r.kind === "todo" ? r.todo.id : "")),
    ["2", "1"]
  );
  const autos = [
    { id: "a", name: "Nightly tests", projectName: null, updatedAt: 1 },
    { id: "b", name: "Weekly report", projectName: "tests", updatedAt: 2 },
  ] as Automation[];
  assert.deepEqual(
    matchAutomations("tests", autos).map((r) =>
      r.kind === "automation" ? r.automation.id : ""
    ),
    ["a", "b"]
  );
});

test("matchPipelines: by name, with the project", () => {
  const rows = matchPipelines("release", [
    {
      project: { id: "p1", name: "app" },
      pipelines: [
        { file: "release", name: "Release", last: null },
        { file: "lint", name: "Lint", last: null },
      ] as PipelineListItem[],
    },
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind === "pipeline" && rows[0].projectName, "app");
  assert.deepEqual(findSteps(rows[0]), [
    {
      kind: "page",
      page: { kind: "project", projectId: "p1", pipeline: "release" },
    },
  ]);
});

test("matchElsewhere: names only, newest first, workers left out", () => {
  const s = (id: string, name: string, at: string, over = {}) =>
    ({ id, name, updated_at: at, created_at: at, ...over }) as Session;
  const mac = { target: "m_1", name: "Mac Studio" };
  const rows = matchElsewhere("ios", [
    {
      session: s("1", "iOS build", "2026-01-01 10:00:00"),
      machine: mac,
      status: null,
    },
    {
      session: s("2", "Fix iOS", "2026-01-02 10:00:00"),
      machine: mac,
      status: null,
    },
    {
      session: s("3", "iOS worker", "2026-01-03 10:00:00", {
        conductor_session_id: "x",
      }),
      machine: mac,
      status: null,
    },
    {
      session: s("4", "Android", "2026-01-04 10:00:00"),
      machine: mac,
      status: null,
    },
  ]);
  assert.deepEqual(
    rows.map((r) => (r.kind === "elsewhere" ? r.session.id : "")),
    ["2", "1"]
  );
  assert.deepEqual(findSteps(rows[0]), [
    { kind: "away", target: "m_1", sessionId: "2" },
  ]);
});

test("findGroups: only sources on, capped with what's left, expanded on asking", () => {
  const runs = Array.from({ length: 8 }, (_, i) => ({
    kind: "run" as const,
    run: run(`r${i}`),
  }));
  const on = new Set(["runs"] as const);
  const [g] = findGroups({ runs, todos: [] }, on);
  assert.equal(g.rows.length, FIND_CAP);
  assert.equal(g.more, 3);
  assert.equal(g.total, 8);
  assert.equal(findGroups({ runs }, new Set()).length, 0);
  const [all] = findGroups({ runs }, on, new Set(["runs"] as const));
  assert.equal(all.rows.length, 8);
  assert.equal(all.more, 0);
});

test("withFindGroups: rows then Show all, under All only, keys unique", () => {
  const runs = Array.from({ length: 7 }, (_, i) => ({
    kind: "run" as const,
    run: run(`r${i}`),
  }));
  const groups = findGroups({ runs }, new Set(["runs"] as const));
  const sections = withFindGroups(EMPTY_SECTIONS, groups, "all");
  const rows = paletteRows(sections);
  assert.equal(rows.length, FIND_CAP + 1);
  assert.equal(rows[rows.length - 1].kind, "more");
  assert.equal(resultRowCount(rows), FIND_CAP);
  assert.equal(new Set(rows.map(resultKey)).size, rows.length);
  assert.equal(
    paletteRows(withFindGroups(EMPTY_SECTIONS, groups, "sessions")).length,
    0
  );
});

test("machineCountLine: only when more than one machine gave a result", () => {
  const on = new Set(["runs", "elsewhere"] as const);
  const here = findGroups({ runs: [{ kind: "run", run: run("a") }] }, on);
  assert.equal(machineCountLine(3, here, "hub", 2), null);
  const away = findGroups(
    {
      runs: [
        { kind: "run", run: run("a") },
        {
          kind: "run",
          run: run("b", { machine: { id: "m_1", name: "Mac" } }),
        },
      ],
    },
    on
  );
  assert.equal(
    machineCountLine(12, away, "hub", 10),
    "12 results from 2 machines"
  );
  // Nothing local: only the machines the rows came from
  assert.equal(
    machineCountLine(
      1,
      findGroups(
        {
          runs: [
            {
              kind: "run",
              run: run("b", { machine: { id: "m_1", name: "Mac" } }),
            },
          ],
        },
        on
      ),
      "hub",
      0
    ),
    null
  );
});
