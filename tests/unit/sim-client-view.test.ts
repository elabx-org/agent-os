// Every state of the simulator panel, and its words, from what the page knows.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PAGE_TEXT,
  byRuntime,
  checkedAgo,
  chipFor,
  clientKind,
  finalText,
  netKind,
  panelState,
  pickDevice,
  qualityLine,
  usageWhen,
  startChoice,
  type PanelInput,
} from "../../lib/sim/client/view";
import {
  SIM_CLOSE,
  SIM_SETTINGS_DEFAULT,
  type SimDevice,
  type SimHere,
  type SimStateMsg,
  type SimTarget,
} from "../../lib/sim/protocol";

const mac: SimTarget = {
  id: "m_0123456789ab",
  name: "Mac Studio",
  kind: "machine",
  presence: "online",
  platform: "darwin",
  state: "ready",
  settings: SIM_SETTINGS_DEFAULT,
};
const here: SimHere = {
  v: 1,
  state: "ready",
  text: null,
  xcode: { version: "27.2", build: "27B52" },
  xcodePath: "/Applications/Xcode.app",
  runtimes: ["iOS 27.1"],
  deviceCount: 2,
  helper: { version: "1.0.0", built: true },
  checkedAt: 0,
  settings: SIM_SETTINGS_DEFAULT,
  running: 1,
  recent: [],
};
const dev = (p: Partial<SimDevice>): SimDevice => ({
  udid: "A27E077A-EB5C-4588-99A7-0567DA63FCEB",
  name: "iPhone 17 Pro",
  runtime: "iOS 27.1",
  state: "booted",
  startedByAgentOS: true,
  live: null,
  ...p,
});
const devices = [
  dev({}),
  dev({
    udid: "B27E077A-EB5C-4588-99A7-0567DA63FCEB",
    name: "iPad Air",
    state: "shutdown",
  }),
];

const base = (p: Partial<PanelInput> = {}): PanelInput => ({
  targets: { status: "ok", view: { v: 1, hubName: "Unraid", targets: [mac] } },
  otherMachines: [],
  target: mac,
  here: { status: "ok", view: here },
  devices: { status: "ok", view: { v: 1, devices, most: 2, booted: 1 } },
  device: devices[0],
  starting: false,
  ended: null,
  startNote: null,
  ...p,
});

const idOf = (p: PanelInput) => {
  const s = panelState(p);
  return s.kind === "message" ? s.id : s.kind;
};

test("panelState: live when the chosen device is booted", () => {
  assert.equal(idOf(base()), "live");
});

test("panelState: every state before the picture, naming the Mac", () => {
  assert.equal(idOf(base({ targets: { status: "loading" } })), "loading");
  assert.equal(
    idOf(base({ targets: { status: "error", error: { status: 404 } } })),
    "labs-off"
  );
  assert.equal(
    idOf(base({ targets: { status: "error", error: { status: 403 } } })),
    "not-you"
  );
  assert.equal(idOf(base({ target: null })), "no-mac");
  const notMac = panelState(
    base({ target: null, otherMachines: ["Unraid box"] })
  );
  assert.equal(
    notMac.kind === "message" && notMac.line,
    "Unraid box isn't a Mac. Link a Mac with Xcode in Settings, Machines."
  );
  const off = panelState(
    base({ target: { ...mac, state: "offline", presence: "offline" } })
  );
  assert.equal(off.kind === "message" && off.heading, "Mac Studio is offline");
  assert.equal(off.kind === "message" && off.action, null);
  const older = panelState(base({ target: { ...mac, state: "older" } }));
  assert.equal(
    older.kind === "message" && older.heading,
    "Mac Studio needs a newer AgentOS"
  );
  const simOff = panelState(
    base({
      here: { status: "error", error: { status: 404, error: "sim_off" } },
    })
  );
  assert.equal(
    simOff.kind === "message" && simOff.heading,
    "Mac Studio hasn't heard that the simulator is on"
  );
  assert.equal(
    idOf(
      base({ here: { status: "ok", view: { ...here, state: "no_xcode" } } })
    ),
    "no-xcode"
  );
  assert.equal(
    idOf(base({ here: { status: "ok", view: { ...here, state: "license" } } })),
    "license"
  );
  assert.equal(
    idOf(
      base({
        devices: {
          status: "ok",
          view: { v: 1, devices: [], most: 2, booted: 0 },
        },
      })
    ),
    "no-devices"
  );
  assert.equal(
    idOf(base({ here: { status: "error", error: { status: 502 } } })),
    "here-unreachable"
  );
});

test("panelState: none running offers Start; starting; booting; ended keeps its words", () => {
  const off = [dev({ state: "shutdown", startedByAgentOS: false })];
  const none = panelState(
    base({
      devices: {
        status: "ok",
        view: { v: 1, devices: off, most: 2, booted: 0 },
      },
      device: null,
    })
  );
  assert.equal(none.kind, "start");
  assert.equal(
    none.kind === "start" && none.heading,
    "No simulator is running on Mac Studio"
  );
  const starting = panelState(base({ device: off[0], starting: true }));
  assert.equal(
    starting.kind === "message" && starting.heading,
    "Starting iPhone 17 Pro"
  );
  assert.equal(starting.kind === "message" && starting.busy, true);
  assert.equal(idOf(base({ device: dev({ state: "booting" }) })), "starting");
  const ended = panelState(
    base({
      device: off[0],
      ended: {
        reason: "stopped",
        text: "iPhone 17 Pro was stopped on your phone.",
      },
    })
  );
  assert.equal(
    ended.kind === "start" && ended.heading,
    "iPhone 17 Pro was stopped on your phone."
  );
  const most = panelState(
    base({
      device: null,
      devices: {
        status: "ok",
        view: { v: 1, devices: off, most: 2, booted: 0 },
      },
      startNote: "Mac Studio is already running 2 simulators.",
    })
  );
  assert.equal(
    most.kind === "start" && most.note,
    "Mac Studio is already running 2 simulators."
  );
});

test("pickDevice and startChoice", () => {
  assert.equal(pickDevice(devices, null)?.name, "iPhone 17 Pro");
  assert.equal(pickDevice(devices, devices[1].udid)?.name, "iPad Air");
  assert.equal(pickDevice([dev({ state: "shutdown" })], "nope"), null);
  assert.equal(
    startChoice([devices[1], dev({ state: "shutdown" })], null)?.name,
    "iPhone 17 Pro"
  );
  assert.equal(startChoice([devices[1]], null)?.name, "iPad Air");
  assert.equal(startChoice([], null), null);
});

test("byRuntime: newest runtime first", () => {
  const g = byRuntime([
    dev({ runtime: "iOS 26.4" }),
    dev({ runtime: "iOS 27.1" }),
    dev({ runtime: "iOS 26.4", name: "x" }),
  ]);
  assert.deepEqual(
    g.map((x) => [x.runtime, x.devices.length]),
    [
      ["iOS 27.1", 1],
      ["iOS 26.4", 2],
    ]
  );
});

const state = (p: Partial<SimStateMsg>): SimStateMsg => ({
  t: "state",
  v: 1,
  device: { udid: devices[0].udid, name: "iPhone 17 Pro", runtime: "iOS 27.1" },
  machine: "Mac Studio",
  mode: "live",
  live: true,
  driver: {
    kind: "none",
    you: false,
    label: "No one is driving",
    hint: "Touch the picture to drive",
  },
  viewers: 1,
  quality: null,
  input: { touch: true, keys: true, text: true, buttons: ["home"] },
  notice: null,
  ...p,
});

test("chipFor: Live, Still picture, Starting, Reconnecting only after a second, Offline", () => {
  const open = { status: "open" as const, showReconnecting: false };
  assert.equal(chipFor({ ...open, state: state({}) }).label, "Live");
  assert.equal(
    chipFor({ ...open, state: state({ mode: "stills" }) }).label,
    "Still picture"
  );
  assert.equal(
    chipFor({ ...open, state: state({ mode: "starting", live: false }) }).label,
    "Starting"
  );
  assert.equal(
    chipFor({
      status: "reconnecting",
      showReconnecting: false,
      state: state({}),
    }).label,
    "Live"
  );
  // Nothing live yet: a quick reconnect is still Connecting
  assert.equal(
    chipFor({ status: "reconnecting", showReconnecting: false, state: null })
      .label,
    "Connecting"
  );
  assert.equal(
    chipFor({
      status: "reconnecting",
      showReconnecting: true,
      state: state({}),
    }).label,
    "Reconnecting"
  );
  assert.equal(
    chipFor({ status: "lost", showReconnecting: true, state: state({}) }).label,
    "Offline"
  );
  assert.equal(chipFor(null).label, "Connecting");
});

test("qualityLine: the mock's words, the Home shortcut with a keyboard, slow said in words", () => {
  const q = {
    step: 5,
    label: "Sharp",
    fps: 42,
    latencyMs: 38,
    mode: "h264" as const,
    pref: "auto" as const,
    slow: false,
  };
  assert.equal(
    qualityLine(q, { keyboard: false, mac: true, home: true }).text,
    "Sharp · 42 fps · 38 ms"
  );
  assert.equal(
    ((l) => l.text + l.hint)(
      qualityLine(q, { keyboard: true, mac: true, home: true })
    ),
    "Sharp · 42 fps · 38 ms · ⌘⇧H for Home"
  );
  assert.equal(
    ((l) => l.text + l.hint)(
      qualityLine(q, { keyboard: true, mac: false, home: true })
    ),
    "Sharp · 42 fps · 38 ms · Ctrl+Shift+H for Home"
  );
  assert.equal(
    qualityLine(
      { ...q, label: "Low", fps: 12, latencyMs: 240, slow: true },
      { keyboard: false, mac: true, home: true }
    ).slow,
    true
  );
  assert.equal(
    qualityLine(null, { keyboard: false, mac: true, home: true }).text,
    PAGE_TEXT.connecting
  );
  for (const s of [
    qualityLine(q, { keyboard: true, mac: true, home: true }).text,
    PAGE_TEXT.slow,
  ])
    assert.ok(!/stream|codec|socket|frame|—/i.test(s), s);
});

test("qualityLine: slow only while it is slow; lowered said apart; pinned never lowered", () => {
  const q = {
    step: 2,
    label: "Low",
    fps: 20,
    latencyMs: 300,
    mode: "h264" as const,
    pref: "auto" as const,
    slow: true,
    lowered: true,
  };
  const o = { keyboard: true, mac: false, home: true };
  const slowLowered = qualityLine(q, o);
  assert.equal(slowLowered.text, "Low · 20 fps · 300 ms");
  assert.equal(slowLowered.hint, " · Ctrl+Shift+H for Home");
  assert.equal(slowLowered.slow, true);
  assert.equal(slowLowered.note, "Slow connection, picture lowered");
  // fast again, still climbing back: not slow, not amber
  const back = qualityLine({ ...q, slow: false, latencyMs: 20 }, o);
  assert.equal(back.slow, false);
  assert.equal(back.note, "Picture lowered after a slow connection");
  // Sharp pinned on a slow link: slow, nothing was lowered
  const pinned = qualityLine(
    { ...q, step: 5, label: "Sharp", pref: "sharp", lowered: false },
    o
  );
  assert.equal(pinned.note, "Slow connection");
  // all well
  assert.equal(
    qualityLine({ ...q, slow: false, lowered: false }, o).note,
    null
  );
  // an older Mac says only slow
  const { lowered: _, ...old } = q;
  assert.equal(qualityLine(old, o).note, "Slow connection");
});

test("finalText: the machine's words first, then by close code", () => {
  const none = { ended: null, error: null };
  assert.equal(
    finalText(
      { ...none, closeCode: SIM_CLOSE.gone },
      "iPhone 17 Pro",
      "Mac Studio"
    ),
    "iPhone 17 Pro isn't running on Mac Studio. Start it first."
  );
  assert.equal(
    finalText({ ...none, closeCode: SIM_CLOSE.full }, "x", "y"),
    "Close the simulator on another device first."
  );
  assert.equal(
    finalText(
      {
        ended: {
          reason: "off",
          text: "The simulator was turned off on Unraid.",
        },
        error: null,
        closeCode: 4410,
      },
      "x",
      "y"
    ),
    "The simulator was turned off on Unraid."
  );
  assert.equal(
    finalText(
      {
        ended: null,
        error: {
          code: "most",
          text: "Mac Studio is already showing 2 simulators. Close one first.",
        },
        closeCode: 4409,
      },
      "x",
      "y"
    ),
    "Mac Studio is already showing 2 simulators. Close one first."
  );
});

test("clientKind, netKind and checkedAgo", () => {
  assert.equal(clientKind({ mac: true, mode: "desktop" }), "mac");
  assert.equal(clientKind({ mac: false, mode: "phone" }), "phone");
  assert.equal(clientKind({ mac: false, mode: "duo-closed" }), "duo");
  assert.equal(clientKind({ mac: false, mode: "book" }), "duo");
  assert.equal(clientKind({ mac: false, mode: "desktop" }), "desktop");
  assert.equal(netKind(undefined), "unknown");
  assert.equal(netKind({ type: "cellular" }), "cellular");
  assert.equal(netKind({ effectiveType: "3g" }), "slow");
  assert.equal(netKind({ type: "wifi", effectiveType: "4g" }), "wifi");
  assert.equal(checkedAgo(null, 0), "not checked yet");
  assert.equal(checkedAgo(0, 30_000), "checked just now");
  assert.equal(checkedAgo(0, 120_000), "checked 2 min ago");
  assert.equal(checkedAgo(0, 3 * 3600_000), "checked 3 hours ago");
});

test("every page line is plain: no jargon, no em dash, sentence case", () => {
  const lines: string[] = [];
  for (const v of Object.values(PAGE_TEXT)) {
    const o =
      typeof v === "function" ? (v as (s: string) => unknown)("Mac Studio") : v;
    if (typeof o === "string") lines.push(o);
    else lines.push(...Object.values(o as Record<string, string>));
  }
  for (const s of lines) {
    assert.ok(!/stream|codec|socket|frame|websocket|—/i.test(s), s);
    assert.equal(s[0], s[0].toUpperCase(), s);
  }
});

test("lookOnly: no touch, except while busy says why itself", async () => {
  const { lookOnly } = await import("../../lib/sim/client/view");
  assert.equal(lookOnly(null), false);
  assert.equal(lookOnly({ input: { touch: true } }), false);
  assert.equal(lookOnly({ input: { touch: false } }), true);
  assert.equal(
    lookOnly({ input: { touch: false }, notice: { code: "busy" } }),
    false
  );
});

test("panelState: the chosen one isn't running while another is", () => {
  const list = [
    dev({ udid: "A27E077A-EB5C-4588-99A7-0567DA63FCEB", name: "iPhone Air" }),
    dev({
      udid: "B27E077A-EB5C-4588-99A7-0567DA63FCEB",
      state: "shutdown",
      startedByAgentOS: false,
    }),
  ];
  const s = panelState(
    base({
      devices: {
        status: "ok",
        view: { v: 1, devices: list, most: 1, booted: 1 },
      },
      device: list[1],
    })
  );
  assert.equal(s.kind === "start" && s.heading, "iPhone 17 Pro isn't running");
});

test("usageWhen: the time of day for today, with the day before that", () => {
  const now = new Date(2026, 11, 3, 15, 0).getTime();
  assert.equal(
    usageWhen(new Date(2026, 11, 3, 13, 40).getTime(), now),
    "13:40"
  );
  assert.equal(usageWhen(new Date(2026, 11, 3, 9, 5).getTime(), now), "09:05");
  assert.equal(
    usageWhen(new Date(2026, 11, 2, 22, 1).getTime(), now),
    "2 Dec, 22:01"
  );
});

test("a linked Mac's own Machines page says where its simulator settings are", () => {
  assert.equal(
    PAGE_TEXT.settingsOnHub("Unraid", "Mac Studio"),
    "Simulator settings for this Mac are on Unraid: Settings, Machines, Mac Studio."
  );
});
