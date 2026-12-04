import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Session } from "../../lib/db";
import {
  AUTOFIX_MAX_TRIES,
  autofixBlock,
  autofixFirstLine,
  autofixLine,
  autofixMessage,
  autofixView,
  decideAutofix,
  namesText,
  rollupFacts,
  slugOfPrUrl,
  stopNotice,
  turnedOff,
  turnedOn,
  type AutofixRecord,
  type ChatFacts,
  type PrFacts,
} from "../../lib/pulls/autofix-rules";
import { CHECK_FIRST_LINE } from "../../lib/pulls/draft";

// lib/db reads DB_PATH when it loads, so the env is set before the import
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-autofix-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home");

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const SHA_C = "c".repeat(40);
const SHA_D = "d".repeat(40);
const NOW = 1_800_000_000_000;

function rec(over: Partial<AutofixRecord> = {}): AutofixRecord {
  return {
    ...turnedOn(
      null,
      { repo: "acme/harbor", number: 123, sessionId: "s1" },
      NOW - 1000
    ),
    ...over,
  };
}

function failing(sha: string, names = ["Unit tests"]): PrFacts {
  return {
    status: "open",
    headSha: sha,
    failing: names.map((name) => ({
      name,
      workflow: "CI",
      conclusion: "FAILURE",
    })),
    running: 0,
    total: names.length + 1,
  };
}

const passing = (sha: string, running = 0): PrFacts => ({
  status: "open",
  headSha: sha,
  failing: [],
  running,
  total: 3,
});

describe("decideAutofix: when it acts", () => {
  test("off: nothing, whatever fails", () => {
    const r = rec({ onAt: null, state: "off" });
    assert.deepEqual(decideAutofix(r, failing(SHA_A), "idle", NOW), {
      do: "nothing",
    });
  });

  test("a failing commit and an idle chat: try 1 of 3, the commit written as tried", () => {
    const step = decideAutofix(rec(), failing(SHA_A), "idle", NOW);
    assert.equal(step.do, "send");
    if (step.do !== "send") return;
    assert.equal(step.tryNo, 1);
    assert.equal(step.sha, SHA_A);
    assert.equal(step.next.state, "sent");
    assert.equal(step.next.tries, 1);
    assert.deepEqual(step.next.tried, [SHA_A]);
    assert.equal(step.next.lastAt, NOW);
  });

  test("the same commit is never sent twice, even with the chat idle", () => {
    const r = rec({
      state: "sent",
      tries: 1,
      tried: [SHA_A],
      lastAt: NOW - 60_000,
    });
    assert.deepEqual(decideAutofix(r, failing(SHA_A), "idle", NOW), {
      do: "nothing",
    });
  });

  test("a commit tried before it was turned off and on again is still never sent", () => {
    const old = rec({ state: "sent", tries: 2, tried: [SHA_A, SHA_B] });
    const again = turnedOn(
      turnedOff(old, NOW),
      { repo: "acme/harbor", number: 123, sessionId: "s1" },
      NOW
    );
    assert.equal(again.tries, 0, "tries start again");
    assert.deepEqual(again.tried, [SHA_A, SHA_B]);
    assert.deepEqual(decideAutofix(again, failing(SHA_B), "idle", NOW), {
      do: "nothing",
    });
  });

  test("a busy chat: waits (saved once, no notice), then sends when idle on a later poll", () => {
    for (const chat of ["busy"] as ChatFacts[]) {
      const first = decideAutofix(rec(), failing(SHA_A), chat, NOW);
      assert.equal(first.do, "save");
      if (first.do !== "save") return;
      assert.equal(first.next.state, "waiting_idle");
      assert.equal(first.tell, null);
      assert.deepEqual(
        decideAutofix(first.next, failing(SHA_A), "busy", NOW + 1),
        { do: "nothing" }
      );
      const later = decideAutofix(first.next, failing(SHA_A), "idle", NOW + 2);
      assert.equal(later.do, "send");
    }
  });

  test("a new failing commit after a try is the next try", () => {
    const r = rec({ state: "sent", tries: 1, tried: [SHA_A], lastAt: NOW - 1 });
    const step = decideAutofix(r, failing(SHA_B), "idle", NOW);
    assert.equal(step.do, "send");
    if (step.do === "send") {
      assert.equal(step.tryNo, 2);
      assert.deepEqual(step.next.tried, [SHA_A, SHA_B]);
    }
  });

  test("checks still running on a new commit after a try: nothing", () => {
    const r = rec({ state: "sent", tries: 1, tried: [SHA_A] });
    assert.deepEqual(decideAutofix(r, passing(SHA_B, 2), "idle", NOW), {
      do: "nothing",
    });
  });

  test("on with nothing failing: On, quietly; a check that passes on re-run goes back to On", () => {
    const waiting = rec({ state: "waiting_idle" });
    const step = decideAutofix(waiting, passing(SHA_A), "busy", NOW);
    assert.equal(step.do, "save");
    if (step.do === "save") {
      assert.equal(step.next.state, "on");
      assert.equal(step.tell, null);
    }
    assert.deepEqual(decideAutofix(rec(), passing(SHA_A), "idle", NOW), {
      do: "nothing",
    });
  });
});

describe("decideAutofix: when it stops, and says why", () => {
  test("three tries: a fourth failing commit stops it, naming what still fails", () => {
    const r = rec({ state: "sent", tries: 3, tried: [SHA_A, SHA_B, SHA_C] });
    const step = decideAutofix(r, failing(SHA_D, ["Unit tests"]), "idle", NOW);
    assert.equal(step.do, "save");
    if (step.do !== "save") return;
    assert.equal(step.next.state, "stopped");
    assert.equal(step.next.stopKind, "three_tries");
    assert.equal(step.next.onAt, null);
    assert.equal(step.next.tries, 3);
    assert.equal(step.next.why, "Unit tests still failing");
    assert.deepEqual(step.tell, {
      title: "Auto-fix stopped after 3 tries on #123",
      body: "Unit tests still failing.",
    });
    assert.equal(
      autofixLine(step.next, NOW),
      "Stopped after 3 tries: Unit tests still failing"
    );
    // Stopped: nothing more, ever, until turned on again
    assert.deepEqual(decideAutofix(step.next, failing(SHA_D), "idle", NOW), {
      do: "nothing",
    });
  });

  test("never a fourth send, however the passes fall", () => {
    let r = rec();
    let sent = 0;
    const shas = [SHA_A, SHA_B, SHA_C, SHA_D, "e".repeat(40), "f".repeat(40)];
    for (const sha of shas) {
      for (const chat of ["busy", "idle", "idle"] as ChatFacts[]) {
        const step = decideAutofix(r, failing(sha), chat, NOW);
        if (step.do === "send") sent++;
        if (step.do !== "nothing") r = step.next;
      }
    }
    assert.equal(sent, AUTOFIX_MAX_TRIES);
    assert.equal(r.state, "stopped");
  });

  test("checks pass after a try: fixed, the count kept, off, one notice", () => {
    const r = rec({ state: "sent", tries: 2, tried: [SHA_A, SHA_B] });
    const step = decideAutofix(r, passing(SHA_C), "busy", NOW);
    assert.equal(step.do, "save");
    if (step.do !== "save") return;
    assert.equal(step.next.state, "fixed");
    assert.equal(step.next.tries, 2);
    assert.equal(step.next.onAt, null);
    assert.equal(step.tell?.title, "Auto-fix: checks pass on #123");
    assert.equal(autofixLine(step.next, NOW), "Fixed after 2 tries");
  });

  test("the pull request merged or closed: stopped", () => {
    for (const status of ["merged", "closed"] as const) {
      const step = decideAutofix(
        rec({ state: "waiting_idle" }),
        { ...failing(SHA_A), status },
        "idle",
        NOW
      );
      assert.equal(step.do, "save");
      if (step.do !== "save") continue;
      assert.equal(step.next.stopKind, status);
      assert.equal(step.tell?.body, `The pull request was ${status}.`);
      assert.equal(
        autofixLine(step.next, NOW),
        `Stopped: the pull request was ${status}`
      );
    }
  });

  test("the chat is gone: stopped, with or without what the poller read", () => {
    for (const pr of [failing(SHA_A), null]) {
      const step = decideAutofix(rec(), pr, "gone", NOW);
      assert.equal(step.do, "save");
      if (step.do === "save") assert.equal(step.next.stopKind, "chat_gone");
    }
  });

  test("the chat isn't running: never started, waits and tells the owner once", () => {
    const step = decideAutofix(rec(), failing(SHA_A), "not_running", NOW);
    assert.equal(step.do, "save");
    if (step.do !== "save") return;
    assert.equal(step.next.state, "waiting_chat");
    assert.equal(step.next.onAt !== null, true, "still on");
    assert.match(step.tell!.body, /isn't running. Auto-fix doesn't start it/);
    assert.equal(
      autofixLine(step.next, NOW),
      "Waiting: the chat isn't running"
    );
    assert.deepEqual(
      decideAutofix(step.next, failing(SHA_A), "not_running", NOW),
      { do: "nothing" }
    );
    // It runs again: the try goes
    assert.equal(
      decideAutofix(step.next, failing(SHA_A), "idle", NOW).do,
      "send"
    );
  });

  test("a settled chat the poller doesn't read: waiting, told once", () => {
    const step = decideAutofix(rec(), null, "not_running", NOW);
    assert.equal(step.do, "save");
    if (step.do === "save") assert.equal(step.next.state, "waiting_chat");
    assert.deepEqual(decideAutofix(rec(), null, "idle", NOW), {
      do: "nothing",
    });
  });

  test("Full access: never sent to, waits and says so", () => {
    const step = decideAutofix(rec(), failing(SHA_A), "full_access", NOW);
    assert.equal(step.do, "save");
    if (step.do !== "save") return;
    assert.equal(step.next.state, "waiting_full");
    assert.match(step.tell!.body, /never sends to a chat in Full access/);
  });

  test("this server no longer lets sessions act by themselves: stopped", () => {
    const step = decideAutofix(rec(), failing(SHA_A), "not_allowed", NOW);
    assert.equal(step.do, "save");
    if (step.do === "save") assert.equal(step.next.stopKind, "not_allowed");
  });

  test("the owner turns it off mid-wait: off at once, and nothing after", () => {
    const waiting = rec({ state: "waiting_idle", tries: 1, tried: [SHA_A] });
    const off = turnedOff(waiting, NOW);
    assert.equal(off.onAt, null);
    assert.equal(off.state, "off");
    assert.equal(off.stopKind, "owner");
    assert.deepEqual(decideAutofix(off, failing(SHA_B), "idle", NOW), {
      do: "nothing",
    });
    assert.equal(autofixLine(off, NOW), "Off");
    assert.equal(
      stopNotice(waiting, "owner", "you turned it off").title,
      "Auto-fix stopped on #123"
    );
  });
});

describe("the words", () => {
  test("every state's line", () => {
    const base = {
      tries: 0,
      lastAt: null,
      why: null,
      stopKind: null,
    };
    assert.equal(autofixLine({ ...base, state: "off" }, NOW), "Off");
    assert.equal(
      autofixLine({ ...base, state: "on" }, NOW),
      "On, nothing failing"
    );
    assert.equal(
      autofixLine({ ...base, state: "waiting_idle" }, NOW),
      "Waiting for the chat to be idle"
    );
    assert.equal(
      autofixLine({ ...base, state: "waiting_chat" }, NOW),
      "Waiting: the chat isn't running"
    );
    assert.equal(
      autofixLine(
        { ...base, state: "sent", tries: 2, lastAt: NOW - 4 * 60_000 },
        NOW
      ),
      "Try 2 of 3 sent 4 min ago"
    );
    assert.equal(
      autofixLine({ ...base, state: "sent", tries: 1, lastAt: NOW }, NOW),
      "Try 1 of 3 sent just now"
    );
    assert.equal(
      autofixLine({ ...base, state: "fixed", tries: 1 }, NOW),
      "Fixed after 1 try"
    );
    assert.equal(
      autofixLine(
        {
          ...base,
          state: "stopped",
          why: "the chat that wrote it is gone",
          stopKind: "chat_gone",
        },
        NOW
      ),
      "Stopped: the chat that wrote it is gone"
    );
  });

  test("names: hidden characters out, at most three named", () => {
    assert.equal(namesText(["Unit tests"]), "Unit tests");
    assert.equal(namesText(["Unit tests", "Lint"]), "Unit tests and Lint");
    assert.equal(namesText(["A", "B", "C"]), "A, B and C");
    assert.equal(namesText(["A", "B", "C", "D"]), "A, B and 2 more");
    assert.equal(namesText(["Li​nt\nnow"]), "Lint now");
    assert.equal(namesText([]), "a check");
  });

  test("the message: one plain line, then exactly Send to the chat's note, then the others fenced", () => {
    const draft = {
      slug: "acme/harbor",
      number: 123,
      title: "Fix the toolbar",
      branch: "fix/toolbar",
      sha: SHA_A,
      check: {
        name: "Unit tests",
        workflow: "CI",
        conclusion: "failure",
        title: null,
        summary: "2 failed",
        tail: ["FAIL x"],
      },
    };
    const text = autofixMessage(2, draft, [
      { name: "Lint ```x", workflow: null, conclusion: "FAILURE" },
    ]);
    const lines = text.split("\n");
    assert.equal(lines[0], autofixFirstLine(2));
    assert.match(
      lines[0],
      /^AgentOS: sent automatically by auto-fix, try 2 of 3\./
    );
    assert.equal(lines[1], CHECK_FIRST_LINE);
    assert.ok(text.includes("Check: Unit tests"));
    assert.ok(
      text.includes(
        "1 other check failed on the same commit:\n````text\nLint ```x\n````"
      )
    );
    assert.ok(!text.includes("Full access"));
  });
});

describe("what is offered, and what the poller read", () => {
  const ok = {
    open: true,
    cross: false,
    chatMachine: "hub",
    hubId: "hub",
    allowed: true,
    pollerOn: true,
  };
  test("only an open, own pull request with a chat here, PR checks on and the switch allowed", () => {
    assert.equal(autofixBlock(ok), null);
    assert.equal(autofixBlock({ ...ok, open: false }), "not_open");
    assert.equal(autofixBlock({ ...ok, cross: true }), "fork");
    assert.equal(autofixBlock({ ...ok, chatMachine: null }), "no_chat");
    assert.equal(
      autofixBlock({ ...ok, chatMachine: "m_0123456789ab" }),
      "machine_chat"
    );
    assert.equal(autofixBlock({ ...ok, pollerOn: false }), "poller_off");
    assert.equal(autofixBlock({ ...ok, allowed: false }), "not_allowed");
    const v = autofixView(null, "not_allowed");
    assert.deepEqual([v.offer, v.on, v.state], [false, false, "off"]);
  });

  test("the rollup's failed checks by name, and what still runs", () => {
    const f = rollupFacts([
      {
        __typename: "CheckRun",
        name: "Unit tests",
        workflowName: "CI",
        status: "COMPLETED",
        conclusion: "FAILURE",
      },
      { __typename: "StatusContext", context: "ci/lint", state: "ERROR" },
      {
        __typename: "CheckRun",
        name: "Build",
        status: "IN_PROGRESS",
        conclusion: null,
      },
      {
        __typename: "CheckRun",
        name: "Docs",
        status: "COMPLETED",
        conclusion: "SUCCESS",
      },
    ]);
    assert.deepEqual(f.failing, [
      { name: "Unit tests", workflow: "CI", conclusion: "FAILURE" },
      { name: "ci/lint", workflow: null, conclusion: "ERROR" },
    ]);
    assert.equal(f.running, 1);
    assert.equal(f.total, 4);
    assert.deepEqual(rollupFacts(null), { failing: [], running: 0, total: 0 });
  });

  test("the repository from a pull request's link", () => {
    assert.equal(
      slugOfPrUrl("https://github.com/acme/harbor/pull/12"),
      "acme/harbor"
    );
    assert.equal(slugOfPrUrl("https://evil.example/acme/harbor/pull/12"), null);
    assert.equal(slugOfPrUrl(null), null);
  });
});

// The pass over the database, with a fake world

let dbm: typeof import("../../lib/db");
let fix: typeof import("../../lib/pulls/autofix");
let storeMod: typeof import("../../lib/pulls/autofix-store");

before(async () => {
  dbm = await import("../../lib/db");
  fix = await import("../../lib/pulls/autofix");
  storeMod = await import("../../lib/pulls/autofix-store");
  const log = console.log;
  console.log = () => {};
  try {
    dbm.getDb();
  } finally {
    console.log = log;
  }
  dbm
    .getDb()
    .prepare(
      `INSERT INTO sessions (id, name, tmux_name, working_directory, branch_name, agent_type)
       VALUES ('s1', 'Toolbar fix', 'nonexistent-s1', '/tmp', 'fix/toolbar', 'claude')`
    )
    .run();
});

after(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  const db = dbm.getDb();
  db.prepare(`DELETE FROM pr_autofix`).run();
  db.prepare(
    `UPDATE sessions SET settled_at = NULL, paused_at = NULL, moved_to = NULL,
       permission_mode = NULL, permission_pending = NULL, auto_approve = 0 WHERE id = 's1'`
  ).run();
});

interface World {
  deps: import("../../lib/pulls/autofix").AutofixDeps;
  sent: string[];
  told: { title: string; body: string; push: boolean }[];
  reads: number;
  set(
    over: Partial<{
      running: boolean;
      ready: boolean;
      hold: string;
      allowed: boolean;
      send: "sent" | "not_ready" | "throw";
    }>
  ): void;
}

function world(store = storeMod.autofixStore(dbm.getDb())): World {
  const w = {
    running: true,
    ready: true,
    hold: "busy",
    allowed: true,
    send: "sent" as "sent" | "not_ready" | "throw",
    onReady: null as null | (() => void),
  };
  const out: World = {
    sent: [],
    told: [],
    reads: 0,
    set: (over) => Object.assign(w, over),
    deps: {
      store,
      now: () => NOW,
      on: () => true,
      allowed: () => w.allowed,
      getSession: (id) =>
        (dbm.queries.getSession(dbm.getDb()).get(id) as Session | undefined) ??
        null,
      running: async () => w.running,
      ready: async () => {
        out.reads++;
        w.onReady?.();
        return { ready: w.ready, holdReason: w.ready ? null : w.hold };
      },
      liveMode: () => null,
      checkDetail: async () => ({
        title: "2 failed",
        summary: "expected 1",
        tail: ["FAIL toolbar.test.ts"],
      }),
      send: async (_s, text) => {
        if (w.send === "throw") throw new Error("tmux failed");
        if (w.send === "sent") out.sent.push(text);
        return w.send;
      },
      tell: (n, _id, push) => out.told.push({ ...n, push }),
    },
  };
  (out as World & { onReady(fn: () => void): void }).onReady = (fn) =>
    (w.onReady = fn);
  return out;
}

const polled = (
  sha: string,
  names = ["Unit tests"]
): import("../../lib/pulls/autofix").PolledPull => ({
  sessionId: "s1",
  slug: "acme/harbor",
  number: 123,
  title: "Fix the toolbar",
  branch: "fix/toolbar",
  facts: failing(sha, names),
});

const turnOn = (store: import("../../lib/pulls/autofix-store").AutofixStore) =>
  store.put(
    turnedOn(
      null,
      { repo: "acme/harbor", number: 123, sessionId: "s1" },
      NOW - 1000
    )
  );

describe("the pass", () => {
  test("sends once per commit, and a restart (a new store on the same file) never sends it again", async () => {
    const w = world();
    turnOn(w.deps.store);
    let r = await fix.autofixPass([polled(SHA_A)], w.deps);
    assert.equal(r.sent, 1);
    assert.equal(w.sent.length, 1);
    assert.match(
      w.sent[0],
      /^AgentOS: sent automatically by auto-fix, try 1 of 3\./
    );
    assert.ok(
      w.sent[0].includes("FAIL toolbar.test.ts"),
      "the check's log, as Send to the chat has it"
    );
    // "Restart": a fresh store and world over the same database
    const again = world(storeMod.autofixStore(dbm.getDb()));
    const saved = again.deps.store.get("ACME/harbor", 123)!;
    assert.deepEqual(saved.tried, [SHA_A]);
    assert.equal(saved.tries, 1);
    r = await fix.autofixPass([polled(SHA_A)], again.deps);
    assert.equal(r.sent, 0);
    assert.equal(again.sent.length, 0);
    assert.equal(again.reads, 0, "the chat's screen isn't even read");
  });

  test("a busy chat waits across passes, then gets the try", async () => {
    const w = world();
    turnOn(w.deps.store);
    w.set({ ready: false, hold: "permission" });
    await fix.autofixPass([polled(SHA_A)], w.deps);
    await fix.autofixPass([polled(SHA_A)], w.deps);
    assert.equal(w.sent.length, 0);
    assert.equal(w.deps.store.get("acme/harbor", 123)!.state, "waiting_idle");
    assert.equal(w.told.length, 0);
    w.set({ ready: true });
    await fix.autofixPass([polled(SHA_A)], w.deps);
    assert.equal(w.sent.length, 1);
  });

  test("not ready at the send after all: the try and the commit are given back", async () => {
    const w = world();
    turnOn(w.deps.store);
    w.set({ send: "not_ready" });
    await fix.autofixPass([polled(SHA_A)], w.deps);
    const r = w.deps.store.get("acme/harbor", 123)!;
    assert.equal(r.tries, 0);
    assert.deepEqual(r.tried, []);
    assert.equal(r.state, "waiting_idle");
    w.set({ send: "sent" });
    await fix.autofixPass([polled(SHA_A)], w.deps);
    assert.equal(w.sent.length, 1);
  });

  test("typing failed: stopped and said, the commit kept as tried", async () => {
    const w = world();
    turnOn(w.deps.store);
    w.set({ send: "throw" });
    const errors = console.error;
    console.error = () => {};
    try {
      await fix.autofixPass([polled(SHA_A)], w.deps);
    } finally {
      console.error = errors;
    }
    const r = w.deps.store.get("acme/harbor", 123)!;
    assert.equal(r.stopKind, "send_failed");
    assert.deepEqual(r.tried, [SHA_A]);
    assert.equal(w.told.length, 1);
  });

  test("the owner turns it off while the pass reads the chat: nothing is sent", async () => {
    const w = world();
    turnOn(w.deps.store);
    (w as World & { onReady(fn: () => void): void }).onReady(() => {
      fix.switchOff("acme/harbor", 123, NOW, w.deps.tell, w.deps.store);
    });
    await fix.autofixPass([polled(SHA_A)], w.deps);
    assert.equal(w.sent.length, 0);
    const r = w.deps.store.get("acme/harbor", 123)!;
    assert.equal(r.onAt, null);
    assert.equal(r.state, "off");
    assert.deepEqual(r.tried, []);
    assert.equal(w.told.length, 1, "one notice for the owner's own stop");
    assert.equal(w.told[0].push, false, "kept in the list, not pushed");
    await fix.autofixPass([polled(SHA_B)], w.deps);
    assert.equal(w.sent.length, 0, "off stays off");
  });

  test("three tries, then a stop with one notice; never a fourth", async () => {
    const w = world();
    turnOn(w.deps.store);
    for (const sha of [SHA_A, SHA_B, SHA_C, SHA_D, "e".repeat(40)])
      await fix.autofixPass([polled(sha)], w.deps);
    assert.equal(w.sent.length, 3);
    assert.match(w.sent[2], /try 3 of 3/);
    const r = w.deps.store.get("acme/harbor", 123)!;
    assert.equal(r.state, "stopped");
    assert.equal(w.told.length, 1);
    assert.equal(w.told[0].title, "Auto-fix stopped after 3 tries on #123");
    assert.equal(w.told[0].body, "Unit tests still failing.");
  });

  test("checks pass: fixed and told; merged: stopped and told", async () => {
    const w = world();
    turnOn(w.deps.store);
    await fix.autofixPass([polled(SHA_A)], w.deps);
    await fix.autofixPass(
      [{ ...polled(SHA_B), facts: passing(SHA_B) }],
      w.deps
    );
    assert.equal(w.deps.store.get("acme/harbor", 123)!.state, "fixed");
    assert.equal(w.told.at(-1)?.title, "Auto-fix: checks pass on #123");
    turnOn(w.deps.store);
    await fix.autofixPass(
      [{ ...polled(SHA_B), facts: { ...passing(SHA_B), status: "merged" } }],
      w.deps
    );
    assert.equal(w.deps.store.get("acme/harbor", 123)!.stopKind, "merged");
  });

  test("a settled chat is never started: waiting, told once", async () => {
    const w = world();
    turnOn(w.deps.store);
    dbm
      .getDb()
      .prepare(`UPDATE sessions SET settled_at = 1 WHERE id = 's1'`)
      .run();
    await fix.autofixPass([], w.deps);
    await fix.autofixPass([], w.deps);
    assert.equal(w.deps.store.get("acme/harbor", 123)!.state, "waiting_chat");
    assert.equal(w.told.length, 1);
    assert.equal(w.sent.length, 0);
  });

  test("a stopped terminal is never started either", async () => {
    const w = world();
    turnOn(w.deps.store);
    w.set({ running: false });
    await fix.autofixPass([polled(SHA_A)], w.deps);
    assert.equal(w.deps.store.get("acme/harbor", 123)!.state, "waiting_chat");
    assert.equal(w.sent.length, 0);
  });

  test("Full access (now, waiting to apply, or the old auto-approve) is never sent to; a pending mode change waits", async () => {
    for (const set of [
      `permission_mode = 'bypassPermissions'`,
      `permission_pending = 'bypassPermissions'`,
      `auto_approve = 1`,
    ]) {
      dbm.getDb().prepare(`DELETE FROM pr_autofix`).run();
      dbm
        .getDb()
        .prepare(
          `UPDATE sessions SET permission_mode = NULL, permission_pending = NULL, auto_approve = 0`
        )
        .run();
      dbm.getDb().prepare(`UPDATE sessions SET ${set} WHERE id = 's1'`).run();
      const w = world();
      turnOn(w.deps.store);
      await fix.autofixPass([polled(SHA_A)], w.deps);
      assert.equal(w.sent.length, 0, set);
      assert.equal(
        w.deps.store.get("acme/harbor", 123)!.state,
        "waiting_full",
        set
      );
    }
    dbm
      .getDb()
      .prepare(
        `UPDATE sessions SET permission_mode = NULL, permission_pending = 'acceptEdits', auto_approve = 0`
      )
      .run();
    const w = world();
    dbm.getDb().prepare(`DELETE FROM pr_autofix`).run();
    turnOn(w.deps.store);
    await fix.autofixPass([polled(SHA_A)], w.deps);
    assert.equal(w.sent.length, 0);
    assert.equal(w.deps.store.get("acme/harbor", 123)!.state, "waiting_idle");
  });

  test("a deleted chat stops it", async () => {
    const w = world();
    w.deps.store.put(
      turnedOn(
        null,
        { repo: "acme/harbor", number: 123, sessionId: "gone" },
        NOW
      )
    );
    await fix.autofixPass([], w.deps);
    assert.equal(w.deps.store.get("acme/harbor", 123)!.stopKind, "chat_gone");
  });

  test("nothing at all while Pull requests or PR checks is off", async () => {
    const w = world();
    turnOn(w.deps.store);
    const r = await fix.autofixPass([polled(SHA_A)], {
      ...w.deps,
      on: () => false,
    });
    assert.deepEqual(r, { sent: 0, told: 0 });
    assert.equal(w.sent.length, 0);
  });

  test("the switch: on only where offered, for the matched chat; off always", () => {
    const store = storeMod.autofixStore(dbm.getDb());
    const chat = {
      sessionId: "s1",
      name: "Toolbar fix",
      agent: "claude",
      machine: { id: "hub", name: "Hub" },
    };
    const facts = {
      pull: { repo: "acme/harbor", number: 123, cross: false, chat },
      open: true,
      allowed: true,
      pollerOn: true,
    };
    const no = fix.switchOn({ ...facts, allowed: false }, NOW, store);
    assert.equal(no.ok, false);
    assert.equal(store.get("acme/harbor", 123), null);
    const yes = fix.switchOn(facts, NOW, store);
    assert.equal(yes.ok, true);
    assert.equal(store.get("acme/harbor", 123)!.sessionId, "s1");
    // Off works even where on wouldn't be offered
    const told: unknown[] = [];
    fix.switchOff("acme/harbor", 123, NOW, () => told.push(1), store);
    assert.equal(store.get("acme/harbor", 123)!.onAt, null);
    assert.equal(told.length, 1);
    fix.switchOff("acme/harbor", 123, NOW, () => told.push(1), store);
    assert.equal(told.length, 1, "off again changes nothing");
  });
});

describe("the PR poller hands auto-fix what it read", () => {
  test("the head commit and the failed checks by name, from the same gh pr list", async () => {
    const poller = await import("../../lib/pr-poller");
    let seen: import("../../lib/pulls/autofix").PolledPull[] | null = null;
    await poller.pollPrsOnce({
      db: dbm.getDb(),
      prPollerOn: () => true,
      autoSettleOn: () => false,
      ghReady: async () => true,
      repoKey: async () => "/repo/.git",
      listPrs: async () => [
        {
          number: 123,
          url: "https://github.com/acme/harbor/pull/123",
          state: "OPEN",
          title: "Fix the toolbar",
          headRefName: "fix/toolbar",
          headRefOid: SHA_A.toUpperCase(),
          statusCheckRollup: [
            {
              __typename: "CheckRun",
              name: "Unit tests",
              workflowName: "CI",
              status: "COMPLETED",
              conclusion: "FAILURE",
            },
          ] as never,
        },
      ],
      autoSettle: async () => 0,
      autofix: async (s) => {
        seen = s;
      },
    });
    assert.deepEqual(seen, [
      {
        sessionId: "s1",
        slug: "acme/harbor",
        number: 123,
        title: "Fix the toolbar",
        branch: "fix/toolbar",
        facts: {
          status: "open",
          headSha: SHA_A,
          failing: [
            { name: "Unit tests", workflow: "CI", conclusion: "FAILURE" },
          ],
          running: 0,
          total: 1,
        },
      },
    ]);
  });

  test("with gh not ready, auto-fix still runs, with nothing read", async () => {
    const poller = await import("../../lib/pr-poller");
    let seen: unknown = null;
    await poller.pollPrsOnce({
      db: dbm.getDb(),
      prPollerOn: () => true,
      autoSettleOn: () => false,
      ghReady: async () => false,
      repoKey: async () => "/repo/.git",
      listPrs: async () => null,
      autoSettle: async () => 0,
      autofix: async (s) => {
        seen = s;
      },
    });
    assert.deepEqual(seen, []);
  });
});
