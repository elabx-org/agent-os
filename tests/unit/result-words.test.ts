import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  exitCode,
  failReason,
  lineCalls,
  lineWords,
  matchCount,
  PREVIEW_CAP,
  shortUrl,
  toolWords,
} from "../../components/Chat/result-words";
import {
  toolLines,
  type ResultItem,
  type ToolItem,
} from "../../components/Chat/rows";

const ok = (preview = "", extra: Partial<ResultItem> = {}) => ({
  isError: false,
  preview,
  ...extra,
});
const bad = (preview: string) => ({ isError: true, preview });
const sentence = (w: { parts: { text: string }[] }) =>
  w.parts.map((p) => p.text).join("");

test("PREVIEW_CAP matches the transcript reader's preview length", () => {
  const src = fs.readFileSync(
    path.join(__dirname, "../../lib/claude-transcript.ts"),
    "utf8"
  );
  const m = /const PREVIEW_CHARS = (\d+);/.exec(src);
  assert.ok(m);
  assert.equal(Number(m![1]), PREVIEW_CAP);
});

test("Bash: running, ran with exit 0, failed with exit code and reason", () => {
  const t = { name: "Bash", summary: "ls -la" };
  const running = toolWords(t);
  assert.equal(running.outcome, "running");
  assert.equal(sentence(running), "Running ls -la");
  assert.equal(running.parts[1].code, true);
  assert.equal(running.raw, undefined);

  const done = toolWords(t, ok("total 0\nfoo"));
  assert.equal(done.outcome, "ok");
  assert.equal(sentence(done), "Ran ls -la");
  assert.equal(done.end, "exit 0");
  assert.equal(done.raw, "total 0\nfoo");
  assert.equal(done.rawCut, false);
  assert.equal(done.text, "Ran ls -la, exit 0");

  const failed = toolWords(
    t,
    bad("Exit code 2\nls: cannot access 'x': No such file or directory")
  );
  assert.equal(failed.outcome, "failed");
  assert.equal(sentence(failed), "ls -la failed");
  assert.equal(failed.end, "exit 2");
  assert.equal(
    failed.reason,
    "ls: cannot access 'x': No such file or directory."
  );

  // The end says the exit code already: no reason that repeats it
  const onlyCode = toolWords(t, bad("Exit code 1"));
  assert.equal(onlyCode.end, "exit 1");
  assert.equal(onlyCode.reason, undefined);
  assert.equal(failed.text.includes(".."), false);

  const bg = toolWords(t, ok("Command running in background with ID: b1"));
  assert.equal(bg.end, "in the background");
});

test("Bash: empty output has nothing to open", () => {
  const w = toolWords({ name: "Bash", summary: "true" }, ok(""));
  assert.equal(w.raw, undefined);
  assert.equal(w.end, "exit 0");
});

test("Bash: huge output is marked as cut", () => {
  const w = toolWords(
    { name: "Bash", summary: "cat big" },
    ok("x".repeat(PREVIEW_CAP))
  );
  assert.equal(w.rawCut, true);
});

test("Bash interrupted reads as stopped by you", () => {
  const w = toolWords(
    { name: "Bash", summary: "sleep 99" },
    bad("[Request interrupted by user for tool use]")
  );
  assert.equal(w.outcome, "stopped");
  assert.equal(w.reason, "You stopped it.");
  assert.equal(sentence(w), "Stopped sleep 99");
  const rejected = toolWords(
    { name: "Bash", summary: "rm -rf x" },
    bad("The user doesn't want to proceed with this tool use.")
  );
  assert.equal(rejected.outcome, "stopped");
  assert.equal(rejected.reason, "You said no to this step.");
});

test("checks: tests and type check with counts", () => {
  const tests = { name: "Bash", summary: "npm test" };
  assert.equal(sentence(toolWords(tests)), "Running the tests");
  const passed = toolWords(tests, ok("# pass 46\n# fail 0"));
  assert.equal(sentence(passed), "Tests passed");
  assert.equal(passed.end, "46 tests");
  const failed = toolWords(tests, bad("Exit code 1\n# pass 45\n# fail 1"));
  assert.equal(sentence(failed), "Tests failed");
  assert.equal(failed.reason, "1 of 46 tests failed.");
  assert.equal(failed.end, "exit 1");

  const tc = { name: "Bash", summary: "npx tsc --noEmit" };
  assert.equal(sentence(toolWords(tc)), "Running the type check");
  assert.equal(sentence(toolWords(tc, ok())), "Type check passed");
  const tcBad = toolWords(tc, bad("Exit code 2\nFound 3 errors in 2 files."));
  assert.equal(tcBad.reason, "3 type errors.");
  const tcLines = toolWords(
    tc,
    bad("a.ts(1,1): error TS2304: x\nb.ts(2,2): error TS2322: y")
  );
  assert.equal(tcLines.reason, "2 type errors.");
  assert.equal(
    sentence(toolWords({ name: "Bash", summary: "npm run build" }, ok())),
    "Build finished"
  );
  assert.equal(
    sentence(toolWords({ name: "Bash", summary: "npm run lint" }, bad("x"))),
    "Lint failed"
  );
});

test("Read: names the file, keeps the path for the tooltip", () => {
  const t = { name: "Read", summary: "src/app/Foo.swift" };
  assert.equal(sentence(toolWords(t)), "Reading Foo.swift");
  const done = toolWords(t, ok("1→import x"));
  assert.equal(sentence(done), "Read Foo.swift");
  assert.equal(done.parts[1].name, "src/app/Foo.swift");
  assert.equal(done.parts[1].code, undefined);
  const failed = toolWords(
    t,
    bad("<tool_use_error>File does not exist.</tool_use_error>")
  );
  assert.equal(sentence(failed), "Couldn't read Foo.swift");
  assert.equal(failed.reason, "File does not exist.");
  assert.equal(failed.text, "Couldn't read Foo.swift. File does not exist");
});

test("Grep and Glob: patterns as code and match counts", () => {
  const g = { name: "Grep", summary: "useSnapshot" };
  assert.equal(sentence(toolWords(g)), "Searching for useSnapshot");
  assert.equal(toolWords(g).parts[1].code, true);
  assert.equal(toolWords(g, ok("Found 3 files\na\nb\nc")).end, "3 files");
  assert.equal(toolWords(g, ok("Found 1 file\na")).end, "1 file");
  assert.equal(toolWords(g, ok("No files found")).end, "no matches");
  assert.equal(toolWords(g, ok("a:1:x\nb:2:y")).end, "2 matches");
  assert.equal(toolWords(g, ok("x".repeat(PREVIEW_CAP))).end, undefined);
  assert.equal(
    sentence(toolWords(g, bad("bad regex"))),
    "Search for useSnapshot failed"
  );

  const glob = { name: "Glob", summary: "**/*.ts" };
  assert.equal(
    sentence(toolWords(glob, ok("a.ts\nb.ts"))),
    "Looked for files like **/*.ts"
  );
  assert.equal(toolWords(glob, ok("a.ts\nb.ts")).end, "2 files");
  assert.equal(toolWords(glob, ok("No files found")).end, "none found");
});

test("matchCount and exitCode parse what they can", () => {
  assert.deepEqual(matchCount("Grep", "Found 12 matches"), {
    n: 12,
    unit: "match",
  });
  assert.deepEqual(matchCount("Glob", ""), { n: 0, unit: "file" });
  assert.equal(exitCode("Exit code 127\nnot found"), 127);
  assert.equal(exitCode("fine"), null);
});

test("Edit, MultiEdit, Write, NotebookEdit: names and line counts", () => {
  const e = { name: "Edit", summary: "lib/Foo.ts" };
  assert.equal(sentence(toolWords(e)), "Editing Foo.ts");
  const done = toolWords(e, ok("updated", { added: 38, removed: 9 }));
  assert.equal(sentence(done), "Edited Foo.ts");
  assert.equal(done.end, "+38 −9");
  assert.equal(done.text, "Edited Foo.ts, 38 lines added, 9 removed");
  assert.equal(done.raw, undefined);
  const failed = toolWords(
    e,
    bad(
      "<tool_use_error>String to replace not found in file.\nString: x</tool_use_error>"
    )
  );
  assert.equal(sentence(failed), "Couldn't edit Foo.ts");
  assert.equal(failed.reason, "String to replace not found in file.");

  assert.equal(
    sentence(toolWords({ name: "MultiEdit", summary: "a/B.ts" }, ok())),
    "Edited B.ts"
  );
  const w = toolWords(
    { name: "Write", summary: "New.ts" },
    ok("", { added: 5, removed: 0 })
  );
  assert.equal(sentence(w), "Wrote New.ts");
  assert.equal(w.end, "+5");
  assert.equal(
    sentence(toolWords({ name: "Write", summary: "New.ts" }, bad("denied"))),
    "Couldn't write New.ts"
  );
  assert.equal(
    sentence(
      toolWords({ name: "NotebookEdit", summary: "nb/Plot.ipynb" }, ok())
    ),
    "Edited notebook Plot.ipynb"
  );
});

test("plan tools, agents and workflows", () => {
  assert.equal(
    sentence(toolWords({ name: "TodoWrite", summary: "" }, ok())),
    "Updated the plan"
  );
  assert.equal(
    sentence(toolWords({ name: "TaskCreate", summary: "x" }, ok())),
    "Updated the plan"
  );
  assert.equal(
    sentence(toolWords({ name: "TaskUpdate", summary: "x" })),
    "Updating the plan"
  );

  const a = { name: "Agent", summary: "Find the auth code" };
  assert.equal(sentence(toolWords(a)), "Sub-agent: Find the auth code");
  assert.equal(toolWords(a, ok("report")).end, "done");
  assert.equal(
    sentence(toolWords(a, bad("boom"))),
    "Sub-agent failed: Find the auth code"
  );
  assert.equal(
    sentence(toolWords({ name: "Task", summary: "Plan" }, ok())),
    "Sub-agent: Plan"
  );
  assert.equal(
    sentence(toolWords({ name: "Workflow", summary: "review" }, ok())),
    "Workflow review"
  );
});

test("web tools", () => {
  const f = {
    name: "WebFetch",
    summary: "https://www.example.com/docs/getting-started/install?x=1",
  };
  assert.equal(
    sentence(toolWords(f)),
    "Opening example.com/docs/getting-started/install"
  );
  assert.equal(
    sentence(toolWords(f, ok("page"))),
    "Read the page at example.com/docs/getting-started/install"
  );
  assert.equal(toolWords(f, ok("page")).parts[1].name, f.summary);
  assert.equal(sentence(toolWords(f, bad("404"))), "Couldn't open example.com");
  assert.equal(shortUrl("https://a.com/" + "x".repeat(60)).length, 40);
  const s = { name: "WebSearch", summary: "tmux resize" };
  assert.equal(
    sentence(toolWords(s, ok())),
    "Searched the web for “tmux resize”"
  );
  assert.equal(sentence(toolWords(s)), "Searching the web for “tmux resize”");
});

test("questions and plans: the person's answer, not a failure", () => {
  const q = {
    name: "AskUserQuestion",
    summary: "Which?",
    ask: { question: "Which layout?", options: [] },
  };
  const w = toolWords(
    q,
    ok(
      'User has answered your questions: "Which layout?"="Tabletop". You can now continue.'
    )
  );
  assert.equal(sentence(w), "Asked you: Which layout?");
  assert.equal(w.end, "You chose Tabletop");
  assert.equal(toolWords(q, ok("odd")).end, undefined);
  assert.equal(toolWords(q, bad("declined")).outcome, "stopped");

  const p = { name: "ExitPlanMode", summary: "Plan" };
  assert.equal(sentence(toolWords(p)), "Shared a plan");
  assert.equal(sentence(toolWords(p, ok())), "You approved the plan");
  const changes = toolWords(p, bad("The user doesn't want to proceed"));
  assert.equal(sentence(changes), "You asked for changes to the plan");
  assert.equal(changes.outcome, "ok");
  // A real error is a failure, not the person asking for changes
  const broke = toolWords(p, bad("Error: tool failed to run"));
  assert.equal(broke.outcome, "failed");
  assert.equal(sentence(broke), "Sharing the plan failed");
  assert.equal(broke.reason, "Tool failed to run.");
});

test("small tools, MCP tools and an unknown tool", () => {
  assert.equal(
    sentence(toolWords({ name: "Skill", summary: "pdf" }, ok())),
    "Used the pdf skill"
  );
  assert.equal(
    sentence(toolWords({ name: "SlashCommand", summary: "/compact" }, ok())),
    "Ran /compact"
  );
  assert.equal(
    sentence(toolWords({ name: "BashOutput", summary: "b1" }, ok())),
    "Checked a background command"
  );
  assert.equal(
    sentence(toolWords({ name: "KillShell", summary: "b1" }, ok())),
    "Stopped a background command"
  );
  assert.equal(
    sentence(toolWords({ name: "KillBash", summary: "b1" }, ok())),
    "Stopped a background command"
  );
  assert.equal(
    sentence(toolWords({ name: "LS", summary: "src/lib" }, ok())),
    "Listed lib"
  );

  const mcp = toolWords(
    { name: "mcp__agent-os__send_message", summary: "hi" },
    ok("sent")
  );
  assert.equal(sentence(mcp), "Used send message (agent-os)");
  assert.equal(mcp.end, "done");
  assert.equal(
    sentence(
      toolWords(
        { name: "mcp__agent-os__send_message", summary: "hi" },
        bad("no")
      )
    ),
    "Send message failed"
  );

  const unknown = toolWords(
    { name: "Frobnicate", summary: "level 3" },
    ok("ok")
  );
  assert.equal(sentence(unknown), "Used Frobnicate level 3");
  assert.equal(unknown.parts[1].quiet, true);
  const unknownBad = toolWords(
    { name: "Frobnicate", summary: "" },
    bad("Error: it broke\nstack")
  );
  assert.equal(sentence(unknownBad), "Frobnicate failed");
  assert.equal(unknownBad.reason, "It broke.");
});

test("failReason: one short sentence", () => {
  assert.equal(failReason(""), "");
  assert.equal(failReason("\n\n  spaced    out  \nmore"), "Spaced out.");
  assert.equal(failReason("Something failed:"), "Something failed.");
  assert.equal(
    failReason("curl: (56) Recv failure: Connection was interrupted"),
    "curl: (56) Recv failure: Connection was interrupted."
  );
  const long = failReason("x".repeat(300));
  assert.equal(long.length, 140);
  assert.ok(long.endsWith("…"));
});

const tool = (id: string, name: string, summary: string): ToolItem => ({
  kind: "tool",
  id,
  name,
  summary,
  ts: "2026-10-29T10:00:00.000Z",
});
const result = (
  toolUseId: string,
  extra: Partial<ResultItem> = {}
): ResultItem => ({
  kind: "result",
  id: `r-${toolUseId}`,
  toolUseId,
  isError: false,
  preview: "",
  ...extra,
});

test("lineCalls and lineWords: grouped card lines", () => {
  const tools = [
    tool("1", "Read", "a/One.ts"),
    tool("2", "Read", "a/Two.ts"),
    tool("3", "Grep", "foo"),
    tool("4", "Edit", "a/One.ts"),
    tool("5", "Edit", "a/One.ts"),
    tool("6", "Bash", "npm test"),
    tool("7", "Bash", "echo hi"),
    tool("8", "Glob", "*.md"),
  ];
  const results = new Map<string, ResultItem>([
    ["1", result("1")],
    ["2", result("2", { isError: true, preview: "File does not exist." })],
    ["3", result("3", { preview: "Found 2 files\nx\ny" })],
    ["4", result("4", { added: 3, removed: 1, patch: ["+a"] })],
    ["5", result("5", { added: 2, removed: 0, patch: ["+b"] })],
    ["6", result("6", { isError: true, preview: "# pass 9\n# fail 2" })],
    ["7", result("7", { preview: "hi" })],
  ]);
  const lines = toolLines(tools, results);
  const calls = lineCalls(tools, results, lines);
  assert.equal(calls.get("1")!.length, 2);
  assert.equal(calls.get("4")!.length, 2);

  const words = lines.map((l) => lineWords(l, calls.get(l.id)));
  assert.equal(sentence(words[0]), "Couldn't read Two.ts (1 of 2 files)");
  assert.equal(words[0].reason, "File does not exist.");
  assert.equal(sentence(words[1]), "Searched for foo");
  assert.equal(words[1].end, "2 files");
  assert.equal(sentence(words[2]), "Edited One.ts");
  assert.equal(words[2].end, "+5 −1");
  assert.equal(sentence(words[3]), "Tests failed");
  assert.equal(words[3].reason, "2 of 11 tests failed.");
  assert.equal(sentence(words[4]), "Ran echo hi");
  assert.equal(words[4].raw, "hi");
  assert.equal(sentence(words[5]), "Looking for files like *.md");
  assert.equal(words[5].outcome, "running");
});

test("lineWords without calls still says something", () => {
  const [line] = toolLines(
    [tool("1", "Grep", "a"), tool("2", "Grep", "b")],
    new Map()
  );
  assert.equal(sentence(lineWords(line)), "Searching 2 patterns");
  const [plan] = toolLines(
    [tool("p", "TodoWrite", "")],
    new Map([["p", result("p")]])
  );
  assert.equal(sentence(lineWords(plan)), "Updated the plan");
});

test("a failure whose output mentions stopping is still a failure", () => {
  const curl = toolWords(
    { name: "Bash", summary: "curl -sS https://x" },
    bad("Exit code 56\ncurl: (56) Recv failure: Connection was interrupted")
  );
  assert.equal(curl.outcome, "failed");
  assert.equal(sentence(curl), "curl -sS https://x failed");
  assert.equal(curl.end, "exit 56");
  const tests = toolWords(
    { name: "Bash", summary: "npm test" },
    bad("Exit code 1\nnot ok 3 - the user denied access is handled")
  );
  assert.equal(tests.outcome, "failed");
  assert.equal(sentence(tests), "Tests failed");
  const rejectedWord = toolWords(
    { name: "Bash", summary: "git push" },
    bad("Exit code 1\n! [rejected] main -> main (fetch first)")
  );
  assert.equal(rejectedWord.outcome, "failed");
});

test("stopped and failed are said once, and the spoken line has no double stops", () => {
  const stopped = toolWords(
    { name: "Bash", summary: "rm -rf build" },
    bad("[Request interrupted by user for tool use]")
  );
  assert.equal(stopped.text, "Stopped rm -rf build. You stopped it");
  const read = toolWords(
    { name: "Read", summary: "a/Foo.ts" },
    bad("[Request interrupted by user for tool use]")
  );
  assert.equal(read.outcome, "stopped");
  assert.equal(read.text, "Couldn't read Foo.ts. Stopped. You stopped it");
  const edit = toolWords(
    { name: "Edit", summary: "a/Foo.ts" },
    bad("<tool_use_error>String to replace not found in file.</tool_use_error>")
  );
  assert.equal(
    edit.text,
    "Couldn't edit Foo.ts. String to replace not found in file"
  );
});

test("an edit that failed once then worked reads as edited", () => {
  const tools = [tool("a", "Edit", "r/Foo.ts"), tool("b", "Edit", "r/Foo.ts")];
  const results = new Map<string, ResultItem>([
    [
      "a",
      result("a", {
        isError: true,
        preview:
          "<tool_use_error>String to replace not found in file.</tool_use_error>",
      }),
    ],
    ["b", result("b", { added: 1, removed: 1, patch: ["-a", "+b"] })],
  ]);
  const lines = toolLines(tools, results);
  assert.equal(lines.length, 1);
  const w = lineWords(lines[0], lineCalls(tools, results, lines).get("a"));
  assert.equal(w.outcome, "ok");
  assert.equal(sentence(w), "Edited Foo.ts after a failed try");
  assert.equal(w.end, "+1 −1");
  assert.equal(w.reason, undefined);

  // The other way round: worked, then the last try failed
  const back = new Map<string, ResultItem>([
    ["a", result("a", { added: 1, removed: 0, patch: ["+a"] })],
    ["b", result("b", { isError: true, preview: "File has been modified." })],
  ]);
  const l2 = toolLines(tools, back);
  const w2 = lineWords(l2[0], lineCalls(tools, back, l2).get("a"));
  assert.equal(w2.outcome, "failed");
  assert.equal(w2.reason, "File has been modified.");
});
