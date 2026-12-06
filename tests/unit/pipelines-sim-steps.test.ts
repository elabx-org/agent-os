// A pipeline's simulator steps: their fields in the file, their words, who
// may run them, the run's own temporary simulator (made, counted, ended,
// swept, and never one AgentOS didn't make) and the step on the Mac, all
// against the fake simctl. No real simctl runs here.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parsePipeline, serializePipeline } from "../../lib/pipelines/format";
import {
  SIM_WORDS,
  cleanOpenUrl,
  cleanSimWire,
  hubSimWhyNot,
  isPlaceholder,
  macSimWhyNot,
  sameSimStep,
  shotKeepPaths,
  simDoingWords,
  simKeep,
  simOfTask,
  simStepLine,
  simStepWords,
  simTask,
  simWireOf,
  turnsSimulator,
} from "../../lib/pipelines/sim-steps";
import { runSimStep, type SimRunDeps } from "../../lib/pipelines/sim-run";
import {
  RECORD_FILE,
  endRunSims,
  makeRunSim,
  readRecords,
  sweepRunSims,
  type RunSimDeps,
} from "../../lib/sim/run-sims";
import {
  TEMP_SIM_NAME,
  fakeSimctl,
  parseRuntimes,
  pickRuntime,
} from "../../lib/sim/simctl";
import type { FakeDevice } from "../../lib/sim/platform";
import { usageViews, type UsageLine } from "../../lib/sim/usage";
import type { PipelineStepDef } from "../../lib/pipelines/types";

const RUN = "pl_1a2b3c4d5e6f";
const RUN2 = "pl_aaaaaaaaaaaa";
const OWN = "0B0B0B0B-1111-2222-3333-444444444444";
const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
]);

const file = (steps: unknown[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    version: 1,
    name: "Check",
    machine: "Mac",
    steps,
    ...extra,
  });

const parse = (steps: unknown[]) => parsePipeline(file(steps));

/** One step as the file reads it */
function stepOf(step: unknown): PipelineStepDef {
  const r = parse([step]);
  assert.ok(r.ok);
  return r.def.steps[0];
}

const INSTALL = {
  name: "Install",
  uses: "install-in-simulator",
  app: "build/App.app",
  device: "iPhone Duo",
};
const SHOTS = {
  name: "Shots",
  uses: "screenshots",
  shots: [
    { name: "Home" },
    { name: "Settings", wait_seconds: 5, open_url: "myapp://settings" },
    { name: "Web", open_url: "https://example.com/a" },
  ],
};

// ---- the file ----

test("simulator steps with their fields read and write back", () => {
  const r = parse([{ name: "Build", run: "make" }, INSTALL, SHOTS]);
  assert.ok(r.ok, r.ok ? "" : r.error);
  const steps = r.def.steps;
  assert.equal(steps[1].app, "build/App.app");
  assert.equal(steps[1].device, "iPhone Duo");
  assert.equal(steps[2].shots?.length, 3);
  // The default wait is left out; others kept
  assert.equal(steps[2].shots?.[0].wait_seconds, undefined);
  assert.equal(steps[2].shots?.[1].wait_seconds, 5);
  const again = parsePipeline(serializePipeline(r.def));
  assert.ok(again.ok);
  assert.deepEqual(again.def, r.def);
});

test("a bare uses step stays valid and runs nothing", () => {
  const r = parse([{ name: "Later", uses: "screenshots" }]);
  assert.ok(r.ok);
  assert.ok(isPlaceholder(r.def.steps[0]));
  assert.match(simStepWords(r.def.steps[0]), /nothing runs/);
});

test("bad simulator fields are refused", () => {
  const bad: [Record<string, unknown>, RegExp][] = [
    [{ ...INSTALL, app: undefined }, /app/i],
    [{ ...INSTALL, app: "../App.app" }, /app/i],
    [{ ...INSTALL, app: "/abs/App.app" }, /app/i],
    [{ ...INSTALL, app: "build/App" }, /app/i],
    [{ ...INSTALL, device: undefined }, /device/i],
    [{ ...INSTALL, device: "  iPhone" }, /device/i],
    [{ ...INSTALL, device: "x".repeat(61) }, /device/i],
    [{ ...INSTALL, bundle_id: "not a bundle" }, /bundle/i],
    [{ ...INSTALL, shots: [{ name: "A" }] }, /shots/i],
    [{ ...SHOTS, app: "build/App.app" }, /app/i],
    [{ ...SHOTS, shots: [] }, /shot/i],
    [
      {
        ...SHOTS,
        shots: Array.from({ length: 11 }, (_, i) => ({ name: `S${i}` })),
      },
      /shot/i,
    ],
    [{ ...SHOTS, shots: [{ name: "A", wait_seconds: 31 }] }, /wait|second/i],
    [{ ...SHOTS, shots: [{ name: "A", wait_seconds: 1.5 }] }, /wait|second/i],
    [{ ...SHOTS, shots: [{ name: "A", open_url: "javascript:x" }] }, /link/i],
    [{ ...SHOTS, shots: [{ name: "A", open_url: "file:///etc" }] }, /link/i],
    [{ ...SHOTS, shots: [{ name: "A", open_url: "a b://x" }] }, /link/i],
    [{ ...SHOTS, shots: [{ name: "A", extra: 1 }] }, /extra/i],
    [{ ...SHOTS, shots: [{ name: "Home" }, { name: "home" }] }, /name/i],
    [{ name: "Cmd", run: "make", device: "iPhone Air" }, /device/i],
  ];
  for (const [step, why] of bad) {
    const r = parse([step]);
    assert.equal(r.ok, false, JSON.stringify(step));
    if (!r.ok) assert.match(r.error, why, JSON.stringify(step));
  }
});

test("open_url: http, https with a host, or the app's own scheme, length-limited", () => {
  assert.equal(cleanOpenUrl("https://example.com"), "https://example.com");
  assert.equal(cleanOpenUrl("myapp://settings"), "myapp://settings");
  assert.equal(cleanOpenUrl("https://"), null);
  assert.equal(cleanOpenUrl("tel:123"), null);
  assert.equal(cleanOpenUrl("x-apple-health://"), null);
  assert.equal(cleanOpenUrl(`https://e.com/${"a".repeat(600)}`), null);
  assert.equal(cleanOpenUrl("myapp://a\u202eb"), null);
});

test("machine names with a curly apostrophe are accepted", () => {
  const r = parsePipeline(
    file([{ name: "Build", run: "make" }], {
      machine: "Elmer\u2019s Mac Studio",
    })
  );
  assert.ok(r.ok, r.ok ? "" : r.error);
  assert.equal(r.def.machine, "Elmer\u2019s Mac Studio");
  for (const name of ["Mac\u0000", " Mac", "Mac\u200b", "Mac\u2028x"]) {
    const bad = parsePipeline(
      file([{ name: "B", run: "x" }], { machine: name })
    );
    assert.equal(bad.ok, false, JSON.stringify(name));
  }
});

// ---- words ----

test("plain words for each step", () => {
  const r = parse([INSTALL, SHOTS]);
  assert.ok(r.ok);
  assert.equal(
    simStepWords(r.def.steps[0]),
    "Installs build/App.app in a temporary iPhone Duo and opens it."
  );
  assert.match(simStepWords(r.def.steps[1]), /^Takes 3 screenshots/);
  assert.match(
    simStepWords(r.def.steps[1]),
    /Settings \(opens myapp:\/\/settings first\)/
  );
});

test("a step's line on the run page: progress and plain failures", () => {
  assert.equal(
    simDoingWords([
      "AgentOS: Creating a temporary iPhone Duo (iOS 27.1)",
      "noise",
      "AgentOS: Shot 2 of 3: Settings",
    ]),
    "Shot 2 of 3: Settings"
  );
  assert.equal(simDoingWords(["AgentOS: anything else"]), null);
  const step = INSTALL as PipelineStepDef;
  const base = {
    machineName: "Mac",
    offline: false,
    startedAt: 1,
    endedAt: 2,
    createdAt: 0,
  };
  assert.equal(
    simStepLine(step, {
      ...base,
      state: "failed",
      endReason: "error",
      error: SIM_WORDS.limit("Mac", 2),
    }),
    SIM_WORDS.limit("Mac", 2)
  );
  assert.match(
    simStepLine(step, {
      ...base,
      state: "done",
      endReason: "exit",
      error: null,
    }),
    /Installed build\/App\.app in a temporary iPhone Duo/
  );
});

// ---- who may ----

test("the hub's checks: linked Mac, simulator on, capability, chats switch", () => {
  const ok = {
    linked: true,
    machineName: "Mac",
    simOn: true,
    canRun: true,
    chat: false,
    chatsAllowed: false,
  };
  assert.equal(hubSimWhyNot(ok), null);
  // Owner-started runs don't need the chats switch
  assert.equal(hubSimWhyNot({ ...ok, chat: false, chatsAllowed: false }), null);
  assert.equal(hubSimWhyNot({ ...ok, chat: true }), SIM_WORDS.chats_off("Mac"));
  assert.equal(hubSimWhyNot({ ...ok, chat: true, chatsAllowed: true }), null);
  assert.equal(hubSimWhyNot({ ...ok, linked: false }), SIM_WORDS.not_linked);
  assert.equal(hubSimWhyNot({ ...ok, simOn: false }), SIM_WORDS.hub_off);
  assert.equal(hubSimWhyNot({ ...ok, canRun: false }), SIM_WORDS.no_sim("Mac"));
});

test("the Mac's checks: commands, platform, simulator word, its chats half", () => {
  const ok = {
    macName: "Mac",
    commandsAllowed: true,
    simOn: true,
    platform: true,
    chat: false,
    chatsOn: false,
  };
  assert.equal(macSimWhyNot(ok), null);
  assert.equal(
    macSimWhyNot({ ...ok, commandsAllowed: false }),
    SIM_WORDS.commands_off("Mac")
  );
  assert.equal(macSimWhyNot({ ...ok, simOn: false }), SIM_WORDS.mac_off("Mac"));
  assert.equal(
    macSimWhyNot({ ...ok, platform: false }),
    SIM_WORDS.no_sim("Mac")
  );
  assert.equal(macSimWhyNot({ ...ok, chat: true }), SIM_WORDS.chats_off("Mac"));
  assert.equal(macSimWhyNot({ ...ok, chat: true, chatsOn: true }), null);
});

// ---- the wire ----

test("the wire carries the step, checked again on the Mac", () => {
  const r = parse([INSTALL, SHOTS]);
  assert.ok(r.ok);
  const w = simWireOf(r.def.steps[1], {
    id: RUN,
    idx: 1,
    chat: true,
    title: "Check #4",
  });
  assert.ok(w);
  assert.deepEqual(cleanSimWire(JSON.parse(JSON.stringify(w))), w);
  assert.deepEqual(simOfTask(simTask(w)), w);
  assert.ok(sameSimStep(w, r.def.steps[1]));
  assert.equal(sameSimStep(w, r.def.steps[0]), false);
  assert.deepEqual(simKeep(w), [
    ".agentos-screenshots/step-2/01-home.png",
    ".agentos-screenshots/step-2/02-settings.png",
    ".agentos-screenshots/step-2/03-web.png",
  ]);
  assert.equal(cleanSimWire({ ...w, extra: 1 }), null);
  assert.equal(cleanSimWire({ ...w, run: "pl_x" }), null);
  assert.equal(cleanSimWire({ ...w, shots: [] }), null);
  assert.equal(simOfTask(""), null);
  assert.equal(simOfTask("{bad"), null);
});

// ---- runtimes ----

test("runtimes from simctl: available iOS only, newest first, types checked", () => {
  const json = JSON.parse(
    fs.readFileSync(
      path.join(__dirname, "fixtures", "sim-runtimes.json"),
      "utf8"
    )
  );
  const rts = parseRuntimes(json);
  assert.deepEqual(
    rts.map((r) => r.label),
    ["iOS 27.1", "iOS 26.0"]
  );
  assert.deepEqual(
    rts[0].deviceTypes.map((t) => t.name),
    ["iPhone 17", "iPhone Duo"]
  );
  assert.equal(pickRuntime(rts, "iphone duo")?.runtime.label, "iOS 27.1");
  assert.equal(pickRuntime(rts, "iPhone Air")?.runtime.label, "iOS 26.0");
  assert.equal(pickRuntime(rts, "iPhone 17")?.runtime.label, "iOS 27.1");
  assert.equal(pickRuntime(rts, "iPhone 99"), null);
});

// ---- the run's temporary simulator ----

function rig(o: { most?: number; live?: number; own?: FakeDevice[] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pl-sim-"));
  const dir = path.join(root, "sim");
  const still = path.join(root, "still.png");
  fs.writeFileSync(still, PNG);
  const devices: FakeDevice[] = o.own ?? [
    {
      udid: OWN,
      name: "iPhone Duo",
      runtime: "iOS 27.1",
      state: "Shutdown",
    },
  ];
  const fake = { name: "Mac", devices, helper: ["/x"], still };
  const s = fakeSimctl(fake, 5);
  const over = new Set<string>();
  const deleted: string[] = [];
  const sims: RunSimDeps = {
    dir,
    simctl: s,
    now: () => Date.now(),
    runOver: (run) => over.has(run),
    liveCount: () => o.live ?? 0,
    most: () => o.most ?? 2,
    macName: () => "Mac",
    onDeleted: (rec) => deleted.push(rec.name),
  };
  return { root, dir, devices, s, over, deleted, sims };
}

const quiet = () => {};

test("a run makes its own named simulator of the newest runtime, recorded first", async () => {
  const r = rig();
  const said: string[] = [];
  const made = await makeRunSim(
    { run: RUN, step: "cmd_1", device: "iPhone Duo", title: "Check #4" },
    r.sims,
    (w) => said.push(w)
  );
  assert.ok(made.ok);
  assert.ok(made.made);
  assert.match(made.rec.name, TEMP_SIM_NAME);
  assert.match(made.rec.name, /^AgentOS run 1a2b3c /);
  assert.equal(made.rec.runtime, "iOS 27.1");
  const mine = r.devices.find((d) => d.udid === made.rec.udid);
  assert.equal(mine?.state, "Booted");
  // The owner's own iPhone Duo is never used
  assert.equal(r.devices.find((d) => d.udid === OWN)?.state, "Shutdown");
  assert.deepEqual(said, [
    "Creating a temporary iPhone Duo (iOS 27.1)",
    "Starting the temporary iPhone Duo",
  ]);
  const recs = readRecords(r.dir);
  assert.equal(recs.length, 1);
  assert.equal(recs[0].udid, made.rec.udid);
  assert.equal(fs.statSync(path.join(r.dir, RECORD_FILE)).mode & 0o777, 0o600);
  // A second install step of the run uses it again
  const again = await makeRunSim(
    { run: RUN, step: "cmd_2", device: "iPhone Duo" },
    r.sims,
    quiet
  );
  assert.ok(again.ok);
  assert.equal(again.made, false);
  assert.equal(again.rec.udid, made.rec.udid);
  const other = await makeRunSim(
    { run: RUN, step: "cmd_3", device: "iPhone 17" },
    r.sims,
    quiet
  );
  assert.deepEqual(other, {
    ok: false,
    error: SIM_WORDS.other_device("iPhone Duo"),
  });
});

test("no such device type, and the Mac's most at once, say why", async () => {
  const r = rig({ most: 1 });
  assert.deepEqual(
    await makeRunSim(
      { run: RUN, step: "c", device: "iPhone 99" },
      r.sims,
      quiet
    ),
    { ok: false, error: SIM_WORDS.no_device_type("iPhone 99", "Mac") }
  );
  r.devices[0].state = "Booted";
  assert.deepEqual(
    await makeRunSim(
      { run: RUN, step: "c", device: "iPhone Duo" },
      r.sims,
      quiet
    ),
    { ok: false, error: SIM_WORDS.limit("Mac", 1) }
  );
  r.devices[0].state = "Shutdown";
  const live = rig({ most: 1, live: 1 });
  assert.deepEqual(
    await makeRunSim(
      { run: RUN, step: "c", device: "iPhone Duo" },
      live.sims,
      quiet
    ),
    { ok: false, error: SIM_WORDS.limit("Mac", 1) }
  );
  assert.equal(readRecords(r.dir).length, 0);
});

test("the run's end shuts down and deletes only its own simulator", async () => {
  const r = rig();
  const a = await makeRunSim(
    { run: RUN, step: "c", device: "iPhone Duo" },
    r.sims,
    quiet
  );
  const b = await makeRunSim(
    { run: RUN2, step: "c", device: "iPhone Air" },
    r.sims,
    quiet
  );
  assert.ok(a.ok && b.ok);
  // A simulator the owner named like ours is never touched
  r.devices.push({
    udid: "0C0C0C0C-1111-2222-3333-444444444444",
    name: a.rec.name.replace(/ [0-9a-f]{4}$/, " ffff"),
    runtime: "iOS 27.1",
    state: "Booted",
  });
  assert.equal(await endRunSims(RUN, r.sims), 1);
  assert.equal(
    r.devices.some((d) => d.udid === a.rec.udid),
    false
  );
  assert.ok(r.devices.some((d) => d.udid === b.rec.udid));
  assert.ok(r.devices.some((d) => d.udid === OWN));
  assert.equal(r.devices.length, 3);
  assert.deepEqual(
    readRecords(r.dir).map((x) => x.run),
    [RUN2]
  );
  assert.deepEqual(r.deleted, [a.rec.name]);
});

test("the sweep deletes the simulators of runs that are over, and nothing else", async () => {
  const r = rig();
  const a = await makeRunSim(
    { run: RUN, step: "c", device: "iPhone Duo" },
    r.sims,
    quiet
  );
  const b = await makeRunSim(
    { run: RUN2, step: "c", device: "iPhone Air" },
    r.sims,
    quiet
  );
  assert.ok(a.ok && b.ok);
  assert.equal(await sweepRunSims(r.sims), 0);
  r.over.add(RUN);
  assert.equal(await sweepRunSims(r.sims), 1);
  assert.equal(
    r.devices.some((d) => d.udid === a.rec.udid),
    false
  );
  assert.ok(r.devices.some((d) => d.udid === b.rec.udid));
  assert.ok(r.devices.some((d) => d.udid === OWN));
});

test("a create that never answered is found by its recorded name at the end", async () => {
  const r = rig();
  const create = r.s.create!.bind(r.s);
  r.s.create = async (name, type, rt) => {
    await create(name, type, rt);
    return { code: 1, stdout: Buffer.alloc(0), stderr: "timed out" };
  };
  const made = await makeRunSim(
    { run: RUN, step: "c", device: "iPhone Duo" },
    r.sims,
    quiet
  );
  assert.deepEqual(made, {
    ok: false,
    error: SIM_WORDS.create_failed("iPhone Duo"),
  });
  assert.equal(r.devices.length, 2);
  r.over.add(RUN);
  assert.equal(await sweepRunSims(r.sims), 1);
  assert.deepEqual(
    r.devices.map((d) => d.udid),
    [OWN]
  );
  assert.equal(readRecords(r.dir).length, 0);
});

test("a run that ended while it was being made makes nothing", async () => {
  const r = rig();
  r.over.add(RUN);
  assert.deepEqual(
    await makeRunSim(
      { run: RUN, step: "c", device: "iPhone Duo" },
      r.sims,
      quiet
    ),
    { ok: false, error: SIM_WORDS.stopped }
  );
  assert.equal(r.devices.length, 1);
});

// ---- the step on the Mac ----

function stepRig(
  o: { chat?: boolean; chatsOn?: boolean; turns?: boolean } = {}
) {
  const r = rig();
  const cwd = path.join(r.root, "copy");
  const app = path.join(cwd, "build", "App.app");
  fs.mkdirSync(app, { recursive: true });
  fs.writeFileSync(
    path.join(app, "Info.plist"),
    JSON.stringify({
      CFBundleIdentifier: "com.example.app",
      CFBundleSupportedPlatforms: ["iPhoneSimulator"],
      CFBundleURLTypes: [{ CFBundleURLSchemes: ["MyApp"] }],
    })
  );
  const usage: UsageLine[] = [];
  const deps: SimRunDeps = {
    sims: r.sims,
    commandsAllowed: () => true,
    simOn: () => true,
    platform: () => true,
    chatsOn: () => o.chatsOn ?? false,
    usage: (l) => usage.push(l),
    sleep: async () => {},
    orient: async (udid, how) => {
      turned.push(`${udid} ${how}`);
      return o.turns ?? true;
    },
  };
  const turned: string[] = [];
  const said: string[] = [];
  const run = (step: Record<string, unknown>, idx: number) => {
    const p = parse([step]);
    assert.ok(p.ok);
    const wire = simWireOf(p.def.steps[0], {
      id: RUN,
      idx,
      chat: o.chat ?? false,
      title: "Check #4",
    })!;
    return runSimStep(
      {
        cmd: `cmd_00000000000${idx}`,
        wire,
        cwd,
        say: (l) => said.push(l),
        signal: new AbortController().signal,
      },
      deps
    );
  };
  return { ...r, cwd, usage, said, turned, run };
}

test("install then screenshots: opened, one PNG per shot where kept files are", async () => {
  const r = stepRig();
  assert.deepEqual(await r.run(INSTALL, 0), { ok: true });
  assert.ok(r.said.includes("AgentOS: Opened com.example.app"));
  assert.deepEqual(await r.run(SHOTS, 1), { ok: true });
  assert.ok(r.said.includes("AgentOS: Shot 2 of 3: Settings"));
  for (const rel of shotKeepPaths(1, SHOTS.shots)) {
    const bytes = fs.readFileSync(path.join(r.cwd, rel));
    assert.ok(bytes.subarray(0, 8).equals(PNG.subarray(0, 8)), rel);
  }
  const rec = readRecords(r.dir)[0];
  assert.deepEqual(rec.schemes, ["myapp"]);
  // Recent use: the pipeline's lines, as one group
  assert.deepEqual(
    r.usage.map((l) => l.kind),
    ["start", "install", "launch", "screenshot"]
  );
  assert.ok(r.usage.every((l) => l.pipeline === "Check #4"));
  const views = usageViews(r.usage);
  assert.equal(views.length, 1);
});

test("screenshots with no install step earlier fail clearly", async () => {
  const r = stepRig();
  assert.deepEqual(await r.run(SHOTS, 0), {
    ok: false,
    error: SIM_WORDS.no_install,
  });
});

test("app not found, and not a simulator app, say so", async () => {
  const r = stepRig();
  assert.deepEqual(await r.run({ ...INSTALL, app: "build/Other.app" }, 0), {
    ok: false,
    error: SIM_WORDS.no_app("build/Other.app"),
  });
  fs.writeFileSync(
    path.join(r.cwd, "build", "App.app", "Info.plist"),
    JSON.stringify({
      CFBundleIdentifier: "com.example.app",
      CFBundleSupportedPlatforms: ["iPhoneOS"],
    })
  );
  assert.deepEqual(await r.run(INSTALL, 0), {
    ok: false,
    error: SIM_WORDS.not_sim_app("build/App.app"),
  });
  assert.equal(readRecords(r.dir).length, 0);
});

test("an app path through a link out of the copy is refused", async () => {
  const r = stepRig();
  const outside = path.join(r.root, "outside.app");
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(r.cwd, "build", "Link.app"));
  assert.deepEqual(await r.run({ ...INSTALL, app: "build/Link.app" }, 0), {
    ok: false,
    error: SIM_WORDS.no_app("build/Link.app"),
  });
});

test("a chat's run needs this Mac's chats switch; an owner's doesn't", async () => {
  const chat = stepRig({ chat: true, chatsOn: false });
  assert.deepEqual(await chat.run(INSTALL, 0), {
    ok: false,
    error: SIM_WORDS.chats_off("Mac"),
  });
  const allowed = stepRig({ chat: true, chatsOn: true });
  assert.deepEqual(await allowed.run(INSTALL, 0), { ok: true });
  const owner = stepRig({ chat: false, chatsOn: false });
  assert.deepEqual(await owner.run(INSTALL, 0), { ok: true });
});

test("a link to a scheme the app doesn't declare isn't opened", async () => {
  const r = stepRig();
  assert.deepEqual(await r.run(INSTALL, 0), { ok: true });
  const step = {
    name: "Shots",
    uses: "screenshots",
    shots: [{ name: "Other", open_url: "otherapp://x" }],
  };
  assert.deepEqual(await r.run(step, 1), {
    ok: false,
    error: SIM_WORDS.url_scheme("otherapp"),
  });
});

test("a shot's orientation: checked, said in words, turned before the shot", async () => {
  const bad = parse([
    {
      name: "Shots",
      uses: "screenshots",
      shots: [{ name: "Wide", orientation: "sideways" }],
    },
  ]);
  assert.ok(!bad.ok);
  const step = {
    name: "Shots",
    uses: "screenshots",
    shots: [
      { name: "Wide", orientation: "landscape-left" },
      { name: "Tall", orientation: "portrait", wait_seconds: 3 },
      { name: "As is" },
    ],
  };
  const p = parse([step]);
  assert.ok(p.ok);
  assert.deepEqual(p.def.steps[0].shots?.[0], {
    name: "Wide",
    orientation: "landscape-left",
  });
  assert.equal(
    simStepWords(p.def.steps[0]),
    "Takes 3 screenshots of the temporary simulator: Wide (held turned left), Tall (held upright), As is."
  );
  // Through the wire and back: the same step
  const wire = simWireOf(p.def.steps[0], {
    id: RUN,
    idx: 1,
    chat: false,
    title: "Check #4",
  })!;
  assert.deepEqual(cleanSimWire(JSON.parse(JSON.stringify(wire))), wire);
  assert.equal(turnsSimulator(wire), true);
  assert.equal(turnsSimulator({ shots: [{ name: "x" }] }), false);
  const r = stepRig();
  assert.deepEqual(await r.run(INSTALL, 0), { ok: true });
  assert.deepEqual(await r.run(step, 1), { ok: true });
  const udid = readRecords(r.dir)[0].udid;
  assert.deepEqual(r.turned, [`${udid} landscape-left`, `${udid} portrait`]);
  assert.ok(r.said.includes("AgentOS: Holding the simulator turned left"));
  assert.equal(
    simDoingWords(["AgentOS: Holding the simulator upright"]),
    "Holding the simulator upright"
  );
  // devicectl refuses: the step fails and says which shot
  const no = stepRig({ turns: false });
  assert.deepEqual(await no.run(INSTALL, 0), { ok: true });
  assert.deepEqual(await no.run(step, 1), {
    ok: false,
    error: SIM_WORDS.turn_failed("Wide"),
  });
});

// ---- the step as a command run: its state file, like the wrapper's ----

test("a simulator step writes its run's state the way the wrapper does, and stops", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "pl-sim-home-"));
  const was = process.env.AGENT_OS_HOME;
  process.env.AGENT_OS_HOME = home;
  try {
    const { startSimStep, simStepGoing, abortSimStep } =
      await import("../../lib/pipelines/sim-exec");
    const { readState } = await import("../../lib/commands/exec");
    const r = stepRig();
    const p = parse([INSTALL]);
    assert.ok(p.ok);
    const wire = simWireOf(p.def.steps[0], {
      id: RUN,
      idx: 0,
      chat: false,
      title: "Check #4",
    })!;
    const deps: SimRunDeps = {
      sims: r.sims,
      commandsAllowed: () => true,
      simOn: () => true,
      platform: () => true,
      chatsOn: () => false,
      usage: () => {},
      sleep: async () => {},
      orient: async () => true,
    };
    const id = "cmd_0000000000a1";
    await startSimStep({ id, limit_ms: 60_000 }, wire, r.cwd, undefined, deps);
    for (let i = 0; i < 200 && simStepGoing(id); i++)
      await new Promise((res) => setTimeout(res, 10));
    const st = readState(id);
    assert.equal(st?.final, true);
    assert.equal(st?.reason, "exit");
    assert.equal(st?.exitCode, 0);

    // A failure: its reason is the plain sentence
    const id2 = "cmd_0000000000a2";
    const bad = simWireOf(stepOf({ ...INSTALL, app: "build/None.app" }), {
      id: RUN,
      idx: 0,
      chat: false,
      title: "Check #4",
    })!;
    await startSimStep(
      { id: id2, limit_ms: 60_000 },
      bad,
      r.cwd,
      undefined,
      deps
    );
    for (let i = 0; i < 200 && simStepGoing(id2); i++)
      await new Promise((res) => setTimeout(res, 10));
    const st2 = readState(id2);
    assert.equal(st2?.reason, "error");
    assert.equal(st2?.error, SIM_WORDS.no_app("build/None.app"));

    // Stopped: it ends as cancelled at its next check
    const id3 = "cmd_0000000000a3";
    let release = () => {};
    const slow: SimRunDeps = {
      ...deps,
      sleep: (_ms, signal) =>
        new Promise<void>((res) => {
          release = res;
          signal.addEventListener("abort", () => res());
        }),
    };
    const shots = simWireOf(stepOf(SHOTS), {
      id: RUN,
      idx: 1,
      chat: false,
      title: "Check #4",
    })!;
    await startSimStep(
      { id: id3, limit_ms: 60_000 },
      shots,
      r.cwd,
      undefined,
      slow
    );
    for (let i = 0; i < 100 && !readState(id3); i++)
      await new Promise((res) => setTimeout(res, 10));
    await new Promise((res) => setTimeout(res, 50));
    assert.ok(simStepGoing(id3));
    assert.ok(abortSimStep(id3, "cancelled"));
    release();
    for (let i = 0; i < 200 && simStepGoing(id3); i++)
      await new Promise((res) => setTimeout(res, 10));
    assert.equal(readState(id3)?.reason, "cancelled");
  } finally {
    if (was === undefined) delete process.env.AGENT_OS_HOME;
    else process.env.AGENT_OS_HOME = was;
  }
});
