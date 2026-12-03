// The driving lock (lib/sim/drive.ts): every rule, the timers and the words.
import test from "node:test";
import assert from "node:assert/strict";
import {
  CHAT_IDLE_MS,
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
    "Claude is driving · from Unraid chat 'Closed layout toolbar'"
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
