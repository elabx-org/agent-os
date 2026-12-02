import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SessionStatus } from "../../lib/status-detector";
import type { WatchEdge } from "../../lib/session-watch";

// lib/db reads DB_PATH when it loads (the push watcher imports it)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-watch-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home");

let watch: typeof import("../../lib/session-watch");
let push: typeof import("../../lib/push/watcher");

before(async () => {
  watch = await import("../../lib/session-watch");
  push = await import("../../lib/push/watcher");
});

after(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

interface Recorded {
  names: Record<string, string>;
  polls: { t: number; s: Record<string, SessionStatus>; prompt: string[] }[];
}

const recorded: Recorded = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, "fixtures", "watch-sequences.json"),
    "utf8"
  )
);

type Announce = { t: number; tmuxName: string; kind: string };

const MIN_WORK_MS = 20_000;

/** lib/push/watcher.ts poll() before the extraction, minus the I/O */
function oldWatcher(rec: Recorded): Announce[] {
  const tracks = new Map<
    string,
    {
      stable: SessionStatus;
      candidate: SessionStatus;
      runningSince: number | null;
    }
  >();
  const out: Announce[] = [];
  for (const { t, s, prompt } of rec.polls) {
    const seen = new Set<string>();
    for (const [key, status] of Object.entries(s)) {
      const tmuxName = rec.names[key];
      seen.add(tmuxName);
      const track = tracks.get(tmuxName);
      if (!track) {
        tracks.set(tmuxName, {
          stable: status,
          candidate: status,
          runningSince: status === "running" ? t : null,
        });
        continue;
      }
      if (status !== track.candidate) {
        track.candidate = status;
        continue;
      }
      if (status === track.stable) continue;
      const before = track.stable;
      const workedMs = track.runningSince ? t - track.runningSince : 0;
      track.stable = status;
      track.runningSince = status === "running" ? t : null;
      if (status !== "waiting") continue;
      const kind = prompt.includes(key) ? "needsYou" : "finished";
      if (
        kind === "finished" &&
        (before !== "running" || workedMs < MIN_WORK_MS)
      )
        continue;
      out.push({ t, tmuxName, kind });
    }
    for (const name of tracks.keys()) {
      if (!seen.has(name)) tracks.delete(name);
    }
  }
  return out;
}

/** The extracted tracker fed the same polls; the push watcher's rule on top */
async function newWatcher(rec: Recorded) {
  const tracker = new watch.WatchTracker();
  const edges: WatchEdge[] = [];
  const out: Announce[] = [];
  const byName = Object.fromEntries(
    Object.entries(rec.names).map(([k, v]) => [v, k])
  );
  for (const { t, s, prompt } of rec.polls) {
    const reader = {
      list: async () => Object.keys(s).map((k) => rec.names[k]),
      status: async (name: string) => s[byName[name]],
    };
    await watch.pollOnce(
      tracker,
      reader,
      (e) => edges.push(e),
      () => t
    );
    for (const e of edges.filter((e) => e.at === t)) {
      const kind = push.edgeKind(e, prompt.includes(byName[e.tmuxName]));
      if (kind) out.push({ t, tmuxName: e.tmuxName, kind });
    }
  }
  return { tracker, edges, out };
}

describe("session watch: extracted from the push watcher", () => {
  test("announces exactly what the old poll did", async () => {
    const before = oldWatcher(recorded);
    const { out } = await newWatcher(recorded);
    assert.deepEqual(out, before);
    // The recording covers each rule
    const kinds = before.map((a) => `${a.tmuxName.split("-")[0]}:${a.kind}`);
    assert.deepEqual(kinds, [
      "claude:finished",
      "codex:needsYou",
      "claude:needsYou",
    ]);
  });

  test("edges carry from, to and how long it worked", async () => {
    const { edges } = await newWatcher(recorded);
    const a = recorded.names.A;
    const finished = edges.find((e) => e.tmuxName === a && e.to === "waiting");
    assert.ok(finished);
    assert.equal(finished.from, "running");
    assert.equal(finished.workedMs, 33_000);
    assert.equal(finished.sessionId, "11111111-1111-4111-8111-111111111111");
    // Flapping never reaches a stable change
    const b = recorded.names.B;
    assert.ok(!edges.some((e) => e.tmuxName === b && e.at < 12_000));
  });

  test("a vanished session is gone; back again it only learns", async () => {
    const { edges } = await newWatcher(recorded);
    const c = recorded.names.C;
    const gone = edges.filter((e) => e.tmuxName === c && e.to === "gone");
    assert.equal(gone.length, 1);
    assert.equal(gone[0].from, "idle");
    const after = edges.filter((e) => e.tmuxName === c && e.at > gone[0].at);
    // running (learned), then waiting after two reads
    assert.deepEqual(
      after.map((e) => [e.from, e.to]),
      [["running", "waiting"]]
    );
  });

  test("latest is the stable status and since when", async () => {
    const { tracker } = await newWatcher(recorded);
    const last = recorded.polls[recorded.polls.length - 1].t;
    assert.deepEqual(tracker.latest("11111111-1111-4111-8111-111111111111"), {
      status: "dead",
      since: last,
    });
    assert.equal(tracker.latest("nope"), null);
  });

  test("onEdge subscribers can unsubscribe", () => {
    const seen: string[] = [];
    const off = watch.onEdge((e) => seen.push(e.tmuxName));
    off();
    assert.equal(seen.length, 0);
  });

  test("nothing polls when tickers are disabled", () => {
    process.env.AGENTOS_DISABLE_TICKERS = "1";
    try {
      watch.startSessionWatch();
      const shared = globalThis as { __agentosWatch?: { started: boolean } };
      assert.equal(shared.__agentosWatch?.started, false);
    } finally {
      delete process.env.AGENTOS_DISABLE_TICKERS;
    }
  });
});

type Read = SessionStatus | { status: SessionStatus; prompt: string | null };

/** Feeds one session's reads, one poll each; counts what announces needsYou */
async function announced(reads: Read[], seed?: Read) {
  const name = "claude-11111111-1111-4111-8111-111111111111";
  const tracker = new watch.WatchTracker();
  const said: { t: number; via: string }[] = [];
  const gone: number[] = [];
  const all = seed === undefined ? reads : [seed, ...reads];
  for (let t = 0; t < all.length; t++) {
    const read = all[t];
    await watch.pollOnce(
      tracker,
      { list: async () => [name], status: async () => read },
      (e) => {
        const kind = push.edgeKind(e, e.promptUp === true);
        if (kind === "needsYou") said.push({ t, via: "edge" });
        if (kind === "finished") said.push({ t, via: "finished" });
      },
      // From 3 s: a time of 0 reads as never running
      () => (t + 1) * 3000,
      (p) => {
        if (p.kind === "up") said.push({ t, via: "up" });
        else gone.push(t);
      }
    );
  }
  return { said, gone };
}

const R: Read = "running";
const W: Read = "waiting";
const I: Read = "idle";
const WK = (key: string): Read => ({ status: "waiting", prompt: key });

describe("session watch: a prompt is announced once", () => {
  test("running a while, then a prompt: one, at the edge (as today)", async () => {
    const { said } = await announced([R, R, R, R, WK("a"), WK("a"), WK("a")]);
    assert.deepEqual(said, [{ t: 5, via: "edge" }]);
  });

  test("waiting, a short spell of work, then a prompt: one", async () => {
    const { said } = await announced([W, W, R, WK("a"), WK("a"), WK("a")]);
    assert.deepEqual(said, [{ t: 4, via: "up" }]);
  });

  test("waiting, the work fell between polls, then a prompt: one", async () => {
    const { said } = await announced([W, W, WK("a"), WK("a")]);
    assert.deepEqual(said, [{ t: 3, via: "up" }]);
  });

  test("a different prompt right after the first: two", async () => {
    const { said } = await announced([
      R,
      R,
      WK("a"),
      WK("a"),
      WK("b"),
      WK("b"),
      WK("b"),
    ]);
    assert.deepEqual(said, [
      { t: 3, via: "edge" },
      { t: 5, via: "up" },
    ]);
  });

  test("the same prompt up for minutes: one", async () => {
    const reads: Read[] = [R, R, ...Array(100).fill(WK("a"))];
    const { said } = await announced(reads);
    assert.equal(said.length, 1);
  });

  test("a prompt missing for a single read is not asked again", async () => {
    const { said } = await announced([
      W,
      W,
      WK("a"),
      WK("a"),
      W,
      WK("a"),
      WK("a"),
    ]);
    assert.deepEqual(said, [{ t: 3, via: "up" }]);
  });

  test("the same prompt asked again after a gap: two", async () => {
    const { said, gone } = await announced([
      W,
      W,
      WK("a"),
      WK("a"),
      W,
      W,
      WK("a"),
      WK("a"),
    ]);
    assert.deepEqual(said, [
      { t: 3, via: "up" },
      { t: 7, via: "up" },
    ]);
    assert.deepEqual(gone, [5]);
  });

  test("a prompt up across a server restart: no burst", async () => {
    const { said } = await announced([WK("a"), WK("a"), WK("a")]);
    assert.deepEqual(said, []);
  });

  test("idle, then a prompt: one, through the edge", async () => {
    const { said } = await announced([I, I, WK("a"), WK("a"), WK("a")]);
    assert.deepEqual(said, [{ t: 3, via: "edge" }]);
  });

  test("idle, one read, then a prompt: one", async () => {
    const { said } = await announced([W, W, I, WK("a"), WK("a")]);
    assert.deepEqual(said, [{ t: 4, via: "up" }]);
  });

  test("a finished turn without a prompt says finished, no prompt event", async () => {
    const reads: Read[] = [...Array(9).fill(R), W, W, W];
    const { said, gone } = await announced(reads);
    assert.deepEqual(said, [{ t: 10, via: "finished" }]);
    assert.deepEqual(gone, []);
  });

  test("an answered prompt is gone once it reads absent twice", async () => {
    const { gone } = await announced([R, R, WK("a"), WK("a"), R, R, R]);
    assert.deepEqual(gone, [5]);
  });

  test("a bare status reads as no prompt", async () => {
    const { said } = await announced([W, W, W, W]);
    assert.deepEqual(said, []);
  });
});

describe("session watch: performance budget (plan 0.5)", () => {
  test("a poll of 20 sessions takes < 50ms CPU", async () => {
    const names = Array.from(
      { length: 20 },
      (_, i) =>
        `claude-${String(i).padStart(8, "0")}-0000-4000-8000-000000000000`
    );
    const tracker = new watch.WatchTracker();
    const statuses: Read[] = [
      "running",
      "running",
      { status: "waiting", prompt: "0123456789abcdef" },
      { status: "waiting", prompt: null },
      "idle",
    ];
    let tick = 0;
    const reader = {
      list: async () => names,
      status: async (name: string) =>
        statuses[(tick + names.indexOf(name)) % statuses.length],
    };
    let worst = 0;
    for (; tick < 50; tick++) {
      const start = process.cpuUsage();
      await watch.pollOnce(
        tracker,
        reader,
        (e) => push.edgeKind(e, e.promptUp === true),
        () => tick * 3000,
        () => {}
      );
      const used = process.cpuUsage(start);
      worst = Math.max(worst, (used.user + used.system) / 1000);
    }
    assert.ok(worst < 50, `worst tick ${worst.toFixed(2)}ms`);
  });
});

describe("session watch: a resize is not a new prompt", () => {
  const EDIT = (question: string[], options: string[]) => [
    "────────────────────────────────────────",
    " Edit file",
    " components/Attention/SnoozedSettings.tsx",
    "╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
    " 144  -  old",
    " 144  +  new",
    "╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
    ...question,
    ...options,
    "",
    " Esc to cancel",
  ];
  const WIDE = EDIT(
    [" Do you want to make this edit to SnoozedSettings.tsx?"],
    [
      " ❯ 1. Yes",
      "   2. Yes, allow all edits during this session (shift+tab)",
      "   3. No, and tell Claude what to do differently (esc)",
    ]
  ).join("\n");
  const PHONE = EDIT(
    [" Do you want to make this edit to", " SnoozedSettings.tsx?"],
    [
      " ❯ 1. Yes",
      "   2. Yes, allow all edits during this",
      "      session (shift+tab)",
      "   3. No, and tell Claude what to do",
      "      differently (esc)",
    ]
  ).join("\n");
  /** The same block wrapped at column 0: the parser can't read it */
  const SQUEEZED = WIDE.split("\n")
    .flatMap((l) => (l.length > 30 ? [l.slice(0, 30), l.slice(30)] : [l]))
    .join("\n");

  /** Screens to reads the way the status detector makes them */
  async function reads(screens: (string | "R")[]): Promise<Read[]> {
    const { readPane, paneSeen } = await import("../../lib/status-detector");
    let last: ReturnType<typeof paneSeen> = null;
    return screens.map((s) => {
      if (s === "R") {
        last = null;
        return "running" as const;
      }
      last = paneSeen(s, readPane(s).prompt !== null, last);
      return { status: "waiting" as const, prompt: last?.key ?? null };
    });
  }

  test("phone, desktop, phone again: one needs you for one prompt", async () => {
    const r = await reads([
      "R",
      "R",
      "R",
      PHONE,
      PHONE,
      PHONE,
      WIDE,
      WIDE,
      PHONE,
      PHONE,
      WIDE,
      WIDE,
    ]);
    const { said, gone } = await announced(r);
    assert.deepEqual(said, [{ t: 4, via: "edge" }]);
    assert.deepEqual(gone, []);
  });

  test("a width the parser can't read is still the prompt: not answered, not asked again", async () => {
    const r = await reads([
      "R",
      "R",
      WIDE,
      WIDE,
      SQUEEZED,
      SQUEEZED,
      SQUEEZED,
      WIDE,
      WIDE,
    ]);
    const { said, gone } = await announced(r);
    assert.deepEqual(said, [{ t: 3, via: "edge" }]);
    assert.deepEqual(gone, []);
  });

  test("answered (the block is gone): gone once, then a new prompt is asked", async () => {
    const other = WIDE.replace("+  new", "+  newer");
    const r = await reads([
      "R",
      "R",
      WIDE,
      WIDE,
      "I made the edit.\n\n> ",
      "I made the edit.\n\n> ",
      other,
      other,
    ]);
    const { said, gone } = await announced(r);
    assert.deepEqual(said, [
      { t: 3, via: "edge" },
      { t: 7, via: "up" },
    ]);
    assert.deepEqual(gone, [5]);
  });
});
