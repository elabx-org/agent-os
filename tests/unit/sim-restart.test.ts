import test from "node:test";
import assert from "node:assert/strict";
import { classifyExit, exitText, restartDelay } from "../../lib/sim/restart";

test("exit codes and signals map to kinds", () => {
  const cases: [number | null, string | null, string | undefined, string][] = [
    [0, null, "bye", "normal"],
    [0, null, "stdin_closed", "normal"],
    [2, null, "protocol", "protocol"],
    [3, null, undefined, "unsupported"],
    [4, null, "device_shutdown", "device_gone"],
    [5, null, undefined, "busy"],
    [6, null, "parent_stalled", "parent_stalled"],
    [6, null, undefined, "parent_stalled"],
    [6, null, "internal", "crash"],
    [64, null, undefined, "protocol"],
    [1, null, undefined, "crash"],
    [null, "SIGSEGV", undefined, "crash"],
    [null, "SIGKILL", undefined, "crash"],
  ];
  for (const [code, signal, reason, kind] of cases) {
    const ended = reason ? { reason: reason as "bye", text: "" } : undefined;
    assert.equal(
      classifyExit(code, signal, ended),
      kind,
      `${code} ${signal} ${reason}`
    );
  }
});

test("restart delays follow the table", () => {
  const now = 1_000_000;
  for (const k of ["normal", "unsupported", "device_gone"] as const) {
    assert.equal(restartDelay(k, [], now), null);
  }
  assert.equal(restartDelay("busy", [], now), 2000);
  assert.equal(restartDelay("busy", [now - 5000], now), null);
  assert.equal(restartDelay("busy", [now - 11_000], now), 2000);
  assert.equal(restartDelay("protocol", [], now), 1000);
  assert.equal(restartDelay("protocol", [now - 9 * 60_000], now), null);
  assert.equal(restartDelay("protocol", [now - 11 * 60_000], now), 1000);
  const recent: number[] = [];
  const delays: (number | null)[] = [];
  for (let i = 0; i < 6; i++) {
    delays.push(restartDelay("crash", recent, now));
    recent.push(now - 1000);
  }
  assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000, null]);
  assert.equal(
    restartDelay("parent_stalled", [now - 130_000, now - 125_000], now),
    1000
  );
  assert.equal(restartDelay("parent_stalled", [now - 60_000], now), 2000);
  // A timestamp in the future is not counted.
  assert.equal(restartDelay("crash", [now + 5000], now), 1000);
});

test("every kind has plain words", () => {
  for (const k of [
    "normal",
    "unsupported",
    "device_gone",
    "busy",
    "protocol",
    "crash",
    "parent_stalled",
  ] as const) {
    assert.match(exitText(k), /^[A-Z].*\.$/);
  }
});
