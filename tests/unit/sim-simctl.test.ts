// The simctl device list read as data (lib/sim/simctl.ts), the rig's fake
// simctl, and the AGENTOS_FAKE_SIM description (lib/sim/platform.ts).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  bootFileTime,
  DEVICES_MAX,
  fakeSimctl,
  parseDevices,
  runtimeLabel,
} from "../../lib/sim/simctl";
import { readFakeSim } from "../../lib/sim/platform";

const U1 = "A27E077A-EB5C-4588-99A7-0567DA63FCEB";
const U2 = "B27E077A-EB5C-4588-99A7-0567DA63FCEB";
const U3 = "C27E077A-EB5C-4588-99A7-0567DA63FCEB";

test("runtime keys become plain labels, iOS only", () => {
  assert.equal(
    runtimeLabel("com.apple.CoreSimulator.SimRuntime.iOS-27-1"),
    "iOS 27.1"
  );
  assert.equal(
    runtimeLabel("com.apple.CoreSimulator.SimRuntime.iOS-18-0-1"),
    "iOS 18.0.1"
  );
  assert.equal(
    runtimeLabel("com.apple.CoreSimulator.SimRuntime.watchOS-12-0"),
    null
  );
  assert.equal(
    runtimeLabel("com.apple.CoreSimulator.SimRuntime.iOS-27-1 "),
    null
  );
});

test("a device-specific iOS build (the iPhone Duo's) is still iOS", () => {
  // what Xcode 27.2 lists for the iPhone Duo simulators
  assert.equal(
    runtimeLabel("com.apple.CoreSimulator.SimRuntime.iOS-27-2-iPhone19-4"),
    "iOS 27.2"
  );
  assert.equal(
    runtimeLabel("com.apple.CoreSimulator.SimRuntime.iOS-27-2-1-iPhone19-4"),
    "iOS 27.2.1"
  );
  for (const bad of [
    "com.apple.CoreSimulator.SimRuntime.iOS-27-2-",
    "com.apple.CoreSimulator.SimRuntime.iOS-27-2-iPhone19-4-",
    "com.apple.CoreSimulator.SimRuntime.iOS-27-2-iPhone19-4-x-y",
    "com.apple.CoreSimulator.SimRuntime.iOS-27-2-iPhone19-4\n",
    "com.apple.CoreSimulator.SimRuntime.iOS-27-2-<b>",
    "com.apple.CoreSimulator.SimRuntime.tvOS-27-2-iPhone19-4",
  ])
    assert.equal(runtimeLabel(bad), null, bad);
  const list = parseDevices({
    devices: {
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2-iPhone19-4": [
        { udid: U1, name: "Duo Open", state: "Booted", isAvailable: true },
        { udid: U2, name: "Duo Closed", state: "Shutdown", isAvailable: true },
      ],
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [
        { udid: U3, name: "iPhone Air", state: "Shutdown", isAvailable: true },
      ],
    },
  });
  assert.deepEqual(
    list.map((d) => [d.name, d.runtime, d.state]),
    [
      ["Duo Open", "iOS 27.2", "booted"],
      ["Duo Closed", "iOS 27.2", "shutdown"],
      ["iPhone Air", "iOS 27.2", "shutdown"],
    ]
  );
});

test("the device list is checked, iOS only, booted first then newest", () => {
  const list = parseDevices({
    devices: {
      "com.apple.CoreSimulator.SimRuntime.iOS-26-0": [
        { udid: U3, name: "iPhone 16", state: "Shutdown", isAvailable: true },
      ],
      "com.apple.CoreSimulator.SimRuntime.iOS-27-1": [
        { udid: U1, name: "iPhone Air", state: "Shutdown", isAvailable: true },
        { udid: U2, name: "iPhone 17 Pro", state: "Booted", isAvailable: true },
        { udid: "not-a-udid", name: "x", state: "Booted" },
        { udid: U1, name: "dupe", state: "Booted" },
        {
          udid: "D27E077A-EB5C-4588-99A7-0567DA63FCEB",
          name: "gone",
          state: "Shutdown",
          isAvailable: false,
        },
        {
          udid: "E27E077A-EB5C-4588-99A7-0567DA63FCEB",
          name: "",
          state: "Shutdown",
        },
        null,
      ],
      "com.apple.CoreSimulator.SimRuntime.watchOS-12-0": [
        {
          udid: "F27E077A-EB5C-4588-99A7-0567DA63FCEB",
          name: "Watch",
          state: "Booted",
        },
      ],
    },
  });
  assert.deepEqual(
    list.map((d) => [d.name, d.runtime, d.state]),
    [
      ["iPhone 17 Pro", "iOS 27.1", "booted"],
      ["iPhone Air", "iOS 27.1", "shutdown"],
      ["iPhone 16", "iOS 26.0", "shutdown"],
    ]
  );
  for (const bad of [null, 1, "x", { devices: [] }, { devices: null }])
    assert.deepEqual(parseDevices(bad), []);
});

test("names are cut and stripped of control characters; the list is capped", () => {
  const many = Array.from({ length: 300 }, (_, i) => ({
    udid: `${i.toString(16).toUpperCase().padStart(8, "0")}-EB5C-4588-99A7-0567DA63FCEB`,
    name: `Phone\u0007 ${"x".repeat(200)}`,
    state: "Shutdown",
  }));
  const list = parseDevices({
    devices: { "com.apple.CoreSimulator.SimRuntime.iOS-27-1": many },
  });
  assert.equal(list.length, DEVICES_MAX);
  assert.ok(
    list.every((d) => d.name.length <= 120 && !d.name.includes("\u0007"))
  );
});

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "sim-simctl-"));
}

test("where simctl gives no start time, a running device's own start file gives it", () => {
  const root = fs.realpathSync(tmpDir());
  const data = path.join(root, "Devices", U1, "data");
  const run = path.join(data, "var", "run");
  fs.mkdirSync(run, { recursive: true });
  const plist = path.join(run, "launchd_bootstrap.plist");
  fs.writeFileSync(plist, "x");
  fs.utimesSync(plist, 1_796_269_895.415, 1_796_269_895.415);
  assert.equal(Math.round(bootFileTime(U1, data)!), 1_796_269_895_415);
  // a later start rewrites the file: a different time
  fs.utimesSync(plist, 1_796_269_909.052, 1_796_269_909.052);
  assert.equal(Math.round(bootFileTime(U1, data)!), 1_796_269_909_052);
  // only this device's own data folder is looked at
  assert.equal(bootFileTime(U2, data), undefined);
  assert.equal(bootFileTime(U1, `${data}/../data`), undefined);
  assert.equal(bootFileTime(U1, `relative/${U1}/data`), undefined);
  assert.equal(bootFileTime(U1, path.join(root, "Devices", U1)), undefined);
  assert.equal(bootFileTime(U1, `${data}\0`), undefined);
  assert.equal(bootFileTime("nope", data), undefined);
  // a link in place of the file is not followed
  fs.rmSync(plist);
  fs.symlinkSync("/etc/hosts", plist);
  assert.equal(bootFileTime(U1, data), undefined);
  fs.rmSync(plist);
  assert.equal(bootFileTime(U1, data), undefined);

  // The list as Xcode 27.2 prints it: no lastBootedAt, a dataPath
  const json = {
    devices: {
      "com.apple.CoreSimulator.SimRuntime.iOS-27-1": [
        { udid: U1, name: "iPhone Air", state: "Booted", dataPath: data },
        { udid: U2, name: "Duo", state: "Shutdown", dataPath: "/x/y" },
        {
          udid: U3,
          name: "Said",
          state: "Booted",
          dataPath: data,
          lastBootedAt: "2026-12-03T03:51:35Z",
        },
      ],
    },
  };
  const asked: string[] = [];
  const list = parseDevices(json, (udid, dataPath) => {
    asked.push(`${udid} ${dataPath}`);
    return 1234;
  });
  const of = (u: string) => list.find((d) => d.udid === u)!;
  // only the running device without a time from simctl is looked up
  assert.deepEqual(asked, [`${U1} ${data}`]);
  assert.equal(of(U1).bootedAt, 1234);
  assert.equal(of(U2).bootedAt, undefined);
  assert.equal(of(U3).bootedAt, Date.parse("2026-12-03T03:51:35Z"));
  // without a reader nothing is looked up at all
  assert.equal(
    parseDevices(json).find((d) => d.udid === U1)!.bootedAt,
    undefined
  );
  fs.rmSync(root, { recursive: true, force: true });
});

function fakeFile(dir: string, body: unknown, mode = 0o600) {
  const f = path.join(dir, "fake.json");
  fs.writeFileSync(f, JSON.stringify(body), { mode });
  fs.chmodSync(f, mode);
  return f;
}

test("AGENTOS_FAKE_SIM: only a valid description of safe files counts", () => {
  const dir = tmpDir();
  const helper = path.join(dir, "helper.mjs");
  const still = path.join(dir, "still.jpg");
  fs.writeFileSync(helper, "", { mode: 0o600 });
  fs.writeFileSync(still, "x", { mode: 0o600 });
  const good = {
    name: "Mac Studio",
    devices: [
      { udid: U1, name: "iPhone 17 Pro", runtime: "iOS 27.1", state: "Booted" },
    ],
    helper: [helper, "stream"],
    still,
  };
  assert.equal(readFakeSim(fakeFile(dir, good))?.name, "Mac Studio");
  assert.equal(readFakeSim(undefined), null);
  assert.equal(readFakeSim("relative.json"), null);
  assert.equal(
    readFakeSim(fakeFile(dir, { ...good, helper: ["rel.mjs"] })),
    null
  );
  assert.equal(
    readFakeSim(fakeFile(dir, { ...good, helper: [helper, "--evil arg"] })),
    null
  );
  assert.equal(readFakeSim(fakeFile(dir, { ...good, still: "/nope" })), null);
  assert.equal(
    readFakeSim(
      fakeFile(dir, { ...good, devices: [{ ...good.devices[0], udid: "x" }] })
    ),
    null
  );
  // A description anyone could write is ignored
  assert.equal(readFakeSim(fakeFile(dir, good, 0o666)), null);
  fs.chmodSync(helper, 0o666);
  assert.equal(readFakeSim(fakeFile(dir, good)), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the fake simctl boots, waits, shuts down and takes a still", async () => {
  const dir = tmpDir();
  const still = path.join(dir, "still.jpg");
  fs.writeFileSync(still, "jpeg");
  const s = fakeSimctl(
    {
      name: "Mac",
      devices: [
        { udid: U1, name: "iPhone", runtime: "iOS 27.1", state: "Shutdown" },
      ],
      helper: ["/x"],
      still,
    },
    50
  );
  assert.equal(
    (await s.screenshot(U1, "jpeg", path.join(dir, "a.jpg"))).code,
    1
  );
  assert.equal((await s.boot(U1)).code, 0);
  assert.equal((await s.list())[0].state, "booting");
  assert.equal((await s.bootstatus(U1)).code, 0);
  assert.equal((await s.list())[0].state, "booted");
  assert.equal((await s.boot(U1)).code, 1);
  assert.equal(
    (await s.screenshot(U1, "jpeg", path.join(dir, "a.jpg"))).code,
    0
  );
  assert.equal(fs.readFileSync(path.join(dir, "a.jpg"), "utf8"), "jpeg");
  assert.equal((await s.shutdown(U1)).code, 0);
  assert.equal((await s.list())[0].state, "shutdown");
  await assert.rejects(s.boot("bad"));
  fs.rmSync(dir, { recursive: true, force: true });
});
