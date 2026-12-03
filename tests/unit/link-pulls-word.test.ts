/**
 * The pull requests word across the link (CAP_PULLS): the hub asks which
 * repositories a machine's projects use and which branches its chats are
 * on; the machine answers with data only. Sealed links only, both sides
 * named the capability, the answer is checked field by field and capped,
 * and only the ask the hub made, from the machine the link says, is taken.
 * Older peers in either order get nothing new. A real hub and machine over
 * loopback (link-rig).
 */

import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-link-pulls-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;

import {
  cancelPulls,
  CAP_PULLS,
  cleanPrUrl,
  expectPulls,
  nextAskId,
  parsePullsAnswer,
  pullsArrived,
  PULLS_CHATS_MAX,
  PULLS_REPOS_MAX,
} from "../../lib/link/pulls-word";
import { MACHINE_ID, rig } from "./link-rig";

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const NOW = Date.UTC(2026, 11, 3);

const repo = (slug: string, id = "p1", name = "Feather") => ({
  slug,
  project: { id, name },
});
const chat = (over: Record<string, unknown> = {}) => ({
  sessionId: "s1",
  name: "Toolbar fix",
  agent: "claude",
  slug: "acme-labs/feather",
  branch: "duo/closed-layout",
  prUrl: null,
  live: true,
  updatedAt: NOW - 1000,
  ...over,
});

describe("parsePullsAnswer, field by field", () => {
  test("a good answer, rebuilt with only its own keys", () => {
    const got = parsePullsAnswer(
      {
        v: 1,
        repos: [{ ...repo("acme-labs/feather"), extra: "x" }],
        chats: [{ ...chat(), action: "merge", machine: "m_ffffffffffff" }],
        write: true,
      },
      NOW
    );
    assert.deepEqual(got, {
      repos: [repo("acme-labs/feather")],
      chats: [chat()],
    });
  });
  test("only v 1 with two lists", () => {
    for (const bad of [
      null,
      [],
      "x",
      { v: 2, repos: [], chats: [] },
      { v: "1", repos: [], chats: [] },
      { v: 1, repos: {}, chats: [] },
      { v: 1, repos: [] },
    ])
      assert.equal(parsePullsAnswer(bad, NOW), null, JSON.stringify(bad));
  });
  test("repositories: bad slugs, duplicates, bad project ids and names are dropped", () => {
    const got = parsePullsAnswer(
      {
        v: 1,
        repos: [
          repo("acme-labs/feather"),
          repo("acme/named", "p5", `<b>x</b>${"y".repeat(200)}`),
          repo("ACME-LABS/Feather", "p2"),
          repo("-x/y"),
          repo("acme/.."),
          repo("a/b/c"),
          repo("acme/x.git"),
          repo("acme/ok", "../p"),
          repo("acme/ok2", "p3", "   "),
          repo("acme/ok3", "p4", "‮​"),
          { slug: "acme/ok4", project: "p" },
        ],
        chats: [],
      },
      NOW
    )!;
    assert.deepEqual(
      got.repos.map((r) => r.slug),
      ["acme-labs/feather", "acme/named"]
    );
    assert.ok(got.repos[1].project.name.length <= 80);
    assert.ok(got.repos[1].project.name.startsWith("<b>x</b>"), "kept as text");
  });
  test("over the caps: cut before anything is looked at", () => {
    const repos = Array.from({ length: 10_000 }, (_, i) =>
      repo(`acme/r${i}`, `p${i}`)
    );
    const chats = Array.from({ length: 10_000 }, (_, i) =>
      chat({ sessionId: `s${i}` })
    );
    const got = parsePullsAnswer({ v: 1, repos, chats }, NOW)!;
    assert.equal(got.repos.length, PULLS_REPOS_MAX);
    assert.equal(got.chats.length, PULLS_CHATS_MAX);
    // The first 10 only, even when they are bad
    const bad = [
      ...Array.from({ length: 10 }, () => repo("-bad/x")),
      repo("acme/good"),
    ];
    assert.equal(
      parsePullsAnswer({ v: 1, repos: bad, chats: [] }, NOW)!.repos.length,
      0
    );
  });
  test("chats: bad ids, branches and links", () => {
    const got = parsePullsAnswer(
      {
        v: 1,
        repos: [],
        chats: [
          chat({ sessionId: "a/b" }),
          chat({ sessionId: "" }),
          chat({ sessionId: "s2", name: "" }),
          chat({ sessionId: "s3", branch: "-x", prUrl: null }),
          chat({ sessionId: "s4", branch: "a..b", prUrl: null }),
          chat({ sessionId: "s5", branch: "x.lock", prUrl: null }),
          chat({
            sessionId: "s6",
            branch: "-x",
            prUrl: "https://github.com/acme-labs/feather/pull/7",
          }),
          chat({
            sessionId: "s7",
            branch: null,
            prUrl: "https://evil.example/acme-labs/feather/pull/7",
          }),
          chat({
            sessionId: "s8",
            branch: null,
            prUrl: "https://github.com/acme-labs/feather/pull/7/files",
          }),
          chat({
            sessionId: "s9",
            agent: "Bad Agent",
            slug: "../x",
            live: "yes",
            updatedAt: NOW + 2 * 86_400_000,
          }),
          chat({ sessionId: "s10", updatedAt: -5 }),
          chat({ sessionId: "s11", updatedAt: Number.NaN }),
        ],
      },
      NOW
    )!;
    assert.deepEqual(
      got.chats.map((c) => c.sessionId),
      ["s6", "s9", "s10", "s11"]
    );
    const s6 = got.chats[0];
    assert.equal(s6.branch, null);
    assert.equal(s6.prUrl, "https://github.com/acme-labs/feather/pull/7");
    const s9 = got.chats[1];
    assert.equal(s9.agent, "claude");
    assert.equal(s9.slug, null);
    assert.equal(s9.live, false);
    assert.equal(s9.updatedAt, 0);
    assert.equal(got.chats[2].updatedAt, 0);
    assert.equal(got.chats[3].updatedAt, 0);
  });
  test("cleanPrUrl takes only a github.com pull request link", () => {
    assert.equal(
      cleanPrUrl("https://github.com/a/b/pull/1"),
      "https://github.com/a/b/pull/1"
    );
    for (const bad of [
      "http://github.com/a/b/pull/1",
      "https://github.com.evil/a/b/pull/1",
      "https://github.com/a/b/pull/0",
      "https://github.com/-a/b/pull/1",
      "https://github.com/a/b/pull/1?x",
      "https://github.com/a/b/issues/1",
      "javascript:alert(1)",
      1,
    ])
      assert.equal(cleanPrUrl(bad), null, String(bad));
  });
});

describe("the hub's waiter", () => {
  test("only the ask it made, from the machine it asked", async () => {
    const id = nextAskId();
    const p = expectPulls("m_a", id, 1000);
    const answer = { t: "pulls-repos", id, v: 1, repos: [], chats: [] };
    assert.equal(pullsArrived("m_b", answer), false, "another machine");
    assert.equal(
      pullsArrived("m_a", { ...answer, id: id + 1 }),
      false,
      "another id"
    );
    assert.equal(pullsArrived("m_a", answer), true);
    assert.deepEqual(await p, { repos: [], chats: [] });
    assert.equal(pullsArrived("m_a", answer), false, "only once");
  });
  test("unasked: dropped", () => {
    assert.equal(
      pullsArrived("m_z", {
        t: "pulls-repos",
        id: 1,
        v: 1,
        repos: [],
        chats: [],
      }),
      false
    );
  });
  test("a timeout is null; a newer ask ends the older with null", async () => {
    assert.equal(await expectPulls("m_t", nextAskId(), 30), null);
    const first = expectPulls("m_n", nextAskId(), 1000);
    const id = nextAskId();
    const second = expectPulls("m_n", id, 1000);
    assert.equal(await first, null);
    cancelPulls("m_n", id);
    assert.equal(await second, null);
  });
  test("a bad answer to the right ask is null", async () => {
    const id = nextAskId();
    const p = expectPulls("m_q", id, 1000);
    pullsArrived("m_q", { t: "pulls-repos", id, v: 2 });
    assert.equal(await p, null);
  });
});

type Rig = Awaited<ReturnType<typeof rig>>;

function tunnelOf(r: Rig) {
  return (
    r.hub as unknown as {
      tunnels: Map<
        string,
        { caps: Set<string>; ws: { send: (s: string) => void } }
      >;
    }
  ).tunnels.get(MACHINE_ID)!;
}

describe("hub and machine", () => {
  const answer = {
    repos: [repo("acme-labs/feather")],
    chats: [chat()],
  };

  test("new hub and new machine, sealed: an ask is answered with the machine's data", async () => {
    const r = await rig({ sealed: true });
    let asked = 0;
    try {
      const c = await r.linked({
        onPullsAsk: async () => {
          asked++;
          return answer;
        },
      });
      assert.ok(c.hubCaps.has(CAP_PULLS));
      assert.equal(r.hub.hasCap(MACHINE_ID, CAP_PULLS), true);
      const id = nextAskId();
      const p = expectPulls(MACHINE_ID, id, 2000);
      assert.equal(r.hub.askPulls(MACHINE_ID, id), true);
      assert.deepEqual(await p, answer);
      assert.equal(asked, 1);
      c.stop();
    } finally {
      await r.close();
    }
  });

  test("the hub takes the machine from the link, never from the frame", async () => {
    const r = await rig({ sealed: true });
    try {
      const c = await r.linked({
        onPullsAsk: async () => ({ ...answer, machineId: "m_ffffffffffff" }),
      });
      const id = nextAskId();
      const other = expectPulls("m_ffffffffffff", id, 300);
      const mine = expectPulls(MACHINE_ID, id, 2000);
      r.hub.askPulls(MACHINE_ID, id);
      assert.deepEqual(await mine, answer);
      assert.equal(await other, null);
      c.stop();
    } finally {
      await r.close();
    }
  });

  test("a machine that didn't name pulls1 (an older one): never asked", async () => {
    const r = await rig({ sealed: true });
    let asked = 0;
    try {
      const c = await r.linked({
        onPullsAsk: async () => {
          asked++;
          return answer;
        },
      });
      tunnelOf(r).caps.delete(CAP_PULLS);
      assert.equal(r.hub.hasCap(MACHINE_ID, CAP_PULLS), false);
      assert.equal(r.hub.askPulls(MACHINE_ID, nextAskId()), false);
      // And its answer, unasked or not, is not taken
      const id = nextAskId();
      const p = expectPulls(MACHINE_ID, id, 300);
      (c as unknown as { ws: { send: (s: string) => void } }).ws.send(
        JSON.stringify({ t: "pulls-repos", id, v: 1, ...answer })
      );
      assert.equal(await p, null);
      await wait(100);
      assert.equal(asked, 0);
      c.stop();
    } finally {
      await r.close();
    }
  });

  test("an older hub (no pulls1 in its welcome): an ask frame is ignored", async () => {
    const r = await rig({ sealed: true });
    let asked = 0;
    try {
      const c = await r.linked({
        onPullsAsk: async () => {
          asked++;
          return answer;
        },
      });
      c.hubCaps.delete(CAP_PULLS);
      tunnelOf(r).ws.send(JSON.stringify({ t: "pulls-ask", id: 5 }));
      await wait(200);
      assert.equal(asked, 0);
      c.stop();
    } finally {
      await r.close();
    }
  });

  test("a link that isn't sealed: never asked, the machine ignores an ask, the hub ignores an answer", async () => {
    const r = await rig({ sealed: false });
    let asked = 0;
    try {
      const c = await r.linked({
        onPullsAsk: async () => {
          asked++;
          return answer;
        },
      });
      assert.equal(r.hub.askPulls(MACHINE_ID, nextAskId()), false);
      tunnelOf(r).ws.send(JSON.stringify({ t: "pulls-ask", id: 6 }));
      const id = nextAskId();
      const p = expectPulls(MACHINE_ID, id, 300);
      (c as unknown as { ws: { send: (s: string) => void } }).ws.send(
        JSON.stringify({ t: "pulls-repos", id, v: 1, ...answer })
      );
      assert.equal(await p, null);
      assert.equal(asked, 0);
      c.stop();
    } finally {
      await r.close();
    }
  });

  test("a machine no longer approved: not asked, and not heard", async () => {
    const r = await rig({ sealed: true });
    try {
      const c = await r.linked({ onPullsAsk: async () => answer });
      r.deps.rows.get(MACHINE_ID)!.status = "pending";
      assert.equal(r.hub.askPulls(MACHINE_ID, nextAskId()), false);
      const id = nextAskId();
      const p = expectPulls(MACHINE_ID, id, 300);
      (c as unknown as { ws: { send: (s: string) => void } }).ws.send(
        JSON.stringify({ t: "pulls-repos", id, v: 1, ...answer })
      );
      assert.equal(await p, null);
      c.stop();
    } finally {
      await r.close();
    }
  });

  test("asks while one is worked out: one at a time, only the latest answered", async () => {
    const r = await rig({ sealed: true });
    let running = 0;
    let peak = 0;
    let asked = 0;
    try {
      const c = await r.linked({
        onPullsAsk: async () => {
          asked++;
          running++;
          peak = Math.max(peak, running);
          await wait(150);
          running--;
          return answer;
        },
      });
      const first = nextAskId();
      const p1 = expectPulls(MACHINE_ID, first, 2000);
      r.hub.askPulls(MACHINE_ID, first);
      await wait(20);
      const second = nextAskId();
      const p2 = expectPulls(MACHINE_ID, second, 2000);
      r.hub.askPulls(MACHINE_ID, second);
      assert.equal(await p1, null, "replaced by the newer ask");
      assert.deepEqual(await p2, answer);
      assert.equal(peak, 1);
      assert.equal(asked, 2);
      c.stop();
    } finally {
      await r.close();
    }
  });

  test("a machine with no answer to give says nothing", async () => {
    const r = await rig({ sealed: true });
    try {
      const c = await r.linked({
        onPullsAsk: async () => {
          throw new Error("no git");
        },
      });
      const err = console.error;
      console.error = () => {};
      try {
        const id = nextAskId();
        const p = expectPulls(MACHINE_ID, id, 400);
        r.hub.askPulls(MACHINE_ID, id);
        assert.equal(await p, null);
      } finally {
        console.error = err;
      }
      c.stop();
    } finally {
      await r.close();
    }
  });
});
