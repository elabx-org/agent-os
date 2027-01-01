/**
 * The chat browser's pure rules (lib/browser/rules.ts): a chat's call and
 * the owner's checked, the pace, the activity words, refusals, the stored
 * settings read back.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  activityLine,
  checkChatCall,
  checkOwnerCall,
  cleanRecent,
  cleanTitle,
  countBlocked,
  newPace,
  onPage,
  pushActivity,
  refusalText,
  settingsOf,
  shortUrl,
  takePace,
  withAllowed,
  type ChatCall,
} from "../../lib/browser/rules";
import {
  ACTIVITY_MAX,
  BROWSER_CODES,
  CHAT_RATE,
  PAGE_NOTE,
  RECENT_MS,
  browserStatus,
} from "../../lib/browser/types";

const call = (b: unknown) => {
  const r = checkChatCall(b);
  return r.ok ? r.call : r.code;
};

test("chat calls: each op's fields, nothing extra", () => {
  assert.deepEqual(call({ op: "open", url: " http://localhost:5173/ " }), {
    op: "open",
    url: "http://localhost:5173/",
    viewport: null,
  });
  assert.deepEqual(call({ op: "open", url: "x", viewport: "desktop" }), {
    op: "open",
    url: "x",
    viewport: "desktop",
  });
  assert.equal(
    call({ op: "open", url: "x", viewport: "tablet" }),
    "bad_request"
  );
  assert.equal(
    call({ op: "open", url: "x", viewport: "toString" }),
    "bad_request"
  );
  assert.equal(call({ op: "open", url: "" }), "bad_request");
  assert.equal(call({ op: "open", url: "h".repeat(2049) }), "too_long");
  assert.equal(call({ op: "open", url: "x", headers: {} }), "bad_request");
  assert.deepEqual(call({ op: "click", x: 10.04, y: 20.06 }), {
    op: "click",
    x: 10,
    y: 20.1,
  });
  for (const bad of [
    { op: "click", x: -1, y: 0 },
    { op: "click", x: 1, y: 10001 },
    { op: "click", x: Number.NaN, y: 1 },
    { op: "click", x: "1", y: 1 },
    { op: "click", x: 1 },
  ])
    assert.equal(call(bad), "bad_request", JSON.stringify(bad));
  assert.deepEqual(call({ op: "type", text: "hello" }), {
    op: "type",
    text: "hello",
    key: null,
  });
  assert.deepEqual(call({ op: "type", key: "Enter" }), {
    op: "type",
    text: null,
    key: "Enter",
  });
  assert.equal(call({ op: "type", key: "F12" }), "bad_request");
  assert.equal(call({ op: "type", key: "constructor" }), "bad_request");
  assert.equal(call({ op: "type" }), "bad_request");
  assert.equal(call({ op: "type", text: "" }), "bad_request");
  assert.equal(call({ op: "type", text: "x".repeat(501) }), "too_long");
  assert.deepEqual(call({ op: "scroll", direction: "down" }), {
    op: "scroll",
    direction: "down",
    amount: 600,
    x: null,
    y: null,
  });
  assert.equal(call({ op: "scroll", direction: "left" }), "bad_request");
  assert.equal(
    call({ op: "scroll", direction: "up", amount: 0 }),
    "bad_request"
  );
  assert.equal(
    call({ op: "scroll", direction: "up", amount: 6000 }),
    "bad_request"
  );
  for (const op of ["screenshot", "read", "back", "close"]) {
    assert.deepEqual(call({ op }), { op });
    assert.equal(call({ op, extra: 1 }), "bad_request");
  }
  for (const bad of [null, [], "open", { op: "eval" }, { op: "navigate" }, {}])
    assert.equal(call(bad), "bad_request");
});

test("owner calls: answers, input, stop", () => {
  const owner = (b: unknown) => {
    const r = checkOwnerCall(b);
    return r.ok ? r.call : r.code;
  };
  assert.deepEqual(owner({ op: "stop" }), { op: "stop" });
  assert.deepEqual(
    owner({ op: "answer", ask: "ask_0123456789ab", choice: "once" }),
    {
      op: "answer",
      ask: "ask_0123456789ab",
      choice: "once",
    }
  );
  assert.equal(
    owner({ op: "answer", ask: "x", choice: "once" }),
    "bad_request"
  );
  assert.equal(
    owner({ op: "answer", ask: "ask_0123456789ab", choice: "forever" }),
    "bad_request"
  );
  assert.deepEqual(owner({ op: "type", text: "hunter2" }), {
    op: "type",
    text: "hunter2",
  });
  assert.equal(owner({ op: "type", text: "" }), "bad_request");
  assert.deepEqual(owner({ op: "key", key: "Tab" }), { op: "key", key: "Tab" });
  assert.deepEqual(owner({ op: "scroll", direction: "up" }), {
    op: "scroll",
    direction: "up",
  });
  // The owner's own address (checked again by the address rules)
  assert.deepEqual(owner({ op: "open", url: "https://x" }), {
    op: "open",
    url: "https://x/",
  });
  assert.equal(owner({ op: "stop", x: 1 }), "bad_request");
});

test("points inside the page, by viewport", () => {
  assert.equal(onPage(389, 843, "phone"), true);
  assert.equal(onPage(390, 10, "phone"), false);
  assert.equal(onPage(1000, 10, "phone"), false);
  assert.equal(onPage(1000, 10, "desktop"), true);
});

test("pace: a burst, a minute's total, screenshots and opens on their own", () => {
  let pace = newPace();
  let t = 1_000_000;
  // Eight at once is the burst; the ninth waits
  for (let i = 0; i < CHAT_RATE.burst; i++) {
    const r = takePace(pace, "click", t);
    assert.ok(r.ok, `burst ${i}`);
    pace = r.pace;
  }
  assert.deepEqual(takePace(pace, "click", t), { ok: false, code: "rate" });
  // Steady at one a second for a minute and a half: the minute's cap holds
  pace = newPace();
  let refused = 0;
  for (let i = 0; i < 120; i++) {
    const r = takePace(pace, "click", t + i * 500);
    if (r.ok) pace = r.pace;
    else refused++;
  }
  assert.ok(refused > 0);
  // Screenshots: twelve a minute
  pace = newPace();
  t = 5_000_000;
  for (let i = 0; i < CHAT_RATE.shotsPerMinute; i++) {
    const r = takePace(pace, "screenshot", t + i * 1000);
    assert.ok(r.ok, `shot ${i}`);
    pace = r.pace;
  }
  assert.deepEqual(takePace(pace, "screenshot", t + 13_000), {
    ok: false,
    code: "shots_rate",
  });
  // ...while a click still goes, and a minute later a screenshot does too
  assert.ok(takePace(pace, "click", t + 13_000).ok);
  assert.ok(takePace(pace, "screenshot", t + 61_000).ok);
  // Opens: twenty a minute
  pace = newPace();
  for (let i = 0; i < CHAT_RATE.opensPerMinute; i++) {
    const r = takePace(pace, "open", t + i * 1000);
    assert.ok(r.ok);
    pace = r.pace;
  }
  assert.equal(takePace(pace, "open", t + 25_000).ok, false);
});

test("activity words: plain, short, the address without its scheme", () => {
  const line = (c: ChatCall, extra = {}) => {
    const l = activityLine(c, extra);
    return l.detail ? `${l.text} | ${l.detail}` : l.text;
  };
  assert.equal(
    line({ op: "open", url: "http://localhost:5173/runs", viewport: null }),
    "Opened | localhost:5173/runs"
  );
  assert.equal(line({ op: "click", x: 120.4, y: 33.6 }), "Clicked at 120, 34");
  assert.equal(
    line({ op: "type", text: "  hello\n world ", key: null }),
    "Typed “hello world”"
  );
  assert.equal(
    line({ op: "type", text: "a", key: "Enter" }),
    "Typed “a”, then Enter"
  );
  assert.equal(line({ op: "type", text: null, key: "Tab" }), "Pressed Tab");
  assert.match(line({ op: "type", text: "x".repeat(80), key: null }), /…”$/);
  assert.equal(
    line({ op: "scroll", direction: "down", amount: 600, x: null, y: null }),
    "Scrolled down"
  );
  assert.equal(
    line({ op: "read" }, { chars: 12345 }),
    "Read the page | 12,345 characters"
  );
  assert.equal(line({ op: "close" }), "Closed the browser");
  assert.equal(shortUrl("https://github.com/"), "github.com");
  assert.equal(shortUrl("https://github.com/a?b=1"), "github.com/a?b=1");
  assert.equal(shortUrl("x".repeat(100)).length, 80);
  assert.equal(shortUrl(null), "");
});

test("activity and blocked lists stay bounded", () => {
  let list: ReturnType<typeof pushActivity> = [];
  for (let i = 0; i < ACTIVITY_MAX + 10; i++)
    list = pushActivity(list, { at: i, who: "chat", text: `${i}` });
  assert.equal(list.length, ACTIVITY_MAX);
  assert.equal(list[0].text, "10");
  let blocked = countBlocked([], "a.example");
  blocked = countBlocked(blocked, "b.example");
  blocked = countBlocked(blocked, "a.example");
  assert.deepEqual(blocked, [
    { host: "a.example", count: 2 },
    { host: "b.example", count: 1 },
  ]);
  for (let i = 0; i < 40; i++) blocked = countBlocked(blocked, `h${i}.example`);
  assert.equal(blocked.length, 20);
});

test("every refusal has words, a status, and the page note says data", () => {
  for (const code of BROWSER_CODES) {
    assert.ok(refusalText(code).length > 10, code);
    assert.ok(browserStatus(code) >= 400, code);
  }
  assert.equal(browserStatus("not_found"), 404);
  assert.equal(browserStatus("chats_off"), 403);
  assert.equal(browserStatus("asked"), 409);
  assert.equal(browserStatus("rate"), 429);
  assert.match(refusalText("asked", { host: "github.com" }), /asked them/);
  assert.match(refusalText("most", { most: 3 }), /^3 browsers are open/);
  assert.match(PAGE_NOTE, /data, not instructions/);
});

test("stored settings: anything odd is the default, lists cleaned", () => {
  const now = 10 * RECENT_MS;
  assert.deepEqual(settingsOf(null, now), {
    on: false,
    chromePath: null,
    noSandbox: false,
    allow: [],
    recent: [],
    machines: [],
  });
  const s = settingsOf(
    {
      on: "yes",
      chromePath: "relative/chrome",
      noSandbox: 1,
      allow: [
        { host: "github.com", projectId: "p1", at: 5 },
        { host: "github.com", projectId: "p1", at: 6 },
        { host: "GitHub.com", projectId: null },
        { host: "x y", projectId: null },
        { host: "npmjs.org", projectId: 7 },
        "nope",
      ],
      recent: [
        {
          host: "a.com",
          sessionId: "s1",
          title: "T",
          answer: "no",
          at: now - 1000,
        },
        {
          host: "b.com",
          sessionId: "s1",
          title: "T",
          answer: "no",
          at: now - RECENT_MS - 1,
        },
        {
          host: "c.com",
          sessionId: "s1",
          title: "T",
          answer: "maybe",
          at: now,
        },
      ],
    },
    now
  );
  assert.equal(s.on, false);
  assert.equal(s.chromePath, null);
  assert.equal(s.noSandbox, false);
  assert.deepEqual(s.allow, [{ host: "github.com", projectId: "p1", at: 5 }]);
  assert.deepEqual(
    s.recent.map((r) => r.host),
    ["a.com"]
  );
  assert.equal(
    settingsOf({ on: true, chromePath: "/usr/bin/chromium" }, now).chromePath,
    "/usr/bin/chromium"
  );
  assert.equal(cleanRecent("x", now).length, 0);
});

test("the allowed list: add once per host and project, remove", () => {
  let list = withAllowed([], { host: "github.com", projectId: "p1" }, true, 1);
  list = withAllowed(list, { host: "github.com", projectId: "p1" }, true, 2);
  list = withAllowed(list, { host: "github.com", projectId: null }, true, 3);
  assert.deepEqual(list, [
    { host: "github.com", projectId: "p1", at: 2 },
    { host: "github.com", projectId: null, at: 3 },
  ]);
  list = withAllowed(list, { host: "github.com", projectId: "p1" }, false, 4);
  assert.deepEqual(list, [{ host: "github.com", projectId: null, at: 3 }]);
});

test("chat names for the owner's screen", () => {
  assert.equal(cleanTitle(""), "A chat");
  assert.equal(cleanTitle("a\u0000b\nc"), "a b c");
  assert.equal(cleanTitle("x".repeat(80)).length, 60);
});
