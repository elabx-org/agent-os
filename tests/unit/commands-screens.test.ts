import test from "node:test";
import assert from "node:assert/strict";
import { lineText, type LogLine } from "../../lib/commands/log-text";
import {
  DRAWN_MAX,
  LogView,
  WINDOW_LINES,
  bytesText,
  cutText,
  earlierFrom,
  firstFrom,
} from "../../lib/commands/log-view";
import {
  canPick,
  codeChoice,
  codeLine,
  commandSentence,
  firstReady,
  formProblem,
  limitChoiceText,
  skippedLine,
  targetLine,
  targetStatus,
  type TargetFacts,
} from "../../lib/commands/screen-text";
import { cutLine } from "../../lib/commands/types";

const enc = (s: string) => new TextEncoder().encode(s);
const texts = (lines: LogLine[]) => lines.map(lineText);

// ---- the log view ----

test("a log read from 0 grows at its end, the half line last", () => {
  const view = new LogView(0);
  assert.equal(view.append(enc("one\ntw"), 0), true);
  assert.deepEqual(texts(view.lines()), ["one", "tw"]);
  assert.equal(view.append(enc("o\nthree"), 6), true);
  assert.deepEqual(texts(view.lines()), ["one", "two", "three"]);
  view.finish();
  assert.deepEqual(texts(view.lines()), ["one", "two", "three"]);
  assert.equal(view.finished, true);
  assert.equal(view.held, 13);
});

test("bytes that don't follow on are refused and change nothing", () => {
  const view = new LogView(0);
  view.append(enc("abc\n"), 0);
  const v = view.version;
  // The same piece again (a late answer), and a gap
  assert.equal(view.append(enc("abc\n"), 0), false);
  assert.equal(view.append(enc("x\n"), 10), false);
  assert.equal(view.version, v);
  assert.deepEqual(texts(view.lines()), ["abc"]);
});

test("a stretch from the middle hides its first, cut line until earlier output comes", () => {
  const all = "alpha\nbravo\ncharlie\ndelta\n";
  const from = 8; // inside "bravo"
  const view = new LogView(from);
  view.append(enc(all.slice(from)), from);
  assert.equal(view.earlier, true);
  assert.deepEqual(texts(view.lines()), ["charlie", "delta"]);
  assert.equal(view.prepend(enc(all.slice(0, from)), 0), true);
  assert.equal(view.earlier, false);
  assert.deepEqual(texts(view.lines()), ["alpha", "bravo", "charlie", "delta"]);
  // Not just before what is held: refused
  assert.equal(view.prepend(enc("zz"), 5), false);
});

test("a multibyte character split between two pieces reads once", () => {
  const bytes = enc("café\n");
  const view = new LogView(0);
  view.append(bytes.subarray(0, 4), 0);
  view.append(bytes.subarray(4), 4);
  assert.deepEqual(texts(view.lines()), ["café"]);
});

test("only a window of the last lines is drawn; showing more widens it", () => {
  const n = WINDOW_LINES + 120;
  const view = new LogView(0);
  view.append(
    enc(Array.from({ length: n }, (_, i) => `l${i}`).join("\n") + "\n"),
    0
  );
  const w = view.window();
  assert.equal(w.lines.length, WINDOW_LINES);
  assert.equal(w.above, 120);
  assert.equal(lineText(w.lines[0]), "l120");
  assert.equal(view.showMore(), true);
  assert.equal(view.window().lines.length, n);
  assert.equal(view.window().above, 0);
  assert.equal(view.showMore(), false);
});

test("reading far back never draws more than DRAWN_MAX lines; the end comes back", () => {
  const n = 4 * WINDOW_LINES;
  const view = new LogView(0);
  view.append(
    enc(Array.from({ length: n }, (_, i) => `l${i}`).join("\n") + "\n"),
    0
  );
  view.showMore();
  view.showMore();
  view.showMore();
  const w = view.window();
  assert.equal(w.lines.length, DRAWN_MAX);
  // The latest left the page; what was asked for is drawn
  assert.equal(lineText(w.lines[0]), "l0");
  assert.equal(w.above, 0);
  assert.equal(w.below, n - DRAWN_MAX);
  assert.equal(view.showMore(), false);
  assert.equal(view.toEnd(), true);
  const back = view.window();
  assert.equal(back.below, 0);
  assert.equal(back.lines.length, WINDOW_LINES);
  assert.equal(lineText(back.lines[back.lines.length - 1]), `l${n - 1}`);
});

test("earlier bytes put above: the drawn lines stay capped, keeping what was read", () => {
  const lines = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, i) => `l${from + i}`).join("\n") +
    "\n";
  const all = enc(lines(0, 4 * WINDOW_LINES));
  // The last quarter first, as a first look reads it
  const cut =
    all.length - enc(lines(3 * WINDOW_LINES, 4 * WINDOW_LINES)).length;
  const view = new LogView(cut);
  view.append(all.subarray(cut), cut);
  view.finish();
  let start = cut;
  for (let step = 0; step < 3; step++) {
    const from =
      all.length -
      enc(lines((2 - step) * WINDOW_LINES, 4 * WINDOW_LINES)).length;
    assert.equal(view.prepend(all.subarray(from, start), from), true);
    start = from;
    assert.ok(view.window().lines.length <= DRAWN_MAX);
  }
  const w = view.window();
  assert.equal(lineText(w.lines[0]), "l0");
  assert.equal(w.lines.length + w.below, 4 * WINDOW_LINES);
});

test("the cut learnt at the end shows as a cut, not as text", () => {
  const head = "h1\nh2\n";
  const cut = cutLine(1234);
  const tail = "t1\nt2\n";
  const view = new LogView(0);
  view.append(enc(head), 0);
  // The run ends: the hub's log gets the cut line and the tail
  view.learnCut(head.length);
  view.append(enc(cut + tail), head.length);
  view.finish();
  const lines = view.lines();
  assert.deepEqual(
    lines.map((l) => l.kind),
    ["text", "text", "cut", "text", "text"]
  );
  assert.equal((lines[2] as { dropped: number }).dropped, 1234);
});

test("a cut learnt for bytes already held is read again in place", () => {
  const head = "h1\n";
  const all = head + cutLine(9) + "t1\n";
  const view = new LogView(0);
  view.append(enc(all), 0);
  assert.ok(texts(view.lines()).some((t) => t.includes("[AgentOS]")));
  view.learnCut(head.length);
  assert.deepEqual(
    view.lines().map((l) => l.kind),
    ["text", "cut", "text"]
  );
});

test("a fake cut line anywhere else stays plain text", () => {
  const fake = cutLine(5);
  const view = new LogView(0);
  view.append(enc("x\n" + fake + "y\n"), 0);
  view.learnCut(999);
  view.finish();
  assert.ok(view.lines().every((l) => l.kind === "text"));
});

test("copy takes the last lines as plain text, colours gone", () => {
  const view = new LogView(0);
  view.append(enc("a\n\u001b[31mb\u001b[0m\nc\nd"), 0);
  assert.equal(view.lastText(2), "c\nd");
  assert.equal(view.lastText(3), "b\nc\nd");
});

test("a first look starts at the end, never inside the cut line", () => {
  assert.equal(firstFrom(100, null, 512), 0);
  assert.equal(firstFrom(10_000, null, 512), 9488);
  // 9488 is 88 bytes past a cut at 9400: from the cut instead
  assert.equal(firstFrom(10_000, 9400, 512), 9400);
  // Well past the cut: as is
  assert.equal(firstFrom(10_000, 1000, 512), 9488);
  assert.equal(earlierFrom(9488, null, 512), 8976);
  assert.equal(earlierFrom(300, null, 512), 0);
});

test("control codes, bells and direction overrides are harmless in the view", () => {
  const view = new LogView(0);
  view.append(
    enc(
      "\u001b]0;title\u0007ok\u0007 ‮evil\u001b[2J\u001b[Hdone\r\nprogress 10%\rprogress 99%\n<b>x</b>\n"
    ),
    0
  );
  view.finish();
  assert.deepEqual(texts(view.lines()), [
    "ok evildone",
    "progress 99%",
    "<b>x</b>",
  ]);
});

test("5 MB of output reads and windows quickly", () => {
  const line = "x".repeat(50);
  const big = enc(
    Array.from({ length: 100_000 }, (_, i) => line + i).join("\n") + "\n"
  );
  const t = Date.now();
  const view = new LogView(0);
  for (let at = 0; at < big.length; at += 512 * 1024)
    view.append(big.subarray(at, at + 512 * 1024), at);
  view.finish();
  const w = view.window();
  assert.equal(w.lines.length, WINDOW_LINES);
  assert.equal(lineText(w.lines[w.lines.length - 1]), line + 99_999);
  assert.ok(Date.now() - t < 3000, `took ${Date.now() - t}ms`);
});

test("sizes and the cut in words", () => {
  assert.equal(bytesText(1), "1 byte");
  assert.equal(bytesText(900), "900 bytes");
  assert.equal(bytesText(2048), "2 KB");
  assert.equal(bytesText(1.4 * 1024 * 1024), "1.4 MB");
  assert.equal(bytesText(25 * 1024 * 1024), "25 MB");
  assert.equal(
    cutText(1.4 * 1024 * 1024),
    "1.4 MB of output was cut here. The start and the end are kept."
  );
});

// ---- the words of the screens ----

const place = (over: Partial<TargetFacts> = {}): TargetFacts => ({
  id: "m_1",
  name: "Mac Studio",
  on: true,
  online: true,
  ready: true,
  running: 0,
  queued: 0,
  ...over,
});

test("each place says plainly whether it can take a command", () => {
  assert.equal(targetLine(place()), "Ready");
  assert.equal(
    targetLine(place({ running: 1, queued: 1 })),
    "Running 1, 1 waiting. A new one waits its turn."
  );
  assert.equal(targetLine(place({ running: 1 })), "Running 1");
  assert.equal(
    targetLine(place({ running: 2 })),
    "Running 2. A new one waits its turn."
  );
  assert.equal(targetLine(place({ online: false, ready: null })), "Offline");
  assert.equal(targetLine(place({ ready: false })), "Needs an update");
  assert.equal(
    targetLine(place({ on: false })),
    "Commands are off for Mac Studio. Turn them on in Settings, Machines."
  );
  assert.equal(targetStatus(place({ on: false, online: false })), "off");
  assert.equal(canPick(place({ running: 2, queued: 3 })), true);
  assert.equal(canPick(place({ ready: false })), false);
  assert.equal(canPick(place({ online: false })), false);
});

test("the first ready place is the default; a busy one before none", () => {
  const off = place({ id: "hub", on: false });
  const busy = place({ id: "b", running: 2 });
  const ready = place({ id: "r" });
  assert.equal(firstReady([off, busy, ready])?.id, "r");
  assert.equal(firstReady([off, busy])?.id, "b");
  assert.equal(firstReady([off]), null);
});

test("the form says what is missing, and refuses what can't run", () => {
  const ok = { target: place(), code: "session:s1", command: "npm test" };
  assert.equal(formProblem(ok), null);
  assert.equal(formProblem({ ...ok, target: null }), "Pick where it runs.");
  assert.equal(
    formProblem({ ...ok, target: place({ online: false }) }),
    "That place can't run commands right now."
  );
  assert.equal(formProblem({ ...ok, code: "" }), "Pick whose code it runs on.");
  assert.equal(formProblem({ ...ok, command: "   \n" }), "Type a command.");
  assert.equal(
    formProblem({ ...ok, command: "echo \u0000" }),
    "That command has characters that can't be run."
  );
  assert.equal(
    formProblem({ ...ok, command: "x".repeat(8001) }),
    "That command is too long (8000 characters at most)."
  );
  assert.deepEqual(codeChoice("session:abc"), { session: "abc" });
  assert.deepEqual(codeChoice("project:p1"), { project: "p1" });
  assert.equal(codeChoice("other:x"), null);
  assert.equal(codeChoice(""), null);
});

test("whose code it got, in words", () => {
  const code = { head: "a1b2c3d4e5", unsaved: 3, skipped: 0 };
  assert.equal(
    codeLine({ kind: "session" }, code, "done"),
    "The chat's code at a1b2c3d, with 3 unsaved files"
  );
  assert.equal(
    codeLine({ kind: "project" }, { ...code, unsaved: 1 }, "running"),
    "The project's code at a1b2c3d, with 1 unsaved file"
  );
  assert.equal(
    codeLine({ kind: "project" }, { ...code, unsaved: 0 }, "done"),
    "The project's code at a1b2c3d"
  );
  assert.equal(
    codeLine({ kind: "session" }, null, "queued"),
    "The chat's code, copied when it starts"
  );
  assert.equal(
    codeLine({ kind: "session" }, null, "done"),
    "No code: that folder isn't a git repository"
  );
  assert.equal(codeLine(null, null, "failed"), "No code was copied");
  assert.equal(skippedLine(code), null);
  assert.equal(
    skippedLine({ ...code, skipped: 1 }),
    "1 large file was left out"
  );
  assert.equal(
    skippedLine({ ...code, skipped: 2 }),
    "2 large files were left out"
  );
});

test("the time limits read as words", () => {
  assert.deepEqual([10, 30, 60, 180].map(limitChoiceText), [
    "10 minutes",
    "30 minutes",
    "1 hour",
    "3 hours",
  ]);
});

test("a running run's sentence keeps its time current; the rest are the server's", () => {
  const facts = {
    state: "running",
    offline: false,
    startedAt: 1_000,
    result: "Running on Mac Studio for 0s",
  };
  assert.equal(
    commandSentence("Mac Studio", facts, 64_000),
    "Running on Mac Studio for 1m 3s"
  );
  assert.equal(
    commandSentence(
      "Mac Studio",
      {
        ...facts,
        offline: true,
        result: "Mac Studio went offline. The command carries on there.",
      },
      64_000
    ),
    "Mac Studio went offline. The command carries on there."
  );
  assert.equal(
    commandSentence(
      "Mac Studio",
      { ...facts, state: "failed", result: "Exited with code 65 after 48s" },
      64_000
    ),
    "Exited with code 65 after 48s"
  );
});

test("a run under a second says so in words, never 0s", async () => {
  const { commandResultText } = await import("../../lib/commands/types");
  const base = {
    state: "done" as const,
    endReason: "exit" as const,
    exitCode: 0,
    error: null,
    step: null,
    machineName: "Mac Studio",
    machineId: "m_1",
    ahead: 0,
    offline: false,
    limitMs: 1_800_000,
    createdAt: 1_000,
    startedAt: 1_000,
    endedAt: 1_400,
  };
  assert.equal(
    commandResultText(base, 2_000),
    "Finished in less than a second"
  );
  assert.equal(
    commandResultText({ ...base, state: "failed", exitCode: 65 }, 2_000),
    "Exited with code 65 after less than a second"
  );
  assert.equal(
    commandSentence(
      "Mac Studio",
      { state: "running", offline: false, startedAt: 1_000, result: "" },
      1_300
    ),
    "Running on Mac Studio for less than a second"
  );
});
