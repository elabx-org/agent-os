import test from "node:test";
import assert from "node:assert/strict";
import {
  LogParser,
  clipLine,
  lineText,
  parseLog,
  tailLines,
  type LogLine,
} from "../../lib/commands/log-text";
import { cutLine } from "../../lib/commands/types";

const enc = (s: string) => new TextEncoder().encode(s);
const texts = (lines: LogLine[]) => lines.map(lineText);

test("colour codes become tones; other codes go", () => {
  const lines = parseLog(
    enc(
      "\u001b[31mred\u001b[0m plain \u001b[1;32mbold green\u001b[22m\u001b[39m x\n"
    )
  );
  assert.equal(lines.length, 1);
  const line = lines[0] as Extract<LogLine, { kind: "text" }>;
  assert.deepEqual(line.spans, [
    { text: "red", tone: "red", bold: false },
    { text: " plain ", tone: null, bold: false },
    { text: "bold green", tone: "green", bold: true },
    { text: " x", tone: null, bold: false },
  ]);
  const bright = parseLog(
    enc("\u001b[91ma\u001b[2mb\u001b[0m\u001b[90mc\n")
  )[0] as Extract<LogLine, { kind: "text" }>;
  assert.deepEqual(
    bright.spans.map((s) => [s.text, s.tone]),
    [
      ["ab", "red"],
      ["c", "dim"],
    ]
  );
  // 256 and true colour are read past, not shown, and nothing after breaks
  const rich = parseLog(
    enc("\u001b[38;2;255;0;0ma\u001b[48;5;196mb\u001b[0;33mc\n")
  )[0] as Extract<LogLine, { kind: "text" }>;
  assert.deepEqual(rich.spans, [
    { text: "ab", tone: null, bold: false },
    { text: "c", tone: "yellow", bold: false },
  ]);
});

test("cursor moves, titles and links are stripped", () => {
  assert.deepEqual(
    texts(
      parseLog(
        enc(
          "a\u001b[2K\u001b[1A\u001b[?25lb\u001b]0;evil title\u0007c\u001b]8;;https://x.example\u001b\\link\u001b]8;;\u001b\\d\n"
        )
      )
    ),
    ["abclinkd"]
  );
  // C1 CSI and string terminators
  assert.deepEqual(texts(parseLog(enc("a\u009b31mb\n"))), ["ab"]);
  // A lone ESC at the end goes
  assert.deepEqual(texts(parseLog(enc("x\u001b"))), ["x"]);
  assert.deepEqual(texts(parseLog(enc("a\u001b(Bb\u001b=c\n"))), ["abc"]);
});

test("BEL, BS and other controls go; tabs stay; carriage return overwrites", () => {
  assert.deepEqual(texts(parseLog(enc("a\u0007b\bc\u0000d\u007fe\tf\n"))), [
    "abcde\tf",
  ]);
  assert.deepEqual(texts(parseLog(enc("10%\r50%\r100%\ndone\r\n"))), [
    "100%",
    "done",
  ]);
  // A carriage return then a newline keeps the line
  assert.deepEqual(texts(parseLog(enc("keep\r\n"))), ["keep"]);
});

test("direction overrides go", () => {
  assert.deepEqual(texts(parseLog(enc("a‮b‪c⁦d⁩e\n"))), ["abcde"]);
});

test("UTF-8: bad bytes become U+FFFD and a split character reads once", () => {
  assert.deepEqual(texts(parseLog(new Uint8Array([0x61, 0xff, 0x62, 0x0a]))), [
    "a�b",
  ]);
  const bytes = enc("é€😀\n");
  for (let cut = 1; cut < bytes.length; cut++) {
    const p = new LogParser();
    const lines = [
      ...p.push(bytes.subarray(0, cut)),
      ...p.push(bytes.subarray(cut)),
      ...p.end(),
    ];
    assert.deepEqual(texts(lines), ["é€😀"], `cut at ${cut}`);
  }
  // An escape sequence split between chunks
  const p = new LogParser();
  const lines = [
    ...p.push(enc("a\u001b[3")),
    ...p.push(enc("1mb\u001b]0;t")),
    ...p.push(enc("itle\u0007c\n")),
  ];
  assert.deepEqual(texts(lines), ["abc"]);
  assert.equal(
    (lines[0] as Extract<LogLine, { kind: "text" }>).spans[1].tone,
    "red"
  );
});

test("a 1 MB line is read and clipped for display", () => {
  const lines = parseLog(enc("y".repeat(1024 * 1024) + "\n"));
  assert.equal(lines.length, 1);
  const clip = clipLine(lines[0] as Extract<LogLine, { kind: "text" }>, 2000);
  assert.equal(clip.spans[0].text.length, 2000);
  assert.equal(clip.more, 1024 * 1024 - 2000);
});

test("the cut shows only at the offset the report gave", () => {
  const head = "first\nsecond partial";
  const tail = "end of it\nlast\n";
  const log = enc(head + cutLine(1234) + tail);
  const cutAt = enc(head).length;
  const lines = parseLog(log, { cutAt });
  assert.deepEqual(
    lines.map((l) => (l.kind === "cut" ? `CUT ${l.dropped}` : lineText(l))),
    ["first", "second partial", "CUT 1234", "end of it", "last"]
  );
  // The same text elsewhere (the command printed it) is only text
  const fake = parseLog(log, { cutAt: null });
  assert.ok(fake.every((l) => l.kind === "text"));
  assert.ok(texts(fake).some((t) => t.startsWith("[AgentOS] 1234 bytes")));
  // Byte by byte, the cut is still found once
  const p = new LogParser(0, cutAt);
  const out: LogLine[] = [];
  for (let i = 0; i < log.length; i++)
    out.push(...p.push(log.subarray(i, i + 1)));
  out.push(...p.end());
  assert.deepEqual(
    out.map((l) => (l.kind === "cut" ? `CUT ${l.dropped}` : lineText(l))),
    ["first", "second partial", "CUT 1234", "end of it", "last"]
  );
  // A cutAt that points at ordinary text: no cut, nothing lost
  const wrong = parseLog(enc("abcdef\n".repeat(40)), { cutAt: 7 });
  assert.equal(wrong.length, 40);
  assert.ok(wrong.every((l) => l.kind === "text"));
});

test("reading from the middle of a log", () => {
  const p = new LogParser(100, 120);
  const lines = [
    ...p.push(enc("0123456789abcdefghij" + cutLine(9) + "z\n")),
    ...p.end(),
  ];
  assert.deepEqual(
    lines.map((l) => (l.kind === "cut" ? "CUT" : lineText(l))),
    ["0123456789abcdefghij", "CUT", "z"]
  );
  assert.equal(p.offset, 100 + 20 + cutLine(9).length + 2);
});

test("partial shows the line still being written", () => {
  const p = new LogParser();
  assert.deepEqual(texts(p.push(enc("a\nhalf"))), ["a"]);
  assert.equal(lineText(p.partial()!), "half");
  assert.deepEqual(texts(p.push(enc(" more\n"))), ["half more"]);
  assert.equal(p.partial(), null);
});

test("tailLines: the last lines, bounded and plain", () => {
  const log = enc(
    Array.from({ length: 500 }, (_, i) => `\u001b[32mline ${i}\u001b[0m`).join(
      "\n"
    ) + "\n"
  );
  const t = tailLines(log, { n: 60, maxChars: 16 * 1024 });
  assert.equal(t.lines.length, 60);
  assert.equal(t.lines[59], "line 499");
  assert.equal(t.lines[0], "line 440");
  assert.equal(t.clipped, true);
  const small = tailLines(log, { n: 200, maxChars: 100 });
  assert.ok(small.lines.join("\n").length <= 100);
  assert.equal(small.lines[small.lines.length - 1], "line 499");
  // From the middle: the first, partial line is left out
  const mid = tailLines(enc("tial line\nwhole\n"), {
    n: 10,
    maxChars: 1000,
    start: 50,
  });
  assert.deepEqual(mid.lines, ["whole"]);
  const long = tailLines(enc("z".repeat(5000) + "\n"), {
    n: 5,
    maxChars: 16000,
  });
  assert.ok(long.lines[0].length < 2100);
});

test("5 MB parses quickly", () => {
  const chunk = enc(
    ("x".repeat(50) + " \u001b[31mERR\u001b[0m 12345\n").repeat(1000)
  );
  const p = new LogParser();
  const began = Date.now();
  let count = 0;
  for (let total = 0; total < 5 * 1024 * 1024; total += chunk.length) {
    count += p.push(chunk).length;
  }
  count += p.end().length;
  const took = Date.now() - began;
  assert.ok(count > 70_000);
  assert.ok(took < 1500, `took ${took}ms`);
});
