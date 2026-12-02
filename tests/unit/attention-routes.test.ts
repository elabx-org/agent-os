import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// lib/db reads DB_PATH when it loads, so the env is set before the imports
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-attn-routes-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;
delete process.env.AGENTOS_DISABLE_TICKERS;
for (const key of [
  "OIDC_ISSUER",
  "OIDC_CLIENT_ID",
  "OIDC_CLIENT_SECRET",
  "AGENT_OS_PUBLIC_URL",
  "AUTH_SECRET",
]) {
  delete process.env[key];
}

const HOST = "agent.example.com";
const M = "m_0123456789ab";

async function owner(): Promise<Record<string, string>> {
  const { userSecret, USER_PROOF_COOKIE } =
    await import("../../lib/user-proof");
  return {
    host: HOST,
    origin: `https://${HOST}`,
    "sec-fetch-site": "same-origin",
    cookie: `${USER_PROOF_COOKIE}=${userSecret()}`,
  };
}
/** What sessions send: the MCP server, hooks and the jobs runner mark it */
const agent = async () => ({ ...(await owner()), "x-agentos-origin": "agent" });
/** A script on this machine (curl on loopback): no proof cookie */
const script = async () => ({ host: "127.0.0.1:3011" });

function req(
  method: string,
  url: string,
  headers: Record<string, string>,
  body?: unknown
): Request {
  return new Request(`https://${HOST}${url}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body:
      body === undefined
        ? undefined
        : typeof body === "string"
          ? body
          : JSON.stringify(body),
  });
}

let flags: typeof import("../../lib/flags");
let store: typeof import("../../lib/attention/store");
let marks: typeof import("../../app/api/attention/route");
let note: typeof import("../../app/api/attention/note/route");
let pins: typeof import("../../app/api/attention/pins/route");
let presence: typeof import("../../app/api/push/presence/route");
let dbm: typeof import("../../lib/db");

function addSession(id: string) {
  const db = dbm.getDb();
  db.prepare(
    `INSERT OR IGNORE INTO projects (id, name, working_directory) VALUES ('p1', 'p1', ?)`
  ).run(tmp);
  db.prepare(
    `INSERT INTO sessions (id, name, tmux_name, working_directory, project_id) VALUES (?, ?, ?, ?, 'p1')`
  ).run(id, id, `nonexistent-${id}`, tmp);
}

before(async () => {
  const log = console.log;
  console.log = () => {};
  try {
    dbm = await import("../../lib/db");
    dbm.getDb();
    flags = await import("../../lib/flags");
    store = await import("../../lib/attention/store");
    marks = await import("../../app/api/attention/route");
    note = await import("../../app/api/attention/note/route");
    pins = await import("../../app/api/attention/pins/route");
    presence = await import("../../app/api/push/presence/route");
  } finally {
    console.log = log;
  }
  flags.setFlags({ newLook: true });
});

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

async function status(res: Response, code: number, error?: string) {
  assert.equal(res.status, code);
  if (error) assert.equal((await res.json()).error, error);
}

describe("who may", () => {
  test("agents and scripts are refused on every read and write", async () => {
    for (const headers of [await agent(), await script()]) {
      await status(
        await marks.GET(req("GET", "/api/attention", headers)),
        403,
        "user_only"
      );
      await status(
        await marks.POST(
          req("POST", "/api/attention", headers, { op: "read", id: "s1" })
        ),
        403,
        "user_only"
      );
      await status(
        await marks.POST(
          req("POST", "/api/attention", headers, {
            op: "snooze",
            id: "s1",
            forever: true,
          })
        ),
        403,
        "user_only"
      );
      await status(
        await note.GET(req("GET", "/api/attention/note?id=s1", headers)),
        403,
        "user_only"
      );
      await status(
        await note.PUT(
          req("PUT", "/api/attention/note", headers, { id: "s1", text: "x" })
        ),
        403,
        "user_only"
      );
      const pin = {
        id: "s1",
        itemId: "u1",
        role: "user",
        excerpt: "x",
        ts: null,
      };
      await status(
        await pins.POST(req("POST", "/api/attention/pins", headers, pin)),
        403,
        "user_only"
      );
      await status(
        await pins.DELETE(req("DELETE", "/api/attention/pins", headers, pin)),
        403,
        "user_only"
      );
    }
    // Nothing was written
    assert.equal(store.getMark("", "s1"), null);
  });

  test("an agent's read is told it is an agent", async () => {
    const res = await marks.GET(req("GET", "/api/attention", await agent()));
    assert.equal((await res.json()).reason, "agent_origin");
  });
});

describe("flag off", () => {
  test("every route is 404 off, and presence ignores seen", async () => {
    flags.setFlags({ newLook: false });
    try {
      const o = await owner();
      await status(
        await marks.GET(req("GET", "/api/attention", o)),
        404,
        "off"
      );
      await status(
        await marks.POST(
          req("POST", "/api/attention", o, { op: "read", id: "s1" })
        ),
        404,
        "off"
      );
      await status(
        await note.GET(req("GET", "/api/attention/note?id=s1", o)),
        404,
        "off"
      );
      await status(
        await note.PUT(
          req("PUT", "/api/attention/note", o, { id: "s1", text: "x" })
        ),
        404,
        "off"
      );
      await status(
        await pins.POST(req("POST", "/api/attention/pins", o, {})),
        404,
        "off"
      );
      const res = await presence.POST(
        req("POST", "/api/push/presence", o, {
          clientId: "c-off",
          sessionId: "s9",
          visible: true,
          seen: [{ machine: "", id: "s9" }],
        }) as never
      );
      assert.equal(res.status, 200);
      assert.equal(store.getMark("", "s9"), null);
    } finally {
      flags.setFlags({ newLook: true });
    }
  });
});

describe("bad input and sizes", () => {
  test("bad op, machine, id and snooze end are 400", async () => {
    const o = await owner();
    const post = (body: unknown) =>
      marks.POST(req("POST", "/api/attention", o, body));
    await status(await post({ op: "explode", id: "s1" }), 400);
    await status(await post({ op: "read", id: "../etc" }), 400);
    await status(await post({ op: "read", id: "x".repeat(81) }), 400);
    await status(
      await post({ op: "read", machine: "m_nothex", id: "s1" }),
      400
    );
    await status(await post({ op: "read", machine: 5, id: "s1" }), 400);
    await status(await post({ op: "snooze", id: "s1" }), 400);
    await status(
      await post({ op: "snooze", id: "s1", until: Date.now() }),
      400
    );
    await status(
      await post({
        op: "snooze",
        id: "s1",
        until: Date.now() + 9 * 86_400_000,
      }),
      400
    );
    await status(await post({ op: "snooze", id: "s1", until: "soon" }), 400);
    await status(
      await post({ op: "times", evening: "12:00", morning: "08:00" }),
      400
    );
    await status(await post({ op: "prune", machine: "", present: [] }), 400);
    await status(
      await post({ op: "prune", machine: M, present: ["a/b"] }),
      400
    );
    await status(await post([1, 2]), 400);
    await status(
      await marks.POST(req("POST", "/api/attention", o, "{not json")),
      400
    );
    await status(
      await note.GET(req("GET", "/api/attention/note?id=a%2Fb", o)),
      400
    );
  });

  test("an oversize body and an oversize note are 413", async () => {
    const o = await owner();
    await status(
      await marks.POST(
        req("POST", "/api/attention", o, {
          op: "read",
          id: "s1",
          pad: "x".repeat(17_000),
        })
      ),
      413
    );
    await status(
      await note.PUT(
        req("PUT", "/api/attention/note", o, {
          id: "s1",
          text: "x".repeat(10_001),
        })
      ),
      413
    );
    await status(
      await note.PUT(
        req("PUT", "/api/attention/note", o, {
          id: "s1",
          text: "x".repeat(70_000),
        })
      ),
      413
    );
    await status(
      await pins.POST(
        req("POST", "/api/attention/pins", o, {
          id: "s1",
          itemId: "u1",
          role: "user",
          excerpt: "x".repeat(20_000),
        })
      ),
      413
    );
  });
});

describe("round trips", () => {
  test("read, unread, snooze, unsnooze and the list", async () => {
    const o = await owner();
    const post = async (body: unknown) =>
      (await marks.POST(req("POST", "/api/attention", o, body))).json();
    assert.ok((await post({ op: "unread", id: "r1" })).mark.unreadAt);
    const read = await post({ op: "read", id: "r1" });
    assert.equal(read.mark.unreadAt, null);
    assert.ok(read.mark.seenAt);
    const until = Date.now() + 3_600_000;
    const sn = await post({ op: "snooze", machine: M, id: "r1", until });
    assert.equal(sn.mark.snoozeUntil, until);
    assert.equal(sn.mark.machine, M);
    const forever = await post({ op: "snooze", id: "r1", forever: true });
    assert.equal(forever.mark.snoozeUntil, null);
    assert.ok(forever.mark.snoozedAt);
    assert.equal(
      (await post({ op: "unsnooze", id: "r1" })).mark.snoozedAt,
      null
    );

    const list = await (
      await marks.GET(req("GET", "/api/attention", o))
    ).json();
    assert.ok(typeof list.now === "number");
    assert.deepEqual(list.times, { evening: "18:00", morning: "08:00" });
    assert.ok(
      list.marks.some(
        (m: { machine: string; id: string }) => m.machine === M && m.id === "r1"
      )
    );
    // Note text is never in the list
    assert.ok(!JSON.stringify(list).includes('"note"'));
  });

  test("snooze times", async () => {
    const o = await owner();
    const res = await marks.POST(
      req("POST", "/api/attention", o, {
        op: "times",
        evening: "20:00",
        morning: "07:30",
      })
    );
    assert.deepEqual((await res.json()).times, {
      evening: "20:00",
      morning: "07:30",
    });
    const list = await (
      await marks.GET(req("GET", "/api/attention", o))
    ).json();
    assert.equal(list.times.evening, "20:00");
  });

  test("a note round trip, control characters dropped", async () => {
    const o = await owner();
    const put = await note.PUT(
      req("PUT", "/api/attention/note", o, {
        id: "n1",
        text: "what this is for\r\ncheck\u0007 later\tok",
      })
    );
    assert.equal(put.status, 200);
    const got = await (
      await note.GET(req("GET", "/api/attention/note?id=n1", o))
    ).json();
    assert.equal(got.text, "what this is for\ncheck later\tok");
    assert.ok(got.updatedAt);
    assert.deepEqual(got.pins, []);
    await note.PUT(
      req("PUT", "/api/attention/note", o, { id: "n1", text: "  " })
    );
    const cleared = await (
      await note.GET(req("GET", "/api/attention/note?id=n1", o))
    ).json();
    assert.equal(cleared.text, "");
  });

  test("a local pin is the session's pinned_order; a machine's is its mark", async () => {
    const o = await owner();
    addSession("loc-pin");
    const res = await marks.POST(
      req("POST", "/api/attention", o, { op: "pin", id: "loc-pin" })
    );
    assert.equal((await res.json()).pinned, true);
    const row = dbm
      .getDb()
      .prepare(`SELECT pinned_order FROM sessions WHERE id = ?`)
      .get("loc-pin") as { pinned_order: number | null };
    assert.notEqual(row.pinned_order, null);
    await status(
      await marks.POST(
        req("POST", "/api/attention", o, { op: "pin", id: "no-such" })
      ),
      404
    );
    const m = await (
      await marks.POST(
        req("POST", "/api/attention", o, { op: "pin", machine: M, id: "x" })
      )
    ).json();
    assert.equal(m.mark.pinned, true);
  });

  test("pinned messages: add, list with the note, 51st refused, remove", async () => {
    const o = await owner();
    const add = (itemId: string) =>
      pins.POST(
        req("POST", "/api/attention/pins", o, {
          machine: M,
          id: "pp",
          itemId,
          role: "assistant",
          excerpt: "**Bold** reply\nsecond line",
          ts: "2026-12-02T10:00:00.000Z",
        })
      );
    for (let i = 0; i < 50; i++) assert.equal((await add(`i${i}`)).status, 200);
    await status(await add("i50"), 409, "pin_limit");
    const got = await (
      await note.GET(req("GET", `/api/attention/note?machine=${M}&id=pp`, o))
    ).json();
    assert.equal(got.pins.length, 50);
    assert.equal(got.pins[0].excerpt, "**Bold** reply second line");
    const del = await pins.DELETE(
      req("DELETE", "/api/attention/pins", o, {
        machine: M,
        id: "pp",
        itemId: "i0",
      })
    );
    assert.equal((await del.json()).removed, 1);
  });
});

describe("presence seen", () => {
  test("stamps what is on screen, and what just left", async () => {
    const o = await owner();
    const beat = (seen: unknown) =>
      presence.POST(
        req("POST", "/api/push/presence", o, {
          clientId: "c1",
          sessionId: "a",
          visible: true,
          seen,
        }) as never
      );
    assert.equal((await beat([{ machine: "", id: "seen-a" }])).status, 200);
    const first = store.getMark("", "seen-a")!.seenAt!;
    assert.ok(first);
    await new Promise((r) => setTimeout(r, 5));
    // seen-a left the screen: stamped as it left
    await beat([
      { machine: M, id: "seen-b" },
      { machine: "x", id: "bad" },
    ]);
    assert.ok(store.getMark("", "seen-a")!.seenAt! > first);
    assert.ok(store.getMark(M, "seen-b")!.seenAt);
    assert.equal(store.getMark("x", "bad"), null);
    // At most eight
    await beat(
      Array.from({ length: 12 }, (_, i) => ({ machine: "", id: `many${i}` }))
    );
    assert.ok(store.getMark("", "many7"));
    assert.equal(store.getMark("", "many8"), null);
  });

  test("without seen, presence is as before", async () => {
    const o = await owner();
    const res = await presence.POST(
      req("POST", "/api/push/presence", o, {
        clientId: "c2",
        sessionId: "plain",
        visible: true,
      }) as never
    );
    assert.equal(res.status, 200);
    assert.equal(store.getMark("", "plain"), null);
  });

  test("marked unread on screen is not stamped seen as it leaves", async () => {
    const o = await owner();
    const beat = (seen: unknown) =>
      presence.POST(
        req("POST", "/api/push/presence", o, {
          clientId: "c3",
          visible: true,
          seen,
        }) as never
      );
    await beat([{ machine: "", id: "u-on" }]);
    await new Promise((r) => setTimeout(r, 5));
    await marks.POST(
      req("POST", "/api/attention", o, { op: "unread", id: "u-on" })
    );
    await new Promise((r) => setTimeout(r, 5));
    await beat([]);
    const { isUnread } = await import("../../lib/attention/rules");
    assert.equal(isUnread(store.getMark("", "u-on"), false), true);
  });
});

describe("deleting a session", () => {
  test("removes its marks, note and pins", async () => {
    const o = await owner();
    addSession("del-me");
    store.setNote("", "del-me", "x");
    store.addPin("", "del-me", {
      itemId: "a",
      role: "user",
      excerpt: "x",
      ts: null,
    });
    const { DELETE } = await import("../../app/api/sessions/[id]/route");
    const res = await DELETE(
      req("DELETE", "/api/sessions/del-me", o) as never,
      { params: Promise.resolve({ id: "del-me" }) }
    );
    assert.equal(res.status, 200);
    assert.equal(store.getMark("", "del-me"), null);
    assert.equal(store.listPins("", "del-me").length, 0);
  });
});
