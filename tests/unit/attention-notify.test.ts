import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// lib/db reads DB_PATH when it loads, so the env is set before the imports
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-attn-notify-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;
delete process.env.AGENTOS_DISABLE_TICKERS;
delete process.env.AGENTOS_DISABLE_PUSH;

let flags: typeof import("../../lib/flags");
let store: typeof import("../../lib/attention/store");
let history: typeof import("../../lib/push/history");
let send: typeof import("../../lib/push/send");

const M = "m_0123456789ab";
const sent: string[] = [];
const realFetch = globalThis.fetch;

before(async () => {
  const log = console.log;
  console.log = () => {};
  try {
    flags = await import("../../lib/flags");
    store = await import("../../lib/attention/store");
    history = await import("../../lib/push/history");
    send = await import("../../lib/push/send");
    (await import("../../lib/db")).getDb();
  } finally {
    console.log = log;
  }
  const { readPushConfig, writePushConfig } =
    await import("../../lib/push/config");
  const config = readPushConfig();
  config.ntfy = {
    enabled: true,
    server: "https://ntfy.test",
    topic: "t",
    token: "",
  };
  writePushConfig(config);
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    sent.push(String(headers.Title ?? ""));
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
  fs.rmSync(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  sent.length = 0;
  history.clearNotifications();
});

const msg = (
  kind: import("../../lib/push/send").PushMessage["kind"],
  sessionId: string,
  machineId?: string
) => ({ kind, title: `${kind} ${sessionId}`, body: "b", sessionId, machineId });

describe("flag off: notifications exactly as before", () => {
  test("a snoozed session still notifies and nothing is stamped", async () => {
    flags.setFlags({ newLook: false });
    store.snooze("", "s-off", null);
    const report = await send.sendPush(msg("finished", "s-off"));
    assert.equal(report.ntfy, "sent");
    assert.equal(report.snoozed, undefined);
    const entry = history.recordNotification(msg("finished", "s-off"));
    assert.equal(entry.quiet, undefined);
    assert.equal(store.getMark("", "s-off")!.eventAt, null);
    assert.equal(history.listNotifications().items.length, 1);
  });
});

describe("flag on", () => {
  before(() => flags.setFlags({ newLook: true }));

  test("an event stamps the session unread", () => {
    history.recordNotification(msg("finished", "s-ev"));
    const m = store.getMark("", "s-ev")!;
    assert.equal(m.eventKind, "finished");
    assert.ok(m.eventAt);
    history.recordNotification(msg("needsYou", "s-ev"));
    assert.equal(store.getMark("", "s-ev")!.asking, true);
  });

  test("a run's end doesn't mark its chat as having finished a turn, but a snooze quiets it", () => {
    const run = { ...msg("finished", "s-run"), aboutRun: true };
    const entry = history.recordNotification(run);
    assert.equal(entry.quiet, undefined);
    assert.equal("aboutRun" in entry, false);
    assert.equal(store.getMark("", "s-run"), null);
    store.snooze("", "s-run", null);
    assert.equal(history.recordNotification(run).quiet, true);
    assert.equal(store.getMark("", "s-run")!.eventAt, null);
  });

  test("finished, limited, resumed and settled are held for a snoozed session", async () => {
    store.snooze("", "s1", null);
    for (const kind of ["finished", "limited", "resumed", "settled"] as const) {
      const report = await send.sendPush(msg(kind, "s1"));
      assert.equal(report.snoozed, "held", kind);
      assert.equal(report.ntfy, undefined, kind);
      assert.equal(history.recordNotification(msg(kind, "s1")).quiet, true);
    }
    assert.deepEqual(sent, []);
  });

  test("a machine's session snoozed here is held too, by its own key", async () => {
    store.snooze(M, "s1", null);
    const report = await send.sendPush(msg("finished", "s1", M));
    assert.equal(report.snoozed, "held");
    // The same id on this server is a different session
    store.unsnooze("", "s1");
    assert.equal((await send.sendPush(msg("finished", "s1"))).ntfy, "sent");
    // And the hub's receiveNotice path records it quiet, with machineId
    const { receiveNotice } = await import("../../lib/link/notices");
    receiveNotice(
      { id: M, name: "Mac Studio" } as never,
      {
        kind: "finished",
        title: "Finished · x",
        body: "",
        sessionId: "s1",
      } as never
    );
    const all = history.listNotifications({ quiet: true }).items;
    assert.equal(all[0].machineId, M);
    assert.equal(all[0].quiet, true);
    assert.equal(store.getMark(M, "s1")!.eventKind, "finished");
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(!sent.some((t) => t.includes("Finished")));
  });

  test("a request for permission always breaks through", async () => {
    store.snooze("", "s2", null);
    for (const kind of ["needsYou", "agentNeedsYou", "fromMachine"] as const) {
      const report = await send.sendPush(msg(kind, "s2"));
      assert.equal(report.ntfy, "sent", kind);
      assert.equal(
        history.recordNotification(msg(kind, "s2")).quiet,
        undefined
      );
    }
  });

  test("the full access notice always tells", async () => {
    store.snooze("", "s3", null);
    const report = await send.sendPush({
      ...msg("finished", "s3"),
      alwaysTell: true,
    });
    assert.equal(report.ntfy, "sent");
    const entry = history.recordNotification({
      ...msg("finished", "s3"),
      alwaysTell: true,
    });
    assert.equal(entry.quiet, undefined);
    // Not kept on the entry
    assert.equal("alwaysTell" in entry, false);
  });

  test("a snooze past its end is gone", async () => {
    store.snooze("", "s4", Date.now() - 1);
    assert.equal((await send.sendPush(msg("finished", "s4"))).ntfy, "sent");
    store.snooze("", "s4", Date.now() + 60_000);
    assert.equal((await send.sendPush(msg("finished", "s4"))).snoozed, "held");
    store.unsnooze("", "s4");
    assert.equal((await send.sendPush(msg("finished", "s4"))).ntfy, "sent");
  });

  test("a quiet entry is left out of the list unless asked", async () => {
    store.snooze("", "s5", null);
    history.recordNotification(msg("finished", "s5"));
    history.recordNotification(msg("needsYou", "s5"));
    assert.equal(history.listNotifications().items.length, 1);
    assert.equal(history.listNotifications().unread, 1);
    assert.equal(history.listNotifications({ quiet: true }).items.length, 2);

    const { GET } = await import("../../app/api/notifications/route");
    const { NextRequest } = await import("next/server");
    const plain = await (
      await GET(new NextRequest("https://h/api/notifications"))
    ).json();
    assert.equal(plain.items.length, 1);
    const all = await (
      await GET(new NextRequest("https://h/api/notifications?quiet=1"))
    ).json();
    assert.equal(all.items.length, 2);

    // The flag turned off: listed again, as without snoozes
    flags.setFlags({ newLook: false });
    try {
      assert.equal(history.listNotifications().items.length, 2);
      assert.equal(history.listNotifications().unread, 2);
    } finally {
      flags.setFlags({ newLook: true });
    }
  });
});

describe("a linked machine honours its hub's snoozes", () => {
  const HOST = "hub.example:443";
  const shared = globalThis as { __agentosHubSnoozeHost?: string };

  beforeEach(() => {
    shared.__agentosHubSnoozeHost = HOST;
    store.clearHubSnoozes();
    flags.setFlags({ newLook: true });
  });
  after(() => {
    delete shared.__agentosHubSnoozeHost;
  });

  test("a finish is quiet but still told to the hub; a prompt breaks through", async () => {
    store.replaceHubSnoozes(HOST, [{ sessionId: "h1", ms: 60_000 }]);
    for (const kind of ["finished", "limited", "settled"] as const) {
      const entry = history.recordNotification(msg(kind, "h1"));
      assert.equal(entry.quiet, true, kind);
      assert.equal(entry.heldByHub, true, kind);
    }
    const prompt = history.recordNotification(msg("needsYou", "h1"));
    assert.equal(prompt.quiet, undefined);
    assert.equal(history.listNotifications().items.length, 1);
    assert.equal(history.listNotifications().unread, 1);
    // Its own pushes are held the same way, a prompt never
    assert.equal((await send.sendPush(msg("finished", "h1"))).snoozed, "held");
    assert.equal((await send.sendPush(msg("needsYou", "h1"))).ntfy, "sent");
  });

  test("a safety notice is never quieted", () => {
    store.replaceHubSnoozes(HOST, [{ sessionId: "h2", ms: null }]);
    const entry = history.recordNotification({
      ...msg("finished", "h2"),
      alwaysTell: true,
    });
    assert.equal(entry.quiet, undefined);
  });

  test("it lapses by itself at its time", () => {
    store.replaceHubSnoozes(
      HOST,
      [{ sessionId: "h3", ms: 1000 }],
      Date.now() - 5000
    );
    assert.equal(
      history.recordNotification(msg("finished", "h3")).quiet,
      undefined
    );
  });

  test("the owner's own snooze here and the hub's are apart", () => {
    store.snooze("", "h4", null);
    store.replaceHubSnoozes(HOST, [{ sessionId: "h4", ms: null }]);
    // Quiet by the owner's own: not told to the hub (heldByHub unset)
    const own = history.recordNotification(msg("finished", "h4"));
    assert.equal(own.quiet, true);
    assert.equal(own.heldByHub, undefined);
    // Ending the owner's leaves the hub's
    store.unsnooze("", "h4");
    assert.equal(
      history.recordNotification(msg("finished", "h4")).heldByHub,
      true
    );
    // And the hub ending its own leaves the owner's
    store.snooze("", "h4", null);
    store.replaceHubSnoozes(HOST, []);
    assert.equal(isSnoozedHere("h4"), true);
  });

  test("another hub's rows, or no hub at all, count for nothing", () => {
    store.replaceHubSnoozes("other.example", [{ sessionId: "h5", ms: null }]);
    assert.equal(
      history.recordNotification(msg("finished", "h5")).quiet,
      undefined
    );
    store.replaceHubSnoozes(HOST, [{ sessionId: "h5", ms: null }]);
    delete shared.__agentosHubSnoozeHost;
    assert.equal(
      history.recordNotification(msg("finished", "h5")).quiet,
      undefined
    );
  });

  test("only this machine's own sessions, never another machine's key", () => {
    store.replaceHubSnoozes(HOST, [{ sessionId: "h6", ms: null }]);
    assert.equal(
      history.recordNotification(msg("finished", "h6", M)).heldByHub,
      undefined
    );
  });

  test("with this machine's own new look off, the hub's snooze still holds", async () => {
    store.replaceHubSnoozes(HOST, [{ sessionId: "h7", ms: null }]);
    flags.setFlags({ newLook: false });
    const entry = history.recordNotification(msg("finished", "h7"));
    assert.equal(entry.quiet, true);
    assert.equal(entry.heldByHub, true);
    store.snooze("", "h8", null);
    history.recordNotification(msg("finished", "h8"));
    // The hub's held entry stays out of the Mac app's list; the owner's own
    // snooze counts for nothing with the flag off, as before
    const listed = history.listNotifications().items.map((i) => i.sessionId);
    assert.deepEqual(listed, ["h8"]);
    assert.equal((await send.sendPush(msg("finished", "h7"))).snoozed, "held");
  });
});

function isSnoozedHere(id: string): boolean {
  const mark = store.getMark("", id);
  return !!mark && mark.snoozedAt != null;
}
