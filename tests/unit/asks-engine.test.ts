/**
 * Labs' Research, the engine (lib/asks/engine.ts) against a real store on
 * a throwaway database, with fake chats and clock: the queue of at most
 * two, the settle rule, the report or the chat's last words, Claude never
 * getting to work, the time limit, a permission question, Stop, Delete,
 * and what a restart leaves. Also the real folder helpers (lib/asks/server.ts).
 */

import { before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-asks-engine-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home");
process.env.AGENTOS_DISABLE_TICKERS = "1";
delete process.env.AGENTOS_MACHINE_MODE;

import type { AgentLook } from "../../lib/pipelines/agent-run";
import type { AskDeps } from "../../lib/asks/engine";

let engine: typeof import("../../lib/asks/engine");
let askStore: typeof import("../../lib/asks/store").askStore;
let getDb: typeof import("../../lib/db").getDb;
let server: typeof import("../../lib/asks/server");
let types: typeof import("../../lib/asks/types");

before(async () => {
  engine = await import("../../lib/asks/engine");
  askStore = (await import("../../lib/asks/store")).askStore;
  getDb = (await import("../../lib/db")).getDb;
  server = await import("../../lib/asks/server");
  types = await import("../../lib/asks/types");
});

const MIN = 60_000;

interface Fake {
  deps: AskDeps;
  clock: { now: number };
  looks: Map<string, AgentLook>;
  reports: Map<string, string>;
  started: { cwd: string; prompt: string; title: string }[];
  ended: string[];
  removed: string[];
  failStart: boolean;
}

function fake(): Fake {
  const f: Fake = {
    clock: { now: 1_000_000 },
    looks: new Map(),
    reports: new Map(),
    started: [],
    ended: [],
    removed: [],
    failStart: false,
    deps: null as unknown as AskDeps,
  };
  let n = 0;
  f.deps = {
    store: askStore(getDb()),
    now: () => f.clock.now,
    folderFor: (id) => path.join(tmp, "research", id),
    prepare: async () => {},
    random: () => 0,
    start: async ({ cwd, prompt, title }) => {
      if (f.failStart) throw new Error("no");
      f.started.push({ cwd, prompt, title });
      const id = `s${++n}`;
      f.looks.set(id, { kind: "working" });
      return id;
    },
    look: async (id) => f.looks.get(id) ?? { kind: "gone" },
    readReport: async (cwd) => f.reports.get(cwd) ?? null,
    end: async (id) => {
      f.ended.push(id);
    },
    removeFolder: async (folder) => {
      f.removed.push(folder);
    },
    seen: new Map(),
  };
  return f;
}

const ask = (f: Fake, question = "What is WAL?") =>
  engine.createAsk({ kind: "research", question, depth: "quick" }, f.deps);

const get = (f: Fake, id: string) => f.deps.store.get(id)!;

/** Two looks SETTLE_MS apart */
async function settle(f: Fake) {
  await engine.askPass(f.deps);
  f.clock.now += 3000;
  await engine.askPass(f.deps);
}

beforeEach(() => {
  getDb().exec(`DELETE FROM ask_legs; DELETE FROM ask_runs;`);
});

describe("the queue", () => {
  test("at most two have a chat; the third waits, then starts", async () => {
    const f = fake();
    const a = ask(f, "one");
    const b = ask(f, "two");
    const c = ask(f, "three");
    assert.equal(a.state, "queued");
    assert.equal(a.legs.length, 1);
    assert.equal(a.folder, path.join(tmp, "research", a.id));
    const r = await engine.askPass(f.deps);
    assert.equal(r.started, 2);
    assert.equal(get(f, a.id).state, "running");
    assert.equal(get(f, b.id).state, "running");
    assert.equal(get(f, c.id).state, "queued");
    assert.equal(f.started[0].cwd, a.folder);
    assert.equal(f.started[0].title, "Research: one");
    assert.match(f.started[0].prompt, /one/);
    assert.equal(get(f, a.id).legs[0].sessionId, "s1");
    // One finishes: the third starts in that pass
    f.looks.set("s1", { kind: "done", text: "Done. The report is written." });
    await settle(f);
    assert.equal(get(f, a.id).state, "done");
    assert.equal(get(f, c.id).state, "running");
    assert.equal(f.started.length, 3);
  });

  test("a chat that can't start fails its run", async () => {
    const f = fake();
    f.failStart = true;
    const a = ask(f);
    await engine.askPass(f.deps);
    const run = get(f, a.id);
    assert.equal(run.state, "failed");
    assert.equal(run.error, types.ASK_WORDS.startFailed);
    assert.ok(run.endedAt);
  });
});

describe("following a chat", () => {
  test("its turn over twice in a row: the report is read and its sources counted", async () => {
    const f = fake();
    const a = ask(f);
    await engine.askPass(f.deps);
    f.reports.set(
      a.folder,
      "# WAL\nIt is [1].\n\n## Sources\n1. [a](https://a.example)\n2. [b](https://b.example)\n"
    );
    f.looks.set("s1", { kind: "done", text: "The report is written." });
    await engine.askPass(f.deps);
    assert.equal(get(f, a.id).state, "running", "one look is not enough");
    f.clock.now += 1000;
    await engine.askPass(f.deps);
    assert.equal(get(f, a.id).state, "running", "not yet SETTLE_MS apart");
    f.clock.now += 2000;
    await engine.askPass(f.deps);
    const run = get(f, a.id);
    assert.equal(run.state, "done");
    assert.equal(run.legs[0].state, "done");
    assert.match(run.legs[0].answer!, /^# WAL/);
    assert.equal(run.legs[0].sources, 2);
    assert.deepEqual(f.ended, ["s1"]);
    assert.ok(run.endedAt);
  });

  test("working again in between starts the settle over", async () => {
    const f = fake();
    const a = ask(f);
    await engine.askPass(f.deps);
    f.looks.set("s1", { kind: "done", text: "x" });
    await engine.askPass(f.deps);
    f.looks.set("s1", { kind: "working" });
    f.clock.now += 3000;
    await engine.askPass(f.deps);
    f.looks.set("s1", { kind: "done", text: "x" });
    f.clock.now += 3000;
    await engine.askPass(f.deps);
    assert.equal(get(f, a.id).state, "running");
  });

  test("no report: the chat's last message stands in", async () => {
    const f = fake();
    const a = ask(f);
    await engine.askPass(f.deps);
    f.looks.set("s1", {
      kind: "done",
      text: "  WAL is fine. Sources: none.  ",
    });
    await settle(f);
    const leg = get(f, a.id).legs[0];
    assert.equal(leg.state, "done");
    assert.equal(leg.answer, "WAL is fine. Sources: none.");
    assert.equal(leg.sources, 0);
  });

  test("Claude never got to work: failed, with its words", async () => {
    const f = fake();
    const a = ask(f);
    await engine.askPass(f.deps);
    f.looks.set("s1", {
      kind: "done",
      text: "Not logged in · Please run /login",
    });
    await settle(f);
    const run = get(f, a.id);
    assert.equal(run.state, "failed");
    assert.match(run.error!, /^Claude could not work: Not logged in/);
    assert.deepEqual(f.ended, ["s1"]);
  });

  test("a permission question: waiting, with the question, then running again", async () => {
    const f = fake();
    const a = ask(f);
    await engine.askPass(f.deps);
    f.looks.set("s1", {
      kind: "waiting",
      question: "Run curl https://x.example?",
    });
    await engine.askPass(f.deps);
    let run = get(f, a.id);
    assert.equal(run.state, "waiting");
    assert.equal(run.legs[0].question, "Run curl https://x.example?");
    f.looks.set("s1", { kind: "waiting", question: null });
    await engine.askPass(f.deps);
    assert.equal(get(f, a.id).legs[0].question, "It asks for permission");
    f.looks.set("s1", { kind: "working" });
    await engine.askPass(f.deps);
    run = get(f, a.id);
    assert.equal(run.state, "running");
    assert.equal(run.legs[0].question, null);
  });

  test("its chat closed: the report if it wrote one, else failed", async () => {
    const f = fake();
    const a = ask(f, "a");
    const b = ask(f, "b");
    await engine.askPass(f.deps);
    f.reports.set(a.folder, "## Sources\n1. https://a.example\n");
    f.looks.delete("s1");
    f.looks.delete("s2");
    await engine.askPass(f.deps);
    assert.equal(get(f, a.id).state, "done");
    assert.equal(get(f, a.id).legs[0].sources, 1);
    assert.equal(get(f, b.id).state, "failed");
    assert.equal(get(f, b.id).error, types.ASK_WORDS.gone);
  });

  test("30 minutes: stopped as failed, its chat ended", async () => {
    const f = fake();
    const a = ask(f);
    await engine.askPass(f.deps);
    f.clock.now += types.TIME_LIMIT_MS - 1;
    await engine.askPass(f.deps);
    assert.equal(get(f, a.id).state, "running");
    f.clock.now += 1;
    await engine.askPass(f.deps);
    const run = get(f, a.id);
    assert.equal(run.state, "failed");
    assert.equal(run.error, "It ran out of time");
    assert.deepEqual(f.ended, ["s1"]);
  });
});

describe("Stop and Delete", () => {
  test("Stop ends a running one's chat; a queued one just stops", async () => {
    const f = fake();
    const a = ask(f, "a");
    const b = ask(f, "b");
    const c = ask(f, "c");
    await engine.askPass(f.deps);
    const s = await engine.stopAsk(a.id, f.deps);
    assert.ok(s.ok && s.run?.state === "stopped");
    assert.deepEqual(f.ended, ["s1"]);
    const q = await engine.stopAsk(c.id, f.deps);
    assert.ok(q.ok && q.run?.state === "stopped");
    assert.equal(get(f, c.id).legs[0].state, "stopped");
    assert.deepEqual(f.ended, ["s1"], "a queued one has no chat");
    const again = await engine.stopAsk(a.id, f.deps);
    assert.deepEqual(again, {
      ok: false,
      status: 409,
      error: types.ASK_WORDS.notGoing,
    });
    assert.equal((await engine.stopAsk("ask_000000000000", f.deps)).ok, false);
    // A stopped one never comes back to life in a later pass
    await engine.askPass(f.deps);
    assert.equal(get(f, a.id).state, "stopped");
    assert.equal(get(f, b.id).state, "running");
  });

  test("Delete only once it is over: the row and the folder go", async () => {
    const f = fake();
    const a = ask(f);
    await engine.askPass(f.deps);
    const live = await engine.deleteAsk(a.id, f.deps);
    assert.deepEqual(live, {
      ok: false,
      status: 409,
      error: types.ASK_WORDS.stillGoing,
    });
    await engine.stopAsk(a.id, f.deps);
    const gone = await engine.deleteAsk(a.id, f.deps);
    assert.ok(gone.ok);
    assert.equal(f.deps.store.get(a.id), null);
    assert.deepEqual(f.removed, [a.folder]);
    assert.equal((await engine.deleteAsk(a.id, f.deps)).ok, false);
  });

  test("stopAllAsks stops every one still going", async () => {
    const f = fake();
    ask(f, "a");
    ask(f, "b");
    ask(f, "c");
    await engine.askPass(f.deps);
    assert.equal(await engine.stopAllAsks(f.deps), 3);
    assert.equal(f.deps.store.count(["queued", "running", "waiting"]), 0);
  });
});

describe("a restart", () => {
  test("a run whose chat is gone fails; one whose chat is there carries on", async () => {
    const f = fake();
    const a = ask(f, "a");
    const b = ask(f, "b");
    await engine.askPass(f.deps);
    f.looks.delete("s1");
    const g = fake();
    g.looks.set("s2", { kind: "working" });
    g.clock.now = f.clock.now;
    assert.equal(await engine.recoverAsks(g.deps), 1);
    assert.equal(get(g, a.id).state, "failed");
    assert.equal(get(g, a.id).error, types.ASK_WORDS.restarted);
    assert.equal(get(g, b.id).state, "running");
    g.looks.set("s2", { kind: "done", text: "The report is written." });
    await settle(g);
    assert.equal(get(g, b.id).state, "done");
  });

  test("a run cut off before its chat started fails", async () => {
    const f = fake();
    const a = ask(f);
    f.deps.store.claim(a.id, "queued", {
      state: "running",
      started_at: f.clock.now,
    });
    f.deps.store.updateLeg(a.id, 0, { state: "running" });
    await engine.recoverAsks(f.deps);
    assert.equal(get(f, a.id).state, "failed");
  });
});

test("several legs get a folder each (for compare)", () => {
  const run = { folder: "/r/ask_x", legs: [{}, {}] } as never;
  assert.equal(engine.legFolder(run, 1), path.join("/r/ask_x", "leg-1"));
  assert.equal(
    engine.legFolder({ folder: "/r/ask_x", legs: [{}] } as never, 0),
    "/r/ask_x"
  );
});

describe("the folder on disk", () => {
  test("prepareFolder writes only the scoped settings", async () => {
    const dir = path.join(tmp, "research", "ask_0123456789ab");
    await server.prepareFolder(dir);
    assert.deepEqual(fs.readdirSync(dir), [".claude"]);
    assert.deepEqual(fs.readdirSync(path.join(dir, ".claude")), [
      "settings.json",
    ]);
    const written = JSON.parse(
      fs.readFileSync(path.join(dir, ".claude", "settings.json"), "utf8")
    );
    assert.deepEqual(written.permissions.allow, [
      "WebSearch",
      "WebFetch",
      "Write(./**)",
      "Edit(./**)",
      "Read(./**)",
    ]);
    assert.ok(written.permissions.deny.includes("Write(./.claude/**)"));
    assert.equal(
      fs.statSync(path.join(dir, ".claude", "settings.json")).mode & 0o777,
      0o600
    );
  });

  test("readReportFile: capped, and never through a link", async () => {
    const dir = path.join(tmp, "rep");
    fs.mkdirSync(dir, { recursive: true });
    assert.equal(await server.readReportFile(dir), null);
    fs.writeFileSync(
      path.join(dir, "report.md"),
      "x".repeat(types.REPORT_MAX + 50)
    );
    assert.equal((await server.readReportFile(dir))!.length, types.REPORT_MAX);
    const other = path.join(tmp, "secret.txt");
    fs.writeFileSync(other, "secret");
    const linked = path.join(tmp, "rep2");
    fs.mkdirSync(linked);
    fs.symlinkSync(other, path.join(linked, "report.md"));
    assert.equal(await server.readReportFile(linked), null);
  });

  test("isRunFolder: only a run's own folder right under the research folder", () => {
    const root = "/data/research";
    assert.ok(server.isRunFolder("/data/research/ask_0123456789ab", root));
    assert.ok(!server.isRunFolder("/data/research", root));
    assert.ok(!server.isRunFolder("/data/research/ask_0123456789ab/..", root));
    assert.ok(!server.isRunFolder("/data/other/ask_0123456789ab", root));
    assert.ok(!server.isRunFolder("/data/research/x/ask_0123456789ab", root));
    assert.ok(!server.isRunFolder("/data/research/notanid", root));
  });
});
