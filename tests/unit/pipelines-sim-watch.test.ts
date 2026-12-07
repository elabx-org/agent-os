/**
 * "Watch the simulator" from a pipeline run's step (lib/pipelines/sim-watch.ts):
 * offered only for a running step that uses the run's simulator, with Labs'
 * iOS Simulator on; it opens the run's machine ("here" for this server)
 * with the run's own temporary simulator chosen.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  WATCH_SIM_WORDS,
  pickRunSim,
  runSimPrefix,
  simWatchOf,
} from "../../lib/pipelines/sim-watch";
import { tempSimName } from "../../lib/sim/run-sims";
import { TEMP_SIM_NAME } from "../../lib/sim/simctl";
import {
  pipelineStepFacts,
  runDefinition,
} from "../../lib/runs/pipeline-steps";
import type { CommandRun } from "../../lib/commands/types";
import type {
  PipelineRunRow,
  PipelineStepRow,
} from "../../lib/pipelines/types";

const RUN = "pl_0123456789ab";

const on = {
  simOn: true,
  usesSimulator: true,
  state: "going",
  run: RUN,
  machineId: "m_00000000000a",
};

test("offered only for a running simulator step with the simulator on", () => {
  assert.deepEqual(simWatchOf(on), {
    target: "m_00000000000a",
    namePrefix: "AgentOS run 012345 ",
  });
  // this server's own simulator is the panel's "here"
  assert.equal(simWatchOf({ ...on, machineId: "hub" })?.target, "here");
  assert.equal(simWatchOf({ ...on, simOn: false }), null);
  assert.equal(simWatchOf({ ...on, usesSimulator: false }), null);
  for (const state of ["waiting", "passed", "failed", "cancelled", "skipped"])
    assert.equal(simWatchOf({ ...on, state }), null, state);
  assert.equal(simWatchOf({ ...on, run: "pl_../x" }), null);
  assert.equal(simWatchOf({ ...on, machineId: "" }), null);
  assert.equal(WATCH_SIM_WORDS.button, "Watch the simulator");
});

test("the prefix is the start of the run's temporary simulator's name", () => {
  const name = tempSimName(RUN, Buffer.from([0x9f, 0x8e]));
  assert.ok(TEMP_SIM_NAME.test(name));
  assert.ok(name.startsWith(runSimPrefix(RUN)));
  const devices = [
    { udid: "A", name: "iPhone 17", state: "booted" },
    { udid: "B", name: "AgentOS run 012345 aaaa", state: "shutdown" },
    { udid: "C", name: "AgentOS run 012345 bbbb", state: "booted" },
    { udid: "D", name: "AgentOS run 999999 cccc", state: "booted" },
  ];
  assert.equal(pickRunSim(devices, runSimPrefix(RUN))?.udid, "C");
  assert.equal(pickRunSim(devices.slice(0, 2), runSimPrefix(RUN))?.udid, "B");
  assert.equal(pickRunSim(devices.slice(0, 1), runSimPrefix(RUN)), null);
});

test("a run's facts say which steps use the simulator", () => {
  const text = JSON.stringify({
    version: 1,
    name: "iOS",
    machine: "Mac Studio",
    steps: [
      { name: "Build", run: "make" },
      {
        name: "Install",
        uses: "install-in-simulator",
        app: "build/A.app",
        device: "iPhone Air",
      },
      { name: "Screenshots", uses: "screenshots", shots: [{ name: "Home" }] },
      { name: "Later", uses: "screenshots" },
    ],
  });
  const def = runDefinition(text);
  assert.ok(def, "the definition parses");
  const step = (idx: number, cmd: string | null): PipelineStepRow => ({
    run_id: RUN,
    idx,
    cmd_id: cmd,
    state: cmd ? "started" : "waiting",
    error: null,
    started_at: cmd ? 1 : null,
    ended_at: null,
  });
  const cmd = {
    id: "cmd_000000000002",
    state: "running",
    log: { final: false },
    createdAt: 1,
    startedAt: 2,
    endedAt: null,
  } as unknown as CommandRun;
  const facts = pipelineStepFacts(
    {
      row: { id: RUN, state: "running", text } as unknown as PipelineRunRow,
      steps: [step(0, null), step(1, cmd.id), step(2, null), step(3, null)],
      commands: new Map([[cmd.id, cmd]]),
      def,
      machineName: "Mac Studio",
    },
    10
  );
  assert.deepEqual(
    facts.map((f) => !!f.usesSimulator),
    [false, true, true, false]
  );
  assert.equal(facts[1].state, "going");
  assert.ok(
    simWatchOf({
      ...on,
      usesSimulator: !!facts[1].usesSimulator,
      state: facts[1].state,
    })
  );
  assert.equal(
    simWatchOf({
      ...on,
      usesSimulator: !!facts[2].usesSimulator,
      state: facts[2].state,
    }),
    null,
    "not running yet"
  );
});
