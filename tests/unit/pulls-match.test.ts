import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  blockers,
  counts,
  isMine,
  localRunsFor,
  matchChat,
  reviewRequested,
  toItem,
  type ChatCandidate,
} from "../../lib/pulls/match";
import type { ParsedPull } from "../../lib/pulls/parse";
import { parseGithubSlug } from "../../lib/pulls/slug";

const HUB = { id: "hub", name: "Unraid" };
const pull: ParsedPull = {
  repo: "acme-labs/harbor",
  number: 212,
  title: "T",
  url: "https://github.com/acme-labs/harbor/pull/212",
  author: "river-dev",
  isDraft: false,
  branch: "duo/closed-layout",
  base: "main",
  headSha: "a".repeat(40),
  cross: false,
  createdAt: 1,
  updatedAt: 2,
  review: null,
  checks: { total: 1, failed: 1, running: 0, passed: 0 },
  requestedUsers: [],
};
const chat = (over: Partial<ChatCandidate>): ChatCandidate => ({
  sessionId: "s1",
  name: "Chat",
  agent: "claude",
  slug: "acme-labs/harbor",
  branch: "duo/closed-layout",
  prUrl: null,
  live: true,
  updatedAt: 100,
  ...over,
});

describe("the chat behind it", () => {
  test("same repository and branch", () => {
    assert.equal(matchChat(pull, [chat({})], HUB)?.sessionId, "s1");
    assert.deepEqual(matchChat(pull, [chat({})], HUB)?.machine, HUB);
  });
  test("the slug compares without case", () => {
    assert.ok(matchChat(pull, [chat({ slug: "Acme-Labs/Harbor" })], HUB));
  });
  test("another repository with the same branch never matches", () => {
    assert.equal(
      matchChat(pull, [chat({ slug: "acme-labs/other" })], HUB),
      null
    );
    assert.equal(matchChat(pull, [chat({ slug: null })], HUB), null);
  });
  test("a fork never matches, even by URL", () => {
    const fork = { ...pull, cross: true };
    assert.equal(matchChat(fork, [chat({ prUrl: pull.url })], HUB), null);
    assert.equal(matchChat(fork, [chat({})], HUB), null);
  });
  test("pr_url matches whatever the branch", () => {
    assert.equal(
      matchChat(
        pull,
        [chat({ branch: "other", slug: null, prUrl: pull.url })],
        HUB
      )?.sessionId,
      "s1"
    );
  });
  test("live beats settled, then the newest", () => {
    const got = matchChat(
      pull,
      [
        chat({ sessionId: "settled-new", live: false, updatedAt: 999 }),
        chat({ sessionId: "live-old", live: true, updatedAt: 10 }),
        chat({ sessionId: "live-new", live: true, updatedAt: 20 }),
      ],
      HUB
    );
    assert.equal(got?.sessionId, "live-new");
    assert.equal(
      matchChat(
        pull,
        [
          chat({ sessionId: "a", live: false, updatedAt: 1 }),
          chat({ sessionId: "b", live: false, updatedAt: 5 }),
        ],
        HUB
      )?.sessionId,
      "b"
    );
  });
  test("a branch that differs by case doesn't match", () => {
    assert.equal(
      matchChat(pull, [chat({ branch: "Duo/closed-layout" })], HUB),
      null
    );
  });
});

describe("mine and review", () => {
  test("mine by author (case-insensitive) or by chat", () => {
    assert.deepEqual(isMine(pull, "River-Dev", false), {
      mine: true,
      why: "author",
    });
    assert.deepEqual(isMine(pull, "harbor-owner", true), {
      mine: true,
      why: "chat",
    });
    assert.deepEqual(isMine(pull, "harbor-owner", false), {
      mine: false,
      why: null,
    });
    assert.deepEqual(isMine(pull, null, false), { mine: false, why: null });
  });
  test("review requested of the viewer only", () => {
    assert.equal(
      reviewRequested({ requestedUsers: ["harbor-owner"] }, "harbor-owner"),
      true
    );
    assert.equal(
      reviewRequested({ requestedUsers: [] }, "harbor-owner"),
      false
    );
    assert.equal(
      reviewRequested({ requestedUsers: ["harbor-owner"] }, null),
      false
    );
  });
  test("toItem drops requestedUsers and fills the rest", () => {
    const item = toItem(
      { ...pull, requestedUsers: ["harbor-owner"] },
      "harbor-owner",
      [chat({})],
      HUB
    );
    assert.equal("requestedUsers" in item, false);
    assert.equal(item.reviewRequested, true);
    assert.equal(item.mine, true);
    assert.equal(item.mineWhy, "chat");
    assert.equal(item.chat?.sessionId, "s1");
  });
});

describe("local runs", () => {
  const head = "b".repeat(40);
  test("by commit, case-insensitive, newest first, at most 5", () => {
    const rows = Array.from({ length: 7 }, (_, i) => ({
      id: `command:c${i}`,
      head: i % 2 ? head.toUpperCase() : head,
      originSession: null,
      createdAt: i,
    }));
    const got = localRunsFor(rows, head, null);
    assert.equal(got.match, "commit");
    assert.deepEqual(got.ids, [
      "command:c6",
      "command:c5",
      "command:c4",
      "command:c3",
      "command:c2",
    ]);
  });
  test("else the newest run its chat started", () => {
    const rows = [
      { id: "job:a", head: "c".repeat(40), originSession: "s1", createdAt: 1 },
      { id: "job:b", head: null, originSession: "s1", createdAt: 3 },
      { id: "job:c", head: null, originSession: "s2", createdAt: 9 },
    ];
    assert.deepEqual(localRunsFor(rows, head, "s1"), {
      match: "branch",
      ids: ["job:b"],
    });
    assert.deepEqual(localRunsFor(rows, head, null), { match: null, ids: [] });
    assert.deepEqual(localRunsFor([], head, "s1"), { match: null, ids: [] });
  });
});

describe("counts", () => {
  test("needYou is review plus mine-and-failing, once each", () => {
    const f = { total: 1, failed: 1, running: 0, passed: 0 };
    const ok = { total: 1, failed: 0, running: 0, passed: 1 };
    assert.deepEqual(
      counts([
        { mine: true, reviewRequested: false, checks: f },
        { mine: true, reviewRequested: true, checks: f },
        { mine: false, reviewRequested: true, checks: ok },
        { mine: false, reviewRequested: false, checks: f },
        { mine: true, reviewRequested: false, checks: ok },
      ]),
      { all: 5, mine: 3, review: 2, failing: 3, needYou: 3 }
    );
  });
});

describe("blockers", () => {
  const view = (over: {
    mergeable?: string;
    status?: string;
    isDraft?: boolean;
    review?: ParsedPull["review"];
    failed?: number;
    running?: number;
  }) => ({
    mergeable: over.mergeable ?? "MERGEABLE",
    mergeStateStatus: over.status ?? "CLEAN",
    pull: {
      isDraft: over.isDraft ?? false,
      review: over.review ?? null,
      checks: {
        total: 3,
        failed: over.failed ?? 0,
        running: over.running ?? 0,
        passed: 0,
      },
    },
  });
  const kinds = (v: ReturnType<typeof view>, open: number | null = null) =>
    blockers(v, open).blockers.map((b) => b.kind);

  test("in order", () => {
    assert.deepEqual(
      kinds(
        view({
          isDraft: true,
          mergeable: "CONFLICTING",
          failed: 1,
          running: 2,
          review: "changes_requested",
          status: "BEHIND",
        }),
        2
      ),
      [
        "draft",
        "conflicts",
        "checks_failing",
        "checks_running",
        "changes_requested",
        "threads_open",
        "behind",
      ]
    );
  });
  test("each state on its own", () => {
    assert.deepEqual(kinds(view({ status: "DIRTY", mergeable: "UNKNOWN" })), [
      "conflicts",
    ]);
    assert.deepEqual(
      kinds(view({ review: "review_required", status: "BLOCKED" })),
      ["review_required"]
    );
    assert.deepEqual(kinds(view({ status: "BLOCKED" })), ["blocked"]);
    assert.deepEqual(kinds(view({ status: "UNKNOWN", mergeable: "UNKNOWN" })), [
      "unknown",
    ]);
    assert.deepEqual(kinds(view({ status: "UNSTABLE" })), []);
    assert.deepEqual(kinds(view({ status: "HAS_HOOKS" })), []);
    assert.deepEqual(kinds(view({}), 0), []);
    assert.deepEqual(kinds(view({ status: "CLEAN" }), null), []);
  });
  test("counts carried and the clean line", () => {
    const b = blockers(view({ failed: 2 }), 3);
    assert.deepEqual(b.blockers, [
      { kind: "checks_failing", n: 2 },
      { kind: "threads_open", n: 3 },
    ]);
    assert.equal(b.cleanMerge, true);
    assert.equal(
      blockers(view({ mergeable: "CONFLICTING" }), null).cleanMerge,
      false
    );
  });
});

describe("remote slugs", () => {
  const table: [string, string | null][] = [
    ["https://github.com/acme-labs/harbor.git", "acme-labs/harbor"],
    ["https://github.com/acme-labs/harbor", "acme-labs/harbor"],
    ["https://github.com/acme-labs/harbor/", "acme-labs/harbor"],
    ["https://www.github.com/acme-labs/harbor.git", "acme-labs/harbor"],
    ["http://github.com/acme-labs/harbor", "acme-labs/harbor"],
    [
      "https://x-access-token:ghp_SECRET@github.com/acme-labs/harbor.git",
      "acme-labs/harbor",
    ],
    ["https://user@github.com/acme-labs/harbor", "acme-labs/harbor"],
    ["git@github.com:acme-labs/harbor.git", "acme-labs/harbor"],
    ["git@github.com:acme-labs/harbor", "acme-labs/harbor"],
    ["ssh://git@github.com/acme-labs/harbor.git", "acme-labs/harbor"],
    ["ssh://git@github.com:22/acme-labs/harbor.git", "acme-labs/harbor"],
    ["ssh://git@github.com:2222/acme-labs/harbor.git", null],
    ["ssh://root@github.com/acme-labs/harbor.git", null],
    ["https://github.example.com/acme-labs/harbor.git", null],
    ["https://gitlab.com/acme-labs/harbor.git", null],
    ["https://github.com.evil.example/acme-labs/harbor", null],
    ["https://github.com/acme-labs/harbor/tree/main", null],
    ["https://github.com/acme-labs/harbor?x=1", null],
    ["https://github.com/acme-labs/harbor#x", null],
    ["https://github.com/../x", null],
    ["https://github.com/acme-labs/..", null],
    ["git@github.com:../x.git", null],
    ["/srv/repos/harbor.git", null],
    ["file:///srv/harbor", null],
    ["ext::sh -c touch% /tmp/x", null],
    ["", null],
  ];
  for (const [url, want] of table) {
    test(`${url || "(empty)"} → ${want}`, () => {
      const got = parseGithubSlug(url);
      assert.equal(got, want);
      if (got) assert.ok(!got.includes("SECRET"));
    });
  }
});
