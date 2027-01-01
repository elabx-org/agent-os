/**
 * Labs' Compare models (lib/asks/compare.ts, the engine's compare legs,
 * the Runs page's compare source and its notice): which models may be
 * ticked, the prompt, the random shown order, the blinding of everything
 * that leaves the server before the reveal, pick and reveal, the tally,
 * the run's state from mixed legs and the time limit, the name-mention
 * note, and the neutral chat names. Fake chats and clock, a real store on
 * a throwaway database.
 */

import { before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-asks-compare-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home", ".agent-os");
process.env.HOME = path.join(tmp, "home");
process.env.AGENTOS_DISABLE_TICKERS = "1";
process.env.AGENTOS_DISABLE_PUSH = "1";
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });
delete process.env.AGENTOS_MACHINE_MODE;

import type { AgentLook } from "../../lib/pipelines/agent-run";
import type { AskDeps } from "../../lib/asks/engine";
import type { AskRun, CompareChoice } from "../../lib/asks/types";

let compare: typeof import("../../lib/asks/compare");
let engine: typeof import("../../lib/asks/engine");
let prompt: typeof import("../../lib/asks/prompt");
let types: typeof import("../../lib/asks/types");
let askStore: typeof import("../../lib/asks/store").askStore;
let sources: typeof import("../../lib/runs/sources/asks");
let notify: typeof import("../../lib/runs/notify");
let page: typeof import("../../lib/runs/page");
let runsServer: typeof import("../../lib/runs/server");
let flags: typeof import("../../lib/flags");
let db: import("better-sqlite3").Database;

before(async () => {
  compare = await import("../../lib/asks/compare");
  engine = await import("../../lib/asks/engine");
  prompt = await import("../../lib/asks/prompt");
  types = await import("../../lib/asks/types");
  askStore = (await import("../../lib/asks/store")).askStore;
  sources = await import("../../lib/runs/sources/asks");
  notify = await import("../../lib/runs/notify");
  page = await import("../../lib/runs/page");
  runsServer = await import("../../lib/runs/server");
  flags = await import("../../lib/flags");
  db = (await import("../../lib/db")).getDb();
});

beforeEach(() => {
  db.exec(`DELETE FROM ask_legs; DELETE FROM ask_runs;`);
});

const MIN = 60_000;
const HUB = { id: "hub", name: "This server" };

interface Fake {
  deps: AskDeps;
  clock: { now: number };
  looks: Map<string, AgentLook>;
  started: {
    cwd: string;
    prompt: string;
    title: string;
    agent: string;
    model: string | null;
    session: string;
  }[];
  prepared: { cwd: string; kind: string }[];
  ended: string[];
  order: number[];
}

/** `order`: what the fake random gives, one after another */
function fake(order: number[] = []): Fake {
  const f: Fake = {
    clock: { now: 1_000_000 },
    looks: new Map(),
    started: [],
    prepared: [],
    ended: [],
    order: [...order],
    deps: null as unknown as AskDeps,
  };
  let n = 0;
  f.deps = {
    store: askStore(db),
    now: () => f.clock.now,
    folderFor: (id) => path.join(tmp, "research", id),
    prepare: async (cwd, kind) => {
      f.prepared.push({ cwd, kind });
    },
    random: (k) => Math.min(k - 1, f.order.shift() ?? 0),
    start: async ({ leg, cwd, prompt: text, title }) => {
      const session = `s${++n}`;
      f.started.push({
        cwd,
        prompt: text,
        title,
        agent: leg.agent,
        model: leg.model,
        session,
      });
      f.looks.set(session, { kind: "working" });
      return session;
    },
    look: async (id) => f.looks.get(id) ?? { kind: "gone" },
    readReport: async () => "a report that must never be read for compare",
    end: async (id) => {
      f.ended.push(id);
    },
    removeFolder: async () => {},
    seen: new Map(),
  };
  return f;
}

const choices = (...ids: string[]): CompareChoice[] =>
  ids.map((id) => compare.CLAUDE_CHOICES.find((c) => c.id === id)!);

const ask = (f: Fake, ids: string[], question = "Explain a mutex.") =>
  engine.createAsk(
    { kind: "compare", question, choices: choices(...ids) },
    f.deps
  );

const get = (f: Fake, id: string) => f.deps.store.get(id)!;

/** Two looks SETTLE_MS apart */
async function settle(f: Fake) {
  await engine.askPass(f.deps);
  f.clock.now += 3000;
  await engine.askPass(f.deps);
}

/** The newest chat on that model */
const sessionOf = (f: Fake, model: string) =>
  [...f.started].reverse().find((s) => s.model === model)!.session;

/** A comparison of opus, sonnet and haiku, all answered */
async function answered(f: Fake, texts?: Record<string, string>) {
  const run = ask(f, ["claude:opus", "claude:sonnet", "claude:haiku"]);
  await engine.askPass(f.deps);
  for (const model of ["opus", "sonnet", "haiku"])
    f.looks.set(sessionOf(f, model), {
      kind: "done",
      text: texts?.[model] ?? `The answer from leg ${model.length}.`,
    });
  await settle(f);
  return get(f, run.id);
}

describe("what can be ticked", () => {
  test("Claude's four models; Codex and Gemini are left out", () => {
    const list = compare.compareChoices();
    assert.deepEqual(
      list.map((c) => c.id),
      ["claude:fable", "claude:opus", "claude:sonnet", "claude:haiku"]
    );
    assert.deepEqual(
      list.map((c) => c.name),
      ["Claude Fable", "Claude Opus", "Claude Sonnet", "Claude Haiku"]
    );
    assert.ok(list.every((c) => c.agent === "claude"));
    // Their turn's end can't be told (lib/session-reply-context.ts)
    assert.ok(!list.some((c) => c.id === "codex" || c.id === "gemini"));
  });

  test("two to four distinct models from the list", () => {
    const all = compare.compareChoices();
    const parse = (models: unknown) => compare.parseCompareModels(models, all);
    const ok = parse(["claude:opus", "claude:haiku"]);
    assert.ok(ok.ok);
    assert.deepEqual(
      ok.choices.map((c) => c.model),
      ["opus", "haiku"]
    );
    assert.ok(parse(all.map((c) => c.id)).ok, "four");
    const error = (models: unknown) => {
      const r = parse(models);
      return r.ok ? "ok" : r.error;
    };
    const W = types.COMPARE_WORDS;
    assert.equal(error(["claude:opus"]), W.models);
    assert.equal(error([]), W.models);
    assert.equal(error("claude:opus"), W.models);
    assert.equal(error([1, 2]), W.models);
    assert.equal(
      error([...all.map((c) => c.id), "claude:opus"]),
      W.models,
      "five"
    );
    assert.equal(error(["claude:opus", "claude:opus"]), W.twice);
    assert.equal(error(["claude:opus", "codex"]), W.unknownModel);
    assert.equal(error(["claude:opus", "gemini"]), W.unknownModel);
    assert.equal(error(["claude:opus", "claude:gpt"]), W.unknownModel);
  });

  test("the body: a prompt up to 4000 characters and the models", () => {
    const body = (over: Record<string, unknown>) =>
      compare.parseAskBody(
        {
          kind: "compare",
          question: "  Why?  ",
          models: ["claude:opus", "claude:sonnet"],
          ...over,
        },
        compare.compareChoices
      );
    const ok = body({});
    assert.ok(ok.ok && ok.ask.kind === "compare");
    assert.equal(ok.ask.question, "Why?");
    const code = (over: Record<string, unknown>) => {
      const r = body(over);
      return r.ok ? "ok" : r.refusal.code;
    };
    assert.equal(code({ question: "   " }), "question");
    assert.equal(code({ question: 7 }), "question");
    assert.equal(code({ question: "x".repeat(4000) }), "ok");
    assert.equal(code({ question: "x".repeat(4001) }), "too_long");
    assert.equal(code({ models: ["claude:opus"] }), "models");
    // Research still parses as it did
    const research = compare.parseAskBody(
      { kind: "research", question: "Q", depth: "quick" },
      compare.compareChoices
    );
    assert.ok(research.ok && research.ask.kind === "research");
  });
});

describe("the prompt", () => {
  test("the owner's prompt between lines, then the rules", () => {
    const text = prompt.comparePrompt("  What is a mutex?\nBriefly.  ");
    assert.match(text, /-----\nWhat is a mutex\?\nBriefly\.\n-----/);
    assert.match(text, /final message/);
    assert.match(text, /Don't use any tools/);
    assert.match(text, /don't write any files/);
    assert.match(text, /Don't ask questions back/);
    assert.match(text, /do not say which model you are or which company/);
    assert.equal(prompt.compareTitle("  a\n b "), "Compare: a b");
  });
});

describe("the shown order", () => {
  test("a whole order of the legs, from any random", () => {
    for (let seed = 0; seed < 50; seed++) {
      let x = seed;
      const rand = (k: number) => {
        x = (x * 1103515245 + 12345) % 2147483648;
        return x % k;
      };
      for (const n of [2, 3, 4]) {
        const order = compare.randomOrder(n, rand);
        assert.deepEqual(
          [...order].sort(),
          Array.from({ length: n }, (_, i) => i)
        );
      }
    }
  });

  test("kept with the run and read back the same every time", async () => {
    // Fisher-Yates with 0s: [1, 2, 0] for three
    const f = fake([0, 0]);
    const run = ask(f, ["claude:opus", "claude:sonnet", "claude:haiku"]);
    assert.equal(run.shownOrder, "[1,2,0]");
    for (let i = 0; i < 3; i++)
      assert.deepEqual(
        compare.legsInShownOrder(get(f, run.id)).map((l) => l.n),
        [1, 2, 0]
      );
    // A broken stored order falls back to the legs' own
    assert.deepEqual(compare.shownOrderOf("[0,0,1]", 3), [0, 1, 2]);
    assert.deepEqual(compare.shownOrderOf("nope", 2), [0, 1]);
    assert.deepEqual(compare.shownOrderOf("[1,0]", 3), [0, 1, 2]);
  });
});

describe("the legs", () => {
  test("each in its own empty folder, on its model, named neutrally", async () => {
    const f = fake([0, 0]);
    const run = ask(f, ["claude:opus", "claude:sonnet", "claude:haiku"]);
    await engine.askPass(f.deps);
    assert.deepEqual(
      f.prepared.map((p) => [path.basename(p.cwd), p.kind]),
      [
        ["leg-0", "compare"],
        ["leg-1", "compare"],
        ["leg-2", "compare"],
      ]
    );
    assert.deepEqual(
      f.started.map((s) => [s.agent, s.model]),
      [
        ["claude", "opus"],
        ["claude", "sonnet"],
        ["claude", "haiku"],
      ]
    );
    // Shown [1, 2, 0]: leg 0 (opus) is C, leg 1 (sonnet) is A
    assert.deepEqual(
      f.started.map((s) => s.title),
      ["Compare C", "Compare A", "Compare B"]
    );
    for (const s of f.started) {
      assert.doesNotMatch(s.title, /opus|sonnet|haiku|claude/i);
      assert.equal(s.prompt, prompt.comparePrompt("Explain a mutex."));
    }
    assert.equal(get(f, run.id).state, "running");
  });

  test("an empty folder really is empty: no settings file", async () => {
    const { prepareFolder } = await import("../../lib/asks/server");
    const cwd = path.join(tmp, "real", "leg-0");
    await prepareFolder(cwd, "compare");
    assert.deepEqual(fs.readdirSync(cwd), []);
  });

  test("the answer is the last message, capped at 40 KB; no report is read", async () => {
    const f = fake();
    const big = "é".repeat(30_000);
    const run = await answered(f, { opus: big });
    const legs = get(f, run.id).legs;
    assert.equal(run.state, "done");
    const opus = legs.find((l) => l.model === "opus")!;
    assert.ok(Buffer.byteLength(opus.answer!, "utf8") <= types.ANSWER_MAX);
    assert.ok(!opus.answer!.endsWith("�"));
    for (const leg of legs)
      assert.doesNotMatch(leg.answer ?? "", /must never be read/);
    assert.equal(f.ended.length, 3, "each chat ended once it answered");
  });

  test("one asks for permission: waiting with its question, the others go on", async () => {
    const f = fake();
    const run = ask(f, ["claude:opus", "claude:sonnet"]);
    await engine.askPass(f.deps);
    f.looks.set(sessionOf(f, "opus"), {
      kind: "waiting",
      question: "Bash(rm -rf /tmp/x)",
    });
    f.looks.set(sessionOf(f, "sonnet"), { kind: "done", text: "Fine." });
    await settle(f);
    const now = get(f, run.id);
    assert.equal(now.state, "waiting");
    assert.equal(now.legs.find((l) => l.model === "sonnet")!.state, "done");
    const view = compare.compareView(now, () => true, f.clock.now);
    const asking = view.answers.find((a) => a.state === "waiting")!;
    assert.equal(asking.asking, "Bash(rm -rf /tmp/x)");
  });
});

describe("the run's state", () => {
  test("mixed legs: done with two answers, failed with fewer", () => {
    const s = (...states: string[]) =>
      compare.compareStateOf(states.map((state) => ({ state }) as never));
    assert.equal(s("done", "done"), "done");
    assert.equal(s("done", "done", "failed"), "done");
    assert.equal(s("done", "failed", "failed"), "failed");
    assert.equal(s("done", "stopped"), "failed");
    assert.equal(s("stopped", "stopped"), "stopped");
    assert.equal(s("done", "running"), "running");
    assert.equal(s("done", "waiting", "running"), "waiting");
    assert.equal(s(), "failed");
  });

  test("15 minutes: legs still going fail, done with two answers", async () => {
    const f = fake();
    const run = ask(f, ["claude:opus", "claude:sonnet", "claude:haiku"]);
    await engine.askPass(f.deps);
    f.looks.set(sessionOf(f, "opus"), { kind: "done", text: "One." });
    f.looks.set(sessionOf(f, "sonnet"), { kind: "done", text: "Two." });
    await settle(f);
    assert.equal(get(f, run.id).state, "running");
    f.clock.now += 14 * MIN;
    await engine.askPass(f.deps);
    assert.equal(get(f, run.id).state, "running", "not yet");
    f.clock.now += 1 * MIN;
    await engine.askPass(f.deps);
    const over = get(f, run.id);
    assert.equal(over.state, "done");
    const haiku = over.legs.find((l) => l.model === "haiku")!;
    assert.equal(haiku.state, "failed");
    assert.equal(haiku.error, "It ran out of time");
    assert.ok(f.ended.includes(sessionOf(f, "haiku")));
  });

  test("15 minutes with one answer: failed", async () => {
    const f = fake();
    const run = ask(f, ["claude:opus", "claude:sonnet"]);
    await engine.askPass(f.deps);
    f.looks.set(sessionOf(f, "opus"), { kind: "done", text: "One." });
    await settle(f);
    f.clock.now += 15 * MIN;
    await engine.askPass(f.deps);
    const over = get(f, run.id);
    assert.equal(over.state, "failed");
    assert.equal(over.error, types.COMPARE_WORDS.tooFew);
  });

  test("two at once counts runs, research and compare together", async () => {
    const f = fake();
    ask(f, ["claude:opus", "claude:sonnet", "claude:haiku"]);
    engine.createAsk(
      { kind: "research", question: "R", depth: "quick" },
      f.deps
    );
    const third = ask(f, ["claude:opus", "claude:sonnet"]);
    const r = await engine.askPass(f.deps);
    assert.equal(r.started, 2);
    assert.equal(f.started.length, 4, "three chats and one");
    assert.equal(get(f, third.id).state, "queued");
  });
});

/** Every key/value pair in a JSON value, however deep */
function walk(
  value: unknown,
  visit: (key: string, v: unknown) => void,
  key = ""
) {
  if (Array.isArray(value)) value.forEach((v) => walk(v, visit, key));
  else if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) {
      visit(k, v);
      walk(v, visit, k);
    }
}

/** The blinding: none of these in what is sent before the reveal */
function assertBlind(json: unknown, label: string) {
  const text = JSON.stringify(json).toLowerCase();
  for (const word of ["opus", "sonnet", "haiku", "claude", "s1", "s2", "s3"])
    assert.ok(
      !new RegExp(`\\b${word}\\b`).test(text),
      `${label} names ${word}: ${text}`
    );
  walk(json, (k, v) => {
    if (["agent", "model", "sessionId", "session"].includes(k))
      assert.ok(
        v === null || v === undefined,
        `${label} has ${k}: ${JSON.stringify(v)}`
      );
  });
}

describe("the blinding", () => {
  test("nothing before the reveal tells the legs apart", async () => {
    const f = fake([0, 0]);
    const run = await answered(f);
    const view = compare.compareView(run, () => true, f.clock.now);
    assertBlind(view, "the view");
    for (const a of view.answers) {
      assert.ok(!("name" in a), "no name key");
      assert.ok(!("sessionId" in a), "no session key");
      assert.ok(!("picked" in a), "no pick key");
    }
    assert.deepEqual(
      view.answers.map((a) => a.letter),
      ["A", "B", "C"]
    );
    // In the shown order, keyed by letter only
    assert.deepEqual(
      view.answers.map((a) => a.answer),
      [
        "The answer from leg 6.", // sonnet
        "The answer from leg 5.", // haiku
        "The answer from leg 4.", // opus
      ]
    );
    const row = sources.compareToRun(view, HUB);
    assertBlind(row, "the run row");
    assert.equal(row.actions.open, null, "no chat before the reveal");
    assert.equal(row.where, "Pick one");
    assert.equal(row.state, "passed");
    assert.equal(row.title, "Compare: Explain a mutex.");
    assert.equal(row.source, "compare");
    assert.equal(row.id, `ask:${run.id}`);
    // The stored run, the one shape that isn't sent, does have them
    assert.match(JSON.stringify(run), /sonnet/);
    assert.deepEqual(
      compare.ownerAsk(run, () => true, f.clock.now),
      view
    );
  });

  test("the Runs page and its list send the blinded view only", async () => {
    flags.setFlags({ runs: true, compare: true });
    const f = fake([0, 0]);
    const run = await answered(f);
    const p = await page.runPage(`ask:${run.id}`);
    assert.ok(p);
    assert.equal(p.run.source, "compare");
    assert.equal(p.research, undefined);
    assertBlind(p, "the run page");
    const list = await runsServer.listRuns(
      {
        state: "all",
        sources: ["compare"],
        project: null,
        machine: null,
        session: null,
        limit: 50,
        before: null,
        fresh: true,
      },
      { all: true }
    );
    assert.equal(list.sources.compare, "ok");
    assert.equal(list.runs.length, 1);
    assertBlind(list.runs, "the run list");
    flags.setFlags({ compare: false });
    assert.equal(await page.runPage(`ask:${run.id}`), null);
  });

  test("words that could carry a name are plain until the reveal", async () => {
    const f = fake();
    const run = ask(f, ["claude:opus", "claude:sonnet"]);
    await engine.askPass(f.deps);
    f.looks.set(sessionOf(f, "opus"), {
      kind: "done",
      text: "API Error: model claude-opus-5 is overloaded",
    });
    f.looks.set(sessionOf(f, "sonnet"), {
      kind: "waiting",
      question: "Let Claude Sonnet read a file?",
    });
    await settle(f);
    const view = compare.compareView(get(f, run.id), () => true, f.clock.now);
    assertBlind(view, "errors and questions");
    const failed = view.answers.find((a) => a.state === "failed")!;
    assert.equal(failed.error, types.COMPARE_WORDS.couldNot);
    const asking = view.answers.find((a) => a.state === "waiting")!;
    assert.equal(asking.asking, "It asks for permission");
  });
});

describe("pick and reveal", () => {
  test("pick maps the shown position to its leg; the names show", async () => {
    const f = fake([0, 0]);
    const run = await answered(f);
    // Shown [1, 2, 0]: B is leg 2, haiku
    const r = engine.pickAnswer(run.id, 1, f.deps);
    assert.ok(r.ok);
    const after = get(f, run.id);
    assert.equal(after.pick, 2);
    assert.equal(after.legs[2].model, "haiku");
    assert.equal(after.revealedAt, f.clock.now);
    const view = compare.compareView(after, () => true, f.clock.now);
    assert.equal(view.revealed, true);
    assert.equal(view.picked, 1);
    assert.deepEqual(
      view.answers.map((a) => [a.letter, a.name, a.picked]),
      [
        ["A", "Claude Sonnet", false],
        ["B", "Claude Haiku", true],
        ["C", "Claude Opus", false],
      ]
    );
    assert.deepEqual(
      view.answers.map((a) => a.sessionId),
      ["s2", "s3", "s1"]
    );
    assert.ok(view.answers.every((a) => a.durationMs !== null));
    assert.equal(
      compare.revealLine(view),
      "You picked B. A was Claude Sonnet, B was Claude Haiku, C was Claude Opus."
    );
    const row = sources.compareToRun(view, HUB);
    assert.deepEqual(row.actions.open, {
      kind: "session",
      sessionId: "s3",
      machineId: null,
    });
    assert.equal(row.where, "3 answers");
    // Once only
    const again = engine.pickAnswer(run.id, 0, f.deps);
    assert.ok(!again.ok && again.status === 409);
    assert.equal(get(f, run.id).pick, 2);
  });

  test("a pick that can't be", async () => {
    const f = fake();
    const going = ask(f, ["claude:opus", "claude:sonnet"]);
    await engine.askPass(f.deps);
    const live = engine.pickAnswer(going.id, 0, f.deps);
    assert.ok(!live.ok && live.status === 409, "still going");
    const run = await answered(f);
    for (const bad of [-1, 3, 1.5, "0", null]) {
      const r = engine.pickAnswer(run.id, bad, f.deps);
      assert.ok(!r.ok && r.status === 400, String(bad));
    }
    const research = engine.createAsk(
      { kind: "research", question: "R", depth: "quick" },
      f.deps
    );
    const r = engine.pickAnswer(research.id, 0, f.deps);
    assert.ok(!r.ok && r.status === 404);
  });

  test("a failed leg can't be picked", async () => {
    const f = fake([0]);
    const run = ask(f, ["claude:opus", "claude:sonnet", "claude:haiku"]);
    await engine.askPass(f.deps);
    f.looks.set(sessionOf(f, "opus"), { kind: "done", text: "One." });
    f.looks.set(sessionOf(f, "sonnet"), { kind: "done", text: "Two." });
    f.looks.delete(sessionOf(f, "haiku"));
    await settle(f);
    const over = get(f, run.id);
    assert.equal(over.state, "done");
    const position = compare.positionOf(over, 2);
    const r = engine.pickAnswer(run.id, position, f.deps);
    assert.ok(!r.ok && r.status === 409);
  });

  test("reveal without a pick shows the names only", async () => {
    const f = fake([0, 0]);
    const run = await answered(f);
    const r = engine.revealNames(run.id, f.deps);
    assert.ok(r.ok);
    const after = get(f, run.id);
    assert.equal(after.pick, null);
    assert.equal(after.revealedAt, f.clock.now);
    const view = compare.compareView(after, () => true, f.clock.now);
    assert.equal(view.picked, null);
    assert.ok(view.answers.every((a) => a.name && a.picked === false));
    assert.equal(
      compare.revealLine(view),
      "A was Claude Sonnet, B was Claude Haiku, C was Claude Opus."
    );
    // No pick after the names were seen
    const pick = engine.pickAnswer(run.id, 0, f.deps);
    assert.ok(!pick.ok && pick.status === 409);
    const twice = engine.revealNames(run.id, f.deps);
    assert.ok(!twice.ok && twice.status === 409);
  });
});

describe("the tally", () => {
  test("comparisons with a pick only: in how many, picked how often", async () => {
    const f = fake();
    const one = await answered(f); // opus, sonnet, haiku
    const two = ask(f, ["claude:opus", "claude:fable"]);
    await engine.askPass(f.deps);
    for (const s of f.started.slice(3))
      f.looks.set(s.session, { kind: "done", text: "Yes." });
    await settle(f);
    const three = await answered(f); // not picked: counts for none
    // Pick opus in one, fable in two
    engine.pickAnswer(one.id, compare.positionOf(get(f, one.id), 0), f.deps);
    engine.pickAnswer(two.id, compare.positionOf(get(f, two.id), 1), f.deps);
    engine.revealNames(three.id, f.deps);
    const tally = compare.compareTally(
      f.deps.store.picked(),
      compare.compareChoices()
    );
    const by = Object.fromEntries(tally.map((t) => [t.id, t]));
    assert.deepEqual(by["claude:opus"], {
      id: "claude:opus",
      compared: 2,
      picked: 1,
    });
    assert.deepEqual(by["claude:fable"], {
      id: "claude:fable",
      compared: 1,
      picked: 1,
    });
    assert.deepEqual(by["claude:sonnet"], {
      id: "claude:sonnet",
      compared: 1,
      picked: 0,
    });
    assert.equal(compare.tallyText(by["claude:opus"]), "Picked 1 of 2");
    assert.equal(compare.tallyText({ compared: 0, picked: 0 }), "No picks yet");
  });
});

describe("the name-mention note", () => {
  test("its own model's or maker's name, as a whole word", () => {
    const leg = { agent: "claude", model: "sonnet" };
    const names = (text: string) => compare.namesItself(text, leg);
    assert.equal(names("As Claude, I think"), true);
    assert.equal(names("I'm SONNET."), true);
    assert.equal(names("made by Anthropic"), true);
    assert.equal(names("a sonnet-like poem"), true);
    assert.equal(names("Claudette and sonnets"), false);
    assert.equal(names("No names here."), false);
    assert.equal(names(""), false);
    assert.equal(
      compare.namesItself("Codex and GPT", { agent: "codex", model: null }),
      true
    );
    assert.equal(
      compare.namesItself("Google's Gemini", { agent: "gemini", model: null }),
      true
    );
  });

  test("flagged on its card, the text left as it is", async () => {
    const f = fake();
    const run = await answered(f, { opus: "As Claude Opus, I'd say yes." });
    const view = compare.compareView(run, () => true, f.clock.now);
    const flagged = view.answers.filter((a) => a.mayNameModel);
    assert.equal(flagged.length, 1);
    assert.equal(flagged[0].answer, "As Claude Opus, I'd say yes.");
  });
});

describe("the notice", () => {
  const both = { failed: true, long: true };
  const over = (state: "done" | "failed" | "stopped"): AskRun => ({
    id: "ask_0123456789ab",
    kind: "compare",
    question: "Explain a mutex.",
    depth: "quick",
    state,
    error: state === "failed" ? types.COMPARE_WORDS.tooFew : null,
    pick: null,
    shownOrder: "[1,0]",
    revealedAt: null,
    folder: "/f",
    createdAt: 1,
    startedAt: 2,
    endedAt: 3,
    notifiedAt: null,
    legs: [0, 1].map((n) => ({
      runId: "ask_0123456789ab",
      n,
      agent: "claude",
      model: n ? "opus" : "haiku",
      sessionId: `s${n}`,
      state: state === "done" ? "done" : "failed",
      answer: "x",
      sources: 0,
      question: null,
      error: null,
      startedAt: 2,
      endedAt: 3,
    })),
  });

  test("Compare ready or failed, under the run-notify switches, no names", () => {
    const ready = notify.askNotice(over("done"), both)!;
    assert.equal(ready.title, "Compare ready: Explain a mutex.");
    assert.equal(ready.runId, "ask:ask_0123456789ab");
    assert.doesNotMatch(JSON.stringify(ready), /opus|haiku|claude/i);
    assert.equal(
      notify.askNotice(over("done"), { failed: false, long: false }),
      null
    );
    const failed = notify.askNotice(over("failed"), both)!;
    assert.equal(failed.title, "Compare failed: Explain a mutex.");
    assert.equal(failed.body, types.COMPARE_WORDS.tooFew);
    assert.equal(
      notify.askNotice(over("failed"), { failed: false, long: true }),
      null
    );
    assert.equal(notify.askNotice(over("stopped"), both), null);
  });
});
