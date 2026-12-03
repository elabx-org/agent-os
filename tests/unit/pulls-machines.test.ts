/**
 * Projects that live only on a linked machine: how the hub folds what a
 * machine said into the list (hub first, capped, labelled), which chats it
 * may match (a hub chat always wins), what each machine's state is, and
 * what a machine tells its hub.
 */

import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-pulls-machines-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;
delete process.env.AGENTOS_MACHINE_MODE;

import type { PullsAnswer } from "../../lib/link/pulls-word";
import { matchChat, type ChatCandidate } from "../../lib/pulls/match";
import type { MachineWord } from "../../lib/pulls/machines";

// lib/db reads DB_PATH when it loads: anything that reaches it is imported
// in before(), after the env above is set
let machineCandidates: typeof import("../../lib/pulls/machines").machineCandidates;
let mergeRepos: typeof import("../../lib/pulls/machines").mergeRepos;
let chatsToTell: typeof import("../../lib/pulls/on-machine").chatsToTell;
before(async () => {
  ({ machineCandidates, mergeRepos } =
    await import("../../lib/pulls/machines"));
  ({ chatsToTell } = await import("../../lib/pulls/on-machine"));
});
import type { KnownRepos } from "../../lib/pulls/remote";

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const HUB = { id: "hub", name: "This server" };
const hubRepos = (n: number): KnownRepos => ({
  repos: Array.from({ length: n }, (_, i) => ({
    slug: `acme-labs/hub${i}`,
    label: `Hub ${i}`,
    projects: [{ id: `p${i}`, name: `Hub ${i}` }],
  })),
  noGithub: 1,
  reposLeftOut: 0,
});
const word = (
  id: string,
  name: string,
  answer: Partial<PullsAnswer>,
  state: MachineWord["state"] = "ok"
): MachineWord => ({
  id,
  name,
  state,
  answer: state === "ok" ? { repos: [], chats: [], ...answer } : null,
});
const mrepo = (slug: string, id = "q1", name = "Feather") => ({
  slug,
  project: { id, name },
});

describe("mergeRepos", () => {
  test("hub first; a machine's repository is labelled with its project and machine", () => {
    const got = mergeRepos(hubRepos(2), [
      word("m_mac", "Mac Studio", { repos: [mrepo("acme-labs/feather")] }),
    ]);
    assert.deepEqual(
      got.repos.map((r) => r.slug),
      ["acme-labs/hub0", "acme-labs/hub1", "acme-labs/feather"]
    );
    assert.deepEqual(got.repos[2], {
      slug: "acme-labs/feather",
      label: "Feather",
      projects: [{ id: "m:m_mac:q1", name: "Feather" }],
      machine: { id: "m_mac", name: "Mac Studio" },
    });
    assert.equal(got.repos[0].hasOwnProperty("machine"), false);
    assert.equal(got.noGithub, 1);
  });
  test("a repository the hub has stays the hub's, whatever the case", () => {
    const got = mergeRepos(hubRepos(1), [
      word("m_mac", "Mac", {
        repos: [mrepo("ACME-LABS/HUB0", "q", "Renamed")],
      }),
    ]);
    assert.equal(got.repos.length, 1);
    assert.equal(got.repos[0].label, "Hub 0");
    assert.equal(got.repos[0].hasOwnProperty("machine"), false);
  });
  test("no duplicates across machines: the first machine keeps it", () => {
    const got = mergeRepos(hubRepos(0), [
      word("m_a", "A", { repos: [mrepo("x/one")] }),
      word("m_b", "B", { repos: [mrepo("X/One"), mrepo("x/two")] }),
    ]);
    assert.deepEqual(
      got.repos.map((r) => [r.slug, r.machine?.name]),
      [
        ["x/one", "A"],
        ["x/two", "B"],
      ]
    );
  });
  test("at most 10 per machine and 40 in all; the rest are left out", () => {
    const many = (p: string) =>
      Array.from({ length: 30 }, (_, i) => mrepo(`${p}/r${i}`, `q${i}`));
    const ten = mergeRepos(hubRepos(0), [
      word("m_a", "A", { repos: many("a") }),
    ]);
    assert.equal(ten.repos.length, 10);
    const got = mergeRepos(hubRepos(35), [
      word("m_a", "A", { repos: many("a") }),
      word("m_b", "B", { repos: many("b") }),
    ]);
    assert.equal(got.repos.length, 40);
    assert.equal(got.reposLeftOut, 15);
  });
  test("machines that didn't answer add nothing", () => {
    const got = mergeRepos(hubRepos(1), [
      word("m_a", "A", {}, "offline"),
      word("m_b", "B", {}, "old"),
      word("m_c", "C", {}, "no_answer"),
    ]);
    assert.equal(got.repos.length, 1);
  });
});

describe("matching a machine's chat", () => {
  const pull = {
    repo: "acme-labs/feather",
    branch: "duo/closed-layout",
    url: "https://github.com/acme-labs/feather/pull/7",
    cross: false,
  };
  const mchat = (over: Record<string, unknown> = {}) => ({
    sessionId: "ms1",
    name: "Mac chat",
    agent: "claude",
    slug: "acme-labs/feather",
    branch: "duo/closed-layout",
    prUrl: null,
    live: true,
    updatedAt: 10,
    ...over,
  });
  const hubChat: ChatCandidate = {
    sessionId: "hs1",
    name: "Hub chat",
    agent: "claude",
    slug: "acme-labs/feather",
    branch: "duo/closed-layout",
    prUrl: null,
    live: false,
    updatedAt: 1,
  };
  test("machineCandidates: only chats on a listed branch or link", () => {
    const got = machineCandidates(
      [
        word("m_mac", "Mac Studio", {
          chats: [
            mchat(),
            mchat({ sessionId: "ms2", branch: "elsewhere" }),
            mchat({ sessionId: "ms3", branch: null, prUrl: pull.url }),
          ],
        }),
        word("m_old", "Old", {}, "old"),
      ],
      new Set([pull.branch]),
      new Set([pull.url])
    );
    assert.deepEqual(
      got.map((c) => [c.sessionId, c.machine?.id]),
      [
        ["ms1", "m_mac"],
        ["ms3", "m_mac"],
      ]
    );
    assert.equal(got[1].slug, null, "matched by link, no slug needed");
  });
  test("a hub chat wins over a live, newer machine chat", () => {
    const m = machineCandidates(
      [word("m_mac", "Mac Studio", { chats: [mchat({ updatedAt: 999 })] })],
      new Set([pull.branch]),
      new Set()
    );
    const got = matchChat(pull, [...m, hubChat], HUB);
    assert.equal(got?.sessionId, "hs1");
    assert.deepEqual(got?.machine, HUB);
  });
  test("a machine's chat matches only when no hub chat does, and says its machine", () => {
    const m = machineCandidates(
      [word("m_mac", "Mac Studio", { chats: [mchat()] })],
      new Set([pull.branch]),
      new Set()
    );
    const got = matchChat(pull, m, HUB);
    assert.equal(got?.sessionId, "ms1");
    assert.deepEqual(got?.machine, { id: "m_mac", name: "Mac Studio" });
    assert.equal(
      matchChat({ ...pull, cross: true }, m, HUB),
      null,
      "never a fork"
    );
    assert.equal(
      matchChat({ ...pull, repo: "acme-labs/other" }, m, HUB),
      null,
      "another repository"
    );
  });
});

describe("what a machine tells its hub", () => {
  const NOW = Date.UTC(2026, 11, 3, 12);
  const at = (msAgo: number) =>
    new Date(NOW - msAgo).toISOString().replace("T", " ").slice(0, 19);
  const s = (id: string, over: Record<string, unknown> = {}) =>
    ({
      id,
      name: id,
      agent_type: "claude",
      branch_name: "b",
      pr_url: null,
      moved_to: null,
      settled_at: null,
      updated_at: at(60_000),
      project_id: null,
      ...over,
    }) as unknown as import("../../lib/db").Session;
  test("recent chats on a branch or with a link, newest first, at most 100", () => {
    const got = chatsToTell(
      [
        s("old", { updated_at: at(15 * 86_400_000) }),
        s("moved", { moved_to: "m_x" }),
        s("plain", { branch_name: null }),
        s("link", {
          branch_name: null,
          pr_url: "https://github.com/a/b/pull/1",
        }),
        s("newer", { updated_at: at(10) }),
        ...Array.from({ length: 150 }, (_, i) =>
          s(`n${i}`, { updated_at: at(120_000 + i * 1000) })
        ),
      ],
      NOW
    );
    assert.equal(got.length, 100);
    assert.deepEqual(
      got.slice(0, 2).map((x) => x.id),
      ["newer", "link"]
    );
    assert.ok(!got.some((x) => ["old", "moved", "plain"].includes(x.id)));
  });
});

describe("machineWords: each approved machine's state", () => {
  let flags: typeof import("../../lib/flags");
  let machines: typeof import("../../lib/pulls/machines");
  let store: typeof import("../../lib/link/store");
  let cache: typeof import("../../lib/pulls/cache");
  let pw: typeof import("../../lib/link/pulls-word");
  const g = globalThis as { __agentosLinkHub?: unknown };
  const ids: Record<string, string> = {};
  const fake = {
    presence: (id: string) => (id === ids.off ? "offline" : "online"),
    hasCap: (id: string) => id !== ids.old,
    askPulls: (id: string, ask: number) => {
      if (id === ids.ok)
        setTimeout(
          () =>
            pw.pullsArrived(id, {
              t: "pulls-repos",
              id: ask,
              v: 1,
              repos: [
                {
                  slug: "acme-labs/feather",
                  project: { id: "q1", name: "Feather" },
                },
              ],
              chats: [],
            }),
          5
        );
      return id !== ids.unsealed;
    },
  };
  before(async () => {
    const log = console.log;
    console.log = () => {};
    try {
      (await import("../../lib/db")).getDb();
      flags = await import("../../lib/flags");
      machines = await import("../../lib/pulls/machines");
      store = await import("../../lib/link/store");
      cache = await import("../../lib/pulls/cache");
      pw = await import("../../lib/link/pulls-word");
    } finally {
      console.log = log;
    }
    for (const k of ["ok", "off", "old", "unsealed", "silent", "pending"]) {
      const row = store.createPendingMachine({
        name: `Machine ${k}`,
        publicKey: `key-${k}`,
        platform: "linux",
        sha: null,
        signedInAs: null,
      });
      ids[k] = row.id;
      if (k !== "pending") store.approveMachine(row.id);
    }
    g.__agentosLinkHub = fake;
  });
  after(() => {
    delete g.__agentosLinkHub;
  });
  beforeEach(() => cache.resetPulls());

  test("[] with the machines flag off: nobody is asked", async () => {
    flags.setFlags({ machines: false });
    let asked = 0;
    const saved = fake.askPulls;
    fake.askPulls = (...a) => {
      asked++;
      return saved(...a);
    };
    try {
      assert.deepEqual(await machines.machineWords(true), []);
      assert.equal(asked, 0);
    } finally {
      fake.askPulls = saved;
    }
  });
  test("ok, offline, old (no pulls1, or can't be asked) and no answer", async () => {
    flags.setFlags({ machines: true });
    const got = await machines.machineWords(false);
    const byId = new Map(got.map((w) => [w.id, w]));
    assert.equal(byId.has(ids.pending), false, "only approved machines");
    assert.equal(byId.get(ids.ok)?.state, "ok");
    assert.equal(byId.get(ids.ok)?.answer?.repos[0].slug, "acme-labs/feather");
    assert.equal(byId.get(ids.off)?.state, "offline");
    assert.equal(byId.get(ids.old)?.state, "old");
    assert.equal(byId.get(ids.unsealed)?.state, "old");
    assert.equal(byId.get(ids.silent)?.state, "no_answer");
    assert.deepEqual(
      machines.machineNotes(got).find((n) => n.id === ids.ok),
      { id: ids.ok, name: "Machine ok", state: "ok" }
    );
  });
  test("kept: a second read within a minute asks nobody", async () => {
    flags.setFlags({ machines: true });
    await machines.machineWords(false);
    let asked = 0;
    const saved = fake.askPulls;
    fake.askPulls = (...a) => {
      asked++;
      return saved(...a);
    };
    try {
      await machines.machineWords(false);
      assert.equal(asked, 0);
    } finally {
      fake.askPulls = saved;
    }
  });
});
