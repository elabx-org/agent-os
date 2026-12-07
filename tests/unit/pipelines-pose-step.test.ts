/**
 * Screenshots in each fold pose (lib/pipelines/sim-run.ts runPoseStep) on
 * a fake Mac: after the run's install step, one PNG per pose, named by
 * the pose, where the step's kept files are; the simulator's own refusals
 * in the step's words; no install step, no simulator, the simulator off:
 * a plain failure. And on the hub (poseWhyNot): poses AgentOS can't set,
 * a machine without the simulator, and an older Mac are refused first.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parsePipeline } from "../../lib/pipelines/format";
import {
  POSE_WORDS,
  poseKeep,
  poseWireOf,
} from "../../lib/pipelines/extra-steps";
import { SIM_WORDS, simWireOf } from "../../lib/pipelines/sim-steps";
import {
  runPoseStep,
  runSimStep,
  type PoseRunDeps,
} from "../../lib/pipelines/sim-run";
import { readRecords, type RunSimDeps } from "../../lib/sim/run-sims";
import { fakeSimctl } from "../../lib/sim/simctl";
import type { ChatPose } from "../../lib/sim/chat-types";
import type { FakeDevice } from "../../lib/sim/platform";
import type { UsageLine } from "../../lib/sim/usage";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-plpose-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home", ".agent-os");
process.env.HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });

const RUN = "pl_1a2b3c4d5e6f";
const OWN = "0B0B0B0B-1111-2222-3333-444444444444";
const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
]);
const INSTALL = {
  name: "Install",
  uses: "install-in-simulator",
  app: "build/App.app",
  device: "iPhone Duo",
};

const stepOf = (step: unknown) => {
  const r = parsePipeline(
    JSON.stringify({ version: 1, name: "Check", machine: "Mac", steps: [step] })
  );
  assert.ok(r.ok, r.ok ? "" : r.error);
  return r.def.steps[0];
};

function rig(
  o: {
    pose?: (pose: ChatPose) => { ok: true } | { ok: false; error: string };
    shot?: () => Uint8Array | { error: string };
    simOn?: boolean;
  } = {}
) {
  const root = fs.mkdtempSync(path.join(tmp, "mac-"));
  const dir = path.join(root, "sim");
  const still = path.join(root, "still.png");
  fs.writeFileSync(still, PNG);
  const devices: FakeDevice[] = [
    { udid: OWN, name: "iPhone Duo", runtime: "iOS 27.1", state: "Shutdown" },
  ];
  const s = fakeSimctl({ name: "Mac", devices, helper: ["/x"], still }, 5);
  const sims: RunSimDeps = {
    dir,
    simctl: s,
    now: () => Date.now(),
    runOver: () => false,
    liveCount: () => 0,
    most: () => 2,
    macName: () => "Mac",
  };
  const cwd = path.join(root, "copy");
  const app = path.join(cwd, "build", "App.app");
  fs.mkdirSync(app, { recursive: true });
  fs.writeFileSync(
    path.join(app, "Info.plist"),
    JSON.stringify({
      CFBundleIdentifier: "com.example.app",
      CFBundleSupportedPlatforms: ["iPhoneSimulator"],
    })
  );
  const posed: string[] = [];
  const usage: UsageLine[] = [];
  const base = {
    sims,
    commandsAllowed: () => true,
    simOn: () => o.simOn ?? true,
    platform: () => true,
    chatsOn: () => false,
    usage: (l: UsageLine) => usage.push(l),
    sleep: async () => {},
  };
  const deps: PoseRunDeps = {
    ...base,
    pose: async (udid, pose) => {
      posed.push(`${udid} ${pose}`);
      return o.pose?.(pose) ?? { ok: true };
    },
    shot: async () => o.shot?.() ?? new Uint8Array(PNG),
  };
  const said: string[] = [];
  const install = () =>
    runSimStep(
      {
        cmd: "cmd_000000000001",
        wire: simWireOf(stepOf(INSTALL), {
          id: RUN,
          idx: 0,
          chat: false,
          title: "Check #4",
        })!,
        cwd,
        say: (l) => said.push(l),
        signal: new AbortController().signal,
      },
      { ...base, orient: async () => true }
    );
  const poses = (step: Record<string, unknown>, idx = 1) => {
    const wire = poseWireOf(stepOf(step), {
      id: RUN,
      idx,
      chat: false,
      title: "Check #4",
    })!;
    return {
      wire,
      result: runPoseStep(
        {
          cmd: "cmd_000000000002",
          wire,
          cwd,
          say: (l) => said.push(l),
          signal: new AbortController().signal,
        },
        deps
      ),
    };
  };
  return { cwd, dir, posed, usage, said, install, poses };
}

test("one picture per pose, named by the pose, where the step's kept files are", async () => {
  const r = rig();
  assert.deepEqual(await r.install(), { ok: true });
  const udid = readRecords(r.dir)[0].udid;
  const { wire, result } = r.poses({
    name: "Poses",
    screenshots: { app: "com.example.app", poses: "all" },
  });
  assert.deepEqual(await result, { ok: true });
  assert.deepEqual(r.posed, [`${udid} closed`, `${udid} open`, `${udid} book`]);
  const kept = poseKeep(wire);
  assert.deepEqual(kept, [
    ".agentos-screenshots/step-2/01-closed.png",
    ".agentos-screenshots/step-2/02-open.png",
    ".agentos-screenshots/step-2/03-book.png",
  ]);
  for (const rel of kept) {
    const bytes = fs.readFileSync(path.join(r.cwd, rel));
    assert.ok(bytes.subarray(0, 8).equals(PNG.subarray(0, 8)), rel);
  }
  assert.ok(r.said.includes("AgentOS: Opening com.example.app"));
  assert.ok(r.usage.some((l) => l.kind === "screenshot" && l.n === 3));
});

test("no install step earlier: it fails plainly, nothing posed", async () => {
  const r = rig();
  const { result } = r.poses({
    name: "Poses",
    screenshots: { poses: ["open"] },
  });
  assert.deepEqual(await result, { ok: false, error: SIM_WORDS.no_install });
  assert.deepEqual(r.posed, []);
});

test("the simulator turned off on the Mac: refused before anything", async () => {
  const r = rig();
  assert.deepEqual(await r.install(), { ok: true });
  const off = rig({ simOn: false });
  const { result } = off.poses({
    name: "Poses",
    screenshots: { poses: ["open"] },
  });
  const said = await result;
  assert.equal(said.ok, false);
  assert.match((said as { error: string }).error, /simulator/i);
  assert.notEqual((said as { error: string }).error, SIM_WORDS.no_install);
  assert.deepEqual(off.posed, []);
});

test("a simulator that can't fold, or a pose that fails: the step says why", async () => {
  const r = rig({
    pose: (pose) =>
      pose === "open"
        ? { ok: false, error: POSE_WORDS.no_pose_here("iPhone Duo", "Mac") }
        : { ok: true },
  });
  assert.deepEqual(await r.install(), { ok: true });
  const { result } = r.poses({
    name: "Poses",
    screenshots: { poses: ["closed", "open"] },
  });
  assert.deepEqual(await result, {
    ok: false,
    error: POSE_WORDS.no_pose_here("iPhone Duo", "Mac"),
  });
  // A screenshot that isn't a PNG
  const bad = rig({ shot: () => new Uint8Array([1, 2, 3]) });
  assert.deepEqual(await bad.install(), { ok: true });
  const shot = bad.poses({ name: "Poses", screenshots: { poses: ["book"] } });
  assert.deepEqual(await shot.result, {
    ok: false,
    error: POSE_WORDS.shot_failed("book"),
  });
});

test("on the hub: unsettable poses, no simulator, an older Mac refused first", async () => {
  const caps = new Map<string, Set<string>>();
  (globalThis as unknown as Record<string, unknown>).__agentosLinkHub = {
    presence: () => "online",
    hasCap: (id: string, cap: string) => caps.get(id)?.has(cap) ?? false,
    tellAgents: () => {},
    tellUp: () => {},
  };
  const { poseWhyNot } = await import("../../lib/pipelines/hub");
  const words = await import("../../lib/link/sim-word");
  const mac = {
    id: "m_00000000000a",
    name: "Mac",
    machine: { id: "m_00000000000a", name: "Mac", agents: 1 },
  } as unknown as Parameters<typeof poseWhyNot>[1];
  const def = (poses: unknown) => ({
    steps: [stepOf({ name: "P", screenshots: { poses } })],
  });
  assert.equal(
    poseWhyNot(def(["tabletop"]), mac, false),
    POSE_WORDS.cant_set(["tabletop"])
  );
  // No simulator words from that machine at all
  const none = poseWhyNot(def("all"), mac, false);
  assert.ok(none && none !== POSE_WORDS.old("Mac"), none ?? "");
  // A Mac with the simulator for pipelines, but not this step
  caps.set(
    "m_00000000000a",
    new Set([words.CAP_SIM, words.CAP_PIPE_SIM, words.CAP_PIPE_TURN])
  );
  const old = poseWhyNot(def("all"), mac, false);
  assert.ok(old !== null);
  // A pipeline without pose steps doesn't ask
  assert.equal(
    poseWhyNot({ steps: [stepOf({ name: "B", run: "make" })] }, mac, false),
    null
  );
});
