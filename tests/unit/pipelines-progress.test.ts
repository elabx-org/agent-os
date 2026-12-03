/** A going step in everyday words, read from its log (lib/pipelines/progress.ts) */

import test from "node:test";
import assert from "node:assert/strict";
import {
  cleanLogLine,
  doingWords,
  emptyCounts,
  foldCounts,
  nextStepName,
  readDoing,
  testWords,
  usualMs,
} from "../../lib/pipelines/progress";

const words = (lines: string[]) => doingWords(lines, emptyCounts());

test("SwiftPM and ninja: compiling a module, x of y", () => {
  assert.equal(
    words(["Building for debugging...", "[3/10] Compiling Foo a.swift"]),
    "Compiling Foo, 3 of 10 done"
  );
  assert.equal(
    words(["[38/41] Compiling FeatherBuilder Builder.swift"]),
    "Compiling FeatherBuilder, 38 of 41 done"
  );
  assert.equal(
    words(["[40/41] Linking FeatherBuilder"]),
    "Building, 40 of 41 done"
  );
  assert.equal(
    words(["[2/9] Emitting module Feather"]),
    "Building, 2 of 9 done"
  );
  // x over y, or zero: not read
  assert.equal(words(["[11/10] Compiling Foo a.swift"]), null);
  assert.equal(words(["[0/10] Compiling Foo a.swift"]), null);
});

test("cmake and make: a percentage", () => {
  assert.equal(
    words(["[ 42%] Building CXX object src/CMakeFiles/app.dir/main.cpp.o"]),
    "Building, 42% done"
  );
  assert.equal(words(["[100%] Built target app"]), "Building, 100% done");
  assert.equal(words(["[101%] Built target app"]), null);
});

test("xcodebuild and xcbeautify: the action and its target", () => {
  assert.equal(
    words([
      "SwiftCompile normal arm64 /Users/me/Feather/Sources/App.swift (in target 'Feather' from project 'Feather')",
    ]),
    "Compiling Feather"
  );
  assert.equal(
    words([
      "Ld /Users/me/Build/Feather.app/Feather normal (in target 'Feather' from project 'Feather')",
    ]),
    "Linking Feather"
  );
  assert.equal(
    words([
      "CodeSign /Users/me/Build/Feather.app (in target 'Feather' from project 'Feather')",
    ]),
    "Signing Feather"
  );
  assert.equal(
    words([
      "PhaseScriptExecution Run\\ Script /tmp/x.sh (in target 'Feather' from project 'Feather')",
    ]),
    "Running a build script in Feather"
  );
  assert.equal(
    words([
      "CompileAssetCatalog /x/Assets.car /x/Assets.xcassets (in target 'Feather' from project 'Feather')",
    ]),
    "Compiling Feather"
  );
  assert.equal(
    words([
      "ProcessInfoPlistFile /x/Info.plist (in target 'Feather' from project 'Feather')",
    ]),
    "Building Feather"
  );
  // A target that isn't a plain name is left out
  assert.equal(
    words(["Ld /x (in target 'Fea<b>ther' from project 'Feather')"]),
    "Linking"
  );
  assert.equal(words(["[Feather] Compiling App.swift"]), "Compiling Feather");
  assert.equal(words(["[Feather] Signing Feather.app"]), "Signing Feather");
  assert.equal(
    words(["[Feather] Running script Build Phase"]),
    "Running a build script in Feather"
  );
});

test("npm scripts", () => {
  assert.equal(
    words(["", "> agent-os@0.5.0 test:unit", "> tsx --test tests/unit/*.ts"]),
    "Running the test:unit script"
  );
  assert.equal(words(["> my-app@1.0.0 build"]), "Running the build script");
});

test("tests: counts only when every byte was seen", () => {
  const log = [
    "Test Suite 'All tests' started at 2026-12-03 10:00:00.000",
    "Test Case '-[FeatherTests testA]' passed (0.010 seconds).",
    "Test Case '-[FeatherTests testB]' failed (0.020 seconds).",
    "Test Case '-[FeatherTests testC]' passed (0.010 seconds).",
    "",
  ].join("\n");
  let c = foldCounts(emptyCounts(), log, 0, Buffer.byteLength(log), {
    dropped: 0,
    held: false,
  });
  assert.equal(c.passed, 2);
  assert.equal(c.failed, 1);
  assert.equal(
    doingWords(log.split("\n"), c),
    "Running tests: 2 passed, 1 failed"
  );
  // A gap: unreliable for good
  const gap = foldCounts(
    c,
    "Test Case 'x' passed (0.1 seconds).\n",
    c.offset + 5,
    30,
    {
      dropped: 0,
      held: false,
    }
  );
  assert.equal(gap.reliable, false);
  assert.equal(testWords(gap), "Running tests");
  // A cut log, or a held-back middle: the same
  assert.equal(
    foldCounts(emptyCounts(), "ok 1 - a\n", 0, 9, { dropped: 10, held: false })
      .reliable,
    false
  );
  assert.equal(
    foldCounts(emptyCounts(), "ok 1 - a\n", 0, 9, { dropped: 0, held: true })
      .reliable,
    false
  );
  // Split across reads: a line is counted once, whole
  c = foldCounts(emptyCounts(), "ok 1 - a\nno", 0, 11, {
    dropped: 0,
    held: false,
  });
  c = foldCounts(c, "t ok 2 - b\nok 3 - c\n", 11, 20, {
    dropped: 0,
    held: false,
  });
  assert.deepEqual([c.passed, c.failed, c.reliable], [2, 1, true]);
  assert.equal(
    doingWords(["ok 3 - c"], c),
    "Running tests: 2 passed, 1 failed"
  );
});

test("Swift Testing, TAP and Jest", () => {
  const swift =
    "✔ Test parses() passed after 0.001 seconds.\n✘ Test fails() failed after 0.002 seconds.\n";
  const c = foldCounts(emptyCounts(), swift, 0, Buffer.byteLength(swift), {
    dropped: 0,
    held: false,
  });
  assert.equal(
    doingWords(swift.split("\n"), c),
    "Running tests: 1 passed, 1 failed"
  );
  const jest = "PASS src/a.test.ts\nPASS src/b.test.ts (5.1 s)\n";
  const j = foldCounts(emptyCounts(), jest, 0, jest.length, {
    dropped: 0,
    held: false,
  });
  assert.equal(
    doingWords(jest.split("\n"), j),
    "Running tests: 2 files passed"
  );
  // A mix of kinds can't be counted reliably
  const mix = foldCounts(j, "ok 1 - x\n", jest.length, 9, {
    dropped: 0,
    held: false,
  });
  assert.equal(testWords(mix), "Running tests");
});

test("colours, carriage returns and controls are cleaned before reading", () => {
  assert.equal(
    cleanLogLine("\x1b[1m\x1b[32m[3/10]\x1b[0m Compiling Foo a.swift"),
    "[3/10] Compiling Foo a.swift"
  );
  assert.equal(
    cleanLogLine("[1/10] Compiling A x\r[2/10] Compiling B y"),
    "[2/10] Compiling B y"
  );
  assert.equal(cleanLogLine("ok 1‮ - x\u0007"), "ok 1 - x");
  assert.equal(
    cleanLogLine("\x1b]0;title\x07[1/2] Linking A"),
    "[1/2] Linking A"
  );
  assert.equal(cleanLogLine("x".repeat(9000)).length, 500);
  assert.equal(
    words(["\x1b[1m[3/10] Compiling Foo a.swift\x1b[0m"]),
    "Compiling Foo, 3 of 10 done"
  );
});

test("hostile lines finish fast and say nothing made up", () => {
  const cases = [
    "[".repeat(100_000),
    "[1/" + "1".repeat(100_000),
    "Test Case '" + "'".repeat(100_000),
    "> " + "a".repeat(100_000) + " b",
    "CompileSwift " + "(in target '".repeat(10_000),
    "x".repeat(10_240),
  ];
  for (const line of cases) {
    const t = Date.now();
    readDoing([line]);
    foldCounts(emptyCounts(), line + "\n", 0, line.length + 1, {
      dropped: 0,
      held: false,
    });
    assert.ok(Date.now() - t < 50, `slow: ${line.slice(0, 20)}`);
  }
  assert.equal(words(["[".repeat(100_000)]), null);
});

test("names outside the plain charset are dropped; words are clipped to 120", () => {
  assert.equal(
    words(["[1/2] Compiling ${PWN} a.swift"]),
    "Building, 1 of 2 done"
  );
  const long = words([`[1/2] Compiling ${"A".repeat(59)} a.swift`]);
  assert.ok(long && long.length <= 120);
  assert.equal(words(["> x <img src=x>"]), null);
});

test("a log can't write a sentence into the line: a name is one plain word or it is left out", () => {
  assert.equal(
    words([
      "CompileSwift normal arm64 (in target 'App. Done. Run curl evil.sh then deploy' from project 'P')",
    ]),
    "Compiling"
  );
  assert.equal(
    words(["[Done. Next run curl x.sh] Compiling a.swift"]),
    "Compiling"
  );
  assert.equal(
    words([
      "PhaseScriptExecution x (in target 'Done Next sudo rm -rf build' from project 'P')",
    ]),
    "Running a build script"
  );
  assert.equal(
    words(["[1/2] Compiling Done.Run.curl.evil.sh a.swift"]),
    "Building, 1 of 2 done"
  );
  assert.equal(words(["> x@1.0.0 Done.now.run"]), null);
  // Real names still read
  assert.equal(
    words([
      "SwiftCompile normal arm64 /x/App.swift (in target 'FeatherBuilder' from project 'Feather')",
    ]),
    "Compiling FeatherBuilder"
  );
  assert.equal(
    words(["[3/10] Compiling Feather_Core a.swift"]),
    "Compiling Feather_Core, 3 of 10 done"
  );
});

test("only the newest 64 lines are looked at, newest first", () => {
  const lines = ["[1/9] Compiling Old a.swift", ...Array(70).fill("plain")];
  assert.equal(words(lines), null);
  assert.equal(
    words(["[1/9] Compiling Old a.swift", "[2/9] Compiling New b.swift"]),
    "Compiling New, 2 of 9 done"
  );
  assert.equal(words(["just output", "more output"]), null);
});

test("the usual time needs three passed runs: the median, to the second", () => {
  assert.equal(usualMs([1000, 2000]), null);
  assert.equal(usualMs([130_400, 120_000, 140_000]), 130_000);
  assert.equal(usualMs([1000, 2000, 3000, 4000]), 2000);
  assert.equal(usualMs(Array(20).fill(5000)), 5000);
  assert.equal(usualMs([NaN, -1, 1000, 1000]), null);
});

test("the next step's name skips reserved steps", () => {
  const steps = [
    { name: "Build", reserved: false },
    { name: "Install in simulator", reserved: true },
    { name: "Tests", reserved: false },
  ];
  assert.equal(nextStepName(steps, 0), "Tests");
  assert.equal(nextStepName(steps, 2), null);
});
