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
  appFolderOf,
  realSimctl,
  runtimeLabel,
  type RunResult,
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
  // devicectl's orientation set: "works" or "fails"; anything else is left out
  for (const [orientation, kept] of [
    ["works", "works"],
    ["fails", "fails"],
    ["sometimes", undefined],
    [1, undefined],
  ] as const)
    assert.equal(
      readFakeSim(
        fakeFile(dir, {
          ...good,
          devices: [{ ...good.devices[0], orientation }],
        })
      )?.devices[0].orientation,
      kept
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

test("the fake simctl installs an app folder on a booted device, then opens it", async () => {
  const dir = tmpDir();
  const app = path.join(dir, "build", "Feather.app");
  fs.mkdirSync(app, { recursive: true });
  fs.writeFileSync(
    path.join(app, "Info.plist"),
    JSON.stringify({ CFBundleIdentifier: "com.example.Feather" })
  );
  const s = fakeSimctl(
    {
      name: "Mac",
      devices: [
        { udid: U1, name: "iPhone", runtime: "iOS 27.1", state: "Shutdown" },
      ],
      helper: ["/x"],
      still: path.join(dir, "none"),
    },
    10
  );
  assert.equal((await s.install(U1, app)).code, 1, "not booted");
  await s.boot(U1);
  await s.bootstatus(U1);
  assert.equal(await s.appInstalled(U1, "com.example.Feather"), false);
  assert.equal((await s.launch(U1, "com.example.Feather")).code, 1);
  assert.equal((await s.install(U1, app)).code, 0);
  assert.equal(await s.appInstalled(U1, "com.example.Feather"), true);
  assert.equal((await s.launch(U1, "com.example.Feather")).code, 0);
  assert.deepEqual(await s.readAppInfo(app), {
    CFBundleIdentifier: "com.example.Feather",
  });
  // an app with no bundle id isn't installed
  const bare = path.join(dir, "Bare.app");
  fs.mkdirSync(bare);
  assert.equal((await s.install(U1, bare)).code, 1);
  await assert.rejects(s.install(U1, "relative/X.app"));
  await assert.rejects(s.install(U1, path.join(dir, "notanapp")));
  await assert.rejects(s.launch(U1, "-x.y"));
  await assert.rejects(s.appInstalled(U1, "a;b"));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the real simctl's argument lists for install, open and the app check; plutil's", async () => {
  const calls: { args: string[]; ms: number }[] = [];
  const plists: string[][] = [];
  const ok = (stdout = ""): RunResult => ({
    code: 0,
    stdout: Buffer.from(stdout),
    stderr: "",
  });
  const s = realSimctl(
    null,
    async (args, ms) => {
      calls.push({ args, ms });
      return args[0] === "get_app_container"
        ? { code: 2, stdout: Buffer.alloc(0), stderr: "No such app" }
        : ok();
    },
    async (args) => {
      plists.push(args);
      return ok(JSON.stringify({ CFBundleIdentifier: "com.example.App" }));
    }
  );
  await s.install(U1, "/Users/me/.agent-os/sim/tmp/install-1/b/X.app");
  await s.launch(U1, "com.example.App");
  assert.equal(await s.appInstalled(U1, "com.example.App"), false);
  assert.deepEqual(await s.readAppInfo("/t/My App.app"), {
    CFBundleIdentifier: "com.example.App",
  });
  assert.deepEqual(calls, [
    {
      args: ["install", U1, "/Users/me/.agent-os/sim/tmp/install-1/b/X.app"],
      ms: 300_000,
    },
    { args: ["launch", U1, "com.example.App"], ms: 30_000 },
    {
      args: ["get_app_container", U1, "com.example.App", "app"],
      ms: 10_000,
    },
  ]);
  assert.deepEqual(plists, [
    ["-convert", "json", "-o", "-", "/t/My App.app/Info.plist"],
  ]);
  // nothing reaches simctl that isn't checked
  await assert.rejects(s.install("bad", "/x/X.app"));
  await assert.rejects(s.install(U1, "-x.app"));
  await assert.rejects(s.launch(U1, "--console"));
  await assert.rejects(s.launch(U1, "com.example.App;reboot"));
  assert.equal(calls.length, 3);
});

test("an installed app's folder: simctl's answer is checked, and the fake keeps what the app said", async () => {
  const real = realSimctl(
    null,
    async (args) => ({
      code: 0,
      stdout: Buffer.from(
        args[2] === "com.example.App"
          ? "/Users/me/Library/Developer/CoreSimulator/Devices/x/data/Containers/Bundle/Application/y/Feather.app\n"
          : "relative/X.app\n"
      ),
      stderr: "",
    }),
    async () => ({ code: 1, stdout: Buffer.alloc(0), stderr: "" })
  );
  assert.equal(
    await real.appContainer!(U1, "com.example.App"),
    "/Users/me/Library/Developer/CoreSimulator/Devices/x/data/Containers/Bundle/Application/y/Feather.app"
  );
  assert.equal(await real.appContainer!(U1, "com.example.Other"), null);
  assert.equal(appFolderOf(Buffer.from("/a/X.app\n/b/Y.app")), null);
  assert.equal(appFolderOf(Buffer.from("/a/notes")), null);
  const dir = tmpDir();
  const app = path.join(dir, "Feather.app");
  fs.mkdirSync(app);
  fs.writeFileSync(
    path.join(app, "Info.plist"),
    JSON.stringify({
      CFBundleIdentifier: "com.example.Feather",
      CFBundleName: "Feather",
    })
  );
  const s = fakeSimctl({
    name: "Mac",
    devices: [
      { udid: U1, name: "iPhone", runtime: "iOS 27.1", state: "Booted" },
    ],
    helper: ["/x"],
    still: path.join(dir, "none"),
  });
  assert.equal(await s.appContainer!(U1, "com.example.Feather"), null);
  assert.equal((await s.install(U1, app)).code, 0);
  fs.rmSync(dir, { recursive: true, force: true });
  const folder = await s.appContainer!(U1, "com.example.Feather");
  assert.ok(folder);
  assert.equal((await s.readAppInfo(folder!))?.CFBundleName, "Feather");
});

test("used: simctl's lastUsedAt, or running; never started ones are not", () => {
  const list = parseDevices({
    devices: {
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [
        {
          udid: U1,
          name: "iPhone Duo",
          state: "Shutdown",
          lastUsedAt: "2026-12-03T03:51:35Z",
        },
        { udid: U2, name: "iPad Pro", state: "Shutdown" },
        { udid: U3, name: "iPhone Air", state: "Booted" },
        {
          udid: "D27E077A-EB5C-4588-99A7-0567DA63FCEB",
          name: "iPad Air",
          state: "Shutdown",
          lastUsedAt: 12,
        },
      ],
    },
  });
  const of = (u: string) => list.find((d) => d.udid === u)!.used;
  assert.equal(of(U1), true, "lastUsedAt");
  assert.equal(of(U2), false, "no lastUsedAt, shut down");
  assert.equal(of(U3), true, "running");
  assert.equal(
    of("D27E077A-EB5C-4588-99A7-0567DA63FCEB"),
    false,
    "not a string"
  );
});

test("the rig's fake: used unless it says used: false while shut down", async () => {
  const s = fakeSimctl({
    name: "Mac Studio",
    devices: [
      { udid: U1, name: "A", runtime: "iOS 27.2", state: "Shutdown" },
      {
        udid: U2,
        name: "B",
        runtime: "iOS 27.2",
        state: "Shutdown",
        used: false,
      },
      {
        udid: U3,
        name: "C",
        runtime: "iOS 27.2",
        state: "Booted",
        used: false,
      },
    ],
    helper: [],
    still: "",
  });
  const list = await s.list();
  assert.deepEqual(
    list.map((d) => d.used),
    [true, false, true]
  );
});

test("a two-screen device's screenshot picks the main screen", async () => {
  const { primaryDisplay } = await import("../../lib/sim/simctl");
  const said =
    "An error was encountered processing the command (domain=NSPOSIXErrorDomain, code=22):\n" +
    "Cannot choose between 2 displays. Specify one with --display:\n" +
    "    --display=3  LCD-1 (primary-1) 2007x2853\n" +
    "    --display=1  LCD (primary) 1398x2034\nInvalid argument\n";
  assert.equal(primaryDisplay(said), "1");
  assert.equal(primaryDisplay("Device not booted"), null);
  assert.equal(
    primaryDisplay(
      "Cannot choose between 2 displays.\n --display=7 A 1x1\n --display=9 B 1x1"
    ),
    "7"
  );
});
