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
    // B names x/one too: it is said, not silently replaced
    assert.deepEqual(got.repos[0].alsoOn, ["B"]);
    assert.equal(got.repos[1].alsoOn, undefined);
  });
  test("a second machine naming the same repository is said in the sheet and the chip", async () => {
    const got = mergeRepos(hubRepos(0), [
      word("m_a", "Build box", {
        repos: [mrepo("elabx-org/ios-app", "q9", "Totally mine")],
      }),
      word("m_b", "Mac Studio", {
        repos: [mrepo("elabx-org/ios-app", "q1", "iOS app")],
      }),
    ]);
    assert.equal(got.repos.length, 1);
    assert.deepEqual(got.repos[0].alsoOn, ["Mac Studio"]);
    const { sourceLine } = await import("../../lib/pulls/sheet-words");
    assert.equal(
      sourceLine({
        machine: "Build box",
        project: "Totally mine",
        alsoOn: got.repos[0].alsoOn,
      }),
      "Build box says its project Totally mine uses this repository. Mac Studio names it too"
    );
    const { machinesLabel } = await import("../../components/Pulls/filters");
    assert.equal(
      machinesLabel({
        machine: { id: "m_a", name: "Build box" },
        alsoOn: ["Mac Studio"],
      }),
      "Build box and Mac Studio"
    );
  });
  test("a hub repository named by a machine stays the hub's, with no machine said", () => {
    const hub = hubRepos(1);
    const got = mergeRepos(hub, [
      word("m_a", "A", { repos: [mrepo(hub.repos[0].slug)] }),
    ]);
    assert.equal(got.repos.length, 1);
    assert.equal(got.repos[0].machine, undefined);
    assert.equal(got.repos[0].alsoOn, undefined);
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
      assert.deepEqual(await machines.machineWords("refresh"), []);
      assert.equal(asked, 0);
    } finally {
      fake.askPulls = saved;
    }
  });
  test("ok, offline, old (no pulls1, or can't be asked) and no answer", async () => {
    flags.setFlags({ machines: true });
    const got = await machines.machineWords("refresh");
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
    await machines.machineWords("refresh");
    let asked = 0;
    const saved = fake.askPulls;
    fake.askPulls = (...a) => {
      asked++;
      return saved(...a);
    };
    try {
      await machines.machineWords("known");
      await machines.machineWords("list");
      assert.equal(asked, 0);
    } finally {
      fake.askPulls = saved;
    }
  });
  test("a read that isn't the list never waits for a machine", async () => {
    flags.setFlags({ machines: true });
    const t0 = Date.now();
    const got = await machines.machineWords("known");
    assert.ok(Date.now() - t0 < 500, `took ${Date.now() - t0} ms`);
    const byId = new Map(got.map((w) => [w.id, w]));
    assert.equal(byId.get(ids.silent)?.state, "asking");
    assert.equal(byId.get(ids.ok)?.state, "asking");
    assert.equal(byId.get(ids.off)?.state, "offline", "known at once");
    // The ask went on in the background: the next read has the answer
    await new Promise((r) => setTimeout(r, 50));
    const again = new Map(
      (await machines.machineWords("known")).map((w) => [w.id, w])
    );
    assert.equal(again.get(ids.ok)?.state, "ok");
    assert.equal(again.get(ids.off)?.state, "offline");
  });
  test("the list waits at most 1.5 s for a machine it never heard from", async () => {
    flags.setFlags({ machines: true });
    const t0 = Date.now();
    const got = await machines.machineWords("list");
    const took = Date.now() - t0;
    assert.ok(took < machines.LIST_WAIT_MS + 400, `took ${took} ms`);
    const byId = new Map(got.map((w) => [w.id, w]));
    assert.equal(byId.get(ids.ok)?.state, "ok");
    assert.equal(byId.get(ids.silent)?.state, "asking");
  });
  test("past its minute, the last answer is used while it is asked again", async () => {
    flags.setFlags({ machines: true });
    let now = Date.now();
    const realNow = Date.now;
    await machines.machineWords("refresh");
    Date.now = () => now;
    try {
      now += 61_000;
      let asked = 0;
      const saved = fake.askPulls;
      fake.askPulls = (...a) => {
        asked++;
        return saved(...a);
      };
      try {
        const t0 = realNow();
        const got = await machines.machineWords("known");
        assert.ok(realNow() - t0 < 500);
        const ok = got.find((w) => w.id === ids.ok);
        assert.equal(ok?.state, "ok", "the last answer, not a wait");
        assert.equal(ok?.answer?.repos[0].slug, "acme-labs/feather");
        assert.ok(asked >= 1, "asked again in the background");
      } finally {
        fake.askPulls = saved;
      }
    } finally {
      Date.now = realNow;
    }
  });
});

describe("the list's line for each machine whose projects aren't in it", () => {
  test("one line per reason, with what to do", async () => {
    const { machineNoteLines } = await import("../../lib/pulls/words");
    assert.deepEqual(
      machineNoteLines([
        { name: "Mac Studio", state: "offline" },
        { name: "Build box", state: "old" },
        { name: "Pi", state: "no_answer" },
        { name: "Laptop", state: "asking" },
        { name: "Desk", state: "ok" },
      ]),
      [
        "Mac Studio is offline, so its own projects aren't listed.",
        "Build box runs an older AgentOS. Update it to list its own projects here.",
        "Pi didn't answer in time, so its own projects aren't listed. Refresh to ask again.",
        "AgentOS is asking Laptop about its own projects. Refresh in a moment to see them.",
      ]
    );
    assert.deepEqual(
      machineNoteLines([
        { name: "A", state: "offline" },
        { name: "B", state: "offline" },
      ]),
      ["A and B are offline, so their own projects aren't listed."]
    );
    assert.deepEqual(machineNoteLines([{ name: "A", state: "ok" }]), []);
  });
});
