// The simulator's usage log (lib/sim/usage.ts): grouped, no typed text, trimmed.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  USAGE_KEEP_BYTES,
  USAGE_KEEP_MS,
  UsageCounter,
  appendUsage,
  readUsage,
  trimLines,
  usageViews,
  type UsageLine,
} from "../../lib/sim/usage";

const U1 = "A27E077A-EB5C-4588-99A7-0567DA63FCEB";
const base = {
  device: U1,
  name: "iPhone 17 Pro",
  client: "phone" as const,
  via: "link" as const,
};

test("a viewer's input is counted and written as one line per kind; text never", () => {
  const lines: UsageLine[] = [];
  const c = new UsageCounter((l) => lines.push(l), { ...base });
  c.add("tap");
  c.add("tap");
  c.add("type", 1, 12);
  c.add("type", 1, 3);
  c.flush(1000);
  c.flush(2000);
  assert.deepEqual(lines, [
    { at: 1000, ...base, who: "owner", kind: "tap", n: 2 },
    { at: 1000, ...base, who: "owner", kind: "type", n: 2, chars: 15 },
  ]);
  assert.ok(!JSON.stringify(lines).includes("secret"));
});

test("Settings' recent use reads in plain words, newest first", () => {
  const t = 1_000_000;
  const lines: UsageLine[] = [
    { at: t, ...base, who: "owner", kind: "start", n: 1 },
    { at: t + 1000, ...base, who: "owner", kind: "tap", n: 6 },
    { at: t + 2000, ...base, who: "owner", kind: "screenshot", n: 2 },
    { at: t + 3000, ...base, who: "owner", kind: "type", n: 2, chars: 1 },
    {
      at: t + 240_000,
      ...base,
      who: "owner",
      kind: "watch",
      n: 1,
      seconds: 240,
      quality: "Data saver",
    },
  ];
  assert.deepEqual(
    usageViews(lines).map((v) => v.text),
    [
      "You, from the phone · 4 min · Data saver",
      "6 taps, 1 character typed, 2 screenshots",
      "Started iPhone 17 Pro",
    ]
  );
  assert.equal(usageViews(lines, 1).length, 1);
});

test("the file is 0600, read back, and trimmed past 1 MB", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sim-usage-"));
  const now = Date.now();
  appendUsage(dir, { at: now, ...base, who: "owner", kind: "tap", n: 1 });
  assert.equal(fs.statSync(path.join(dir, "usage.jsonl")).mode & 0o777, 0o600);
  assert.equal(readUsage(dir).length, 1);
  const big = {
    at: now,
    ...base,
    who: "owner" as const,
    kind: "watch" as const,
    n: 1,
    quality: "x".repeat(900),
  };
  for (let i = 0; i < 1200; i++) appendUsage(dir, big);
  const size = fs.statSync(path.join(dir, "usage.jsonl")).size;
  assert.ok(size <= 1024 * 1024 + 1000, String(size));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("trimming keeps the last 30 days, then the newest 750 KB", () => {
  const now = 10 * USAGE_KEEP_MS;
  const old = JSON.stringify({ at: now - USAGE_KEEP_MS - 1, kind: "tap" });
  const fresh = (i: number) =>
    JSON.stringify({ at: now - i, kind: "tap", pad: "x".repeat(1000) });
  const lines = [
    old,
    "garbage",
    ...Array.from({ length: 1000 }, (_, i) => fresh(1000 - i)),
  ];
  const kept = trimLines(lines, now);
  assert.ok(!kept.includes(old));
  assert.ok(!kept.includes("garbage"));
  assert.equal(kept[kept.length - 1], lines[lines.length - 1]);
  assert.ok(kept.join("\n").length <= USAGE_KEEP_BYTES);
});
