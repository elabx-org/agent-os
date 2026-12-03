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

// ---------- step 4: a chat's lines ----------

const chatOf = {
  session: "s_toolbar",
  title: "Toolbar fix",
  hub: "Unraid",
};
const chatLine = (o: Partial<UsageLine>): UsageLine => ({
  at: 0,
  device: U1,
  name: "iPhone Air",
  who: "chat",
  client: null,
  via: "link",
  kind: "tap",
  n: 1,
  chat: chatOf,
  ...o,
});

test("a chat's use reads as one line in plain words", () => {
  const t0 = 1_000_000;
  const lines = [
    chatLine({ at: t0, kind: "start" }),
    chatLine({
      at: t0 + 5000,
      kind: "install",
      run: "cmd_1a2b3c4d5e6f",
      app: "FeatherBuilder",
      bundle: "com.example.Feather",
    }),
    chatLine({ at: t0 + 60_000, kind: "tap", n: 10 }),
    chatLine({ at: t0 + 60_000, kind: "screenshot", n: 2 }),
    chatLine({ at: t0 + 120_000, kind: "tap", n: 4 }),
    chatLine({ at: t0 + 120_000, kind: "screenshot", n: 1 }),
    chatLine({ at: t0 + 125_000, kind: "hold", seconds: 125 }),
  ];
  assert.deepEqual(usageViews(lines), [
    {
      text: "Toolbar fix: started iPhone Air, installed FeatherBuilder from run cmd_1a2b3c4d5e6f, 14 taps, 3 screenshots, 2 min",
      at: t0 + 125_000,
    },
  ]);
});

test("a chat's use that ran out of unwatched time, or was turned off, says so", () => {
  const t0 = 2_000_000;
  const out = usageViews([
    chatLine({ at: t0, kind: "tap", n: 3 }),
    chatLine({
      at: t0 + 600_000,
      kind: "hold",
      seconds: 600,
      why: "unwatched",
    }),
  ]);
  assert.equal(
    out[0].text,
    "Toolbar fix: 3 taps, 10 min, stopped after 10 minutes with nobody watching"
  );
  const off = usageViews([
    chatLine({ at: t0, kind: "tap", n: 1 }),
    chatLine({ at: t0 + 30_000, kind: "hold", seconds: 30, why: "off" }),
  ]);
  assert.equal(
    off[0].text,
    "Toolbar fix: 1 tap, 1 min, stopped when chats were turned off"
  );
});

test("only the last hold says how a chat's use ended", () => {
  const t0 = 3_000_000;
  const out = usageViews([
    chatLine({ at: t0, kind: "tap", n: 2 }),
    chatLine({ at: t0 + 67_000, kind: "hold", seconds: 67, why: "off" }),
    chatLine({ at: t0 + 120_000, kind: "tap", n: 6 }),
    chatLine({ at: t0 + 172_000, kind: "hold", seconds: 52 }),
  ]);
  assert.equal(out[0].text, "Toolbar fix: 8 taps, 2 min");
  const again = usageViews([
    chatLine({ at: t0, kind: "tap", n: 2 }),
    chatLine({ at: t0 + 67_000, kind: "hold", seconds: 67 }),
    chatLine({ at: t0 + 120_000, kind: "tap", n: 1 }),
    chatLine({ at: t0 + 130_000, kind: "hold", seconds: 10, why: "off" }),
  ]);
  assert.equal(
    again[0].text,
    "Toolbar fix: 3 taps, 1 min, stopped when chats were turned off"
  );
});

test("an opened app reads by its name, never its bundle id when a name is known", () => {
  const t0 = 4_000_000;
  const named = usageViews([
    chatLine({
      at: t0,
      kind: "launch",
      bundle: "com.example.Feather",
      app: "Feather",
    }),
  ]);
  assert.equal(named[0].text, "Toolbar fix: opened Feather");
  // an older line with only the bundle: the install in the same use names it
  const fromInstall = usageViews([
    chatLine({
      at: t0,
      kind: "install",
      run: "cmd_1a2b3c4d5e6f",
      app: "Feather",
      bundle: "com.example.Feather",
    }),
    chatLine({ at: t0 + 1000, kind: "launch", bundle: "com.example.Feather" }),
  ]);
  assert.equal(
    fromInstall[0].text,
    "Toolbar fix: installed Feather from run cmd_1a2b3c4d5e6f, opened Feather"
  );
});

test("chats and the owner: separate views, newest first; owner views unchanged", () => {
  const owner: UsageLine[] = [
    { at: 1000, ...base, who: "owner", kind: "open", n: 1 },
    { at: 2000, ...base, who: "owner", kind: "tap", n: 3 },
    {
      at: 3000,
      ...base,
      who: "owner",
      kind: "watch",
      n: 1,
      seconds: 120,
      quality: "Sharp",
    },
  ];
  const ownerOnly = usageViews(owner);
  const mixed = usageViews([
    ...owner,
    chatLine({ at: 4000, kind: "type", n: 1, chars: 12 }),
    chatLine({ at: 4100, kind: "button", n: 1 }),
    chatLine({
      at: 4200,
      kind: "launch",
      bundle: "com.example.Feather",
      chat: { ...chatOf, session: "s_other", title: "Other chat" },
    }),
  ]);
  assert.deepEqual(mixed, [
    { text: "Other chat: opened com.example.Feather", at: 4200 },
    {
      text: "Toolbar fix: 12 characters typed, 1 button press",
      at: 4100,
    },
    ...ownerOnly,
  ]);
  assert.deepEqual(ownerOnly, [
    { text: "You, from the phone · 2 min · Sharp", at: 3000 },
    { text: "3 taps", at: 2000 },
  ]);
  // two uses of the same chat 10 minutes apart are two lines
  const apart = usageViews([
    chatLine({ at: 0, kind: "tap" }),
    chatLine({ at: 10 * 60_000 + 1, kind: "swipe" }),
  ]);
  assert.deepEqual(
    apart.map((v) => v.text),
    ["Toolbar fix: 1 swipe", "Toolbar fix: 1 tap"]
  );
});

test("a chat's counter writes chat lines with no text", () => {
  const lines: UsageLine[] = [];
  const c = new UsageCounter((l) => lines.push(l), {
    device: U1,
    name: "iPhone Air",
    client: null,
    via: "link",
    who: "chat",
    chat: chatOf,
  });
  c.add("type", 1, 9);
  c.flush(5);
  assert.deepEqual(lines, [
    {
      at: 5,
      device: U1,
      name: "iPhone Air",
      client: null,
      via: "link",
      who: "chat",
      chat: chatOf,
      kind: "type",
      n: 1,
      chars: 9,
    },
  ]);
});
