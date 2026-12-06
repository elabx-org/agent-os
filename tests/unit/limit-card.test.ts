import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import type { Session } from "../../lib/db";
import type { QueueItem } from "../../lib/queue/types";
import type { Readiness } from "../../lib/session-ready";
import type { LimitWatchDeps } from "../../lib/limits/watch";
import type { WatchEdge } from "../../lib/session-watch";

// lib/db reads DB_PATH when it loads, so the env is set before the import
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-limit-card-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home");
process.env.TZ = "UTC";

let db: typeof import("../../lib/db");
let card: typeof import("../../lib/limits/card");
let detect: typeof import("../../lib/limits/detect");
let notice: typeof import("../../lib/limits/notice");
let gate: typeof import("../../lib/limits/continue-gate");
let resume: typeof import("../../lib/limits/resume");
let watch: typeof import("../../lib/limits/watch");
let queue: typeof import("../../lib/queue/store");
let dispatch: typeof import("../../lib/queue/dispatcher");
let limitStore: typeof import("../../lib/limits/store");
let flagNames: typeof import("../../lib/flag-names");
let machineNow: typeof import("../../lib/machine-now");

before(async () => {
  db = await import("../../lib/db");
  card = await import("../../lib/limits/card");
  detect = await import("../../lib/limits/detect");
  notice = await import("../../lib/limits/notice");
  gate = await import("../../lib/limits/continue-gate");
  resume = await import("../../lib/limits/resume");
  watch = await import("../../lib/limits/watch");
  queue = await import("../../lib/queue/store");
  dispatch = await import("../../lib/queue/dispatcher");
  limitStore = await import("../../lib/limits/store");
  flagNames = await import("../../lib/flag-names");
  machineNow = await import("../../lib/machine-now");
  const log = console.log;
  console.log = () => {};
  try {
    db.getDb();
  } finally {
    console.log = log;
  }
});

after(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const screen = (name: string) =>
  fs
    .readFileSync(path.join(__dirname, "fixtures", "limits", name), "utf8")
    .replace(/\n$/, "")
    .split("\n");

// Thu 29 Oct 2026, 1:00 pm UTC
const NOW = Date.UTC(2026, 9, 29, 13, 0);

describe("the limit on the pane", () => {
  const at = new Date(NOW);

  test("the live bottom of the pane: each wording Claude Code uses", () => {
    assert.deepEqual(detect.parseLimitScreen(screen("fake-limit.txt"), at), {
      kind: "unknown",
      until: Date.UTC(2026, 9, 29, 15, 40),
    });
    // "Claude usage limit reached. Your limit will reset at 6pm (Europe/London)."
    // 6pm in London is 18:00 UTC on 29 Oct (GMT, after the clocks went back)
    assert.deepEqual(detect.parseLimitScreen(screen("usage-reached.txt"), at), {
      kind: "unknown",
      until: Date.UTC(2026, 9, 29, 18, 0),
    });
    // "You've reached your usage limit · resets in 2h 10m"
    assert.deepEqual(detect.parseLimitScreen(screen("reached-in.txt"), at), {
      kind: "unknown",
      until: NOW + (2 * 60 + 10) * 60_000,
    });
    assert.equal(
      detect.parseLimitScreen(screen("session-limit.txt"), at)?.kind,
      "session"
    );
  });

  test("the words in the scrollback only, or typed, or a warning: nothing", () => {
    for (const name of [
      "scrollback-only.txt",
      "stale.txt",
      "typed.txt",
      "approaching.txt",
      "other-limit.txt",
    ])
      assert.equal(detect.parseLimitScreen(screen(name), at), null, name);
  });

  test("reset times in several forms and time zones", () => {
    const cases: [string, number][] = [
      ["3:40pm (UTC)", Date.UTC(2026, 9, 29, 15, 40)],
      // Past today: tomorrow
      ["12pm (UTC)", Date.UTC(2026, 9, 30, 12, 0)],
      ["6pm (Europe/London)", Date.UTC(2026, 9, 29, 18, 0)],
      // New York is UTC-4 until 1 Nov
      ["6pm (America/New_York)", Date.UTC(2026, 9, 29, 22, 0)],
      // Tokyo is UTC+9: 9am there on Fri 30 Oct is midnight UTC
      ["Fri 9am (Asia/Tokyo)", Date.UTC(2026, 9, 30, 0, 0)],
      ["Nov 2, 6pm (UTC)", Date.UTC(2026, 10, 2, 18, 0)],
      ["18:00 (Europe/Berlin)", Date.UTC(2026, 9, 29, 17, 0)],
      ["in 2h 10m", NOW + 130 * 60_000],
      ["in 45m", NOW + 45 * 60_000],
    ];
    for (const [text, want] of cases)
      assert.equal(detect.parseReset(text, new Date(NOW)), want, text);
    assert.equal(detect.parseReset("soon", new Date(NOW)), null);
  });
});

type Cols = Pick<
  Session,
  | "id"
  | "limited_at"
  | "limited_until"
  | "limit_kind"
  | "resume_policy"
  | "resume_text"
>;

const limited = (
  id: string,
  until: number | null,
  extra: Partial<Cols> = {}
): Cols => ({
  id,
  limited_at: NOW - 60_000,
  limited_until: until,
  limit_kind: "session",
  resume_policy: null,
  resume_text: null,
  ...extra,
});

describe("the card's words and grouping", () => {
  const RESET = Date.UTC(2026, 9, 29, 18, 0);

  test("chats at the same reset share one card; others get their own", () => {
    const groups = card.groupLimits(
      [
        { session: limited("a", RESET) },
        { session: limited("b", RESET + 20_000, { limited_at: NOW - 30_000 }) },
        { session: limited("c", RESET) },
        { session: limited("d", RESET, { limit_kind: "week" }) },
        { session: limited("e", RESET), machine: "m_0123456789ab" },
        { session: limited("f", null) },
        // Not at a limit: left out
        { session: limited("g", RESET, { limited_at: null }) },
      ],
      NOW
    );
    assert.deepEqual(
      groups.map((g) => g.items.map((i) => i.session.id)),
      [["a", "c", "b"], ["d"], ["e"], ["f"]]
    );
    assert.equal(groups[0].until, RESET);
    assert.equal(groups[3].until, null);
  });

  test("titles and reset lines", () => {
    assert.equal(
      card.groupTitle(1, "agent-os · Fix login", RESET, NOW),
      "agent-os · Fix login reached the usage limit"
    );
    assert.equal(
      card.groupTitle(4, "x", RESET, NOW),
      "4 chats reached the usage limit · resets 6:00 pm"
    );
    assert.equal(
      card.groupTitle(2, "x", null, NOW),
      "2 chats reached the usage limit"
    );
    assert.equal(
      card.resetLine(NOW + 130 * 60_000, NOW),
      "Resets 3:10 pm (in 2 h 10 min)"
    );
    assert.equal(
      card.resetLine(NOW + 5 * 60_000, NOW),
      "Resets 1:05 pm (in 5 min)"
    );
    assert.equal(card.resetLine(null, NOW), "Reset time unknown");
    assert.equal(card.resetLine(NOW - 60_000, NOW), "Reset at 12:59 pm");
    assert.equal(card.resetInWords(NOW + 27 * 3600_000, NOW), "in 1 d 3 h");
  });

  test("Continue all is on only when every chat on the card will continue", () => {
    const on = { resume_policy: "at_reset" as const };
    assert.equal(card.continueAllOn([on, on]), true);
    assert.equal(card.continueAllOn([on, { resume_policy: null }]), false);
    assert.equal(card.continueAllOn([]), false);
  });
});

describe("one phone notice per limit event", () => {
  function harness() {
    const sent: { title: string; body: string; sessionId?: string }[] = [];
    const timers: (() => void)[] = [];
    const clock = { now: NOW };
    const n = notice.createLimitNotices({
      send: (m) => sent.push(m),
      now: () => clock.now,
      later: (fn) => timers.push(fn),
    });
    const flush = () => timers.splice(0).forEach((fn) => fn());
    return { n, sent, clock, flush };
  }
  const RESET = NOW + 130 * 60_000;

  test("four chats at one reset: one notice naming the four", () => {
    const h = harness();
    for (const id of ["a", "b", "c", "d"])
      h.n.add({ sessionId: id, title: `p · ${id}` }, "session", RESET);
    h.n.add({ sessionId: "a", title: "p · a" }, "session", RESET);
    assert.equal(h.sent.length, 0, "gathered first");
    h.flush();
    assert.deepEqual(h.sent, [
      {
        kind: "limited",
        title: "4 chats reached the usage limit · resets 3:10 pm",
        body: "Resets 3:10 pm (in 2 h 10 min)",
      },
    ]);
    // A fifth at the same limit later on: already told
    h.n.add({ sessionId: "e", title: "p · e" }, "session", RESET);
    h.flush();
    assert.equal(h.sent.length, 1);
  });

  test("one chat: its own name, opening it; another limit: its own notice", () => {
    const h = harness();
    h.n.add({ sessionId: "a", title: "p · a" }, "session", RESET);
    h.flush();
    h.n.add({ sessionId: "b", title: "p · b" }, "week", null);
    h.flush();
    assert.deepEqual(
      h.sent.map((m) => [m.title, m.body, m.sessionId]),
      [
        [
          "p · a reached the usage limit",
          "Resets 3:10 pm (in 2 h 10 min)",
          "a",
        ],
        ["p · b reached the usage limit", "Reset time unknown", "b"],
      ]
    );
  });

  test("the same reset after it has passed is a new event", () => {
    const h = harness();
    h.n.add({ sessionId: "a", title: "a" }, "session", RESET);
    h.flush();
    h.clock.now = RESET + 2 * 3600_000;
    h.n.add({ sessionId: "a", title: "a" }, "session", RESET);
    h.flush();
    assert.equal(h.sent.length, 2);
  });
});

describe("when continue may go", () => {
  const UNTIL = NOW + 3600_000;

  test("inside the window after the reset, never before or after", () => {
    const v = (now: number, extra = {}) =>
      card.continueVerdict({
        now,
        limitedAt: NOW,
        until: UNTIL,
        wentOn: false,
        ...extra,
      });
    assert.equal(v(UNTIL - 1), "wait");
    assert.equal(v(UNTIL), "go");
    assert.equal(v(UNTIL + card.CONTINUE_WINDOW_MS), "go");
    assert.deepEqual(v(UNTIL + card.CONTINUE_WINDOW_MS + 1), { stop: "late" });
    assert.deepEqual(v(UNTIL + 30_000, { wentOn: true }), { stop: "went_on" });
    assert.deepEqual(v(UNTIL + 30_000, { limitedAt: null }), {
      stop: "not_limited",
    });
    assert.deepEqual(v(UNTIL + 30_000, { until: null }), { stop: "no_reset" });
  });

  test("staggered 10s apart, all inside the window", () => {
    assert.equal(card.continueAt(UNTIL, []), UNTIL + 30_000);
    assert.equal(card.continueAt(UNTIL, [UNTIL + 30_000]), UNTIL + 40_000);
    const taken: number[] = [];
    for (let i = 0; i < 20; i++) taken.push(card.continueAt(UNTIL, taken));
    assert.ok(taken.every((t) => t <= UNTIL + card.CONTINUE_LAST_MS));
    assert.ok(card.CONTINUE_LAST_MS < card.CONTINUE_WINDOW_MS);
  });
});

// ---- through the scheduler and the dispatcher, on a real database --------

// Real time: the queue stamps created_at with Date.now()
const BASE = Date.now();
const UNTIL = BASE + 60 * 60_000;
const raw = (): Database.Database => db.getDb();
const row = (id: string) =>
  db.queries.getSession(raw()).get(id) as Session | undefined;

function limit(id: string, until: number | null = UNTIL) {
  raw()
    .prepare(
      "UPDATE sessions SET limited_at = ?, limited_until = ?, limit_kind = 'session' WHERE id = ?"
    )
    .run(BASE - 60_000, until, id);
  return row(id)!;
}

beforeEach(() => {
  const d = raw();
  d.exec("DELETE FROM session_queue");
  d.exec("DELETE FROM sessions");
  for (const id of ["s1", "s2", "s3"]) {
    d.prepare(
      "INSERT INTO sessions (id, name, tmux_name, agent_type) VALUES (?, ?, ?, ?)"
    ).run(id, id, `claude-${id}`, "claude");
  }
});

/**
 * The card's switch with limitCard on and autoResume off, as live: the
 * scheduler, the dispatcher with the continue gate, the readiness per chat
 */
function harness(
  opts: { card?: boolean; autoResume?: boolean; wentOn?: Set<string> } = {}
) {
  const flags = {
    card: opts.card ?? true,
    autoResume: opts.autoResume ?? false,
  };
  const logs: { id: string; head: string; body: string }[] = [];
  const clock = { now: BASE };
  const wentOn = opts.wentOn ?? new Set<string>();
  const r = resume.createResume({
    db: raw(),
    kick: () => {},
    usage: () => null,
    resumeOn: () => flags.autoResume,
    cardOn: () => flags.card,
    log: (id, head, body) => logs.push({ id, head, body }),
  });
  const q = queue.queueStore(raw());
  const limits = limitStore.limitStore(raw());
  const io: import("../../lib/limits/continue-gate").ContinueGateIo = {
    now: () => clock.now,
    wentOn: (id) => wentOn.has(id),
    cancel: (id, itemId) => q.cancelItem(id, itemId),
    clearLimited: (id) => limits.clearLimited(id),
    dropPolicy: (id) => limits.setPolicy(id, null, null),
    log: (id, head, body) => logs.push({ id, head, body }),
  };
  const sent: { id: string; text: string }[] = [];
  const screens = new Map<string, Readiness>();
  const d = dispatch.createDispatcher({
    store: q,
    getSession: (id) => row(id) ?? null,
    readiness: async (s) =>
      screens.get(s.id) ?? { ready: true, holdReason: null },
    send: async (s, text) => {
      sent.push({ id: s.id, text });
    },
    queueOn: () => false,
    resumeOn: () => flags.autoResume || flags.card,
    beforeAgentSend: async () => {},
    now: () => clock.now,
    sleep: () => new Promise((res) => setImmediate(res)),
    dropStaleResume: (s: Session, item: QueueItem) =>
      flags.card ? gate.continueGate(s, item, io) : false,
    resumed: (s) => limits.clearLimited(s.id),
  });
  return {
    r,
    d,
    clock,
    sent,
    logs,
    flags,
    wentOn,
    screen: (id: string, x: Readiness | null) =>
      x ? screens.set(id, x) : screens.delete(id),
    tick: async (now: number) => {
      clock.now = now;
      r.resumeTick(now);
      await d.recheck();
    },
  };
}

const resumes = (id: string) =>
  (
    raw()
      .prepare(
        "SELECT status, text, not_before FROM session_queue WHERE session_id = ? AND kind = 'resume' ORDER BY id"
      )
      .all(id) as { status: string; text: string; not_before: number }[]
  ).map((r) => r.status);

describe("Continue when it resets", () => {
  test("off by default: nothing is queued and nothing is typed", async () => {
    const h = harness();
    limit("s1");
    await h.tick(UNTIL + 30_000);
    await h.tick(UNTIL + 60_000);
    assert.deepEqual(h.sent, []);
    assert.deepEqual(resumes("s1"), []);
  });

  test("on: the fixed word, once, inside the window, logged", async () => {
    const h = harness();
    await h.r.scheduleResume(
      limit("s1"),
      { when: "reset", text: "rm -rf everything" },
      BASE
    );
    assert.equal(row("s1")!.resume_policy, "at_reset");
    assert.equal(h.logs[0].head, "Will continue");
    await h.tick(UNTIL - 1000);
    assert.deepEqual(h.sent, [], "not before the reset");
    await h.tick(UNTIL + 30_000);
    assert.deepEqual(h.sent, [{ id: "s1", text: "continue" }]);
    // Never twice: the tick and the dispatcher again, later
    await h.tick(UNTIL + 60_000);
    await h.tick(UNTIL + 90_000);
    assert.equal(h.sent.length, 1);
    assert.deepEqual(resumes("s1"), ["sent"]);
  });

  test("a permission prompt up all through the window: never sent, dropped, logged", async () => {
    const h = harness();
    await h.r.scheduleResume(limit("s1"), { when: "reset" }, BASE);
    h.screen("s1", { ready: false, holdReason: "permission" });
    await h.tick(UNTIL + 30_000);
    await h.tick(UNTIL + 100_000);
    await h.tick(UNTIL + card.CONTINUE_WINDOW_MS + 1000);
    // The prompt goes later: too late, nothing typed
    h.screen("s1", null);
    await h.tick(UNTIL + card.CONTINUE_WINDOW_MS + 5000);
    assert.deepEqual(h.sent, []);
    assert.deepEqual(resumes("s1"), ["cancelled"]);
    assert.equal(row("s1")!.resume_policy, null);
    assert.match(h.logs.at(-1)!.body, /wasn't ready within 2 minutes/);
  });

  test("the owner typed in the chat first: cancelled, not typed", async () => {
    const h = harness();
    await h.r.scheduleResume(limit("s1"), { when: "reset" }, BASE);
    h.wentOn.add("s1");
    await h.tick(UNTIL + 30_000);
    assert.deepEqual(h.sent, []);
    assert.deepEqual(resumes("s1"), ["cancelled"]);
    assert.equal(row("s1")!.limited_at, null, "the limit is over");
    assert.match(h.logs.at(-1)!.body, /you typed in the chat first/);
  });

  test("turned off before the reset: nothing typed, logged", async () => {
    const h = harness();
    await h.r.scheduleResume(limit("s1"), { when: "reset" }, BASE);
    h.r.cancelResume(row("s1")!, BASE + 1000);
    await h.tick(UNTIL + 30_000);
    assert.deepEqual(h.sent, []);
    assert.equal(h.logs.at(-1)!.head, "Continue off");
  });

  test("a restart across the reset, inside the window: sent once", async () => {
    const first = harness();
    await first.r.scheduleResume(limit("s1"), { when: "reset" }, BASE);
    // New process after the reset: fresh scheduler and dispatcher state
    const h = harness();
    await h.tick(UNTIL + 50_000);
    assert.deepEqual(h.sent, [{ id: "s1", text: "continue" }]);
    await h.tick(UNTIL + 80_000);
    assert.equal(h.sent.length, 1);
  });

  test("a restart after the window: dropped, never typed late", async () => {
    const first = harness();
    await first.r.scheduleResume(limit("s1"), { when: "reset" }, BASE);
    const h = harness();
    await h.tick(UNTIL + 10 * 60_000);
    assert.deepEqual(h.sent, []);
    assert.deepEqual(resumes("s1"), ["cancelled"]);
  });

  test("Continue all: each chat once, staggered inside the window", async () => {
    const h = harness();
    for (const id of ["s1", "s2", "s3"])
      await h.r.scheduleResume(limit(id), { when: "reset" }, BASE);
    const due = (
      raw()
        .prepare(
          "SELECT not_before FROM session_queue WHERE kind = 'resume' ORDER BY not_before"
        )
        .all() as { not_before: number }[]
    ).map((r) => r.not_before - UNTIL);
    assert.deepEqual(due, [30_000, 40_000, 50_000]);
    for (const t of [30_000, 40_000, 50_000, 90_000]) await h.tick(UNTIL + t);
    assert.deepEqual(h.sent.map((s) => s.id).sort(), ["s1", "s2", "s3"]);
  });

  test("flag off (and autoResume off): the switch is refused", async () => {
    const h = harness({ card: false });
    await assert.rejects(
      h.r.scheduleResume(limit("s1"), { when: "reset" }, BASE),
      resume.AutoResumeOffError
    );
    assert.deepEqual(resumes("s1"), []);
  });

  test("flag off with autoResume on: M6's resume as before (its own text)", async () => {
    const h = harness({ card: false, autoResume: true });
    await h.r.scheduleResume(
      limit("s1"),
      { when: "reset", text: "go on" },
      BASE
    );
    await h.tick(UNTIL + 30_000);
    assert.deepEqual(h.sent, [{ id: "s1", text: "go on" }]);
    assert.deepEqual(h.logs, [], "no card records");
  });
});

// ---- the watch ------------------------------------------------------------

describe("the watch with limitCard", () => {
  function deps(card: boolean) {
    const notified: { title: string; recordOnly: boolean }[] = [];
    const gathered: string[] = [];
    const logs: string[] = [];
    const d: LimitWatchDeps = {
      session: (id) => row(id),
      title: (s) => s.name,
      screen: async () => screen("fake-limit.txt"),
      claude: () => ({
        status: null,
        notification: {
          message: "You've hit your limit · resets 3:40pm (UTC)",
          at: BASE,
        },
      }),
      usage: () => null,
      store: limitStore.limitStore(raw()),
      notify: (m, _event, opts) =>
        notified.push({ title: m.title, recordOnly: !!opts?.recordOnly }),
      now: () => BASE,
      enabled: () => card,
      cardOn: () => card,
      gather: (chat) => gathered.push(chat.sessionId),
      log: (_id, head, body) => logs.push(`${head}: ${body}`),
      continueSent: () => false,
      dropResumes: () => 0,
    };
    return { d, notified, gathered, logs };
  }
  const edge = (from: WatchEdge["from"], to: WatchEdge["to"]): WatchEdge => ({
    tmuxName: "claude-s1",
    sessionId: "s1",
    from,
    to,
    workedMs: 30_000,
    at: BASE,
  });

  test("a turn ending at the limit: recorded for the chat, the phone told once through the gathering", async () => {
    const w = deps(true);
    await watch.handleLimitEdge(edge("running", "idle"), w.d);
    assert.ok(row("s1")!.limited_at);
    assert.deepEqual(w.notified, [{ title: "Limited · s1", recordOnly: true }]);
    assert.deepEqual(w.gathered, ["s1"]);
  });

  test("flag off (with limits off): nothing marked, nothing told", async () => {
    const w = deps(false);
    await watch.handleLimitEdge(edge("running", "idle"), w.d);
    assert.equal(row("s1")!.limited_at, null);
    assert.deepEqual(w.notified, []);
    assert.deepEqual(w.gathered, []);
  });

  test("busy again before continue went, the switch on: logged as the owner going on", async () => {
    const w = deps(true);
    limit("s1");
    raw()
      .prepare("UPDATE sessions SET resume_policy = 'at_reset' WHERE id = 's1'")
      .run();
    await watch.handleLimitEdge(edge("idle", "running"), w.d);
    assert.equal(row("s1")!.limited_at, null);
    assert.deepEqual(w.notified, [], "no Resumed notice");
    assert.match(w.logs[0], /you typed in the chat first/);
  });
});

describe("linked machines and the flag", () => {
  test("a limited chat on another machine is carried for the hub's card", () => {
    const tag = {
      target: "m_0123456789ab",
      name: "Mac Studio",
      kind: "mac" as const,
    };
    const session = {
      ...limited("x", NOW + 3600_000),
      name: "x",
      project_id: "p1",
      updated_at: "2026-10-29 12:00:00",
    } as unknown as Session;
    const out = machineNow.otherMachinesNow(
      [
        {
          tag,
          sessions: [session],
          statuses: { x: { status: "idle" } },
          projects: [{ id: "p1", name: "feather" }],
        },
      ],
      NOW
    );
    assert.deepEqual(
      out.limited?.map((r) => [r.session.id, r.project, r.tag.target]),
      [["x", "feather", tag.target]]
    );
    assert.equal(out.needs.length + out.working.length, 0);
  });

  test("limitCard is a Labs flag, off by default, not a ticker", () => {
    assert.equal(flagNames.FLAG_DEFAULTS.limitCard, false);
    assert.ok(flagNames.FLAG_NAMES.includes("limitCard"));
    assert.ok(!flagNames.TICKER_FLAGS.includes("limitCard"));
    assert.match(flagNames.FLAG_LABELS.limitCard.hint, /continue/);
  });
});

describe("which reset the card believes", () => {
  test("limitCard: the pane's, then the usage reader's window", async () => {
    const { detectLimit } = await import("../../lib/limits/watch");
    const usage = {
      five_hour: {
        utilization: 100,
        resets_at: new Date(Date.UTC(2026, 9, 29, 15, 41)).toISOString(),
      },
      seven_day: { utilization: 40, resets_at: null },
      seven_day_sonnet: null,
      seven_day_opus: null,
      extra_usage: {
        is_enabled: false,
        utilization: null,
        used_credits: null,
        monthly_limit: null,
      },
      plan: "max",
    };
    const base = {
      notification: null,
      turnStart: NOW - 60_000,
      status: null,
      usage,
      now: NOW,
      screenFirst: true,
    };
    assert.equal(
      detectLimit({ ...base, screen: screen("fake-limit.txt") })?.until,
      Date.UTC(2026, 9, 29, 15, 40)
    );
    // No time on the pane: the usage reader's five-hour window
    const noTime = screen("fake-limit.txt").map((l) =>
      l.replace(" · resets 3:40pm (UTC)", "")
    );
    assert.equal(
      detectLimit({ ...base, screen: noTime })?.until,
      Date.UTC(2026, 9, 29, 15, 41)
    );
    // Nothing says: unknown
    assert.equal(
      detectLimit({
        ...base,
        screen: noTime,
        notification: {
          message: "You've hit your limit",
          at: NOW,
        },
        usage: null,
      })?.until,
      null
    );
  });
});
