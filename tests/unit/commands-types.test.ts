import test from "node:test";
import assert from "node:assert/strict";
import { JOB_ID } from "../../lib/jobs/types";
import {
  CMD_ID,
  COMMAND_REFUSALS,
  LIMIT_DEFAULT_MS,
  LIMIT_MAX_MS,
  LIMIT_MIN_MS,
  clampLimitMinutes,
  clampLimitMs,
  cleanCommandReport,
  cleanCommandText,
  cleanTitle,
  commandResultText,
  defaultTitle,
  endState,
  limitText,
  waitSeconds,
  type CommandRun,
} from "../../lib/commands/types";

test("cleanCommandText: refuses empty, controls and too long", () => {
  for (const bad of ["", "   ", "\n\t", null, 3, undefined]) {
    assert.deepEqual(cleanCommandText(bad), {
      ok: false,
      error: COMMAND_REFUSALS.empty,
    });
  }
  for (const bad of [
    "echo a\u0000b",
    "echo \u0007",
    "echo \u001b[31m",
    "echo \u007f",
    "echo a\rb",
    "echo \u0085",
    "echo ‮evil",
    "echo ⁦x",
  ]) {
    assert.deepEqual(
      cleanCommandText(bad),
      { ok: false, error: COMMAND_REFUSALS.bad_chars },
      JSON.stringify(bad)
    );
  }
  assert.deepEqual(cleanCommandText("echo a\tb\necho c"), {
    ok: true,
    text: "echo a\tb\necho c",
  });
  assert.deepEqual(cleanCommandText("echo a\r\necho b\r\n"), {
    ok: true,
    text: "echo a\necho b\n",
  });
  assert.equal(cleanCommandText("x".repeat(8000)).ok, true);
  assert.deepEqual(cleanCommandText("x".repeat(8001)), {
    ok: false,
    error: COMMAND_REFUSALS.too_long,
  });
  // Nothing is changed but line ends: quotes, $ and ; run as given
  const odd = `echo "$HOME" ; ls 'a b' | wc -l && \`id\``;
  assert.deepEqual(cleanCommandText(odd), { ok: true, text: odd });
});

test("time limits are clamped", () => {
  assert.equal(clampLimitMinutes(undefined), LIMIT_DEFAULT_MS);
  assert.equal(clampLimitMinutes(0), LIMIT_MIN_MS);
  assert.equal(clampLimitMinutes(999), LIMIT_MAX_MS);
  assert.equal(clampLimitMinutes(10), 10 * 60_000);
  assert.equal(clampLimitMinutes("5"), LIMIT_DEFAULT_MS);
  assert.equal(clampLimitMs(-1), LIMIT_MIN_MS);
  assert.equal(clampLimitMs(Infinity), LIMIT_DEFAULT_MS);
  assert.equal(clampLimitMs(1e12), LIMIT_MAX_MS);
  assert.equal(LIMIT_DEFAULT_MS, 30 * 60_000);
  assert.equal(LIMIT_MAX_MS, 180 * 60_000);
});

test("command ids and job ids never match each other", () => {
  assert.ok(CMD_ID.test("cmd_0123456789ab"));
  assert.ok(!JOB_ID.test("cmd_0123456789ab"));
  assert.ok(!CMD_ID.test("job_0123456789ab"));
  for (const bad of [
    "cmd_0123456789AB",
    "cmd_0123456789a",
    "cmd_0123456789abc",
    "cmd_../../etc",
    " cmd_0123456789ab",
  ]) {
    assert.ok(!CMD_ID.test(bad), bad);
  }
});

test("titles: controls go, a default from the first line", () => {
  assert.equal(cleanTitle("a\u0000b\u001b[31mc‮"), "a b [31mc");
  assert.equal(cleanTitle(5), "");
  assert.equal(defaultTitle("\n  npm test  \nnpm run build"), "npm test");
  assert.equal(defaultTitle("x".repeat(200)).length, 80);
});

const report = (extra: Record<string, unknown> = {}) => ({
  state: "running",
  step: null,
  error: null,
  startedAt: 5,
  endedAt: null,
  exitCode: null,
  endReason: null,
  log: { size: 10, dropped: 0, cutAt: null, final: false },
  tail: null,
  ...extra,
});

test("cleanCommandReport checks the machine's word field by field", () => {
  const ok = cleanCommandReport(report());
  assert.equal(ok?.state, "running");
  assert.equal(ok?.question, null);
  assert.equal(ok?.jobSession, null);
  assert.equal(cleanCommandReport(report({ state: "bogus" })), null);
  assert.equal(cleanCommandReport(report({ state: "queued" })), null);
  assert.equal(cleanCommandReport(report({ state: "waiting" })), null);
  assert.equal(cleanCommandReport(null), null);
  assert.equal(
    cleanCommandReport(report({ endReason: "nonsense" }))?.endReason,
    null
  );
  assert.equal(
    cleanCommandReport(report({ endReason: "timeout" }))?.endReason,
    "timeout"
  );
  for (const exitCode of [-1, 256, 3.5, "1"]) {
    assert.equal(
      cleanCommandReport(report({ exitCode })),
      null,
      String(exitCode)
    );
  }
  assert.equal(cleanCommandReport(report({ exitCode: 65 }))?.exitCode, 65);
  // The signal that ended it: a signal's name only, never free text
  assert.equal(
    cleanCommandReport(report({ signal: "SIGKILL" }))?.signal,
    "SIGKILL"
  );
  for (const signal of ["kill -9", "SIG<b>", 9, "SIGVERYVERYLONGNAME"]) {
    assert.equal(cleanCommandReport(report({ signal }))?.signal, null);
  }
  // An older machine never says: nothing is known
  assert.equal(cleanCommandReport(report())?.signal, null);
  const big = cleanCommandReport(report({ tail: "x".repeat(20_000) + "END" }));
  assert.equal(big?.tail?.length, 16 * 1024);
  assert.ok(big?.tail?.endsWith("END"));
  for (const log of [
    { size: -1, dropped: 0, cutAt: null, final: false },
    { size: 2 ** 41, dropped: 0, cutAt: null, final: false },
    { size: 10, dropped: 1.5, cutAt: null, final: false },
    { size: 10, dropped: 0, cutAt: 11, final: false },
    { size: 10, dropped: 0, cutAt: -3, final: false },
    null,
  ]) {
    assert.equal(
      cleanCommandReport(report({ log })),
      null,
      JSON.stringify(log)
    );
  }
  assert.equal(
    cleanCommandReport(
      report({ log: { size: 10, dropped: 3, cutAt: 4, final: true } })
    )?.log.cutAt,
    4
  );
});

const base: CommandRun = {
  id: "cmd_0123456789ab",
  machineId: "m_000000000001",
  machineName: "Mac Studio",
  title: "t",
  command: "echo",
  state: "running",
  endReason: null,
  exitCode: null,
  step: null,
  error: null,
  via: "chat",
  sessionId: null,
  sessionName: null,
  codeFrom: null,
  projectId: null,
  code: null,
  limitMs: 30 * 60_000,
  createdAt: 1_000,
  startedAt: 1_000,
  endedAt: null,
  ahead: 0,
  offline: false,
  sentAt: null,
  setupAt: null,
  endStage: null,
  signal: null,
  keep: [],
  kept: {
    asked: [],
    state: "none",
    items: [],
    expiresAt: null,
    machineName: "Mac Studio",
  },
  log: {
    size: 0,
    final: false,
    dropped: 0,
    cutAt: null,
    gone: false,
    held: false,
  },
};
const at = (over: Partial<CommandRun>, now = 1_000 + 134_000) =>
  commandResultText({ ...base, ...over }, now);

test("commandResultText says each state in plain words", () => {
  assert.equal(
    at({ state: "done", endReason: "exit", exitCode: 0, endedAt: 135_000 }),
    "Finished in 2m 14s"
  );
  assert.equal(
    at({ state: "failed", endReason: "exit", exitCode: 65, endedAt: 49_000 }),
    "Exited with code 65 after 48s"
  );
  assert.equal(
    at({ state: "stopped", endReason: "cancelled", endedAt: 13_000 }),
    "Cancelled after 12s"
  );
  assert.equal(
    at({
      state: "stopped",
      endReason: "cancelled",
      startedAt: null,
      endedAt: 5_000,
    }),
    "Cancelled before it started"
  );
  assert.equal(
    at({ state: "stopped", endReason: "switch_off" }),
    "Cancelled when commands were turned off for Mac Studio"
  );
  assert.equal(
    at({ state: "failed", endReason: "timeout" }),
    "Stopped after the 30 minute limit"
  );
  assert.equal(
    at({ state: "failed", endReason: "timeout", limitMs: 60 * 60_000 }),
    "Stopped after the 1 hour limit"
  );
  assert.equal(
    at({ state: "failed", endReason: "timeout", limitMs: 60_000 }),
    "Stopped after the 1 minute limit"
  );
  assert.equal(
    at({ state: "failed", endReason: "signal", endedAt: 49_000 }),
    "Stopped from outside AgentOS after 48s"
  );
  assert.equal(
    at({ state: "failed", endReason: "lost" }),
    "AgentOS lost track of it. The machine may have restarted."
  );
  assert.equal(
    at({ state: "failed", endReason: "error", error: "no shell" }),
    "It couldn't start: no shell"
  );
  assert.equal(
    at({
      state: "failed",
      endReason: null,
      error: "Mac Studio stayed off for an hour. Nothing ran.",
    }),
    "Mac Studio stayed off for an hour. Nothing ran."
  );
  assert.equal(
    at({ state: "queued", ahead: 1, startedAt: null }),
    "Waiting its turn on Mac Studio. It starts when a run there ends."
  );
  assert.equal(
    at({ state: "queued", ahead: 2, startedAt: null }),
    "Waiting its turn on Mac Studio. It starts when 2 runs there end."
  );
  assert.equal(
    at({ state: "queued", ahead: 0, startedAt: null }),
    "Waiting its turn on Mac Studio"
  );
  assert.equal(
    at({ state: "queued", offline: true }),
    "Mac Studio is offline. It starts if the machine is back within the hour."
  );
  assert.equal(at({ state: "sending" }), "Copying the code to Mac Studio");
  assert.equal(
    at({ state: "sending", machineId: "hub", machineName: "Unraid" }),
    "Getting the code ready"
  );
  assert.equal(
    at({ state: "running" }, 64_000),
    "Running on Mac Studio for 1m 3s"
  );
  assert.equal(
    at({ state: "running", offline: true }),
    "Mac Studio went offline. The command carries on there."
  );
  assert.equal(limitText(180 * 60_000), "3 hour");
  assert.equal(limitText(90 * 60_000), "90 minute");
});

test("endState maps why it ended to the state", () => {
  assert.equal(endState("exit", 0), "done");
  assert.equal(endState("exit", 1), "failed");
  assert.equal(endState("exit", null), "failed");
  assert.equal(endState("timeout", 0), "failed");
  assert.equal(endState("signal", null), "failed");
  assert.equal(endState("lost", null), "failed");
  assert.equal(endState("error", null), "failed");
  assert.equal(endState("cancelled", null), "stopped");
  assert.equal(endState("switch_off", 0), "stopped");
});

test("a wait is 25 seconds at most", () => {
  assert.equal(waitSeconds("1800"), 25);
  assert.equal(waitSeconds("60"), 25);
  assert.equal(waitSeconds("10"), 10);
  assert.equal(waitSeconds("2.9"), 2);
  assert.equal(waitSeconds(null), 0);
  assert.equal(waitSeconds("-5"), 0);
  assert.equal(waitSeconds("Infinity"), 0);
  assert.equal(waitSeconds("abc"), 0);
});
