/**
 * Earlier runs and the usual time (lib/runs/history.ts): the median of
 * enough earlier passed runs, nothing when too few, and each earlier run's
 * where-words from the same step model as its own page.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  commandHistoryRow,
  earlierRuns,
  jobHistoryRow,
  scriptHistoryRow,
  usualShort,
  usualText,
  usualTime,
  type HistoryRow,
} from "../../lib/runs/history";

const row = (
  i: number,
  state: HistoryRow["state"],
  ms: number | null
): HistoryRow => ({
  runId: `command:cmd_${String(i).padStart(12, "0")}`,
  state,
  at: i * 1000,
  ranFrom: ms === null ? null : i * 1000 + 100,
  endedAt: ms === null ? null : i * 1000 + 100 + ms,
  where: state === "passed" ? "Passed" : "Failed at x",
});

test("the usual time is the median of passed runs, to the second", () => {
  const rows = [
    row(1, "passed", 120_000),
    row(2, "passed", 130_400),
    row(3, "passed", 200_000),
    row(4, "failed", 1_000),
  ];
  assert.deepEqual(usualTime(rows), { ms: 130_000, n: 3 });
  // Even: the lower middle
  rows.push(row(5, "passed", 10_000));
  assert.deepEqual(usualTime(rows), { ms: 120_000, n: 4 });
});

test("fewer than three passed runs with a known time: nothing is said", () => {
  assert.equal(
    usualTime([row(1, "passed", 1_000), row(2, "passed", 2_000)]),
    null
  );
  assert.equal(
    usualTime([
      row(1, "passed", 1_000),
      row(2, "passed", null),
      row(3, "passed", 2_000),
      row(4, "cancelled", 5_000),
    ]),
    null
  );
});

test("only the ten most recent passed runs count", () => {
  const rows: HistoryRow[] = [];
  for (let i = 0; i < 10; i++) rows.push(row(100 + i, "passed", 60_000));
  for (let i = 0; i < 20; i++) rows.push(row(i, "passed", 999_000));
  assert.deepEqual(usualTime(rows), { ms: 60_000, n: 10 });
});

test("usual words", () => {
  assert.equal(
    usualText({ ms: 130_000, n: 3 }, "Mac Studio"),
    "Usually takes 2m 10s on Mac Studio"
  );
  assert.equal(usualText({ ms: 130_000, n: 3 }, null), "Usually takes 2m 10s");
  assert.equal(usualShort({ ms: 130_000, n: 3 }), "Usually 2m 10s");
});

test("earlier runs: newest first, this one left out, at most five", () => {
  const rows = [1, 2, 3, 4, 5, 6, 7].map((i) => row(i, "passed", 1_000));
  const out = earlierRuns(rows, rows[6].runId);
  assert.equal(out.length, 5);
  assert.equal(out[0].runId, rows[5].runId);
  assert.equal(out[0].durationMs, 1_000);
  assert.equal(earlierRuns([row(1, "failed", null)], "x")[0].durationMs, null);
});

test("rows from each store say where they stood", () => {
  const c = commandHistoryRow(
    {
      id: "cmd_0123456789ab",
      title: "Unit tests",
      state: "failed",
      created_at: 1,
      started_at: 2,
      ended_at: 50,
      end_reason: "exit",
      end_stage: "run",
      machine_id: "m_1",
    },
    "Mac Studio"
  );
  assert.equal(c.where, "Failed at Unit tests");
  assert.equal(c.runId, "command:cmd_0123456789ab");
  const j = jobHistoryRow(
    {
      id: "job_0123456789ab",
      state: "done",
      created_at: 1,
      started_at: 2,
      ended_at: 3,
      changed: JSON.stringify({
        files: [{ path: "a", added: 1, removed: 0 }],
        more: 0,
        tooBig: false,
      }),
    },
    "Mac Studio"
  );
  assert.equal(j.where, "Done, 1 file changed");
  const s = scriptHistoryRow({
    id: "sr_abc",
    status: "failed",
    exit_code: 2,
    started_at: 1,
    finished_at: 4,
  });
  assert.equal(s.where, "Failed with code 2");
  assert.equal(s.state, "failed");
});

test("a numbered run keeps its number in the earlier list; others have none", () => {
  const rows = [
    row(1, "passed", 1000),
    { ...row(2, "failed", 2000), label: "#7" },
  ];
  const out = earlierRuns(rows, "none");
  assert.equal(out[0].label, "#7");
  assert.equal("label" in out[1], false);
});
