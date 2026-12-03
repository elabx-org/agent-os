import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  groupRows,
  notListedMachines,
  onMachineWords,
  sendChoice,
  toRows,
} from "../../components/Pulls/filters";
import {
  actionsState,
  actsAsLine,
  agoWords,
  branchChoice,
  commitLine,
  commitsWords,
  defaultMethod,
  filesWords,
  hasRisk,
  labelIsRisky,
  branchesLine,
  answeredDescription,
  methodName,
  methodOptions,
  methodRow,
  namesWords,
  recordLine,
  riskLabel,
  sendsDelete,
  sheetTitle,
  statusHeading,
  statusItems,
  whatHappens,
} from "../../lib/pulls/sheet-words";
import {
  CLOSED,
  sheetReducer,
  type SheetEvent,
  type SheetState,
} from "../../lib/pulls/sheet-state";
import type {
  PullItem,
  PullRepo,
  PullSheet,
  PullWriteResult,
} from "../../lib/pulls/types";

const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);
const HEAD = "0401beef".repeat(5);

const sheet = (over: Partial<PullSheet> = {}): PullSheet => ({
  state: "ok",
  action: "merge",
  repo: "acme-labs/harbor",
  number: 401,
  title: "Keep toolbar above the fold",
  url: "https://github.com/acme-labs/harbor/pull/401",
  branch: "duo/closed-layout",
  base: "main",
  headSha: HEAD,
  commits: 3,
  commitsMore: false,
  changedFiles: 4,
  additions: 23,
  deletions: 16,
  author: "river-dev",
  viewer: "owner-dev",
  cross: false,
  isDraft: false,
  open: true,
  checks: { total: 3, failed: 0, running: 0, passed: 3 },
  failing: [],
  threadsOpen: 0,
  mergeable: "yes",
  review: "approved",
  rule: false,
  behind: false,
  source: null,
  merge: {
    methods: ["squash", "merge", "rebase"],
    deleteOnMerge: false,
    canDelete: true,
    queue: false,
    permission: "write",
  },
  stop: null,
  readAt: NOW,
  ...over,
});

const item = (over: Partial<PullItem> = {}): PullItem => ({
  repo: "acme-labs/harbor",
  number: 212,
  title: "Keep toolbar above the fold",
  url: "https://github.com/acme-labs/harbor/pull/212",
  author: "river-dev",
  isDraft: false,
  branch: "duo/closed-layout",
  base: "main",
  headSha: "a".repeat(40),
  cross: false,
  createdAt: NOW - 3_600_000,
  updatedAt: NOW - 14 * 60_000,
  review: null,
  reviewRequested: false,
  mine: false,
  mineWhy: null,
  checks: { total: 0, failed: 0, running: 0, passed: 0 },
  chat: null,
  ...over,
});

describe("the sheet's words", () => {
  test("method names", () => {
    assert.equal(methodName("squash"), "Squash");
    assert.equal(methodName("merge"), "Merge commit");
    assert.equal(methodName("rebase"), "Rebase");
    assert.deepEqual(methodOptions(["rebase", "squash"]), ["squash", "rebase"]);
  });

  test("how long ago", () => {
    assert.equal(agoWords(NOW - 5_000, NOW), "just now");
    assert.equal(agoWords(NOW + 5_000, NOW), "just now");
    assert.equal(agoWords(NOW - 60_000, NOW), "1 minute ago");
    assert.equal(agoWords(NOW - 2 * 60_000, NOW), "2 minutes ago");
    assert.equal(agoWords(NOW - 59 * 60_000, NOW), "59 minutes ago");
    assert.equal(agoWords(NOW - 3_600_000, NOW), "1 hour ago");
    assert.equal(agoWords(NOW - 5 * 3_600_000, NOW), "5 hours ago");
    assert.equal(agoWords(NOW - 25 * 3_600_000, NOW), "yesterday");
  });

  test("a record under the pull request", () => {
    const r = { at: NOW - 120_000, sha: HEAD, deletedBranch: false };
    assert.equal(
      recordLine({ ...r, action: "approve", method: null }, NOW),
      "You approved this from AgentOS 2 minutes ago."
    );
    assert.equal(
      recordLine({ ...r, action: "merge", method: "squash" }, NOW),
      "You merged this from AgentOS 2 minutes ago."
    );
  });

  test("acts as", () => {
    assert.equal(
      actsAsLine("owner-dev", "Unraid"),
      "owner-dev, via GitHub on Unraid"
    );
    assert.equal(
      actsAsLine(null, "Unraid"),
      "This server's GitHub sign-in, via GitHub on Unraid"
    );
  });

  test("the method row before the sheet", () => {
    assert.equal(methodRow(null, "main"), "Chosen in the next step");
    assert.equal(methodRow("squash", "main"), "Squash into main");
    assert.equal(methodRow("merge", "release"), "Merge commit into release");
  });

  test("counts and the commit line", () => {
    assert.equal(commitsWords(1, false), "1 commit");
    assert.equal(commitsWords(7, false), "7 commits");
    assert.equal(commitsWords(100, true), "100 or more commits");
    assert.equal(filesWords(1), "1 file changed");
    assert.equal(filesWords(4), "4 files changed");
    assert.equal(commitLine(sheet()), "0401bee · 3 commits · 4 files changed");
  });

  test("titles", () => {
    assert.equal(sheetTitle("approve", 401, "main"), "Approve #401?");
    assert.equal(sheetTitle("merge", 401, "main"), "Merge #401 into main?");
    assert.equal(sheetTitle("merge", 401, null), "Merge #401?");
  });

  test("failing names: at most 3, then how many more", () => {
    assert.equal(namesWords(["Build"], 1), "Build");
    assert.equal(
      namesWords(["A", "B", "C", "D", "E"], 6),
      "A, B, C and 3 more"
    );
  });
});

describe("what GitHub says now", () => {
  const texts = (s: PullSheet) =>
    statusItems(s).map((i) => `${i.tone}:${i.text}`);

  test("all clear", () => {
    const s = sheet();
    assert.deepEqual(texts(s), [
      "ok:All 3 checks passed",
      "ok:No open threads",
      "ok:No conflicts with main",
      "ok:Approved",
    ]);
    assert.equal(hasRisk(s), false);
    assert.equal(statusHeading(s), "GitHub says now");
  });

  test("risks, in order, each with a tone that isn't colour alone", () => {
    const s = sheet({
      cross: true,
      checks: { total: 5, failed: 2, running: 1, passed: 2 },
      failing: ["Unit tests", "Lint"],
      threadsOpen: 3,
      mergeable: "unknown",
      review: "changes_requested",
      rule: true,
      behind: true,
    });
    assert.deepEqual(texts(s), [
      "warn:It comes from a fork, not from a branch of acme-labs/harbor",
      "bad:2 checks failing: Unit tests, Lint",
      "warn:1 check still running",
      "warn:3 threads not resolved",
      "q:GitHub hasn't worked out yet whether it can merge",
      "warn:Changes were requested",
      "warn:A rule on main may stop the merge",
      "q:It is behind main",
    ]);
    assert.equal(statusHeading(s), "Check before you merge");
    assert.equal(
      statusHeading({ ...s, action: "approve" }),
      "Check before you approve"
    );
    // The rule line is said only for a merge
    assert.ok(
      !texts({ ...s, action: "approve" }).some((t) => t.includes("rule"))
    );
  });

  test("checks: none, one, some passed, threads unread, conflicts", () => {
    assert.ok(
      texts(
        sheet({ checks: { total: 0, failed: 0, running: 0, passed: 0 } })
      ).includes("q:No checks on this commit")
    );
    assert.ok(
      texts(
        sheet({ checks: { total: 1, failed: 0, running: 0, passed: 1 } })
      ).includes("ok:1 check passed")
    );
    assert.ok(
      texts(
        sheet({ checks: { total: 4, failed: 0, running: 0, passed: 2 } })
      ).includes("ok:2 of 4 checks passed")
    );
    assert.ok(
      texts(sheet({ threadsOpen: null })).includes("q:Threads couldn't be read")
    );
    assert.ok(
      texts(sheet({ mergeable: "conflicts" })).includes(
        "bad:It has conflicts with main"
      )
    );
    assert.ok(
      texts(sheet({ review: "review_required" })).includes(
        "q:No approving review yet"
      )
    );
    assert.ok(
      !texts(sheet({ review: null })).some((t) => /review|Approved/.test(t))
    );
  });
});

describe("the confirm button names the risk", () => {
  const cases: [Partial<PullSheet>, string][] = [
    [{}, "Merge"],
    [
      { checks: { total: 3, failed: 1, running: 0, passed: 2 } },
      "Merge with 1 check failing",
    ],
    [
      { checks: { total: 3, failed: 2, running: 0, passed: 1 } },
      "Merge with 2 checks failing",
    ],
    [
      {
        checks: { total: 3, failed: 1, running: 0, passed: 2 },
        threadsOpen: 3,
      },
      "Merge with 1 check failing and 3 threads open",
    ],
    [{ threadsOpen: 1 }, "Merge with 1 thread open"],
    [
      { checks: { total: 3, failed: 0, running: 2, passed: 1 } },
      "Merge with 2 checks still running",
    ],
    [{ review: "changes_requested" }, "Merge with changes requested"],
    [
      {
        checks: { total: 3, failed: 1, running: 1, passed: 1 },
        threadsOpen: 2,
        review: "changes_requested",
      },
      "Merge with 1 check failing and 1 check still running",
    ],
    [{ cross: true }, "Merge from a fork"],
    [{ cross: true, threadsOpen: 2 }, "Merge from a fork with 2 threads open"],
    [{ rule: true }, "Merge with a rule on main"],
    [
      { rule: true, threadsOpen: 1 },
      "Merge with 1 thread open and a rule on main",
    ],
  ];
  for (const [over, label] of cases)
    test(label, () => {
      const s = sheet(over);
      assert.equal(riskLabel("Merge", s), label);
      assert.equal(labelIsRisky("Merge", s), label !== "Merge");
    });

  test("the button's tone follows the box: risky whenever the box is a warning", () => {
    for (const [over] of cases) {
      const s = sheet(over);
      assert.equal(labelIsRisky("Merge", s), hasRisk(s), JSON.stringify(over));
    }
    const conflicts = sheet({
      action: "approve",
      merge: null,
      mergeable: "conflicts",
    });
    assert.equal(hasRisk(conflicts), true);
    assert.equal(riskLabel("Approve", conflicts), "Approve with conflicts");
    assert.equal(labelIsRisky("Approve", conflicts), true);
  });

  test("Approve from a fork", () => {
    assert.equal(
      riskLabel(
        "Approve",
        sheet({ action: "approve", cross: true, merge: null })
      ),
      "Approve from a fork"
    );
  });
});

describe("the method and the branch", () => {
  test("the default method is the stored one only if still allowed", () => {
    assert.equal(defaultMethod(["squash", "merge"], "merge"), "merge");
    assert.equal(defaultMethod(["squash", "merge"], "rebase"), "squash");
    assert.equal(defaultMethod(["merge", "rebase"], null), "merge");
    assert.equal(defaultMethod(["rebase"], "squash"), "rebase");
    assert.equal(defaultMethod([], "squash"), null);
  });

  test("the branch row: a fork, GitHub's own setting, or the tick", () => {
    assert.equal(branchChoice(sheet({ cross: true })), "fork");
    assert.equal(
      branchChoice(
        sheet({ merge: { ...sheet().merge!, deleteOnMerge: true } })
      ),
      "auto"
    );
    assert.equal(branchChoice(sheet()), "tick");
    // The tick is sent only where it is offered
    assert.equal(sendsDelete(sheet(), true), true);
    assert.equal(sendsDelete(sheet(), false), false);
    assert.equal(sendsDelete(sheet({ cross: true }), true), false);
    assert.equal(
      sendsDelete(
        sheet({ merge: { ...sheet().merge!, deleteOnMerge: true } }),
        true
      ),
      false
    );
  });

  test("what will happen, in plain words for each way of merging", () => {
    const end = " This can't be undone from AgentOS.";
    assert.equal(
      whatHappens(sheet(), "squash", false),
      "GitHub will put all its changes on main as one new commit." + end
    );
    assert.equal(
      whatHappens(sheet(), "merge", false),
      "GitHub will add its 3 commits to main as they are, plus one commit that records the merge." +
        end
    );
    assert.equal(
      whatHappens(sheet({ commits: 1 }), "rebase", false),
      "GitHub will copy its 1 commit onto main one by one, with no extra commit." +
        end
    );
    assert.equal(
      whatHappens(sheet(), "squash", true),
      "GitHub will put all its changes on main as one new commit. Then it deletes the branch duo/closed-layout." +
        end
    );
    assert.equal(
      whatHappens(sheet({ action: "approve", merge: null }), null, false),
      "GitHub will add your approving review to commit 0401bee."
    );
    for (const m of ["squash", "merge", "rebase"] as const)
      assert.doesNotMatch(
        whatHappens(sheet(), m, false),
        /squash|rebase|merge commit/i,
        "says what it does, not GitHub's name for it"
      );
  });

  test("a fork's branches say it is a fork", () => {
    assert.equal(branchesLine(sheet()), "From duo/closed-layout into main");
    assert.equal(
      branchesLine(sheet({ cross: true, branch: "main" })),
      "From main on a fork into main"
    );
  });

  test("after GitHub answered, the header says what happened", () => {
    assert.equal(
      answeredDescription(true),
      "AgentOS sent this to GitHub. Its answer is below."
    );
    assert.equal(
      answeredDescription(false),
      "Nothing was sent to GitHub. The reason is below."
    );
  });
});

describe("the two buttons before any sheet", () => {
  const base = {
    prState: "open" as const,
    isDraft: false,
    mineWhy: null,
    conflicts: false,
    blockers: 0,
    base: "main",
  };
  test("open and clear: both offered", () => {
    assert.deepEqual(actionsState(base), {
      gone: null,
      approve: true,
      merge: true,
      mergeMuted: false,
      lines: [],
    });
  });
  test("your own: no Approve, with why", () => {
    const s = actionsState({ ...base, mineWhy: "author" });
    assert.equal(s.approve, false);
    assert.equal(s.merge, true);
    assert.deepEqual(s.lines, [
      "You opened it, so GitHub doesn't let you approve it.",
    ]);
  });
  test("a chat's own counts as yours only by author", () => {
    assert.equal(actionsState({ ...base, mineWhy: "chat" }).approve, true);
  });
  test("a draft: neither, one line", () => {
    const s = actionsState({ ...base, isDraft: true });
    assert.equal(s.approve || s.merge, false);
    assert.deepEqual(s.lines, [
      "It is a draft, so it can't be approved or merged yet.",
    ]);
  });
  test("conflicts: no Merge, one line", () => {
    const s = actionsState({ ...base, conflicts: true, blockers: 1 });
    assert.equal(s.merge, false);
    assert.equal(s.approve, true);
    assert.equal(s.mergeMuted, false);
    assert.deepEqual(s.lines, [
      "It has conflicts with main. Fix them first, then merge.",
    ]);
  });
  test("blockers mute Merge but keep it", () => {
    const s = actionsState({ ...base, blockers: 2 });
    assert.equal(s.merge, true);
    assert.equal(s.mergeMuted, true);
  });
  test("merged or closed: no buttons", () => {
    assert.equal(
      actionsState({ ...base, prState: "merged" }).gone,
      "It is merged."
    );
    assert.equal(
      actionsState({ ...base, prState: "closed" }).gone,
      "It is closed."
    );
  });
});

describe("the sheet's steps", () => {
  const target = {
    action: "merge" as const,
    repo: "acme-labs/harbor",
    number: 401,
  };
  const run = (events: SheetEvent[], from: SheetState = CLOSED) =>
    events.reduce(sheetReducer, from);
  const done: PullWriteResult = {
    state: "done",
    action: "merge",
    line: "#401 is merged into main as one new commit.",
    record: {
      action: "merge",
      at: NOW,
      sha: HEAD,
      method: "squash",
      deletedBranch: false,
    },
  };

  test("closed or reading never goes to sending", () => {
    assert.equal(run([{ type: "send" }]).phase, "closed");
    assert.equal(run([{ type: "result", result: done }]).phase, "closed");
    const reading = run([{ type: "open", target }]);
    assert.equal(reading.phase, "reading");
    assert.equal(sheetReducer(reading, { type: "send" }).phase, "reading");
  });

  test("a read only lands on its own ask and its own pull request", () => {
    const reading = run([{ type: "open", target }]);
    assert.equal(
      sheetReducer(reading, { type: "read", ask: 2, answer: sheet() }).phase,
      "reading"
    );
    const other = sheetReducer(reading, {
      type: "read",
      ask: 1,
      answer: sheet({ number: 402 }),
    });
    assert.equal(other.phase, "unread");
    const otherAction = sheetReducer(reading, {
      type: "read",
      ask: 1,
      answer: sheet({ action: "approve" }),
    });
    assert.equal(otherAction.phase, "unread");
    assert.equal(
      sheetReducer(reading, { type: "read", ask: 1, answer: sheet() }).phase,
      "ready"
    );
    assert.equal(
      sheetReducer(reading, {
        type: "read",
        ask: 1,
        answer: { state: "timeout" },
      }).phase,
      "unread"
    );
  });

  test("confirm only from ready with no stop", () => {
    const ready = run([
      { type: "open", target },
      { type: "read", ask: 1, answer: sheet() },
    ]);
    assert.equal(sheetReducer(ready, { type: "send" }).phase, "sending");
    const stopped = run([
      { type: "open", target },
      {
        type: "read",
        ask: 1,
        answer: sheet({ stop: { reason: "draft", line: "It is a draft." } }),
      },
    ]);
    assert.equal(stopped.phase, "ready");
    assert.equal(sheetReducer(stopped, { type: "send" }).phase, "ready");
  });

  test("sending can't be closed; done closes; a refusal is answered", () => {
    const sending = run([
      { type: "open", target },
      { type: "read", ask: 1, answer: sheet() },
      { type: "send" },
    ]);
    assert.equal(sheetReducer(sending, { type: "close" }).phase, "sending");
    assert.equal(
      sheetReducer(sending, { type: "open", target }).phase,
      "sending"
    );
    assert.equal(
      sheetReducer(sending, { type: "result", result: done }).phase,
      "closed"
    );
    const refused = sheetReducer(sending, {
      type: "result",
      result: {
        state: "refused",
        action: "merge",
        reason: "head_moved",
        line: "New commits arrived.",
        sent: false,
      },
    });
    assert.equal(refused.phase, "answered");
    // Read it again goes back to reading with a new ask
    const again = sheetReducer(refused, { type: "again" });
    assert.equal(again.phase, "reading");
    assert.equal(again.phase === "reading" && again.ask, 2);
  });

  test("a timeout can't be read again from the sheet, only closed", () => {
    const sending = run([
      { type: "open", target },
      { type: "read", ask: 1, answer: sheet() },
      { type: "send" },
    ]);
    const timeout = sheetReducer(sending, {
      type: "result",
      result: {
        state: "failed",
        action: "merge",
        reason: "timeout",
        line: "GitHub didn't answer in time.",
        sent: true,
      },
    });
    assert.equal(timeout.phase === "answered" && timeout.unknown, true);
    assert.equal(sheetReducer(timeout, { type: "again" }).phase, "answered");
    assert.equal(sheetReducer(timeout, { type: "close" }).phase, "closed");
  });

  test("open does nothing while one is open", () => {
    const reading = run([{ type: "open", target }]);
    const other = sheetReducer(reading, {
      type: "open",
      target: { ...target, number: 999 },
    });
    assert.equal(other.phase === "reading" && other.target.number, 401);
  });
});

describe("a linked machine's chat and projects", () => {
  const base = {
    machineChat: null,
    tabOnHub: true,
    hubName: "Unraid",
    sessionIds: ["s_mac"],
    what: "failure" as const,
  };
  test("Send is blocked for a chat whose machine isn't the hub, whatever ids say", () => {
    const pull = item({
      chat: {
        sessionId: "s_mac",
        name: "Toolbar on the Mac",
        agent: "claude",
        machine: { id: "m_studio", name: "Mac Studio" },
      },
    });
    assert.deepEqual(sendChoice({ ...base, pull }), {
      kind: "blocked",
      line: "This chat is on Mac Studio. Sending to it from here comes later.",
    });
  });
  test("a hub chat still sends", () => {
    const pull = item({
      chat: {
        sessionId: "s_mac",
        name: "Toolbar",
        agent: "claude",
        machine: { id: "hub", name: "Unraid" },
      },
    });
    assert.equal(sendChoice({ ...base, pull }).kind, "send");
  });
  test("the note names only machines that didn't answer with their projects", () => {
    assert.deepEqual(
      notListedMachines([
        { id: "a", name: "Mac Studio", state: "ok" },
        { id: "b", name: "Old Mac", state: "old" },
        { id: "c", name: "Laptop", state: "offline" },
        { id: "d", name: "Quiet", state: "no_answer" },
      ]),
      ["Old Mac", "Laptop", "Quiet"]
    );
  });
  test("a machine's repository is labelled on its group", () => {
    const repos: PullRepo[] = [
      {
        slug: "acme-labs/harbor",
        label: "Harbor",
        projects: [{ id: "p", name: "Harbor" }],
        state: "ok",
        count: 1,
      },
      {
        slug: "acme-labs/feather",
        label: "Feather",
        projects: [{ id: "m:m1:p", name: "Feather" }],
        state: "ok",
        count: 1,
        machine: { id: "m1", name: "Mac Studio" },
      },
    ];
    const rows = toRows(
      [
        item({ repo: "acme-labs/harbor" }),
        item({ repo: "acme-labs/feather", number: 7 }),
      ],
      new Map()
    );
    const groups = groupRows(rows, repos, "all", null);
    assert.equal(groups[0].machine, undefined);
    assert.equal(groups[1].machine, "Mac Studio");
    assert.equal(onMachineWords("Mac Studio"), "on Mac Studio");
  });
});

describe("nothing a chat writes opens or fills the sheet", () => {
  const dir = path.join(__dirname, "../../components/Pulls");
  const confirm = fs.readFileSync(path.join(dir, "PullConfirm.tsx"), "utf8");
  const actions = fs.readFileSync(path.join(dir, "PullActions.tsx"), "utf8");
  const data = fs.readFileSync(
    path.join(__dirname, "../../data/pulls.ts"),
    "utf8"
  );

  test("no effect, URL, search param, draft or storage opens it", () => {
    for (const s of [confirm, actions]) {
      assert.ok(!/runDraft|useRunDraft/.test(s));
      assert.ok(
        !/useSearchParams|location\.|URLSearchParams|searchParams/.test(s)
      );
      assert.ok(!/sessionStorage/.test(s));
      assert.ok(!/dangerouslySetInnerHTML|innerHTML/.test(s));
    }
    assert.ok(!/useEffect/.test(confirm));
    // The one effect in the block is the records' clock
    const effects = actions.match(/useEffect\(/g) ?? [];
    assert.equal(effects.length, 1);
    assert.ok(
      !/useEffect\([^]*?openSheet/.test(
        actions.split("function PullActions")[0]
      )
    );
  });

  test("the buttons stay focusable while the sheet is open, so focus comes back to them", () => {
    // A button disabled while the sheet is open can't take focus back when
    // it closes, and focus falls to the page; openSheet ignores presses
    // while it is open instead
    const disabled = [...actions.matchAll(/disabled=\{([^}]*)\}/g)].map(
      (m) => m[1]
    );
    assert.ok(disabled.length >= 2);
    for (const d of disabled) assert.ok(!/phase/.test(d), d);
    assert.match(actions, /if \(state\.phase !== "closed"\) return;/);
    // Closing gives focus back to the button that opened the sheet
    assert.match(actions, /onClose=\{closeSheet\}/);
    assert.match(
      actions,
      /const closeSheet = \(\) => \{[^]*?refocus\(action\)/
    );
    assert.match(actions, /ref=\{approveRef\}/);
    assert.match(actions, /ref=\{mergeRef\}/);
  });

  test("the answer, the reason and what will happen sit in the fixed footer, never below the scroll", () => {
    const foot = confirm.indexOf("data-pull-sheet-foot");
    assert.ok(foot > 0);
    assert.ok(confirm.indexOf('role="alert"') > foot);
    assert.ok(confirm.indexOf("data-pull-sheet-happens") > foot);
    assert.equal(confirm.match(/role="alert"/g)?.length, 1);
  });

  test("the sheet opens only from a button's onClick", () => {
    const calls = [...actions.matchAll(/openSheet\(/g)].length;
    // The two buttons, and nothing else
    assert.equal(calls, 2);
    assert.equal(
      [
        ...actions.matchAll(
          /onClick=\{\(\) => openSheet\("(approve|merge)"\)\}/g
        ),
      ].length,
      2
    );
    assert.equal([...actions.matchAll(/type: "open"/g)].length, 1);
  });

  test("the POST bodies come from the sheet, and only data/pulls.ts names the routes", () => {
    assert.match(actions, /head: s\.headSha/);
    assert.match(actions, /base: s\.base/);
    assert.match(actions, /fork: s\.cross/);
    assert.match(actions, /failing: s\.checks\.failed/);
    assert.ok(!/\/api\/pulls\/(approve|merge)/.test(actions + confirm));
    assert.match(data, /"\/api\/pulls\/approve"/);
    assert.match(data, /"\/api\/pulls\/merge"/);
  });

  test("the delete tick is never remembered; the method is, in this browser only", () => {
    assert.ok(
      !/deleteBranch[^\n]*localStorage|localStorage[^\n]*delete/i.test(data)
    );
    assert.match(data, /agentos\.pulls\.method\./);
  });
});
