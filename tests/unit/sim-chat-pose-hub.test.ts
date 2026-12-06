// The hub's side of a chat's pose, rotate and list (lib/sim/chat-hub.ts):
// the fields checked before the link, a Mac from before them refused, the
// size in the answer, and the list's held_by and never_used.
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  chatWords,
  heldBy,
  hubChatCall,
  readDone,
  readList,
  resetChatHub,
  type ChatHubDeps,
  type MacReply,
} from "../../lib/sim/chat-hub";
import { parseChatArgs } from "../../lib/sim/chat-rules";
import { CAP_SIM_POSE } from "../../lib/link/sim-word";

const UDID = "A27E077A-EB5C-4588-99A7-0567DA63FCEB";
const UDID2 = "B27E077A-EB5C-4588-99A7-0567DA63FCEB";
const MAC = {
  id: "m_0123456789ab",
  name: "Mac Studio",
  agents: 1,
  commands: 1,
};

const json = (status: number, v: unknown): MacReply => ({
  status,
  headers: { "content-type": "application/json" },
  body: Buffer.from(JSON.stringify(v)),
});

function deps(o: Partial<ChatHubDeps> & { reply?: MacReply } = {}) {
  const calls: { op: string; body: Record<string, unknown> }[] = [];
  const d: ChatHubDeps = {
    now: () => 1_000_000,
    hubName: () => "Unraid",
    sessionName: () => "Duo check",
    findMachine: (w) => (w.toLowerCase() === "mac studio" ? MAC : null),
    presence: () => "online",
    hasCap: () => true,
    commandsOn: () => true,
    chatsAllowed: () => true,
    run: () => null,
    // The owner gave this chat the iPhone Duo
    gate: () => ({ ok: true, udid: UDID, name: "iPhone Duo" }),
    call: async (_m, op, body) => {
      calls.push({ op, body: JSON.parse(body.toString()) });
      return (
        o.reply ??
        json(200, {
          ok: true,
          device: { udid: UDID, name: "iPhone Duo" },
          points: { w: 820, h: 1180 },
        })
      );
    },
    ...o,
  };
  return { d, calls };
}

beforeEach(() => resetChatHub());

test("pose and rotate fields: only the fixed values; nothing else passes", () => {
  for (const pose of ["closed", "book", "open"])
    assert.deepEqual(parseChatArgs("pose", { device: "d", pose }, "hub"), {
      args: { device: "d", pose },
    });
  for (const direction of ["left", "right"])
    assert.deepEqual(
      parseChatArgs("rotate", { device: "d", direction }, "mac"),
      { args: { device: "d", direction } }
    );
  const bad = { code: "bad_request" };
  for (const body of [
    { device: "d" },
    { device: "d", pose: "half" },
    { device: "d", pose: "Open" },
    { device: "d", pose: 7 },
    { device: "d", pose: "open", x: 1 },
    { device: "d", pose: "open", direction: "left" },
    { device: "d", pose: "open", button: "pose-open" },
  ])
    assert.deepEqual(
      parseChatArgs("pose", body, "hub"),
      bad,
      JSON.stringify(body)
    );
  for (const body of [
    { device: "d" },
    { device: "d", direction: "up" },
    { device: "d", direction: 90 },
    { device: "d", direction: "turn-left" },
    { device: "d", direction: "left", pose: "open" },
  ])
    assert.deepEqual(
      parseChatArgs("rotate", body, "hub"),
      bad,
      JSON.stringify(body)
    );
  // The button op still takes only Home and Lock
  assert.deepEqual(
    parseChatArgs("button", { device: "d", button: "pose-open" }, "hub"),
    bad
  );
  assert.deepEqual(
    parseChatArgs("button", { device: "d", button: "rotate-left" }, "hub"),
    bad
  );
});

test("hub: pose goes down the link as given, and the answer says the new size", async () => {
  const { d, calls } = deps();
  const r = await hubChatCall(
    "s_duo",
    { op: "pose", machine: "Mac Studio", device: "iPhone Duo", pose: "open" },
    d
  );
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, {
    text: 'Set "iPhone Duo" open. Its screen is now 820 × 1180 points. Take a new screenshot before you tap: the old one\'s points no longer fit.',
    simulator: { name: "iPhone Duo", id: UDID },
    machine: "Mac Studio",
    points: { w: 820, h: 1180 },
  });
  assert.equal(calls[0].op, "pose");
  assert.deepEqual(calls[0].body, {
    v: 1,
    chat: { session: "s_duo", title: "Duo check" },
    hub: "Unraid",
    // The granted simulator, by its UDID
    device: UDID,
    pose: "open",
  });
});

test("hub: rotate's answer; no size from the Mac leaves the size out", async () => {
  const { d, calls } = deps({
    reply: json(200, {
      ok: true,
      device: { udid: UDID, name: "iPhone Air" },
      points: { w: 912, h: 420 },
    }),
  });
  let r = await hubChatCall(
    "s_duo",
    {
      op: "rotate",
      machine: "Mac Studio",
      device: "iPhone Air",
      direction: "right",
    },
    d
  );
  assert.equal(
    r.body.text,
    'Rotated "iPhone Air" right. Its screen is now 912 × 420 points. Take a new screenshot before you tap: the old one\'s points no longer fit.'
  );
  assert.deepEqual(r.body.points, { w: 912, h: 420 });
  assert.deepEqual(calls[0].body.direction, "right");
  const none = deps({
    reply: json(200, { ok: true, device: { udid: UDID, name: "iPhone Air" } }),
  });
  r = await hubChatCall(
    "s_duo",
    {
      op: "rotate",
      machine: "Mac Studio",
      device: "iPhone Air",
      direction: "left",
    },
    none.d
  );
  assert.equal(
    r.body.text,
    'Rotated "iPhone Air" left. Take a new screenshot before you tap: the old one\'s points no longer fit.'
  );
  assert.equal(r.body.points, undefined);
});

test("hub: refused before the link: bad values, a Mac from before pose, either half of the switch off", async () => {
  const { d, calls } = deps();
  let r = await hubChatCall(
    "s",
    { op: "pose", machine: "Mac Studio", device: "x", pose: "half" },
    d
  );
  assert.equal(r.status, 400);
  assert.equal(r.body.code, "bad_request");
  r = await hubChatCall(
    "s",
    { op: "rotate", machine: "Mac Studio", device: "x", direction: 90 },
    d
  );
  assert.equal(r.body.code, "bad_request");
  // A Mac that takes chats but not pose yet
  const old = deps({ hasCap: (_id, cap) => cap !== CAP_SIM_POSE });
  r = await hubChatCall(
    "s",
    { op: "pose", machine: "Mac Studio", device: "x", pose: "book" },
    old.d
  );
  assert.equal(r.status, 409);
  assert.equal(r.body.code, "old_mac");
  assert.match(String(r.body.error), /needs to update AgentOS/);
  // ...still lists and taps
  r = await hubChatCall("s", { op: "list", machine: "Mac Studio" }, old.d);
  assert.notEqual(r.body.code, "old_mac");
  // The hub's half of "Let chats use the simulator" off
  const off = deps({ chatsAllowed: () => false });
  r = await hubChatCall(
    "s",
    { op: "rotate", machine: "Mac Studio", device: "x", direction: "left" },
    off.d
  );
  assert.equal(r.body.code, "chats_off");
  // Sessions on this hub may not use the Mac
  const agents = deps({ findMachine: () => ({ ...MAC, agents: 0 }) });
  r = await hubChatCall(
    "s",
    { op: "pose", machine: "Mac Studio", device: "x", pose: "open" },
    agents.d
  );
  assert.equal(r.body.code, "agents_off");
  assert.equal(
    calls.length + off.calls.length + agents.calls.length,
    0,
    "nothing reached the link"
  );
  assert.equal(old.calls.filter((c) => c.op === "pose").length, 0);
});

test("hub: the Mac's own refusals for pose and rotate are written here", async () => {
  for (const [code, words] of [
    [
      "no_pose",
      '"iPhone Air" has one screen, so it has no poses. Only a foldable such as the iPhone Duo does. Rotate still works.',
    ],
    [
      "chats_off",
      "The owner hasn't let chats use the simulator on Mac Studio. They can turn it on in AgentOS: Settings, Machines, Mac Studio, iOS Simulator.",
    ],
    [
      "no_button",
      `"iPhone Air" can't press that button here. Home, tap, swipe and type still work.`,
    ],
    [
      "no_pose_here",
      `"iPhone Air" can only be folded while it is open in Xcode's Device Hub on Mac Studio. A simulator AgentOS started by itself has no fold control.`,
    ],
    [
      "no_rotate_here",
      `"iPhone Air" can only be turned while it is open in Xcode's Device Hub on Mac Studio, or with an Xcode whose devicectl can turn it. Home, tap, swipe and type still work.`,
    ],
    [
      "rotate_failed",
      `"iPhone Air" didn't turn on Mac Studio: Xcode's devicectl refused. Home, tap, swipe and type still work.`,
    ],
  ] as const) {
    const { d } = deps({
      reply: json(409, { code, params: { device: "iPhone Air" } }),
    });
    const r = await hubChatCall(
      "s",
      { op: "pose", machine: "Mac Studio", device: "iPhone Air", pose: "open" },
      d
    );
    assert.equal(r.body.code, code);
    assert.equal(r.body.error, words);
  }
  assert.match(
    chatWords("no_pose", {}, { mac: "M", hub: "H", device: "iPad" }),
    /^"iPad" has one screen/
  );
});

test("readDone: points checked field by field", () => {
  const base = { ok: true, device: { udid: UDID, name: "iPhone Duo" } };
  assert.deepEqual(readDone({ ...base, points: { w: 820, h: 1180 } })?.points, {
    w: 820,
    h: 1180,
  });
  for (const points of [
    { w: 0, h: 10 },
    { w: 10, h: 10001 },
    { w: "820", h: 1180 },
    { w: 820 },
    { w: 820, h: 1180, scale: 3 },
    [820, 1180],
  ])
    assert.equal(readDone({ ...base, points }), null, JSON.stringify(points));
});

test("list: held_by in words, never another chat's id or name; never_used only when true", async () => {
  const sim = (o: Record<string, unknown>) => ({
    udid: UDID,
    name: "iPhone Duo",
    system: "iOS 27.1",
    running: true,
    startedByAgentOS: false,
    ownerWatching: false,
    usedBy: null,
    ...o,
  });
  const list = readList({
    most: 2,
    running: 2,
    simulators: [
      sim({ usedBy: "this chat", ownerWatching: true }),
      sim({ udid: UDID2, usedBy: "another chat" }),
      sim({ ownerWatching: true }),
      sim({ running: false, neverUsed: true }),
      sim({ running: false }),
    ],
  });
  assert.ok(list);
  assert.deepEqual(
    list!.simulators.map((s) => s.held_by),
    ["you", "another chat", "the owner", null, null]
  );
  assert.deepEqual(
    list!.simulators.map((s) => s.never_used),
    [undefined, undefined, undefined, true, undefined]
  );
  assert.ok(!("never_used" in list!.simulators[0]));
  // A Mac's odd never_used is no list at all
  assert.equal(
    readList({ most: 2, running: 0, simulators: [sim({ neverUsed: "yes" })] }),
    null
  );
  // Never another chat's session or name: the Mac sends none, and a Mac
  // that tried is not read
  assert.equal(
    readList({
      most: 2,
      running: 0,
      simulators: [sim({ usedBy: "s_other" })],
    }),
    null
  );
  assert.equal(heldBy(null, false), null);
  // Through the hub, as the chat reads it: only the one the owner gave it
  const reply = json(200, {
    most: 2,
    running: 1,
    simulators: [
      sim({ usedBy: "another chat" }),
      sim({ udid: UDID2, running: false, neverUsed: true }),
    ],
  });
  const { d } = deps({ reply });
  const r = await hubChatCall("s", { op: "list", machine: "Mac Studio" }, d);
  const sims = r.body.simulators as Record<string, unknown>[];
  assert.equal(sims.length, 1);
  assert.equal(sims[0].held_by, "another chat");
  assert.doesNotMatch(JSON.stringify(r.body), /s_other|Duo check/);
  const other = deps({
    reply,
    gate: () => ({ ok: true, udid: UDID2, name: "iPhone Duo" }),
  });
  const r2 = await hubChatCall(
    "s",
    { op: "list", machine: "Mac Studio" },
    other.d
  );
  const sims2 = r2.body.simulators as Record<string, unknown>[];
  assert.equal(sims2.length, 1);
  assert.equal(sims2[0].never_used, true);
  assert.equal(sims2[0].held_by, null);
});
