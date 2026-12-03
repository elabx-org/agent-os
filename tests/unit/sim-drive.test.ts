// The driving lock (lib/sim/drive.ts): every rule, the timers and the words.
import test from "node:test";
import assert from "node:assert/strict";
import {
  CHAT_IDLE_MS,
  CHAT_WAIT_MS,
  LAST_CHAT_SHOW_MS,
  OWNER_HOLD_MS,
  OWNER_TYPED_MS,
  chatLook,
  retryS,
  OWNER_GONE_MS,
  OWNER_IDLE_MS,
  driverView,
  initialDrive,
  nextDeadline,
  step,
  type DriveEvent,
  type DriveState,
} from "../../lib/sim/drive";

const own = (
  viewerId: string,
  input: "down" | "move" | "up" | "key" | "text" | "button",
  at = 1,
  client: "phone" | "desktop" | "duo" | "mac" = "desktop"
): DriveEvent => ({
  t: "ownerInput",
  viewerId,
  client,
  input,
  at,
});
const chat = (sessionId: string, at = 1, canDrive = true): DriveEvent => ({
  t: "chatInput",
  sessionId,
  title: "Closed layout toolbar",
  hubName: "Unraid",
  canDrive,
  at,
});

function run(events: DriveEvent[], s: DriveState = initialDrive()) {
  const out = [];
  for (const e of events) {
    const d = step(s, e);
    out.push(d);
    s = d.state;
  }
  return { s, out };
}

test("1: no one driving, the owner's first input wins and is forwarded", () => {
  const { s, out } = run([own("A", "down")]);
  assert.equal(out[0].forward, true);
  assert.equal(out[0].changed, true);
  assert.deepEqual(s.driver, {
    kind: "owner",
    viewerId: "A",
    client: "desktop",
    since: 1,
  });
  assert.deepEqual(s.gesture, { viewerId: "A" });
  // a move or an up alone isn't a first input
  assert.equal(run([own("A", "move")]).out[0].forward, false);
  assert.equal(run([own("A", "up")]).s.driver.kind, "none");
});

test("2: the driver's own input is forwarded; down and up open and close the gesture", () => {
  const { s, out } = run([
    own("A", "down"),
    own("A", "move"),
    own("A", "up"),
    own("A", "key"),
  ]);
  assert.deepEqual(
    out.map((d) => d.forward),
    [true, true, true, true]
  );
  assert.equal(s.gesture, null);
});

test("3: another of the owner's devices: ignored mid-gesture, then it drives", () => {
  const { s, out } = run([
    own("A", "down"),
    own("B", "down", 2, "phone"),
    own("B", "move", 3, "phone"),
    own("A", "up", 4),
    own("B", "down", 5, "phone"),
  ]);
  assert.deepEqual(
    out.map((d) => d.forward),
    [true, false, false, true, true]
  );
  assert.equal(out[4].changed, true);
  assert.equal(s.driver.kind === "owner" && s.driver.viewerId, "B");
  // a key from B with no gesture moves driving too
  const k = run([own("A", "down"), own("A", "up"), own("B", "key", 3)]);
  assert.equal(k.out[2].forward, true);
  assert.equal(k.s.driver.kind === "owner" && k.s.driver.viewerId, "B");
});

test("4: the owner's touch takes over from a chat and presses nothing, down to its up", () => {
  const { s, out } = run([
    chat("S"),
    own("A", "down", 2),
    own("A", "move", 3),
    own("A", "up", 4),
    own("A", "down", 5),
  ]);
  assert.equal(out[0].forward, true);
  assert.equal(out[1].cancelInput, true);
  assert.equal(out[1].forward, false);
  assert.equal(out[1].changed, true);
  assert.equal(out[2].forward, false);
  assert.equal(out[3].forward, false);
  assert.equal(out[4].forward, true, "the next touch is forwarded");
  assert.equal(s.swallow, null);
  // a key takes over too, without a swallow
  const k = run([chat("S"), own("A", "key", 2)]);
  assert.equal(k.out[1].cancelInput, true);
  assert.equal(k.out[1].forward, false);
  assert.equal(k.s.swallow, null);
});

test("5-7: chats are refused while the owner drives, one chat at a time, only when allowed", () => {
  assert.equal(
    run([own("A", "key"), chat("S")]).out[1].refuse,
    "owner_driving"
  );
  assert.equal(run([chat("S", 1, false)]).out[0].refuse, "not_allowed");
  const r = run([chat("S"), chat("S", 5), chat("T", 6)]);
  assert.equal(r.out[1].forward, true);
  assert.equal(r.out[2].refuse, "busy_other_chat");
  assert.equal(r.s.driver.kind === "chat" && r.s.driver.lastInput, 5);
});

test("8-9: handback, the switch off and a chat ending", () => {
  assert.equal(
    run([own("A", "key"), { t: "ownerHandback", viewerId: "A", at: 2 }]).s
      .driver.kind,
    "none"
  );
  const off = run([chat("S"), { t: "driveSwitchOff" }]);
  assert.equal(off.s.driver.kind, "none");
  assert.equal(off.out[1].cancelInput, true);
  const ended = run([chat("S"), { t: "chatEnded", sessionId: "S" }]);
  assert.equal(ended.out[1].cancelInput, true);
  assert.equal(ended.s.driver.kind, "none");
  const other = run([chat("S"), { t: "chatEnded", sessionId: "T" }]);
  assert.equal(other.s.driver.kind, "chat");
});

test("10: the owner's lock ends 60 s after the last viewer, or 10 min idle unless a chat waits", () => {
  let r = run([
    own("A", "key", 0),
    { t: "ownerViewers", count: 1, at: 0 },
    { t: "ownerViewers", count: 0, at: 100 },
  ]);
  assert.equal(nextDeadline(r.s), 100 + OWNER_GONE_MS);
  assert.equal(
    step(r.s, { t: "tick", at: 100 + OWNER_GONE_MS - 1 }).state.driver.kind,
    "owner"
  );
  assert.equal(
    step(r.s, { t: "tick", at: 100 + OWNER_GONE_MS }).state.driver.kind,
    "none"
  );
  r = run([own("A", "key", 0), { t: "ownerViewers", count: 1, at: 0 }]);
  assert.equal(
    step(r.s, { t: "tick", at: OWNER_IDLE_MS }).state.driver.kind,
    "none"
  );
  r = run([
    own("A", "key", 0),
    { t: "ownerViewers", count: 1, at: 0 },
    { t: "chatWait", sessionId: "S", waiting: true },
  ]);
  assert.equal(
    step(r.s, { t: "tick", at: OWNER_IDLE_MS * 10 }).state.driver.kind,
    "owner"
  );
  assert.equal(nextDeadline(r.s), null);
  assert.equal(driverView(r.s, "A").label, "You are driving · Claude waits");
  // a viewer back in time keeps it
  r = run([
    own("A", "key", 0),
    { t: "ownerViewers", count: 0, at: 10 },
    { t: "ownerViewers", count: 1, at: 20 },
  ]);
  assert.equal(
    step(r.s, { t: "tick", at: 10 + OWNER_GONE_MS }).state.driver.kind,
    "owner"
  );
});

test("10: a chat's lock ends 60 s after its last input", () => {
  const r = run([chat("S", 0)]);
  assert.equal(nextDeadline(r.s), CHAT_IDLE_MS);
  const d = step(r.s, { t: "tick", at: CHAT_IDLE_MS });
  assert.equal(d.state.driver.kind, "none");
  assert.equal(d.cancelInput, true);
  assert.equal(nextDeadline(initialDrive()), null);
});

test("the bar's words for each viewer and each client", () => {
  const none = driverView(initialDrive(), "A");
  assert.deepEqual(none, {
    kind: "none",
    you: false,
    label: "No one is driving",
    hint: "Touch the picture to drive",
  });
  for (const [client, label] of [
    ["phone", "You are driving on your phone"],
    ["duo", "You are driving on your iPhone Duo"],
    ["desktop", "You are driving in another window"],
    ["mac", "You are driving in the Mac app"],
  ] as const) {
    const s = run([own("A", "key", 1, client)]).s;
    assert.deepEqual(driverView(s, "B"), {
      kind: "owner",
      you: false,
      label,
      hint: "Touch the picture to drive here",
    });
    assert.deepEqual(driverView(s, "A"), {
      kind: "owner",
      you: true,
      label: "You are driving",
      hint: null,
    });
  }
  assert.equal(
    driverView(run([chat("S")]).s, "A").label,
    "Closed layout toolbar is driving"
  );
});

test("the driving viewer closing ends its drive: no bar names a window that is gone", () => {
  const { s, out } = run([
    own("M", "down", 1, "mac"),
    own("M", "key", 2, "mac"),
    { t: "ownerViewerGone", viewerId: "M", at: 3 },
  ]);
  assert.equal(s.driver.kind, "none");
  assert.equal(s.gesture, null);
  assert.equal(out[2].changed, true);
  assert.equal(driverView(s, "P").label, "No one is driving");
  // another viewer closing changes nothing
  const other = run([
    own("A", "key", 1),
    { t: "ownerViewerGone", viewerId: "B", at: 2 },
  ]);
  assert.equal(other.s.driver.kind, "owner");
  assert.equal(other.out[1].changed, false);
  // a chat's drive isn't the owner's viewer
  const c = run([chat("s1"), { t: "ownerViewerGone", viewerId: "A", at: 2 }]);
  assert.equal(c.s.driver.kind, "chat");
});

// ---------- step 4: chats drive, the owner always wins ----------

test("owner-only events never touch the chat fields and give the same words", () => {
  const { s } = run([
    own("A", "down", 1),
    own("A", "up", 2),
    own("B", "button", 3, "phone"),
    { t: "ownerViewers", count: 2, at: 3 },
    { t: "ownerHandback", viewerId: "B", at: 4 },
  ]);
  assert.deepEqual(s.chatWaiting, []);
  assert.deepEqual(s.waitTitles, {});
  assert.equal(s.lastOwnerType, 0);
  assert.equal(driverView(s, "A").act, undefined);
  const o = run([own("A", "key", 1)]).s;
  assert.deepEqual(driverView(o, "A"), {
    kind: "owner",
    you: true,
    label: "You are driving",
    hint: null,
  });
});

test("a chat is held off for 15 s after any owner input, unless the owner hands back", () => {
  // the owner drove, then their window closed: the hold still applies
  const base = run([
    own("A", "down", 1000),
    own("A", "up", 1100),
    { t: "ownerViewerGone", viewerId: "A", at: 1200 },
  ]).s;
  assert.equal(base.driver.kind, "none");
  const held = step(base, chat("S", 1100 + OWNER_HOLD_MS - 1));
  assert.equal(held.refuse, "owner_hold");
  assert.equal(held.forward, false);
  assert.equal(retryS(base, "owner_hold", 1100 + OWNER_HOLD_MS - 1), 1);
  assert.equal(retryS(base, "owner_hold", 1100), 15);
  const free = step(base, chat("S", 1100 + OWNER_HOLD_MS));
  assert.equal(free.refuse, null);
  assert.equal(free.state.driver.kind, "chat");
  // a hand back ends the hold at once
  const back = run([
    own("A", "key", 1000),
    { t: "ownerHandback", viewerId: "A", at: 1500 },
    chat("S", 1600),
  ]);
  assert.equal(back.out[2].refuse, null);
  assert.equal(back.s.driver.kind, "chat");
  // while the owner holds the lock: owner_driving, retry 30 s
  const lock = run([own("A", "key", 1000), chat("S", 99_000)]);
  assert.equal(lock.out[1].refuse, "owner_driving");
  assert.equal(retryS(lock.s, "owner_driving", 99_000), 30);
});

test("the owner's touch on a chat's drive: cancelled, the chat waits by name, Hand back shown", () => {
  const r = run([chat("S", 1000), own("A", "down", 2000)]);
  assert.equal(r.out[1].cancelInput, true);
  assert.equal(r.out[1].forward, false);
  assert.deepEqual(r.s.chatWaiting, ["S"]);
  assert.deepEqual(r.s.waitTitles.S, {
    title: "Closed layout toolbar",
    at: 2000,
  });
  assert.deepEqual(driverView(r.s, "A"), {
    kind: "owner",
    you: true,
    label: "You are driving · Closed layout toolbar waits",
    hint: null,
    act: "give",
  });
  // another of the owner's viewers sees the usual words, no button
  assert.equal(driverView(r.s, "B").act, undefined);
  // the chat is refused while the owner drives, then after the hand back
  // the chat drives again and stops waiting
  const after = run(
    [
      chat("S", 2500),
      { t: "ownerHandback", viewerId: "A", at: 3000 },
      chat("S", 3100),
    ],
    r.s
  );
  assert.equal(after.out[0].refuse, "owner_driving");
  assert.equal(after.out[2].refuse, null);
  assert.deepEqual(after.s.chatWaiting, []);
  assert.deepEqual(after.s.waitTitles, {});
});

test("a key or typed text from the owner takes over too and marks the typing time", () => {
  const r = run([chat("S", 1000), own("A", "text", 2000)]);
  assert.equal(r.out[1].cancelInput, true);
  assert.equal(r.s.lastOwnerType, 2000);
  assert.equal(run([own("A", "button", 5)]).s.lastOwnerType, 0);
  assert.equal(run([own("A", "key", 5)]).s.lastOwnerType, 5);
});

test("Take over: from a chat, from nobody, and not while another viewer's finger is down", () => {
  const take = (at: number): DriveEvent => ({
    t: "ownerTake",
    viewerId: "A",
    client: "phone",
    at,
  });
  const c = run([chat("S", 1000), take(1500)]);
  assert.equal(c.out[1].cancelInput, true);
  assert.equal(c.out[1].forward, false);
  assert.equal(c.out[1].changed, true);
  assert.equal(c.s.swallow, null);
  assert.equal(c.s.driver.kind === "owner" && c.s.driver.viewerId, "A");
  assert.deepEqual(c.s.chatWaiting, ["S"]);
  assert.equal(c.s.lastOwnerInput, 1500);
  // the chat's next call within the hold is refused
  assert.equal(step(c.s, chat("S", 1600)).refuse, "owner_driving");
  const n = run([take(10)]);
  assert.equal(n.s.driver.kind, "owner");
  const g = run([own("B", "down", 5), take(6)]);
  assert.equal(g.s.driver.kind === "owner" && g.s.driver.viewerId, "B");
  assert.equal(g.out[1].changed, false);
});

test("chatLook: the owner drives, the 15 s hold, the 30 s typed hold that survives a hand back, typing still going in", () => {
  assert.deepEqual(chatLook(initialDrive(), 5, false), { ok: true });
  const driving = run([own("A", "down", 1000)]).s;
  assert.deepEqual(chatLook(driving, 2000, false), {
    refuse: "owner_driving",
    retryS: 30,
  });
  const gone = run([
    own("A", "down", 1000),
    own("A", "up", 1000),
    { t: "ownerViewerGone", viewerId: "A", at: 1000 },
  ]).s;
  assert.deepEqual(chatLook(gone, 1000 + OWNER_HOLD_MS - 2000, false), {
    refuse: "owner_hold",
    retryS: 2,
  });
  assert.deepEqual(chatLook(gone, 1000 + OWNER_HOLD_MS, false), { ok: true });
  const typed = run([
    own("A", "text", 1000),
    { t: "ownerHandback", viewerId: "A", at: 1200 },
  ]).s;
  assert.deepEqual(chatLook(typed, 1300, false), {
    refuse: "owner_hold",
    retryS: 30,
  });
  assert.deepEqual(chatLook(typed, 1000 + OWNER_TYPED_MS, false), {
    ok: true,
  });
  assert.deepEqual(chatLook(initialDrive(), 5, true), {
    refuse: "owner_hold",
    retryS: 5,
  });
});

test("waiters run out after 120 s, and the deadline says when", () => {
  const r = run([chat("S", 1000), own("A", "key", 2000)]);
  assert.equal(nextDeadline(r.s), 2000 + CHAT_WAIT_MS);
  const d = step(r.s, { t: "tick", at: 2000 + CHAT_WAIT_MS });
  assert.deepEqual(d.state.chatWaiting, []);
  assert.deepEqual(d.state.waitTitles, {});
  assert.equal(d.state.driver.kind, "owner");
  // then the owner's 10 minute idle rule is back
  assert.equal(nextDeadline(d.state), Math.max(2000, 2000) + 10 * 60_000);
  // a wait renewed by a refused call
  const w = step(r.s, {
    t: "chatWait",
    sessionId: "S",
    waiting: true,
    title: "Closed layout toolbar",
    at: 50_000,
  }).state;
  assert.equal(nextDeadline(w), 50_000 + CHAT_WAIT_MS);
  // a waiter with no time never runs out (the earlier event shape)
  const old = step(initialDrive(), {
    t: "chatWait",
    sessionId: "T",
    waiting: true,
  }).state;
  assert.equal(nextDeadline(old), null);
});

test("between two chats: the first keeps it until it is idle for 60 s", () => {
  const r = run([chat("S", 1000), chat("T", 21_000)]);
  assert.equal(r.out[1].refuse, "busy_other_chat");
  assert.equal(retryS(r.s, "busy_other_chat", 21_000), 40);
  const later = step(r.s, { t: "tick", at: 1000 + CHAT_IDLE_MS });
  assert.equal(later.state.driver.kind, "none");
  const t = step(later.state, chat("T", 1000 + CHAT_IDLE_MS));
  assert.equal(t.refuse, null);
  assert.equal(t.state.driver.kind === "chat" && t.state.driver.sessionId, "T");
});

test("the chat's bar: its name drives, from a chat on the hub, with Take over", () => {
  const long = "x".repeat(90);
  const s = run([
    {
      t: "chatInput",
      sessionId: "S",
      title: long,
      hubName: "Unraid",
      canDrive: true,
      at: 1,
    },
  ]).s;
  assert.deepEqual(driverView(s, "A"), {
    kind: "chat",
    you: false,
    label: `${"x".repeat(60)} is driving`,
    hint: "From a chat on Unraid",
    act: "take",
  });
  assert.deepEqual(driverView(run([chat("S")]).s, "B"), {
    kind: "chat",
    you: false,
    label: "Closed layout toolbar is driving",
    hint: "From a chat on Unraid",
    act: "take",
  });
});

test("after a chat's drive ends, the bar says which chat stopped and why, for a while", () => {
  const none = {
    kind: "none",
    you: false,
    label: "No one is driving",
  } as const;
  // Idle: the drive ends on a tick
  const idle = run([chat("S", 1), { t: "tick", at: 1 + CHAT_IDLE_MS }]).s;
  assert.deepEqual(driverView(idle, "A"), {
    ...none,
    hint: "Closed layout toolbar stopped driving",
  });
  // The note goes after a while, and the tick knows when
  assert.equal(nextDeadline(idle), 1 + CHAT_IDLE_MS + LAST_CHAT_SHOW_MS);
  const later = step(idle, {
    t: "tick",
    at: 1 + CHAT_IDLE_MS + LAST_CHAT_SHOW_MS,
  });
  assert.equal(later.changed, true);
  assert.deepEqual(driverView(later.state, "A"), {
    ...none,
    hint: "Touch the picture to drive",
  });
  // The owner's touch or a chat driving again ends the note
  const touched = step(idle, own("A", "down", 2 + CHAT_IDLE_MS));
  assert.equal(touched.state.lastChat, null);
  assert.equal(step(idle, chat("T", 3 + CHAT_IDLE_MS)).state.lastChat, null);
  // Out of unwatched time, even while only looking
  const out = run([
    {
      t: "chatEnded",
      sessionId: "S",
      why: "unwatched",
      title: "Toolbar fix",
      at: 5,
    },
  ]);
  assert.equal(out.out[0].changed, true);
  assert.deepEqual(driverView(out.s, "A"), {
    ...none,
    hint: "Toolbar fix stopped after 10 minutes with nobody watching",
  });
  // Chats turned off while one drives
  const off = run([chat("S", 1), { t: "driveSwitchOff", at: 2 }]).s;
  assert.deepEqual(driverView(off, "A"), {
    ...none,
    hint: "Closed layout toolbar stopped: chats were turned off",
  });
  // Without a time (as before), nothing new is noted
  const plain = run([chat("S"), { t: "chatEnded", sessionId: "S" }]).s;
  assert.deepEqual(driverView(plain, "A"), {
    ...none,
    hint: "Touch the picture to drive",
  });
});

test("owner-only sequences never carry a chat note", () => {
  const s = run([
    own("A", "down", 1),
    own("A", "up", 2),
    { t: "ownerHandback", viewerId: "A", at: 3 },
    { t: "tick", at: 3 + OWNER_IDLE_MS },
  ]).s;
  assert.equal(s.lastChat ?? null, null);
  assert.equal(driverView(s, "A").hint, "Touch the picture to drive");
});
