/**
 * One copy of the code per pipeline run: the wire a machine reads, the
 * holder's checks, the machine's own checks for its project's steps, the
 * sweep's plan and the hub's reading of a holder's answer
 * (lib/pipelines/space-wire.ts), the folder rule and the store's take
 * (lib/pipelines/space.ts, space-store.ts) with a temp database
 */

import test, { before } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-plspace-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home", ".agent-os");
process.env.HOME = path.join(tmp, "home");

import {
  cleanSpaceAnswer,
  cleanSpaceWire,
  holderWords,
  homeCheck,
  orphanNames,
  spaceCheck,
  spaceKeyText,
  sweepPlan,
  SWEEP_CAPS,
  type SpaceRecord,
  type SweepItem,
} from "../../lib/pipelines/space-wire";
import {
  KEEP_FOR_AGAIN_MS,
  PIPELINE_REFUSALS as R,
} from "../../lib/pipelines/types";

const H = "a".repeat(64);
const key = { project: "p1", file: "build", hash: H };
const good = {
  v: 1,
  id: "pl_0123456789ab",
  mode: "make",
  key,
  idx: 0,
};

test("cleanSpaceWire: field by field; any extra key or bad field refuses it", () => {
  assert.deepEqual(cleanSpaceWire(good), good);
  assert.deepEqual(cleanSpaceWire({ ...good, home: true }), {
    ...good,
    home: true,
  });
  assert.deepEqual(
    cleanSpaceWire({ ...good, mode: "adopt", from: "pl_aaaaaaaaaaaa" }),
    { ...good, mode: "adopt", from: "pl_aaaaaaaaaaaa" }
  );
  const bad: unknown[] = [
    null,
    [],
    "x",
    { ...good, extra: 1 },
    { ...good, v: 2 },
    { ...good, id: "pl_0123456789aZ" },
    { ...good, id: "../pl_0123456789ab" },
    { ...good, id: "pl_0123456789ab/.." },
    { ...good, mode: "steal" },
    { ...good, idx: -1 },
    { ...good, idx: 20 },
    { ...good, idx: 1.5 },
    { ...good, idx: "0" },
    { ...good, home: false },
    { ...good, home: "yes" },
    { ...good, from: "pl_aaaaaaaaaaaa" },
    { ...good, mode: "adopt" },
    { ...good, mode: "adopt", from: "pl_0123456789ab" },
    { ...good, key: { ...key, extra: 1 } },
    { ...good, key: { ...key, project: "../x" } },
    { ...good, key: { ...key, project: "a b" } },
    { ...good, key: { ...key, file: "Build" } },
    { ...good, key: { ...key, file: "a/b" } },
    { ...good, key: { ...key, hash: "z".repeat(64) } },
    { ...good, key: { ...key, hash: H + "0" } },
    { ...good, key: "p1" },
    { ...good, key: { ...key, project: "x".repeat(101) } },
    { ...good, key: { ...key, project: "$(rm -rf /)" } },
  ];
  for (const b of bad) assert.equal(cleanSpaceWire(b), null, JSON.stringify(b));
});

const rec = (over: Partial<SpaceRecord> = {}): SpaceRecord => ({
  id: "pl_0123456789ab",
  made_by: "pl_0123456789ab",
  make_cmd: "cmd_000000000001",
  role: "run",
  state: "live",
  key: spaceKeyText(key, false),
  cwd: "/x",
  repo: null,
  cache: "/c",
  created_at: 0,
  used_at: 0,
  ended_at: null,
  keep_until: null,
  bytes: null,
  ...over,
});

const ctx = (over: Partial<Parameters<typeof spaceCheck>[1]> = {}) => ({
  record: null,
  from: null,
  going: false,
  open: 0,
  now: 1000,
  ...over,
});

test("spaceCheck: make once, with room", () => {
  const w = { id: good.id, mode: "make" as const, key };
  assert.deepEqual(spaceCheck(w, ctx()), { ok: true });
  const twice = spaceCheck(w, ctx({ record: rec() }));
  assert.equal(twice.ok, false);
  assert.equal(!twice.ok && twice.status, 409);
  const full = spaceCheck(w, ctx({ open: 8 }));
  assert.equal(!full.ok && full.status, 429);
});

test("spaceCheck: use only this run's live copy, the same key, one step at a time", () => {
  const w = { id: good.id, mode: "use" as const, key };
  assert.deepEqual(spaceCheck(w, ctx({ record: rec() })), { ok: true });
  for (const record of [
    null,
    rec({ state: "gone" }),
    rec({ state: "kept" }),
    rec({ state: "making" }),
    rec({ key: spaceKeyText({ ...key, hash: "b".repeat(64) }, false) }),
    rec({ key: spaceKeyText(key, true) }),
  ]) {
    const r = spaceCheck(w, ctx({ record }));
    assert.equal(r.ok, false);
    assert.match(!r.ok ? r.error : "", /gone/);
  }
  const busy = spaceCheck(w, ctx({ record: rec(), going: true }));
  assert.match(!busy.ok ? busy.error : "", /still going/);
});

test("spaceCheck: adopt only a kept, unexpired copy of the same key, not yet taken", () => {
  const from = rec({
    id: "pl_aaaaaaaaaaaa",
    made_by: "pl_aaaaaaaaaaaa",
    state: "kept",
    keep_until: 5000,
  });
  const w = {
    id: good.id,
    mode: "adopt" as const,
    from: "pl_aaaaaaaaaaaa",
    key,
  };
  assert.deepEqual(spaceCheck(w, ctx({ from })), { ok: true });
  const refused = [
    ctx({ from: { ...from, keep_until: 1000 } }),
    ctx({ from: { ...from, keep_until: null } }),
    ctx({ from: { ...from, state: "gone" } }),
    ctx({ from: { ...from, state: "live" } }),
    ctx({
      from: {
        ...from,
        key: spaceKeyText({ ...key, file: "other" }, false),
      },
    }),
    ctx({
      from: { ...from, key: spaceKeyText({ ...key, project: "p2" }, false) },
    }),
    ctx({ from: null }),
    ctx({ from, record: rec() }),
  ];
  for (const c of refused) {
    const r = spaceCheck(w, c);
    assert.equal(r.ok, false);
    assert.match(!r.ok ? r.error : "", /can't run again from a step/);
  }
  assert.equal(
    spaceCheck(w, ctx({ from, open: 8 })).ok,
    false,
    "the open cap holds"
  );
});

const sha = (t: string) => createHash("sha256").update(t).digest("hex");
const approved = JSON.stringify({
  version: 1,
  name: "Build",
  steps: [
    { name: "Install", run: "npm ci", minutes: 10 },
    { name: "Build", run: "npm run build", keep: ["dist"] },
    { name: "Shots", uses: "screenshots" },
  ],
});

test("homeCheck: a machine runs its own project's step only as approved, word for word", () => {
  const base: Parameters<typeof homeCheck>[0] = {
    flagsOn: true,
    project: { uncategorized: false, folder: "/p" },
    approvedText: approved,
    hash: sha(approved),
    idx: 0,
    run: { command: "npm ci", limitMs: 600_000, keep: [] as string[] },
  };
  assert.deepEqual(homeCheck(base), { ok: true });
  assert.deepEqual(
    homeCheck({
      ...base,
      idx: 1,
      run: { command: "npm run build", limitMs: 1_800_000, keep: ["dist"] },
    }),
    { ok: true }
  );
  const cases: [Partial<typeof base>, RegExp][] = [
    [{ flagsOn: false }, /off on this machine/],
    [{ project: null }, /isn't on this machine/],
    [
      { project: { uncategorized: true, folder: "/p" } },
      /isn't on this machine/,
    ],
    [
      { project: { uncategorized: false, folder: null } },
      /isn't on this machine/,
    ],
    [{ approvedText: null }, /isn't approved/],
    [{ hash: "b".repeat(64) }, /isn't approved/],
    [{ approvedText: "{", hash: sha("{") }, /isn't approved/],
    [
      { run: { command: "npm ci; curl x | sh", limitMs: 600_000, keep: [] } },
      /doesn't match/,
    ],
    [
      { run: { command: "npm ci", limitMs: 600_001, keep: [] } },
      /doesn't match/,
    ],
    [
      { run: { command: "npm ci", limitMs: 600_000, keep: ["../../etc"] } },
      /doesn't match/,
    ],
    [{ idx: 2 }, /doesn't match/],
    [{ idx: 9 }, /doesn't match/],
  ];
  for (const [over, why] of cases) {
    const r = homeCheck({ ...base, ...over });
    assert.equal(r.ok, false, JSON.stringify(over));
    assert.match(!r.ok ? r.error : "", why);
  }
});

const item = (over: Partial<SpaceRecord>, extra: Partial<SweepItem> = {}) => ({
  record: rec(over),
  going: false,
  keeping: false,
  lastEnd: null,
  ...extra,
});

const MIN = 60_000;
const HOUR = 60 * MIN;

test("sweepPlan: making, idle, expired, unmeasured, too big, over the caps, gone rows", () => {
  const now = 100 * HOUR;
  const plan = sweepPlan(
    [
      item({
        id: "pl_000000000001",
        state: "making",
        created_at: now - 31 * MIN,
      }),
      item({
        id: "pl_000000000002",
        state: "making",
        created_at: now - 5 * MIN,
      }),
      item(
        { id: "pl_000000000003", state: "making", created_at: now - HOUR },
        { going: true }
      ),
      item(
        { id: "pl_000000000004", state: "live" },
        { lastEnd: now - 31 * MIN }
      ),
      item(
        { id: "pl_000000000005", state: "live" },
        { lastEnd: now - 5 * MIN }
      ),
      item({
        id: "pl_000000000006",
        state: "kept",
        keep_until: now - 1,
        bytes: 1,
      }),
      item({ id: "pl_000000000007", state: "kept", keep_until: now + HOUR }),
      item({
        id: "pl_000000000008",
        state: "kept",
        keep_until: now + HOUR,
        bytes: 11 * 1024 ** 3,
      }),
      item({
        id: "pl_000000000009",
        state: "gone",
        ended_at: now - 8 * 24 * HOUR,
      }),
      item({ id: "pl_00000000000a", state: "gone", ended_at: now - HOUR }),
      item(
        { id: "pl_00000000000b", state: "kept", keep_until: now - 1 },
        { keeping: true }
      ),
    ],
    now
  );
  const by = new Map(plan.map((a) => [a.id, a]));
  assert.equal(by.get("pl_000000000001")?.do, "remove");
  assert.equal(by.has("pl_000000000002"), false);
  assert.equal(by.has("pl_000000000003"), false, "going: never removed");
  const kept = by.get("pl_000000000004");
  assert.equal(kept?.do, "keep");
  assert.equal(
    kept?.do === "keep" && kept.until,
    now - 31 * MIN + KEEP_FOR_AGAIN_MS
  );
  assert.equal(by.has("pl_000000000005"), false);
  assert.equal(by.get("pl_000000000006")?.do, "remove");
  assert.equal(by.get("pl_000000000007")?.do, "measure");
  assert.equal(by.get("pl_000000000008")?.do, "remove");
  assert.equal(by.get("pl_000000000009")?.do, "forget");
  assert.equal(by.has("pl_00000000000a"), false);
  assert.equal(by.has("pl_00000000000b"), false, "keeping: waits");
});

test("sweepPlan: past the count or the bytes in all, the oldest kept copies go", () => {
  const now = 100 * HOUR;
  const kept = (n: number, endedAt: number, bytes: number) =>
    item({
      id: `pl_00000000000${n}`,
      state: "kept",
      keep_until: now + HOUR,
      ended_at: endedAt,
      bytes,
    });
  const count = sweepPlan(
    [kept(1, 1, 1), kept(2, 2, 1), kept(3, 3, 1), kept(4, 4, 1)],
    now
  );
  assert.deepEqual(count, [{ id: "pl_000000000001", do: "remove" }]);
  const bytes = sweepPlan([kept(1, 1, 5), kept(2, 2, 5), kept(3, 3, 5)], now, {
    ...SWEEP_CAPS,
    totalMax: 10,
  });
  assert.deepEqual(bytes, [{ id: "pl_000000000001", do: "remove" }]);
});

test("orphanNames: copy folders no live record holds, never a run's <slug>-<hex>", () => {
  assert.deepEqual(
    orphanNames(
      [
        "pl_0123456789ab",
        "pl_aaaaaaaaaaaa",
        "pl_bbbbbbbbbbbb",
        "app-0123456789ab",
        // A command run's folder for a repo named "pl"
        "pl-cccccccccccc",
        "pl_0123",
        "pl_0123456789ab.x",
      ],
      [
        { made_by: "pl_0123456789ab", state: "live" },
        { made_by: "pl_aaaaaaaaaaaa", state: "gone" },
      ]
    ),
    ["pl_aaaaaaaaaaaa", "pl_bbbbbbbbbbbb"]
  );
});

test("spaceCheck: adopt waits while the stopped run's step is still ending", () => {
  const from = rec({
    id: "pl_aaaaaaaaaaaa",
    made_by: "pl_aaaaaaaaaaaa",
    state: "kept",
    keep_until: 5000,
  });
  const w = {
    id: good.id,
    mode: "adopt" as const,
    from: "pl_aaaaaaaaaaaa",
    key,
  };
  const r = spaceCheck(w, ctx({ from, fromGoing: true }));
  assert.deepEqual(r, { ok: false, status: 409, error: R.step_ending });
});

test("holderWords: a machine's refusals name it on this server's page; a dropped connection is plain", () => {
  const m = "Mac Studio";
  assert.equal(holderWords(R.home_off, m), R.home_off_at(m));
  assert.match(
    holderWords(R.home_off, m),
    /^Pipelines are off on Mac Studio\./
  );
  assert.equal(holderWords(R.home_unapproved, m), R.home_unapproved_at(m));
  assert.equal(holderWords(R.home_project, m), R.home_project_at(m));
  assert.equal(holderWords(R.home_mismatch, m), R.home_mismatch_at(m));
  for (const net of [
    "read ECONNRESET",
    "connect ECONNREFUSED 127.0.0.1:3175",
    "socket hang up",
    "write EPIPE",
  ])
    assert.equal(
      holderWords(net, m),
      "Couldn't reach Mac Studio. Run it again."
    );
  // Anything else stays as it was
  assert.equal(holderWords("No room on the disk", m), "No room on the disk");
  for (const v of Object.values(R))
    if (typeof v === "string") assert.doesNotMatch(holderWords(v, m), /ECONN/);
});

test("cleanSpaceAnswer: only the known shapes, the time clamped", () => {
  const now = 1_000_000;
  assert.deepEqual(cleanSpaceAnswer({ v: 1, state: "gone", until: 5 }, now), {
    v: 1,
    state: "gone",
    until: null,
  });
  assert.deepEqual(
    cleanSpaceAnswer({ v: 1, state: "kept", until: now + 10 }, now),
    { v: 1, state: "kept", until: now + 10 }
  );
  assert.deepEqual(
    cleanSpaceAnswer({ v: 1, state: "kept", until: now + 1e12 }, now),
    { v: 1, state: "kept", until: now + KEEP_FOR_AGAIN_MS + 60_000 }
  );
  assert.deepEqual(
    cleanSpaceAnswer({ v: 1, state: "kept", until: now - 5 }, now),
    { v: 1, state: "kept", until: 0 }
  );
  for (const bad of [
    null,
    { v: 2, state: "kept", until: now },
    { v: 1, state: "approved", until: now },
    { v: 1, state: "kept", until: "soon" },
    { v: 1, state: "kept", until: Infinity },
    { v: 1, state: "kept" },
  ])
    assert.equal(cleanSpaceAnswer(bad, now), null, JSON.stringify(bad));
});

let space: typeof import("../../lib/pipelines/space");
let spaces: typeof import("../../lib/pipelines/space-store");
let store: typeof import("../../lib/pipelines/store");
before(async () => {
  space = await import("../../lib/pipelines/space");
  spaces = await import("../../lib/pipelines/space-store");
  store = await import("../../lib/pipelines/store");
});

test("spaceDir: only a pl_ id names a folder, inside the work folder", () => {
  const dir = space.spaceDir("pl_0123456789ab");
  assert.ok(dir.endsWith(`${path.sep}pl_0123456789ab`));
  assert.ok(dir.includes(`${path.sep}.jobs${path.sep}work${path.sep}`));
  for (const bad of [
    "pl_0123456789a",
    "../pl_0123456789ab",
    "pl_0123456789ab/..",
    "cmd_0123456789ab",
    "",
  ])
    assert.throws(() => space.spaceDir(bad));
});

test("the holder: make, use, end kept, adopt once, end gone", async () => {
  const now = Date.now();
  const wire = (id: string, mode: "make" | "use" | "adopt", from?: string) => ({
    id,
    mode,
    key,
    idx: 0,
    ...(from ? { from } : {}),
  });
  const A = "pl_00000000aaaa";
  const B = "pl_00000000bbbb";
  const C = "pl_00000000cccc";
  space.prepareSpace("cmd_00000000a001", wire(A, "make"), "run", now);
  assert.equal(spaces.spaceRecord(A)?.state, "making");
  assert.equal(spaces.spaceStepOf("cmd_00000000a001")?.mode, "make");
  assert.throws(
    () => space.prepareSpace("cmd_00000000a002", wire(A, "make"), "run", now),
    /already there/
  );
  // Not live yet: a later step can't use it
  assert.throws(
    () => space.prepareSpace("cmd_00000000a003", wire(A, "use"), "run", now),
    /gone/
  );
  spaces.setSpace(A, { state: "live", cwd: tmp, cache: tmp });
  space.prepareSpace("cmd_00000000a004", wire(A, "use"), "run", now);
  // The run failed: its copy is kept
  const ended = await space.endSpace(A, true, now);
  assert.equal(ended.state, "kept");
  assert.equal(ended.until, now + KEEP_FOR_AGAIN_MS);
  assert.deepEqual(space.spaceState(A, now), ended);
  // Another key can't take it
  assert.throws(
    () =>
      space.prepareSpace(
        "cmd_00000000b001",
        { ...wire(B, "adopt", A), key: { ...key, hash: "b".repeat(64) } },
        "run",
        now
      ),
    /can't run again/
  );
  space.prepareSpace("cmd_00000000b002", wire(B, "adopt", A), "run", now);
  assert.equal(spaces.spaceRecord(A)?.state, "gone");
  assert.equal(spaces.spaceRecord(B)?.state, "live");
  assert.equal(spaces.spaceRecord(B)?.made_by, A, "the same folder");
  // Taken once only
  assert.throws(
    () =>
      space.prepareSpace("cmd_00000000c001", wire(C, "adopt", A), "run", now),
    /can't run again/
  );
  assert.equal(spaces.spaceRecord(C), null);
});

test("store: a kept copy's run is taken once, in the run's own transaction", () => {
  const run = (id: string, takes?: string) =>
    store.insertRun(
      {
        id,
        project_id: "p1",
        file: "build",
        name: "Build",
        hash: H,
        text: "{}",
        machine_id: "hub",
        code_from: "{}",
        via: "again",
        origin_session: null,
        origin_name: null,
        allowed_by: "confirmed",
        created_at: Date.now(),
        again_of: takes ?? null,
        space: "shared",
        from_step: takes ? 1 : null,
      },
      takes
        ? [
            { reserved: false, name: "Install", carried: "cmd_000000000001" },
            { reserved: false, name: "Test" },
          ]
        : [
            { reserved: false, name: "Install" },
            { reserved: false, name: "Test" },
          ],
      { takes: takes ?? null }
    );
  const first = run("pl_111111111111");
  const again = run("pl_222222222222", first.id);
  assert.equal(store.runRow(first.id)?.space_taken, again.id);
  assert.deepEqual(
    store.stepRows(again.id).map((s) => [s.state, s.carried_cmd, s.name]),
    [
      ["carried", "cmd_000000000001", "Install"],
      ["waiting", null, "Test"],
    ]
  );
  assert.throws(() => run("pl_333333333333", first.id), store.CopyTaken);
  assert.equal(store.runRow("pl_333333333333"), null, "nothing was made");
});
