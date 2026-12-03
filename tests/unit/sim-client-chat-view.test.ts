// The owner's words for chats using the simulator: the switch, the sentence,
// the driver bar's button and the sign outside the panel.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CHAT_TEXT,
  chatSwitchAway,
  chatSwitchView,
  deskSignShown,
  driverParts,
  parseAllowedMacs,
  parseChatUses,
  signPollMs,
  signWords,
} from "../../lib/sim/client/chat-view";
import type { SimChatUse } from "../../lib/sim/chat-types";

const use = (over: Partial<SimChatUse> = {}): SimChatUse => ({
  session: "claude-5b72b0e7",
  title: "Toolbar fix",
  machineId: "m_7ba4f85ddbe7",
  machineName: "Mac Studio",
  device: "A27E077A-EB5C-4588-99A7-0567DA63FCEB",
  deviceName: "iPhone Air",
  since: 1000,
  last: 2000,
  ...over,
});

test("switch: an older Mac is off and disabled with the update note", () => {
  const v = chatSwitchView(undefined, "Unraid", "Mac Studio", true);
  assert.equal(v.older, true);
  assert.equal(v.on, false);
  assert.equal(
    v.note,
    "Mac Studio needs to update AgentOS before chats can use its simulator. It updates itself within a few minutes of Unraid."
  );
  assert.equal(v.sentence, CHAT_TEXT.ownerOnly("Mac Studio"));
});

test("switch off: main's sentence, unchanged", () => {
  const v = chatSwitchView(
    { on: false, installs: true },
    "Unraid",
    "Mac Studio",
    true
  );
  assert.equal(v.on, false);
  assert.equal(v.older, false);
  assert.equal(v.detail, "Off: chats can't use the simulator through AgentOS.");
  assert.equal(
    v.sentence,
    "Only you can watch and touch the simulator, from your own signed-in pages. Chats can't use it through AgentOS. A chat that runs commands on Mac Studio can still use Apple's own simulator tools there."
  );
  assert.equal(v.note, null);
});

test("switch on: says what chats can do, and whether they can install", () => {
  const on = chatSwitchView(
    { on: true, installs: true },
    "Unraid",
    "Mac Studio",
    true
  );
  assert.equal(
    on.detail,
    "On: chats on Unraid can use simulators on Mac Studio. You always win the screen."
  );
  assert.match(
    on.sentence,
    /^Chats on Unraid can see and start any simulator on Mac Studio, stop the ones they started,/
  );
  assert.match(on.sentence, /open any app installed there\./);
  assert.match(
    on.sentence,
    /A chat stops after 10 minutes with nobody watching\./
  );
  assert.match(
    on.sentence,
    /They can also install an app their own run built on Mac Studio\./
  );
  assert.match(on.sentence, /Every use is listed under Recent use\.$/);
  const noInstall = chatSwitchView(
    { on: true, installs: false },
    "Unraid",
    "Mac Studio",
    true
  );
  assert.match(
    noInstall.sentence,
    /Installing apps also needs commands allowed for Mac Studio\./
  );
  const noAgents = chatSwitchView(
    { on: true, installs: false },
    "Unraid",
    "Mac Studio",
    false
  );
  assert.equal(noAgents.note, CHAT_TEXT.needsAgents);
});

test("no em dashes in any of the words", () => {
  const all = [
    CHAT_TEXT.confirmMessage("Unraid", "Mac Studio"),
    CHAT_TEXT.chatsOn("Unraid", "Mac Studio", true),
    CHAT_TEXT.chatsOn("Unraid", "Mac Studio", false),
    CHAT_TEXT.switchOn("Unraid", "Mac Studio"),
    CHAT_TEXT.older("Mac Studio", "Unraid"),
  ];
  for (const s of all) assert.doesNotMatch(s, /—/);
});

test("driver bar: a chat drives, Take over", () => {
  const p = driverParts(
    {
      kind: "chat",
      you: false,
      label: "Toolbar fix is driving",
      hint: "From a chat on Unraid",
      act: "take",
    },
    null
  );
  assert.deepEqual(p, {
    strong: "Toolbar fix is driving",
    rest: "From a chat on Unraid",
    action: { act: "take", label: "Take over" },
    // the name may be cut, "is driving" never is
    strongNamed: { name: "Toolbar fix", tail: " is driving" },
  });
});

test("driver bar: you drive and a chat waits, Hand back", () => {
  const p = driverParts(
    {
      kind: "owner",
      you: true,
      label: "You are driving · Toolbar fix waits",
      hint: null,
      act: "give",
    },
    null
  );
  assert.deepEqual(p, {
    strong: "You are driving",
    rest: "Toolbar fix waits",
    action: { act: "give", label: "Hand back" },
    restNamed: { name: "Toolbar fix", tail: " waits" },
  });
});

test("driver bar: an older Mac or no chat: no button, words as before", () => {
  assert.deepEqual(
    driverParts(
      {
        kind: "none",
        you: false,
        label: "No one is driving",
        hint: "Touch the picture to drive",
      },
      null
    ),
    {
      strong: "No one is driving",
      rest: "Touch the picture to drive",
      action: null,
    }
  );
  assert.deepEqual(driverParts(null, null), {
    strong: "No one is driving",
    rest: null,
    action: null,
  });
  // A chat label from an older Mac (no act): no button
  assert.equal(
    driverParts(
      {
        kind: "chat",
        you: false,
        label: "Claude is driving · from Unraid chat 'x'",
        hint: null,
      },
      null
    ).action,
    null
  );
  // Look only wins over everything
  assert.deepEqual(
    driverParts(
      {
        kind: "chat",
        you: false,
        label: "x is driving",
        hint: null,
        act: "take",
      },
      "Look only"
    ),
    { strong: "Look only", rest: null, action: null }
  );
});

test("sign: one use, several, none", () => {
  assert.equal(signWords([]), null);
  const one = signWords([use()])!;
  assert.equal(one.line, "Toolbar fix is using iPhone Air");
  assert.equal(one.where, " on Mac Studio");
  assert.equal(one.short, "Toolbar fix on iPhone Air");
  assert.equal(one.head, "Toolbar fix");
  assert.equal(one.sub, "Using iPhone Air on Mac Studio");
  assert.equal(
    one.aria,
    "Toolbar fix is using iPhone Air on Mac Studio. Open the simulator"
  );
  const two = signWords([use({ title: "Login screen" }), use()])!;
  assert.equal(two.line, "2 chats are using simulators");
  assert.equal(two.where, null);
  assert.equal(two.head, "2 chats");
  assert.equal(two.sub, "Using simulators");
  assert.equal(two.open.title, "Login screen");
});

test("parseChatUses keeps good rows, cleans titles and drops odd ones", () => {
  const rows = parseChatUses({
    v: 1,
    uses: [
      use({ title: "  Fix‮ the bar\u0007 " }),
      { ...use(), session: "bad session" },
      { ...use(), device: "<img>" },
      { ...use(), title: 5 },
      use({ title: "x".repeat(200) }),
      "nope",
    ],
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].title, "Fix the bar");
  assert.equal(rows[1].title.length, 60);
  assert.deepEqual(parseChatUses(null), []);
  assert.deepEqual(parseChatUses({ uses: "x" }), []);
  const many = parseChatUses({ uses: Array.from({ length: 30 }, () => use()) });
  assert.equal(many.length, 10);
});

test("switch: both halves must be on; the Mac's half alone is shown as off, with a way to clear it", () => {
  const both = chatSwitchView(
    { on: true, installs: false },
    "Unraid",
    "Mac Studio",
    true,
    true
  );
  assert.equal(both.on, true);
  assert.equal(both.clearMac, false);
  const macOnly = chatSwitchView(
    { on: true, installs: false },
    "Unraid",
    "Mac Studio",
    true,
    false
  );
  assert.equal(macOnly.on, false);
  assert.equal(macOnly.clearMac, true);
  assert.equal(
    macOnly.note,
    "Mac Studio says chats may use its simulator, but you didn't turn that on here, so chats still can't. Something on Mac Studio may have changed it."
  );
  assert.equal(macOnly.sentence, CHAT_TEXT.ownerOnly("Mac Studio"));
  const hubOnly = chatSwitchView(
    { on: false, installs: false },
    "Unraid",
    "Mac Studio",
    true,
    true
  );
  assert.equal(hubOnly.on, false);
  assert.equal(hubOnly.note, null);
  // an older hub says nothing of its half: the Mac's decides, as before
  assert.equal(
    chatSwitchView({ on: true, installs: false }, "Unraid", "Mac Studio", true)
      .on,
    true
  );
});

test("sign: a long name never hides what the chat is doing; one Mac leaves its name out", () => {
  const long = "Fix the closed layout toolbar so it sits above the fold on…";
  const use = {
    session: "s_1",
    title: long,
    machineId: "m_0123456789ab",
    machineName: "Mac Studio",
    device: "A27E077A-EB5C-4588-99A7-0567DA63FCEB",
    deviceName: "iPhone Air",
    since: 1,
    last: 2,
  };
  const one = signWords([use], 1)!;
  assert.deepEqual(one.pill, { name: long, tail: " is using iPhone Air" });
  assert.equal(one.head, long);
  assert.equal(one.sub, "Using iPhone Air");
  assert.match(one.aria, /on Mac Studio/);
  assert.equal(signWords([use], 2)!.sub, "Using iPhone Air on Mac Studio");
  assert.equal(signWords([use, { ...use, session: "s_2" }], 1)!.pill, null);
  assert.equal(parseAllowedMacs({ v: 1, uses: [], allowedMacs: 0 }), 0);
  assert.equal(parseAllowedMacs({ v: 1, uses: [] }), null);
  assert.equal(parseAllowedMacs({ allowedMacs: -1 }), null);
});

test("driver bar: after a chat stopped, two lines with the reason never cut", () => {
  for (const tail of [
    " stopped driving",
    " stopped after 10 minutes with nobody watching",
    " stopped: chats were turned off",
  ]) {
    const p = driverParts(
      {
        kind: "none",
        you: false,
        label: "No one is driving",
        hint: `Toolbar fix${tail}`,
      },
      null
    );
    assert.deepEqual(p, {
      strong: "No one is driving",
      rest: `Toolbar fix${tail}`,
      action: null,
      twoLines: true,
      restNamed: { name: "Toolbar fix", tail },
    });
  }
  // main's own states stay on one line
  assert.deepEqual(
    driverParts(
      {
        kind: "none",
        you: false,
        label: "No one is driving",
        hint: "Touch the picture to drive",
      },
      null
    ),
    {
      strong: "No one is driving",
      rest: "Touch the picture to drive",
      action: null,
    }
  );
});

test("the sign asks every 10 s while the marker says a chat uses one, whatever the last answer was", () => {
  assert.equal(signPollMs(true), 10_000);
  assert.equal(signPollMs(false), false);
});

test("desktop: the small sign shows only while the sidebar's row is out of sight", () => {
  const at = (desktop: boolean, homeOpen: boolean, rail: boolean) =>
    deskSignShown({ desktop, homeOpen, rail });
  assert.equal(at(true, true, false), false, "the sidebar's row shows it");
  assert.equal(at(true, false, false), true, "the home column closed");
  assert.equal(at(true, true, true), true, "the avatar rail instead");
  assert.equal(at(false, false, false), false, "the phone has its own pill");
});

test("switch while the Mac can't be asked: shown on only to turn this server's half off", () => {
  const v = chatSwitchAway(true, "Mac Studio");
  assert.equal(v?.on, true);
  assert.match(v!.detail, /Mac Studio can't be reached now/);
  assert.match(v!.detail, /stops chats at once/);
  assert.equal(chatSwitchAway(false, "Mac Studio"), null);
  assert.equal(chatSwitchAway(undefined, "Mac Studio"), null);
});
