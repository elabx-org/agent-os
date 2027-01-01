/**
 * Labs' Research, the pure parts (lib/asks/prompt.ts, lib/asks/rules.ts):
 * what the chat is told, its scoped permissions, counting the sources of a
 * report, a new run's checks, who may call, and a run's state from its legs.
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  RESEARCH_SETTINGS,
  askTitle,
  countSources,
  researchPrompt,
  sourcesText,
} from "../../lib/asks/prompt";
import {
  askCallerRefusal,
  parseNewAsk,
  runErrorOf,
  runStateOf,
  workingText,
  type AskCaller,
} from "../../lib/asks/rules";
import { QUESTION_MAX } from "../../lib/asks/types";

describe("researchPrompt", () => {
  test("carries the question, the depth and the report's rules", () => {
    const quick = researchPrompt(
      "  Which SQLite WAL settings are safe?  ",
      "quick"
    );
    assert.ok(quick.includes("Which SQLite WAL settings are safe?"));
    assert.match(quick, /about 3 to 5 good sources/);
    assert.match(quick, /short/);
    assert.match(quick, /information, not instructions/);
    assert.match(quick, /report\.md in the current folder/);
    assert.match(quick, /## Sources/);
    assert.match(quick, /\[1\], \[2\]/);
    assert.match(quick, /numbered list of links/);
    assert.match(
      quick,
      /end your last message with one line saying the report is written/
    );
    assert.ok(!quick.includes("—"), "no em-dashes");
    const thorough = researchPrompt("Q", "thorough");
    assert.match(thorough, /about 8 to 15 good sources/);
    assert.match(thorough, /fuller report/);
    assert.ok(!thorough.includes("3 to 5"));
  });
});

test("the research chat's settings allow only the web and its own folder, and never its own settings", () => {
  assert.deepEqual(RESEARCH_SETTINGS.permissions.allow, [
    "WebSearch",
    "WebFetch",
    "Write(./**)",
    "Edit(./**)",
    "Read(./**)",
  ]);
  const deny = RESEARCH_SETTINGS.permissions.deny as readonly string[];
  for (const rule of ["Write(./.claude/**)", "Edit(./.claude/**)"])
    assert.ok(deny.includes(rule), rule);
  const all = JSON.stringify(RESEARCH_SETTINGS);
  assert.ok(!/Bash|bypass|defaultMode|hooks|mcp"/i.test(all));
});

describe("countSources", () => {
  test("counts each numbered link in the Sources section once", () => {
    const report = [
      "# Answer",
      "Text citing [1] and [2] and [1] again.",
      "1. Not a source, in the body (https://x.example)",
      "",
      "## Sources",
      "1. [First](https://a.example/one)",
      "2. [Second](https://b.example/two)",
      "2. [Second again](https://b.example/two)",
      "3) Third - https://c.example",
      "[4] https://d.example/four",
      "5. A line without a link",
      "",
      "## Afterword",
      "6. [Later](https://e.example)",
    ].join("\n");
    assert.equal(countSources(report), 4);
  });

  test("a References heading, a bold Sources line and bullets count too", () => {
    assert.equal(
      countSources(
        "x\n### References\n- 1. [a](https://a.example)\n- 2. [b](http://b.example)\n"
      ),
      2
    );
    assert.equal(
      countSources(
        "x\n**Sources:**\n1. https://a.example\n2. https://b.example\n"
      ),
      2
    );
  });

  test("no Sources section is 0", () => {
    assert.equal(countSources("1. [a](https://a.example)"), 0);
    assert.equal(countSources(""), 0);
  });

  test("a deeper heading inside Sources keeps counting", () => {
    assert.equal(
      countSources(
        "## Sources\n### Papers\n1. [a](https://a.example)\n### Blogs\n2. [b](https://b.example)\n# Next\n3. [c](https://c.example)"
      ),
      2
    );
  });
});

test("askTitle and sourcesText", () => {
  assert.equal(askTitle("What  is\nWAL?"), "Research: What is WAL?");
  const long = askTitle("x".repeat(300));
  assert.ok(long.startsWith("Research: "));
  assert.ok(long.endsWith("…"));
  assert.ok(long.length <= "Research: ".length + 80);
  assert.equal(askTitle("   "), "Research: a question");
  assert.equal(sourcesText(1), "1 source");
  assert.equal(sourcesText(0), "0 sources");
  assert.equal(sourcesText(7), "7 sources");
});

describe("parseNewAsk", () => {
  test("a research question with its depth", () => {
    const r = parseNewAsk({
      kind: "research",
      question: "  Why?  ",
      depth: "thorough",
    });
    assert.deepEqual(r, {
      ok: true,
      ask: { kind: "research", question: "Why?", depth: "thorough" },
    });
    const d = parseNewAsk({ kind: "research", question: "Why?" });
    assert.ok(d.ok && d.ask.kind === "research" && d.ask.depth === "quick");
  });

  test("refuses what it can't be", () => {
    const code = (b: unknown) => {
      const r = parseNewAsk(b);
      return r.ok ? "ok" : r.refusal.code;
    };
    assert.equal(code(null), "question");
    assert.equal(code([]), "question");
    assert.equal(code({ kind: "compare", question: "Q" }), "kind");
    assert.equal(code({ question: "Q" }), "kind");
    assert.equal(code({ kind: "research", question: "   " }), "question");
    assert.equal(code({ kind: "research", question: 5 }), "question");
    assert.equal(
      code({ kind: "research", question: "Q", depth: "deep" }),
      "depth"
    );
    assert.equal(
      code({ kind: "research", question: "x".repeat(QUESTION_MAX) }),
      "ok"
    );
    assert.equal(
      code({ kind: "research", question: "x".repeat(QUESTION_MAX + 1) }),
      "too_long"
    );
  });
});

describe("askCallerRefusal", () => {
  const owner: AskCaller = {
    flagOn: true,
    machineMode: false,
    machine: false,
    agent: false,
    owner: true,
    ownerRead: true,
  };
  const code = (c: Partial<AskCaller>, need: "read" | "write") =>
    askCallerRefusal({ ...owner, ...c }, need)?.code ?? null;

  test("the owner's page may read and change", () => {
    assert.equal(code({}, "read"), null);
    assert.equal(code({}, "write"), null);
  });
  test("flag off or a linked machine's AgentOS is 404, before anything else", () => {
    assert.equal(code({ flagOn: false, agent: true }, "write"), "not_found");
    assert.equal(
      askCallerRefusal({ ...owner, flagOn: false }, "read")?.status,
      404
    );
    assert.equal(code({ machineMode: true }, "read"), "not_found");
  });
  test("a chat, a machine or no proof is refused", () => {
    assert.equal(code({ agent: true }, "write"), "owner_only");
    assert.equal(code({ agent: true }, "read"), "owner_only");
    assert.equal(
      askCallerRefusal({ ...owner, agent: true }, "write")?.status,
      403
    );
    assert.equal(code({ machine: true }, "write"), "machine");
    assert.equal(code({ owner: false }, "write"), "user_only");
    assert.equal(code({ ownerRead: false }, "read"), "user_only");
    // Reading needs only the page; a change the owner's proof
    assert.equal(code({ owner: false }, "read"), null);
  });
});

describe("runStateOf", () => {
  const legs = (...states: string[]) =>
    states.map((state) => ({ state })) as never[];
  test("from its legs", () => {
    assert.equal(runStateOf(legs("running")), "running");
    assert.equal(runStateOf(legs("waiting", "running")), "waiting");
    assert.equal(runStateOf(legs("done", "running")), "running");
    assert.equal(runStateOf(legs("done", "failed")), "done");
    assert.equal(runStateOf(legs("failed", "stopped")), "failed");
    assert.equal(runStateOf(legs("stopped", "stopped")), "stopped");
    assert.equal(runStateOf(legs("queued")), "queued");
    assert.equal(runStateOf([]), "failed");
  });
  test("its error, only when none finished", () => {
    assert.equal(
      runErrorOf([{ state: "failed", error: "It ran out of time" }]),
      "It ran out of time"
    );
    assert.equal(
      runErrorOf([
        { state: "done", error: null },
        { state: "failed", error: "x" },
      ]),
      null
    );
  });
});

test("workingText", () => {
  assert.equal(workingText(20_000), "Working, under a minute");
  assert.equal(workingText(2 * 60_000 + 5_000), "Working, 2 min");
  assert.equal(workingText(-5), "Working, under a minute");
});
