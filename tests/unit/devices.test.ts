import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Duplex } from "node:stream";
import {
  createDevice,
  deviceActive,
  deviceLabel,
  deviceSeen,
  endDevices,
  legacyDevice,
  listDevices,
  resetDevicesForTest,
  trackDeviceSocket,
  type DeviceRow,
  type DeviceStore,
} from "../../lib/devices";

/** An in-memory store whose calls can be made to fail */
function fakeStore() {
  const rows = new Map<string, DeviceRow>();
  const calls = { touch: 0, all: 0 };
  const broken = { all: false, write: false };
  const store: DeviceStore = {
    all: () => {
      calls.all++;
      if (broken.all) throw new Error("database is locked");
      return [...rows.values()].map((r) => ({ ...r }));
    },
    insert: (row) => {
      if (broken.write) throw new Error("database is locked");
      rows.set(row.id, { ...row });
    },
    touch: (id, at) => {
      calls.touch++;
      if (broken.write) throw new Error("database is locked");
      const row = rows.get(id);
      if (row) row.last_seen_at = at;
    },
    end: (ids, at) => {
      if (broken.write) throw new Error("database is locked");
      for (const id of ids) {
        const row = rows.get(id);
        if (row) row.ended_at = at;
      }
    },
    prune: (before) => {
      for (const [id, row] of rows)
        if (row.expires_at < before) rows.delete(id);
    },
  };
  return { store, rows, calls, broken };
}

const DAY = 86_400_000;

test("labels: the apps, browsers and systems in plain words", () => {
  const cases: [string, string][] = [
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 AgentOSiOS/1.4",
      "iPhone, AgentOS app",
    ],
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) AgentOSMac/0.6 MacChrome/1",
      "Mac, AgentOS app",
    ],
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Chrome on Windows",
    ],
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
      "Edge on Windows",
    ],
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
      "Safari on Mac",
    ],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1",
      "Chrome on iPhone",
    ],
    [
      "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
      "Firefox on Linux",
    ],
    [
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36",
      "Chrome on Android",
    ],
    ["curl/8.5.0", "Unknown device"],
    ["", "Unknown device"],
  ];
  for (const [ua, label] of cases) assert.equal(deviceLabel(ua), label, ua);
  assert.equal(deviceLabel(undefined), "Unknown device");
});

test("a device is signed in until it is ended, or its cookie expires", () => {
  const { store, rows } = fakeStore();
  resetDevicesForTest(store);
  const now = 1_000_000;
  const id = createDevice(
    { sub: "me", label: "Chrome on Windows", expiresAt: now + DAY },
    now
  )!;
  assert.ok(id);
  assert.equal(rows.get(id)?.label, "Chrome on Windows");
  assert.equal(deviceActive(id, now), true);
  assert.equal(deviceActive("nope", now), false);
  assert.equal(deviceActive(id, now + DAY + 1), false);
  assert.equal(
    endDevices("me", (r) => r.id === id, now),
    1
  );
  assert.equal(deviceActive(id, now), false);
  assert.equal(rows.get(id)?.ended_at, now);
});

test("list: this account's signed-in devices, this one first", () => {
  const { store } = fakeStore();
  resetDevicesForTest(store);
  const t = 5_000_000;
  const a = createDevice({ sub: "me", label: "A", expiresAt: t + DAY }, t)!;
  const b = createDevice({ sub: "me", label: "B", expiresAt: t + DAY }, t)!;
  const c = createDevice({ sub: "me", label: "C", expiresAt: t + DAY }, t)!;
  createDevice({ sub: "someone", label: "X", expiresAt: t + DAY }, t);
  deviceSeen(c, t + 2 * 60_000);
  endDevices("me", (r) => r.id === b, t);
  const list = listDevices("me", a, t + 3 * 60_000)!;
  assert.deepEqual(
    list.map((d) => [d.label, d.current]),
    [
      ["A", true],
      ["C", false],
    ]
  );
  // Ending others keeps this one, and never touches another account
  assert.equal(
    endDevices("me", (r) => r.id !== a, t),
    1
  );
  assert.deepEqual(
    listDevices("me", a, t)!.map((d) => d.label),
    ["A"]
  );
  assert.deepEqual(
    listDevices("someone", null, t)!.map((d) => d.label),
    ["X"]
  );
});

test("last use is written at most once a minute", () => {
  const { store, rows, calls } = fakeStore();
  resetDevicesForTest(store);
  const t = 10_000_000;
  const id = createDevice({ sub: "me", label: "A", expiresAt: t + DAY }, t)!;
  deviceSeen(id, t + 1000);
  deviceSeen(id, t + 30_000);
  assert.equal(calls.touch, 0);
  assert.equal(listDevices("me", id, t + 30_000)![0].lastSeenAt, t + 30_000);
  deviceSeen(id, t + 61_000);
  assert.equal(calls.touch, 1);
  assert.equal(rows.get(id)?.last_seen_at, t + 61_000);
  deviceSeen(id, t + 62_000);
  assert.equal(calls.touch, 1);
});

test("database down before the first load: nothing gets in (fail closed), and it retries", () => {
  const { store, broken, calls } = fakeStore();
  const t = 20_000_000;
  resetDevicesForTest(store);
  const id = createDevice({ sub: "me", label: "A", expiresAt: t + DAY }, t)!;
  // A restart while the database is unreadable
  resetDevicesForTest(store);
  broken.all = true;
  assert.equal(deviceActive(id, t), false);
  assert.deepEqual(legacyDevice("h", t), { kind: "unreadable" });
  assert.equal(listDevices("me", id, t), null);
  // Within the retry pause it doesn't ask again
  assert.equal(deviceActive(id, t + 10), false);
  assert.equal(calls.all, 2);
  broken.all = false;
  assert.equal(deviceActive(id, t + 2000), true);
});

test("database down after loading: the owner stays in, an ended device stays out", () => {
  const { store, broken } = fakeStore();
  resetDevicesForTest(store);
  const t = 30_000_000;
  const mine = createDevice({ sub: "me", label: "A", expiresAt: t + DAY }, t)!;
  const lost = createDevice({ sub: "me", label: "B", expiresAt: t + DAY }, t)!;
  endDevices("me", (r) => r.id === lost, t);
  broken.all = true;
  broken.write = true;
  assert.equal(deviceActive(mine, t + 1), true);
  assert.equal(deviceActive(lost, t + 1), false);
  // Seen can't be written: no throw
  deviceSeen(mine, t + 120_000);
  // A new sign-in can't be saved: null, so the caller falls back
  assert.equal(
    createDevice({ sub: "me", label: "C", expiresAt: t + DAY }, t),
    null
  );
  // Ending still takes effect at once, and says it wasn't saved
  assert.throws(
    () => endDevices("me", (r) => r.id === mine, t),
    /couldn't be saved/
  );
  assert.equal(deviceActive(mine, t + 1), false);
});

test("a cookie from before devices is found again by its hash", () => {
  const { store } = fakeStore();
  resetDevicesForTest(store);
  const t = 40_000_000;
  assert.deepEqual(legacyDevice("hash1", t), { kind: "unknown" });
  const id = createDevice(
    { sub: "me", label: "A", expiresAt: t + DAY, legacyHash: "hash1" },
    t
  )!;
  assert.deepEqual(legacyDevice("hash1", t), { kind: "device", id });
});

test("ending a device closes its open sockets, and only its own", () => {
  const { store } = fakeStore();
  resetDevicesForTest(store);
  const t = 50_000_000;
  const a = createDevice({ sub: "me", label: "A", expiresAt: t + DAY }, t)!;
  const b = createDevice({ sub: "me", label: "B", expiresAt: t + DAY }, t)!;
  const socket = () => {
    const s = new EventEmitter() as EventEmitter & { destroyed: boolean };
    s.destroyed = false;
    (s as unknown as { destroy: () => void }).destroy = () => {
      s.destroyed = true;
      s.emit("close");
    };
    return s;
  };
  const sa = socket();
  const sb = socket();
  const closed = socket();
  trackDeviceSocket(a, sa as unknown as Duplex);
  trackDeviceSocket(b, sb as unknown as Duplex);
  trackDeviceSocket(a, closed as unknown as Duplex);
  closed.emit("close");
  endDevices("me", (r) => r.id === a, t);
  assert.equal(sa.destroyed, true);
  assert.equal(sb.destroyed, false);
});
