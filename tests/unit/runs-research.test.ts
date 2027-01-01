/**
 * Research runs on the Runs page (lib/runs/sources/asks.ts, lib/runs/page.ts,
 * lib/runs/server.ts) and their end notices (lib/runs/notify.ts askNotice,
 * noticeAskEnds): the row's state, title, where words and actions, its id,
 * its page's facts, the list with the flag on and off, and one notice per
 * run that honours the run-notify switches.
 */

import { before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-runs-research-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home", ".agent-os");
process.env.HOME = path.join(tmp, "home");
process.env.AGENTOS_DISABLE_TICKERS = "1";
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });
delete process.env.AGENTOS_MACHINE_MODE;
delete process.env.AGENT_OS_PUBLIC_URL;

import type { AskLeg, AskRun, AskState } from "../../lib/asks/types";

let sources: typeof import("../../lib/runs/sources/asks");
let page: typeof import("../../lib/runs/page");
let screen: typeof import("../../lib/runs/screen");
let notify: typeof import("../../lib/runs/notify");
let flags: typeof import("../../lib/flags");
let runsServer: typeof import("../../lib/runs/server");
let store: typeof import("../../lib/asks/store");
let db: import("better-sqlite3").Database;

before(async () => {
  sources = await import("../../lib/runs/sources/asks");
  page = await import("../../lib/runs/page");
  screen = await import("../../lib/runs/screen");
  notify = await import("../../lib/runs/notify");
  flags = await import("../../lib/flags");
  runsServer = await import("../../lib/runs/server");
  store = await import("../../lib/asks/store");
  db = (await import("../../lib/db")).getDb();
});

beforeEach(() => {
  db.exec(`DELETE FROM ask_legs; DELETE FROM ask_runs;`);
});

const HUB = { id: "hub", name: "This server" };
const MIN = 60_000;

function run(
  state: AskState,
  over: Partial<AskRun> = {},
  leg: Partial<AskLeg> = {}
): AskRun {
  return {
    id: "ask_0123456789ab",
    kind: "research",
    question: "Is SQLite WAL safe on NFS?",
    depth: "quick",
    state,
    error: null,
    pick: null,
    shownOrder: null,
    revealedAt: null,
    folder: "/x/research/ask_0123456789ab",
    createdAt: 1000,
    startedAt: 2000,
    endedAt:
      state === "done" || state === "failed" || state === "stopped"
        ? 2000 + 4 * MIN
        : null,
    notifiedAt: null,
    legs: [
      {
        runId: "ask_0123456789ab",
        n: 0,
        agent: "claude",
        model: null,
        sessionId: "s1",
        state,
        answer: null,
        sources: 0,
        question: null,
        error: null,
        startedAt: 2000,
        endedAt: null,
        ...leg,
      },
    ],
    ...over,
  };
}

describe("askToRun", () => {
  const yes = () => true;
  const no = () => false;

  test("a finished one: passed, its title, how many sources, its chat", () => {
    const v = sources.askToRun(
      run("done", {}, { sources: 7, answer: "r" }),
      HUB,
      yes
    );
    assert.equal(v.id, "ask:ask_0123456789ab");
    assert.equal(v.source, "research");
    assert.equal(v.sourceId, "ask_0123456789ab");
    assert.equal(v.title, "Research: Is SQLite WAL safe on NFS?");
    assert.equal(v.state, "passed");
    assert.equal(v.where, "Finished, 7 sources");
    assert.equal(v.durationMs, 4 * MIN);
    assert.equal(v.startedAt, 2000);
    assert.deepEqual(v.machine, HUB);
    assert.equal(v.startedBy, null);
    assert.deepEqual(v.actions.open, {
      kind: "session",
      sessionId: "s1",
      machineId: null,
    });
    assert.equal(v.actions.cancel, null);
    assert.equal(v.actions.again, null);
    assert.equal(
      sources.askToRun(run("done", {}, { sources: 1 }), HUB, yes).where,
      "Finished, 1 source"
    );
  });

  test("going ones: Stop on its own route, and the question it waits on", () => {
    const going = sources.askToRun(run("running"), HUB, yes);
    assert.equal(going.state, "running");
    assert.equal(going.where, "Working");
    assert.equal(going.endedAt, null);
    assert.equal(going.durationMs, null);
    assert.deepEqual(going.actions.cancel, {
      method: "POST",
      path: "/api/asks/ask_0123456789ab",
      body: { action: "stop" },
      asUser: true,
      hub: true,
    });
    const waiting = sources.askToRun(
      run("waiting", {}, { question: "Fetch x.example?" }),
      HUB,
      yes
    );
    assert.equal(waiting.state, "waiting");
    assert.equal(waiting.detail, "It is asking: Fetch x.example?");
    const queued = sources.askToRun(
      run("queued", { startedAt: null }, { sessionId: null }),
      HUB,
      yes
    );
    assert.equal(queued.state, "queued");
    assert.equal(queued.startedAt, 1000);
    assert.equal(queued.actions.open, null);
    assert.ok(queued.actions.cancel);
  });

  test("failed and stopped; a chat that is gone can't be opened", () => {
    const failed = sources.askToRun(
      run("failed", { error: "It ran out of time" }),
      HUB,
      no
    );
    assert.equal(failed.state, "failed");
    assert.equal(failed.where, "It ran out of time");
    assert.equal(failed.detail, "It ran out of time");
    assert.equal(failed.actions.open, null);
    const stopped = sources.askToRun(run("stopped"), HUB, yes);
    assert.equal(stopped.state, "cancelled");
    assert.equal(stopped.where, "Stopped");
  });

  test("a long question is clipped in the title", () => {
    const v = sources.askToRun(
      run("running", { question: "why ".repeat(500) }),
      HUB,
      yes
    );
    assert.ok(v.title.length <= 100);
    assert.ok(v.title.endsWith("…"));
  });
});

test("researchFacts: the report, the question it asks, and how long it has worked", () => {
  const done = sources.researchFacts(
    run("done", {}, { answer: "# R", sources: 3 }),
    () => true,
    0
  );
  assert.equal(done.report, "# R");
  assert.equal(done.sources, 3);
  assert.equal(done.progress, null);
  assert.equal(done.sessionId, "s1");
  const waiting = sources.researchFacts(
    run("waiting", {}, { question: "Q?" }),
    () => false,
    2000 + 2 * MIN
  );
  assert.equal(waiting.asking, "Q?");
  assert.equal(waiting.progress, "Working, 2 min");
  assert.equal(waiting.sessionId, null);
  const queued = sources.researchFacts(run("queued"), () => true, 0);
  assert.match(queued.progress!, /^Waiting for a free place/);
});

test("parseRunId takes ask:<id> only in its own form", () => {
  assert.deepEqual(page.parseRunId("ask:ask_0123456789ab"), {
    source: "research",
    id: "ask_0123456789ab",
  });
  assert.equal(page.parseRunId("ask:ask_0123"), null);
  assert.equal(page.parseRunId("ask:../x"), null);
  assert.equal(page.parseRunId("research:ask_0123456789ab"), null);
});

test("a notice's link to it opens its page", () => {
  assert.equal(screen.isRunLink("ask:ask_0123456789ab"), true);
  assert.equal(screen.isRunLink("ask:ask_0123456789abc"), false);
  assert.equal(screen.isRunLink("ask:ask_0123456789ab/../x"), false);
});

describe("the list and the page", () => {
  const insert = () =>
    store.askStore(db).insert({
      id: "ask_00000000000a",
      kind: "research",
      question: "Q one",
      depth: "thorough",
      folder: "/f",
      legs: [{ agent: "claude", model: null }],
      now: Date.now(),
    });

  test("listed with the flag on, off without it", async () => {
    flags.setFlags({ runs: true, research: true });
    insert();
    const on = await runsServer.listRuns(
      {
        state: "all",
        sources: ["research"],
        project: null,
        machine: null,
        session: null,
        limit: 50,
        before: null,
        fresh: true,
      },
      { all: true }
    );
    assert.equal(on.sources.research, "ok");
    assert.deepEqual(
      on.runs.map((r) => r.id),
      ["ask:ask_00000000000a"]
    );
    assert.equal(on.runs[0].state, "queued");
    // A chat's own read never sees research
    const mine = await runsServer.listRuns(
      {
        state: "all",
        sources: null,
        project: null,
        machine: null,
        session: null,
        limit: 50,
        before: null,
      },
      { agentSession: "s1" }
    );
    assert.ok(!mine.runs.some((r) => r.source === "research"));
    flags.setFlags({ research: false });
    const off = await runsServer.listRuns(
      {
        state: "all",
        sources: ["research"],
        project: null,
        machine: null,
        session: null,
        limit: 50,
        before: null,
        fresh: true,
      },
      { all: true }
    );
    assert.equal(off.sources.research, "off");
    assert.equal(off.runs.length, 0);
  });

  test("its page carries the research facts; none with the flag off", async () => {
    flags.setFlags({ runs: true, research: true });
    insert();
    const p = await page.runPage("ask:ask_00000000000a");
    assert.ok(p);
    assert.equal(p.run.source, "research");
    assert.equal(p.research?.question, "Q one");
    assert.equal(p.research?.depth, "thorough");
    assert.equal(p.graph.where, "Waiting for a free place");
    flags.setFlags({ research: false });
    assert.equal(await page.runPage("ask:ask_00000000000a"), null);
  });
});

describe("notices", () => {
  const both = { failed: true, long: true };
  test("askNotice: finished or failed, never stopped, by the switches", () => {
    const done = notify.askNotice(run("done", {}, { sources: 4 }), both);
    assert.equal(done?.title, "Research finished: Is SQLite WAL safe on NFS?");
    assert.equal(done?.body, "The report is ready, with 4 sources.");
    assert.equal(done?.runId, "ask:ask_0123456789ab");
    assert.equal(
      notify.askNotice(run("done"), { failed: true, long: false })?.kind,
      "finished"
    );
    assert.equal(
      notify.askNotice(run("done"), { failed: false, long: true })?.kind,
      "finished"
    );
    assert.equal(
      notify.askNotice(run("done"), { failed: false, long: false }),
      null
    );
    const failed = notify.askNotice(
      run("failed", { error: "It ran out of time" }),
      both
    );
    assert.equal(failed?.title, "Research failed: Is SQLite WAL safe on NFS?");
    assert.equal(failed?.body, "It ran out of time");
    assert.equal(
      notify.askNotice(run("failed"), { failed: false, long: true }),
      null
    );
    assert.equal(notify.askNotice(run("stopped"), both), null);
    assert.equal(notify.askNotice(run("running"), both), null);
    // A comparison has its own words (tests/unit/asks-compare.test.ts)
    assert.match(
      notify.askNotice(run("done", { kind: "compare" }), both)?.title ?? "",
      /^Compare ready: /
    );
    const long = notify.askNotice(
      run("done", { question: "q".repeat(300) }),
      both
    );
    assert.ok(long!.title.length <= "Research finished: ".length + 100);
  });

  const ended = (id: string, state: AskState, endedAt: number) => {
    const s = store.askStore(db);
    s.insert({
      id,
      kind: "research",
      question: `Q ${id}`,
      depth: "quick",
      folder: "/f",
      legs: [{ agent: "claude", model: null }],
      now: endedAt - MIN,
    });
    s.updateLeg(id, 0, { state, sources: 2 });
    s.updateRun(id, {
      state,
      ended_at: endedAt,
      error: state === "failed" ? "It ran out of time" : null,
    });
  };

  test("noticeAskEnds tells each end once, and passes by a stopped or old one", () => {
    flags.setFlags({ research: true });
    notify.writeRunNotify({ failed: true, long: false });
    const now = Date.now();
    ended("ask_00000000000b", "done", now - MIN);
    ended("ask_00000000000c", "failed", now - MIN);
    ended("ask_00000000000d", "stopped", now - MIN);
    ended("ask_00000000000e", "done", now - 60 * MIN);
    assert.equal(
      notify.noticeAskEnds(now, async () => ({})),
      2
    );
    assert.equal(
      notify.noticeAskEnds(now, async () => ({})),
      0
    );
    const told = (id: string) => store.askStore(db).get(id)!.notifiedAt;
    assert.ok(told("ask_00000000000b"));
    assert.ok(told("ask_00000000000d"), "a stopped one is passed by");
    assert.equal(told("ask_00000000000e"), null, "too old to tell");
  });

  test("with the flag off an end is passed by, never told later", () => {
    flags.setFlags({ research: false });
    const now = Date.now();
    ended("ask_00000000000f", "done", now - MIN);
    assert.equal(
      notify.noticeAskEnds(now, async () => ({})),
      0
    );
    flags.setFlags({ research: true });
    assert.equal(
      notify.noticeAskEnds(now, async () => ({})),
      0
    );
  });
});
