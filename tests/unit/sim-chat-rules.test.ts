// A chat's use of a simulator, the pure rules (lib/sim/chat-rules.ts).
import test from "node:test";
import assert from "node:assert/strict";
import {
  ChatLimiter,
  UnwatchedBudget,
  cleanName,
  cleanTitle,
  imageKind,
  isAppPath,
  parseChatArgs,
  pointsOf,
  shotLongSide,
  swipeSpec,
  tapSpec,
  toNorm,
} from "../../lib/sim/chat-rules";
import {
  APP_PATH_RE,
  BUNDLE_ID_RE,
  CHAT_UNWATCHED_MAX_MS,
  CHAT_UNWATCHED_RESET_MS,
  isBundleId,
} from "../../lib/sim/chat-types";

const SHA = "a".repeat(64);

test("limits: 4 actions a second, then 90 a minute, each with its wait", () => {
  const l = new ChatLimiter();
  for (let i = 0; i < 4; i++) {
    assert.deepEqual(l.check("action", 1000), { ok: true });
    l.take("action", 1000);
  }
  assert.deepEqual(l.check("action", 1000), { code: "rate", retryS: 1 });
  assert.deepEqual(l.check("action", 1250), { ok: true });
  const m = new ChatLimiter();
  let at = 0;
  for (let i = 0; i < 90; i++) {
    at += 300;
    assert.equal("ok" in m.check("action", at), true, `action ${i}`);
    m.take("action", at);
  }
  const r = m.check("action", at + 300);
  assert.equal("code" in r && r.code, "rate");
  // the first of the 90 was at 300: it falls out at 60.3 s
  assert.equal(
    "retryS" in r && r.retryS,
    Math.ceil((60_300 - (at + 300)) / 1000)
  );
});

test("limits: 600 characters a minute, 12 screenshots a minute", () => {
  const l = new ChatLimiter();
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(l.check("type", i * 1000, 200), { ok: true });
    l.take("type", i * 1000, 200);
  }
  const t = l.check("type", 3000, 1);
  assert.equal("code" in t && t.code, "rate");
  assert.equal("retryS" in t && t.retryS, 57);
  const s = new ChatLimiter();
  for (let i = 0; i < 12; i++) {
    assert.deepEqual(s.check("shot", i), { ok: true });
    s.take("shot", i);
  }
  assert.deepEqual(s.check("shot", 30_000), {
    code: "shots_rate",
    retryS: 30,
  });
  assert.deepEqual(s.check("shot", 60_000), { ok: true });
});

test("limits: 6 installs and 10 starts an hour, in minutes", () => {
  const l = new ChatLimiter();
  for (let i = 0; i < 6; i++) l.take("install", i * 1000);
  const r = l.check("install", 10 * 60_000);
  assert.equal("code" in r && r.code, "installs_rate");
  assert.equal("minutes" in r && r.minutes, 50);
  for (let i = 0; i < 10; i++) l.take("start", 0);
  const s = l.check("start", 59 * 60_000 + 30_000);
  assert.equal("code" in s && s.code, "starts_rate");
  assert.equal("minutes" in s && s.minutes, 1);
  assert.deepEqual(l.check("start", 3600_000), { ok: true });
});

test("the call's fields: required, unknown, ranges and hostile input", () => {
  assert.deepEqual(parseChatArgs("list", {}, "hub"), { args: {} });
  assert.deepEqual(parseChatArgs("list", { extra: 1 }, "hub"), {
    code: "bad_request",
  });
  assert.deepEqual(
    parseChatArgs("tap", { device: "iPhone Air", x: 1, y: 2 }, "hub"),
    {
      args: { device: "iPhone Air", x: 1, y: 2 },
    }
  );
  assert.deepEqual(
    parseChatArgs("tap", { device: "d", x: 1.26, y: 2.04 }, "hub"),
    { args: { device: "d", x: 1.3, y: 2 } }
  );
  for (const bad of [
    { device: "d", x: 1 },
    { device: "d", x: -1, y: 2 },
    { device: "d", x: "1", y: 2 },
    { device: "d", x: Infinity, y: 2 },
    { device: "d", x: 10001, y: 2 },
    { device: "", x: 1, y: 2 },
    { device: "a\nb", x: 1, y: 2 },
    { device: "x".repeat(121), x: 1, y: 2 },
    { device: "d", x: 1, y: 2, __proto__x: 1 },
    { device: { $ne: 1 }, x: 1, y: 2 },
    [1, 2],
    null,
    "tap",
  ])
    assert.deepEqual(
      parseChatArgs("tap", bad, "hub"),
      { code: "bad_request" },
      JSON.stringify(bad)
    );
  assert.deepEqual(
    parseChatArgs(
      "swipe",
      { device: "d", x: 1, y: 2, toX: 3, toY: 4, durationMs: 2001 },
      "hub"
    ),
    { code: "bad_request" }
  );
  assert.deepEqual(
    parseChatArgs("button", { device: "d", button: "siri" }, "hub"),
    { code: "bad_request" }
  );
  // text: 200 characters, the US layout
  assert.deepEqual(
    parseChatArgs("type", { device: "d", text: "x".repeat(201) }, "hub"),
    {
      code: "too_long",
    }
  );
  assert.deepEqual(
    parseChatArgs("type", { device: "d", text: "héllo" }, "hub"),
    {
      code: "unmappable",
    }
  );
  assert.deepEqual(
    parseChatArgs("type", { device: "d", text: "a\u0000b" }, "hub"),
    {
      code: "unmappable",
    }
  );
  assert.equal(
    "args" in
      parseChatArgs(
        "type",
        { device: "d", text: "Hello, world! $(rm -rf ~)" },
        "hub"
      ),
    true,
    "shell pieces are only text to type"
  );
  // open: the bundle id
  assert.deepEqual(
    parseChatArgs("open", { device: "d", bundleId: "-x.y" }, "hub"),
    {
      code: "bad_bundle",
    }
  );
  // install: run on the hub, the checked item on the Mac, never a path from a chat
  assert.deepEqual(
    parseChatArgs("install", { device: "d", run: "cmd_1a2b3c4d5e6f" }, "hub"),
    { args: { device: "d", run: "cmd_1a2b3c4d5e6f" } }
  );
  assert.deepEqual(
    parseChatArgs(
      "install",
      { device: "d", run: "cmd_1a2b3c4d5e6f", path: "/tmp/x.app" },
      "hub"
    ),
    { code: "bad_request" }
  );
  assert.deepEqual(
    parseChatArgs("install", { device: "d", run: "../x" }, "hub"),
    {
      code: "bad_request",
    }
  );
  const item = {
    run: "cmd_1a2b3c4d5e6f",
    n: 0,
    sha256: SHA,
    path: "build/Feather.app",
  };
  assert.deepEqual(
    parseChatArgs("install", { device: "d", install: item }, "hub"),
    { code: "bad_request" },
    "a chat can't send the checked item"
  );
  assert.deepEqual(
    parseChatArgs("install", { device: "d", install: item }, "mac"),
    {
      args: { device: "d", install: item },
    }
  );
  for (const path of [
    "/abs/X.app",
    "../X.app",
    "a/../X.app",
    "X.ipa",
    "a//X.app",
    "a\\X.app",
    "./X.app",
  ])
    assert.deepEqual(
      parseChatArgs(
        "install",
        { device: "d", install: { ...item, path } },
        "mac"
      ),
      { code: "bad_request" },
      path
    );
  assert.deepEqual(
    parseChatArgs(
      "install",
      { device: "d", install: { ...item, n: 5 } },
      "mac"
    ),
    { code: "bad_request" }
  );
  assert.deepEqual(
    parseChatArgs(
      "install",
      { device: "d", install: { ...item, extra: 1 } },
      "mac"
    ),
    { code: "bad_request" }
  );
});

test("bundle ids", () => {
  for (const ok of ["com.example.App", "a-b.c", "com.Example.my-app2"])
    assert.equal(isBundleId(ok), true, ok);
  for (const bad of [
    "-x.y",
    "com..x",
    "single",
    "a b.c",
    "a;b.c",
    "a.b;rm -rf",
    "a.b\n",
    "a.b/../c",
    "x." + "a".repeat(152),
    `a.${"b.".repeat(30)}c`,
    42,
  ])
    assert.equal(isBundleId(bad), false, String(bad));
  assert.equal(BUNDLE_ID_RE.test("a." + "b".repeat(63)), true);
});

test("app paths", () => {
  assert.equal(isAppPath("build/Feather.app"), true);
  assert.equal(
    isAppPath("Build Products/Debug-iphonesimulator/My App (2).app"),
    true
  );
  assert.equal(isAppPath("Feather.app"), true);
  for (const bad of [
    "Feather",
    "Feather.app/",
    "/x/F.app",
    "x/../F.app",
    "F.app\0",
    ".app",
  ])
    assert.equal(isAppPath(bad), false, bad);
  assert.equal(APP_PATH_RE.test("a/b.app"), true);
});

test("titles and names: no controls, no bidi, capped", () => {
  assert.equal(cleanTitle("  Toolbar‮ fix\n\tnow "), "Toolbar fix now");
  assert.equal(cleanTitle("x".repeat(80)), `${"x".repeat(59)}…`);
  assert.equal(cleanTitle("x".repeat(60)), "x".repeat(60));
  // a long name is cut at a word, never in the middle of one
  assert.equal(
    cleanTitle(
      "Fix the closed layout toolbar so it sits above the fold on every Duo posture"
    ),
    "Fix the closed layout toolbar so it sits above the fold on…"
  );
  assert.equal(cleanTitle(""), "A chat");
  assert.equal(cleanTitle("‏⁦"), "A chat");
  assert.equal(cleanTitle(null), "A chat");
  assert.equal(cleanName("<b>Feather</b>\u0007"), "<b>Feather</b>");
});

test("points: to the helper's numbers, the edges, off the screen", () => {
  const pts = pointsOf({ width: 1260, height: 2736, scale: 3 });
  assert.deepEqual(pts, { w: 420, h: 912, scale: 3 });
  assert.deepEqual(pointsOf({ width: 1260, height: 2736, scale: null }).w, 420);
  assert.deepEqual(toNorm(0, 0, pts), { x: 0, y: 0 });
  assert.deepEqual(toNorm(210, 456, pts), { x: 32768, y: 32768 });
  assert.deepEqual(toNorm(419.9, 911.9, pts), { x: 65519, y: 65528 });
  assert.equal(toNorm(420, 1, pts), null);
  assert.equal(toNorm(1, 912, pts), null);
  assert.deepEqual(tapSpec({ x: 5, y: 6 }), {
    x1: 5,
    y1: 6,
    x2: 5,
    y2: 6,
    durationMs: 80,
    steps: 2,
  });
  assert.deepEqual(swipeSpec({ x: 1, y: 2 }, { x: 3, y: 4 }, 2000), {
    x1: 1,
    y1: 2,
    x2: 3,
    y2: 4,
    durationMs: 2000,
    steps: 118,
  });
  assert.equal(swipeSpec({ x: 1, y: 2 }, { x: 3, y: 4 }).steps, 18);
  assert.equal(shotLongSide(pts), 912);
  assert.equal(shotLongSide({ w: 10, h: 20 }), 160);
});

test("pictures by their first bytes", () => {
  assert.equal(
    imageKind(
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])
    ),
    "png"
  );
  assert.equal(imageKind(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), "jpeg");
  assert.equal(imageKind(new TextEncoder().encode("<svg onload=x>")), null);
});

test("holding the screen with nobody watching: 10 minutes, reset when watched or after an hour", () => {
  const b = new UnwatchedBudget();
  const HOLD = 60_000;
  let at = 0;
  b.note(at, true, false, HOLD);
  while (b.usedMs < CHAT_UNWATCHED_MAX_MS) {
    assert.deepEqual(b.check(at), { ok: true });
    at += 30_000;
    b.note(at, true, false, HOLD);
  }
  assert.deepEqual(b.check(at), { code: "unwatched", minutes: 60 });
  assert.deepEqual(b.check(at + 30 * 60_000), {
    code: "unwatched",
    minutes: 30,
  });
  assert.deepEqual(b.check(at + CHAT_UNWATCHED_RESET_MS), { ok: true });
  // a long gap counts no more than the hold
  const g = new UnwatchedBudget();
  g.note(0, true, false, HOLD);
  g.note(3600_000, true, false, HOLD);
  assert.equal(g.usedMs, HOLD);
  // the owner watching resets it
  g.usedMs = CHAT_UNWATCHED_MAX_MS;
  assert.equal("code" in g.check(3600_000), true);
  g.note(3600_001, true, true, HOLD);
  assert.deepEqual(g.check(3600_002), { ok: true });
});

test("a budget is forgettable only when it holds nothing", () => {
  const b = new UnwatchedBudget();
  assert.equal(b.forgettable(0), true, "new");
  b.note(0, true, false, 60_000);
  b.note(30_000, true, false, 60_000);
  assert.equal(b.forgettable(30_000), false, "time used");
  assert.equal(
    b.forgettable(30_000 + CHAT_UNWATCHED_RESET_MS),
    true,
    "idle an hour"
  );
  b.usedMs = CHAT_UNWATCHED_MAX_MS;
  assert.equal("code" in b.check(40_000), true);
  assert.equal(
    b.forgettable(40_000 + CHAT_UNWATCHED_RESET_MS - 1),
    false,
    "blocked"
  );
  assert.equal(
    b.forgettable(40_000 + CHAT_UNWATCHED_RESET_MS),
    true,
    "block over"
  );
});

test("lists: 30 a minute from one chat", () => {
  const l = new ChatLimiter();
  for (let i = 0; i < 30; i++) {
    assert.deepEqual(l.check("list", i), { ok: true });
    l.take("list", i);
  }
  const r = l.check("list", 30);
  assert.equal("code" in r && r.code, "rate");
  assert.deepEqual(l.check("list", 60_000), { ok: true });
  // lists don't use up taps
  assert.deepEqual(l.check("action", 31), { ok: true });
});
