/**
 * The chat's run card (lib/runs/card.ts, stores/runCards.ts): which tool is
 * run_command, the run id its answer names, and parallel calls paired with
 * their runs in order, by time and machine.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  isRunCommandTool,
  pairCalls,
  runIdFromPreview,
  type CardRun,
} from "../../lib/runs/card";
import {
  registerRunCard,
  runCardCalls,
  runCardsStore,
  unregisterRunCard,
} from "../../stores/runCards";

test("which tool, and the id its answer names", () => {
  assert.ok(isRunCommandTool("mcp__agent-os__run_command"));
  assert.ok(isRunCommandTool("mcp__agentos__run_command"));
  assert.ok(!isRunCommandTool("mcp__agent-os__wait_for_command"));
  assert.ok(!isRunCommandTool("mcp__evil__run_command"));
  assert.ok(!isRunCommandTool(null));
  assert.equal(
    runIdFromPreview('{"run": "cmd_0123456789ab", "title": "x"}'),
    "cmd_0123456789ab"
  );
  assert.equal(runIdFromPreview('{"run":"cmd_XYZ"}'), null);
  assert.equal(runIdFromPreview(null), null);
});

const MAC = (id: string, queuedAt: number): CardRun => ({
  id,
  queuedAt,
  machineId: "m_00000000000a",
  machineName: "Mac Studio",
});
const HUB = (id: string, queuedAt: number): CardRun => ({
  id,
  queuedAt,
  machineId: "hub",
  machineName: "Unraid",
});

test("parallel calls pair in order, by machine, within the window", () => {
  const runs = [
    MAC("cmd_b", 10_500),
    HUB("cmd_h", 10_200),
    MAC("cmd_a", 10_100),
    MAC("cmd_old", 1_000),
  ];
  const pairs = pairCalls(
    [
      { toolId: "t2", ts: 10_000, machine: "Mac Studio" },
      { toolId: "t1", ts: 10_000, machine: "mac-studio" },
      { toolId: "t3", ts: 10_001, machine: "this server" },
    ],
    runs
  );
  assert.equal(pairs.get("t1"), "cmd_a");
  assert.equal(pairs.get("t2"), "cmd_b");
  assert.equal(pairs.get("t3"), "cmd_h");
  // Too long after: not that call's
  assert.equal(
    pairCalls(
      [{ toolId: "t", ts: 0, machine: "Mac Studio" }],
      [MAC("x", 200_000)]
    ).size,
    0
  );
});

test("a call whose answer names its run takes it first", () => {
  const pairs = pairCalls(
    [
      { toolId: "t1", ts: 10_000, machine: "Mac Studio" },
      { toolId: "t2", ts: 10_000, machine: "Mac Studio", runId: "cmd_a" },
    ],
    [MAC("cmd_a", 10_100), MAC("cmd_b", 10_200)]
  );
  assert.equal(pairs.get("t2"), "cmd_a");
  assert.equal(pairs.get("t1"), "cmd_b");
  // Named but not listed yet: it waits for its own
  const none = pairCalls(
    [{ toolId: "t", ts: 10_000, machine: "Mac Studio", runId: "cmd_z" }],
    [MAC("cmd_a", 10_100)]
  );
  assert.equal(none.size, 0);
});

test("cards register and leave", () => {
  registerRunCard("s1", { toolId: "t1", ts: 1, machine: "Mac" });
  registerRunCard("s1", { toolId: "t2", ts: 2, machine: "Mac" });
  assert.deepEqual(
    runCardCalls(runCardsStore.bySession, "s1").map((c) => c.toolId),
    ["t1", "t2"]
  );
  unregisterRunCard("s1", "t1");
  unregisterRunCard("s1", "t2");
  assert.equal(runCardsStore.bySession.s1, undefined);
});
