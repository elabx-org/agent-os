/**
 * The plain summary of a command run (lib/runs/summary.ts), fed real-looking
 * ends of output: what it can show it says and quotes, what it can't it
 * leaves to the last lines, and only the exit code ever says "passed".
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  summarizeCommand,
  summarizeStep,
  type CommandSummaryInput,
} from "../../lib/runs/summary";

const failed = (
  out: string,
  over: Partial<CommandSummaryInput> = {}
): CommandSummaryInput => ({
  lines: out.split("\n"),
  state: "failed",
  endReason: "exit",
  exitCode: 1,
  error: null,
  startedAt: 1_000,
  endedAt: 49_000,
  limitMs: 30 * 60_000,
  machineName: "Mac Studio",
  logGone: false,
  logSize: out.length,
  ...over,
});

const say = (out: string, over: Partial<CommandSummaryInput> = {}) =>
  summarizeCommand(failed(out, over))!;

/** Every quote is the line it says it is */
function quotesHold(input: CommandSummaryInput) {
  const s = summarizeCommand(input)!;
  for (const q of [...s.findings.flatMap((f) => f.quotes), ...s.last]) {
    const line = input.lines[input.lines.length - 1 - q.fromEnd];
    assert.ok(
      line.startsWith(q.text.replace(/…$/, "")),
      `${q.text} is not ${line}`
    );
  }
  return s;
}

test("xcodebuild test: counts and each failed test with its file and line", () => {
  const out = `Test Suite 'All tests' started at 2026-12-02 10:00:00.000.
Test Case '-[FeatherTests.EngineTests testRender]' started.
/Users/me/Feather/Tests/EngineTests.swift:42: error: -[FeatherTests.EngineTests testRender] : XCTAssertEqual failed: ("1") is not equal to ("2")
Test Case '-[FeatherTests.EngineTests testRender]' failed (0.010 seconds).
/Users/me/Feather/Tests/ParserTests.swift:7: error: -[FeatherTests.ParserTests testEmpty] : XCTAssertTrue failed
Test Suite 'All tests' failed at 2026-12-02 10:00:01.000.
\t Executed 48 tests, with 2 failures (0 unexpected) in 0.512 (0.530) seconds
** TEST FAILED **`;
  const s = quotesHold(failed(out, { exitCode: 65 }));
  assert.equal(s.shape, "tests");
  assert.equal(s.headline, "It ended with code 65 after 48s.");
  assert.equal(s.findings[0].text, "2 of 48 tests failed.");
  assert.equal(
    s.findings[1].text,
    "EngineTests.testRender (EngineTests.swift, line 42)"
  );
  assert.equal(
    s.findings[2].text,
    "ParserTests.testEmpty (ParserTests.swift, line 7)"
  );
  assert.equal(s.next, "Nothing else ran after this step.");
  assert.deepEqual(s.last, []);
});

test("swift test on Linux names failures without the brackets", () => {
  const out = `/src/Tests/AppTests/AppTests.swift:12: error: AppTests.testMath : XCTAssertEqual failed: ("3") is not equal to ("4")
Test Case 'AppTests.testMath' failed (0.002 seconds).
Executed 3 tests, with 1 failure (0 unexpected) in 0.004 (0.004) seconds`;
  const s = quotesHold(failed(out));
  assert.equal(s.findings[0].text, "1 of 3 tests failed.");
  assert.equal(
    s.findings[1].text,
    "AppTests.testMath (AppTests.swift, line 12)"
  );
});

test("node --test and tsx --test: TAP counts and locations", () => {
  const out = `TAP version 13
# Subtest: the parser
not ok 1 - the parser
  ---
  duration_ms: 3.2
  location: '/w/tests/unit/parser.test.ts:14:1'
  failureType: 'testCodeFailure'
  error: 'Expected values to be strictly equal'
  ...
ok 2 - the printer
1..2
# tests 2
# suites 0
# pass 1
# fail 1
# cancelled 0`;
  const s = quotesHold(failed(out));
  assert.equal(s.shape, "tests");
  assert.equal(s.findings[0].text, "1 of 2 tests failed.");
  assert.equal(s.findings[1].text, "the parser (parser.test.ts, line 14)");
  assert.equal(s.findings[1].quotes.length, 2);
});

test("jest: the totals line and each ● test", () => {
  const out = `FAIL src/sum.test.ts
  ● sum › adds two numbers

    expect(received).toBe(expected) // Object.is equality

      at Object.<anonymous> (src/sum.test.ts:5:23)

  ● Console

    console.log
      hello

Test Suites: 1 failed, 3 passed, 4 total
Tests:       1 failed, 11 passed, 12 total
Snapshots:   0 total
Time:        1.2 s`;
  const s = quotesHold(failed(out));
  assert.equal(s.findings[0].text, "1 of 12 tests failed.");
  assert.equal(
    s.findings[1].text,
    "sum › adds two numbers (sum.test.ts, line 5)"
  );
  assert.equal(s.findings.length, 2);
});

test("vitest: failed and passed counts with the total in brackets", () => {
  const out = ` ❯ src/math.test.ts (3 tests | 1 failed) 12ms
   × math > divides 4ms

 FAIL  src/math.test.ts > math > divides
AssertionError: expected 2 to be 3

 Test Files  1 failed | 2 passed (3)
      Tests  1 failed | 9 passed (10)
   Start at  10:00:00
   Duration  1.1s`;
  const s = quotesHold(failed(out));
  assert.equal(s.findings[0].text, "1 of 10 tests failed.");
  assert.ok(s.findings.some((f) => f.text.includes("math > divides")));
});

test("pytest: the summary line and FAILED lines with their line", () => {
  const out = `tests/test_api.py:31: AssertionError
=========================== short test summary info ============================
FAILED tests/test_api.py::test_login - AssertionError: assert 401 == 200
FAILED tests/test_api.py::TestUsers::test_list
========================= 2 failed, 40 passed in 3.21s =========================`;
  const s = quotesHold(failed(out));
  assert.equal(s.findings[0].text, "2 of 42 tests failed.");
  assert.equal(s.findings[1].text, "test_login (test_api.py, line 31)");
  assert.equal(
    s.findings[2].text,
    "TestUsers::test_list (test_api.py, line 31)"
  );
});

test("go test: --- FAIL with the file and line under it", () => {
  const out = `=== RUN   TestParse
--- FAIL: TestParse (0.00s)
    parse_test.go:18: got 1, want 2
FAIL
FAIL\texample.com/p\t0.012s`;
  const s = quotesHold(failed(out));
  assert.equal(s.findings[0].text, "1 test failed.");
  assert.equal(s.findings[1].text, "TestParse (parse_test.go, line 18)");
});

test("cargo test: the result line and each failing test's panic place", () => {
  const out = `failures:

---- tests::adds stdout ----
thread 'tests::adds' panicked at src/lib.rs:10:9:
assertion failed

failures:
    tests::adds

test result: FAILED. 4 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out`;
  const s = quotesHold(failed(out, { exitCode: 101 }));
  assert.equal(s.findings[0].text, "1 of 5 tests failed.");
  assert.equal(s.findings[1].text, "tests::adds (lib.rs, line 10)");
});

test("compilers: swiftc, clang, tsc and rustc first errors", () => {
  const swift = quotesHold(
    failed(
      `CompileSwift normal arm64 /Users/me/App/Sources/View.swift
/Users/me/App/Sources/View.swift:12:9: error: cannot find 'colour' in scope
        colour = .red
        ^~~~~~
/Users/me/App/Sources/View.swift:12:9: error: cannot find 'colour' in scope
/Users/me/App/Sources/Model.swift:3:1: error: expected declaration
** BUILD FAILED **`,
      { exitCode: 65 }
    )
  );
  assert.equal(swift.shape, "compile");
  assert.equal(
    swift.findings[0].text,
    "The build stopped with 2 errors. The first: cannot find 'colour' in scope (View.swift, line 12)."
  );
  assert.ok(
    swift.findings[0].quotes.some((q) => q.text === "** BUILD FAILED **")
  );

  const clang = say(`main.c:4:5: error: use of undeclared identifier 'x'
1 error generated.`);
  assert.match(clang.findings[0].text, /main\.c, line 4/);

  const tsc = say(
    `src/app.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.
src/b.ts:3:1 - error TS1005: ';' expected.`,
    { exitCode: 2 }
  );
  assert.equal(
    tsc.findings[0].text,
    "The build stopped with 2 errors. The first: Type 'string' is not assignable to type 'number'. (app.ts, line 12)."
  );

  const rust = say(
    `error[E0425]: cannot find value \`x\` in this scope
 --> src/main.rs:2:5
  |
2 |     x
  |     ^ not found in this scope

error: could not compile \`app\` (bin "app") due to 1 previous error`,
    {
      exitCode: 101,
    }
  );
  assert.equal(
    rust.findings[0].text,
    "The build stopped with 1 error. The first: cannot find value `x` in this scope (main.rs, line 2)."
  );
});

test("a missing command, a missing file, a killed process", () => {
  const nf = say("bash: line 1: xcodebuildd: command not found", {
    exitCode: 127,
  });
  assert.equal(nf.shape, "not_found");
  assert.equal(nf.findings[0].text, "The shell couldn't find xcodebuildd.");
  const zsh = say("zsh: command not found: pnpmm", { exitCode: 127 });
  assert.equal(zsh.findings[0].text, "The shell couldn't find pnpmm.");

  const nofile = say("cat: build/out.txt: No such file or directory");
  assert.equal(nofile.shape, "no_file");
  assert.equal(nofile.findings[0].text, "It couldn't find build/out.txt.");

  const killed = say("compiling\n/bin/bash: line 1:  4242 Killed  make", {
    exitCode: 137,
  });
  assert.equal(killed.shape, "killed");
  assert.equal(killed.findings[0].text, "It was killed (code 137).");
  const plainKilled = say("step 1\nKilled", { exitCode: 1 });
  assert.equal(plainKilled.shape, "killed");
  // Only its words say so: quoted, never stated as what happened
  assert.equal(
    plainKilled.findings[0].text,
    'Its output says "Killed" near the end.'
  );
  assert.equal(plainKilled.findings[0].quotes[0].text, "Killed");
});

test("a run ended by a signal says which signal, from the stored end", () => {
  const k = say("Allocating", {
    endReason: "signal",
    exitCode: null,
    signal: "SIGKILL",
  });
  assert.equal(k.shape, "killed");
  assert.equal(k.findings[0].text, "It was killed (SIGKILL).");
  const t = say("Allocating", {
    endReason: "signal",
    exitCode: null,
    signal: "SIGTERM",
  });
  assert.equal(t.findings[0].text, "It was stopped by SIGTERM.");
  // Not known (an older machine): nothing is said beyond the headline
  const old = say("Allocating", { endReason: "signal", exitCode: null });
  assert.equal(old.shape, null);
  assert.equal(old.last[0].text, "Allocating");
});

test("tests that all passed in a failed run don't hide what failed after them", () => {
  const out = [
    "PASS src/a.test.ts",
    "Tests:       5 passed, 5 total",
    "Time:        1.2 s",
    "> tsc --noEmit",
    "src/app.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.",
  ].join("\n");
  const s = say(out);
  assert.equal(s.shape, "compile");
  assert.ok(!s.findings.some((f) => /tests failed/.test(f.text)));
  assert.match(s.findings[0].text, /app\.ts, line 12/);
  // Nothing recognised after passing tests: the last lines are shown
  const plain = say("Tests:       5 passed, 5 total\nCoverage below 80%");
  assert.equal(plain.shape, null);
  assert.equal(plain.last.at(-1)!.text, "Coverage below 80%");
});

test("a failed test count wins over a stray missing file line", () => {
  const out = [
    "FAILED tests/test_a.py::test_one - assert 1 == 2",
    "cat: missing.txt: No such file or directory",
    "========= 1 failed, 4 passed in 0.12s =========",
  ].join("\n");
  const s = say(out);
  assert.equal(s.shape, "tests");
  assert.equal(s.findings[0].text, "1 of 5 tests failed.");
});

test("a missing path is named without the tool's own words", () => {
  const ls = say(
    "ls: cannot access 'build/App.app': No such file or directory",
    { exitCode: 2 }
  );
  assert.equal(ls.findings[0].text, "It couldn't find build/App.app.");
  const cp = say(
    "cp: cannot stat 'out/Feather.ipa': No such file or directory"
  );
  assert.equal(cp.findings[0].text, "It couldn't find out/Feather.ipa.");
});

test("timeout, signal, lost, cancelled and an error before it ran", () => {
  const t = say("still going", { endReason: "timeout", exitCode: null });
  assert.equal(t.shape, "timeout");
  assert.equal(t.headline, "It was stopped at its 30 minute limit after 48s.");
  assert.match(t.next!, /may still be running on Mac Studio/);
  assert.equal(t.last[0].text, "still going");

  assert.equal(
    say("x", { endReason: "signal", exitCode: null }).headline,
    "Something outside AgentOS stopped it after 48s."
  );
  const lost = say("x", { endReason: "lost", exitCode: null });
  assert.equal(
    lost.headline,
    "AgentOS lost track of it. Mac Studio may have restarted."
  );
  assert.equal(lost.next, "If Mac Studio restarted, run it again.");

  const cancelled = say("partial", {
    state: "stopped",
    endReason: "cancelled",
    exitCode: null,
  });
  assert.equal(cancelled.headline, "You cancelled it after 48s.");
  assert.equal(cancelled.next, "Its output so far is kept.");

  const before = say("", {
    state: "stopped",
    endReason: "cancelled",
    startedAt: null,
    exitCode: null,
  });
  assert.equal(before.headline, "You cancelled it before it started.");

  const err = say("", {
    endReason: "error",
    exitCode: null,
    error: "spawn bash ENOENT",
    startedAt: 1_000,
  });
  assert.equal(err.headline, "It couldn't start: spawn bash ENOENT");
});

test("nothing recognised: how it ended and the last lines only", () => {
  const out = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n");
  const s = quotesHold(failed(out, { exitCode: 3 }));
  assert.equal(s.shape, null);
  assert.deepEqual(s.findings, []);
  assert.equal(s.last.length, 10);
  assert.equal(s.last[9].text, "line 29");
  assert.equal(s.last[9].fromEnd, 0);
});

test("no output, and output cleared to save space", () => {
  const none = summarizeCommand(failed("", { logSize: 0, lines: [] }))!;
  assert.equal(
    none.headline,
    "It ended with code 1 after 48s. It printed nothing."
  );
  const gone = summarizeCommand(
    failed("", { logGone: true, lines: [], logSize: 0 })
  )!;
  assert.match(gone.headline, /Its output was cleared to save space\.$/);
});

test("exit 0 with failure words: passed by its code, and the words judge nothing", () => {
  const out = `test result: FAILED. 0 passed; 3 failed;
Tests:       2 failed, 1 passed, 3 total
src/a.ts(1,1): error TS1: nope
bash: line 1: foo: command not found`;
  const s = summarizeCommand(
    failed(out, { state: "done", exitCode: 0, endReason: "exit" })
  )!;
  assert.equal(s.headline, "Passed in 48s.");
  // Nothing passed from words; failures the output counts are reported as
  // the output's word, beside the code it ended with
  for (const f of s.findings) assert.doesNotMatch(f.text, /passed/i);
  assert.deepEqual(
    s.findings.map((f) => f.text),
    ["The output reports 2 of 3 tests failed, though it ended with code 0."]
  );
  assert.equal(s.shape, "tests");
  const clean = summarizeCommand(
    failed("Tests:       3 passed, 3 total", {
      state: "done",
      exitCode: 0,
      endReason: "exit",
    })
  )!;
  assert.deepEqual(
    clean.findings.map((f) => f.text),
    ["The output reports 3 tests."]
  );
  assert.notEqual(s.shape, "compile");
  assert.notEqual(s.shape, "not_found");
  assert.equal(s.next, null);
});

test("a failure that prints 'passed' says nothing passed", () => {
  const s = say("all checks passed\nsuccess!\nexit", { exitCode: 2 });
  assert.equal(s.shape, null);
  assert.doesNotMatch(s.headline, /pass/i);
  assert.ok(!s.findings.length);
});

test("over-long lines are clipped and a 64 KiB line is read quickly", () => {
  const huge = "a".repeat(64 * 1024);
  const t0 = Date.now();
  const s = say(
    `${huge}\n${"b".repeat(5000)}: No such file or directory\n${huge}`
  );
  assert.ok(Date.now() - t0 < 500);
  for (const q of s.last) assert.ok(q.text.length <= 300);
  const swift = say(`${"x".repeat(70_000)}.swift:1: error: boom`);
  assert.ok(swift.last.every((q) => q.text.length <= 300));
});

test("more than four failed tests: the rest are counted", () => {
  const lines = [];
  for (let i = 0; i < 9; i++) lines.push(`--- FAIL: Test${i} (0.00s)`);
  lines.push("FAIL");
  const s = say(lines.join("\n"));
  assert.equal(s.findings.length, 5);
  assert.match(s.findings[4].text, /and 5 more$/);
});

test("a running command has no summary", () => {
  assert.equal(
    summarizeCommand(failed("x", { state: "running", endedAt: null })),
    null
  );
});

test("the other kinds of step say only stored facts", () => {
  assert.deepEqual(
    summarizeStep({
      kind: "send",
      state: "passed",
      error: null,
      code: { head: "3f9c2ab1234", unsaved: 2, skipped: 1 },
    }).sentences,
    [
      "It got the code at commit 3f9c2ab, with 2 unsaved files.",
      "1 large file was left out.",
    ]
  );
  assert.deepEqual(
    summarizeStep({
      kind: "setup",
      state: "passed",
      durationMs: 4_000,
      error: null,
    }).sentences,
    ["Its copy of the code was set up in 4s."]
  );
  const work = summarizeStep({
    kind: "work",
    state: "done",
    durationMs: 120_000,
    result: "r".repeat(5000),
    error: null,
    question: null,
  });
  assert.equal(work.sentences[0], "It finished after 2m 0s.");
  assert.ok(work.text!.body.length <= 1200);
  assert.equal(
    summarizeStep({ kind: "workflow", passed: 18, failed: 2, total: 20 })
      .sentences[0],
    "18 of 20 agents finished, 2 failed."
  );
  assert.deepEqual(
    summarizeStep({ kind: "question", question: "Which one?" }).text,
    { label: "It asks", body: "Which one?" }
  );
});

test("a run stopped because Runs was turned off says so, not the machine's switch", () => {
  const s = summarizeCommand(
    failed("partial", { state: "stopped", endReason: "runs_off" })
  )!;
  assert.equal(
    s.headline,
    "It was cancelled when Runs was turned off in Labs."
  );
});
