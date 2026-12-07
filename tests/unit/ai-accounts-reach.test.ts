/**
 * Labs' "Several AI accounts", further: a project's account (the order of
 * precedence for a new chat, and that only the owner names one), an
 * account crossing the link by its label only (a machine matches it to
 * its own accounts: match, no match, signed out, a hostile label; the
 * acct1 word gates it both ways), and every machine's accounts on the
 * usage page (the data shape, an offline machine, owner-only). With the
 * flags off nothing changes.
 *
 * No tmux and no network: nothing here launches a chat, and fetch throws.
 */

import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import type { Session } from "../../lib/db";

const tmp = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "agentos-accounts-reach-"))
);
const HOME = path.join(tmp, "home");
const AGENT_OS = path.join(HOME, ".agent-os");
const CLAUDE = path.join(tmp, "claude");
const ACCOUNTS = path.join(HOME, ".claude-accounts");
const PROJ = path.join(HOME, "proj");
fs.mkdirSync(AGENT_OS, { recursive: true });
fs.mkdirSync(PROJ, { recursive: true });
fs.mkdirSync(CLAUDE, { recursive: true });
process.env.HOME = HOME;
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = AGENT_OS;
process.env.CLAUDE_CONFIG_DIR = CLAUDE;
process.env.AGENTOS_DISABLE_PUSH = "1";
process.env.AGENTOS_MCP_REGISTER = "0";
for (const key of [
  "OIDC_ISSUER",
  "OIDC_CLIENT_ID",
  "OIDC_CLIENT_SECRET",
  "AGENT_OS_PUBLIC_URL",
  "AUTH_SECRET",
]) {
  delete process.env[key];
}
// Nothing here may reach Anthropic (or anything else)
globalThis.fetch = (async () => {
  throw new Error("no network in tests");
}) as typeof fetch;

const HOST = "localhost:3011";
type Handler = (r: Request, ctx?: unknown) => Promise<Response>;
let setFlags: (patch: Record<string, boolean>) => unknown;
let cookie = "";
let linkMark = "";
let db: import("better-sqlite3").Database;

/** An account row and its folder; `signedIn` makes its login file */
function addAccount(id: string, label: string, signedIn: boolean): void {
  const dir = path.join(ACCOUNTS, id);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (signedIn) fs.writeFileSync(path.join(dir, ".credentials.json"), "{}");
  db.prepare(
    `INSERT INTO ai_accounts (id, label, provider, dir, is_default, created_at)
     VALUES (?, ?, 'claude', ?, 0, ?)`
  ).run(id, label, dir, Date.now());
}

function addProject(id: string, account: string | null = null): void {
  db.prepare(
    `INSERT INTO projects (id, name, working_directory, ai_account)
     VALUES (?, ?, ?, ?)`
  ).run(id, `Project ${id}`, PROJ, account);
}

function addSession(id: string, account: string | null = null): void {
  db.prepare(
    `INSERT INTO sessions (id, name, tmux_name, agent_type, working_directory, ai_account)
     VALUES (?, ?, ?, 'claude', ?, ?)`
  ).run(id, `chat ${id}`, `claude-${id}`, PROJ, account);
}

before(async () => {
  const mod = await import("../../lib/db");
  db = mod.getDb();
  ({ setFlags } = (await import("../../lib/flags")) as never);
  const { userSecret, USER_PROOF_COOKIE } =
    await import("../../lib/user-proof");
  cookie = `${USER_PROOF_COOKIE}=${userSecret()}`;
  linkMark = (await import("../../lib/edge-trust")).linkLocalMark();
  setFlags({ accounts: true });
  addAccount("work", "Work", true);
  addAccount("spare", "Spare", false);
  addAccount("home", "Home", true);
  addProject("p-work", "work");
  addProject("p-none");
  addProject("p-default", "default");
  addSession("on-home", "home");
});

after(() => {
  setFlags?.({ accounts: false, usage: false });
  delete (globalThis as { __agentosLinkClient?: unknown }).__agentosLinkClient;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const owner = (): Record<string, string> => ({
  host: HOST,
  origin: `http://${HOST}`,
  "sec-fetch-site": "same-origin",
  cookie,
});
const ownerGet = (): Record<string, string> => ({
  host: HOST,
  "sec-fetch-site": "same-origin",
  cookie,
});
const chat = (tmux: string): Record<string, string> => ({
  host: HOST,
  "x-agentos-origin": "agent",
  "x-agentos-actor": tmux,
});
const bare = (): Record<string, string> => ({ host: HOST });

function req(
  method: string,
  url: string,
  headers: Record<string, string>,
  body?: unknown
): Request {
  return new NextRequest(`http://${HOST}${url}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function route(file: string): Promise<Record<string, Handler>> {
  return (await import(`../../app/api/${file}/route`)) as never;
}

async function start(
  headers: Record<string, string>,
  body: Record<string, unknown>
): Promise<{ status: number; session: Session & Record<string, unknown> }> {
  const sessions = await route("sessions");
  const res = await sessions.POST(
    req("POST", "/api/sessions", headers, {
      agentType: "claude",
      workingDirectory: PROJ,
      ...body,
    })
  );
  const json = (await res.json()) as { session: never };
  return { status: res.status, session: json.session };
}

const hub = (named: boolean) => {
  (
    globalThis as { __agentosLinkClient?: { hubCaps: Set<string> } }
  ).__agentosLinkClient = {
    hubCaps: new Set(named ? ["acct1"] : []),
  };
};

describe("precedence", () => {
  test("owner > server > label > parent > project > default", async () => {
    const { chooseAccount } = await import("../../lib/ai-accounts/match");
    const all = {
      owner: { id: "o" },
      server: { id: "s" },
      label: { id: "l" },
      parent: { id: "p" },
      project: { id: "j" },
      forNewChats: "d",
    };
    assert.deepEqual(chooseAccount(all), { id: "o", from: "owner" });
    const { owner: _o, ...noOwner } = all;
    assert.deepEqual(chooseAccount(noOwner), { id: "s", from: "server" });
    const { server: _s, ...noServer } = noOwner;
    assert.deepEqual(chooseAccount(noServer), { id: "l", from: "label" });
    const { label: _l, ...noLabel } = noServer;
    assert.deepEqual(chooseAccount(noLabel), { id: "p", from: "parent" });
    const { parent: _p, ...noParent } = noLabel;
    assert.deepEqual(chooseAccount(noParent), { id: "j", from: "project" });
    assert.deepEqual(chooseAccount({ forNewChats: "d" }), {
      id: "d",
      from: "default",
    });
    // The owner naming the default outright still wins
    assert.deepEqual(
      chooseAccount({
        owner: { id: null },
        project: { id: "j" },
        forNewChats: "d",
      }),
      { id: null, from: "owner" }
    );
  });

  test("a new chat in a project starts on its account unless the owner picks", async () => {
    const inWork = await start(owner(), { projectId: "p-work" });
    assert.equal(inWork.status, 201);
    assert.equal(inWork.session.ai_account, "work");
    const picked = await start(owner(), {
      projectId: "p-work",
      aiAccount: "home",
    });
    assert.equal(picked.session.ai_account, "home");
    const pickedDefault = await start(owner(), {
      projectId: "p-work",
      aiAccount: "default",
    });
    assert.equal(pickedDefault.session.ai_account, null);
    // A project that names none: the default for new chats
    const none = await start(owner(), { projectId: "p-none" });
    assert.equal(none.session.ai_account, null);
  });

  test("a chat-started chat takes its parent's account over the project's", async () => {
    const child = await start(chat("claude-on-home"), { projectId: "p-work" });
    assert.equal(child.session.ai_account, "home");
    // A chat's own pick is ignored, the parent's stands
    const asked = await start(chat("claude-on-home"), {
      projectId: "p-work",
      aiAccount: "work",
    });
    assert.equal(asked.session.ai_account, "home");
  });

  test("a project naming the default outright beats another default for new chats", async () => {
    db.prepare(
      `INSERT OR REPLACE INTO preferences (key, value) VALUES (?, ?)`
    ).run("aiAccountForNewChats", JSON.stringify("work"));
    try {
      const none = await start(owner(), { projectId: "p-none" });
      assert.equal(none.session.ai_account, "work");
      const named = await start(owner(), { projectId: "p-default" });
      assert.equal(named.session.ai_account, null);
    } finally {
      db.prepare(`DELETE FROM preferences WHERE key = ?`).run(
        "aiAccountForNewChats"
      );
    }
  });
});

describe("a project's account is the owner's", () => {
  const patch = async (headers: Record<string, string>, body: unknown) => {
    const one = await route("projects/[id]");
    return one.PATCH(req("PATCH", "/api/projects/p-none", headers, body), {
      params: Promise.resolve({ id: "p-none" }),
    });
  };
  const stored = () =>
    (
      db
        .prepare(`SELECT ai_account FROM projects WHERE id = 'p-none'`)
        .get() as {
        ai_account: string | null;
      }
    ).ai_account;

  test("a chat can't name it; neither proof nor marker can't either", async () => {
    assert.equal(
      (await patch(chat("claude-on-home"), { aiAccount: "home" })).status,
      403
    );
    assert.equal((await patch(bare(), { aiAccount: "home" })).status, 403);
    assert.equal(stored(), null);
    // The same value it already has is no change: nothing to refuse
    const same = await patch(chat("claude-on-home"), { aiAccount: null });
    assert.equal(same.status, 200);
  });

  test("the owner names and clears it, without the phone", async () => {
    const set = await patch(owner(), { aiAccount: "home" });
    assert.equal(set.status, 200);
    assert.equal(stored(), "home");
    const body = (await set.json()) as { project: { ai_account: string } };
    assert.equal(body.project.ai_account, "home");
    assert.equal((await patch(owner(), { aiAccount: "nope" })).status, 400);
    assert.equal((await patch(owner(), { aiAccount: 7 })).status, 400);
    assert.equal(stored(), "home");
    assert.equal((await patch(owner(), { aiAccount: null })).status, 200);
    assert.equal(stored(), null);
    // Choosing an account isn't a raise: no phone ask for it
    const { projectPatchAsk } = await import("../../lib/owner-approval/raise");
    assert.equal(
      projectPatchAsk(req("PATCH", "/api/projects/p-none", owner()), {
        aiAccount: "work",
      }),
      null
    );
  });

  test("removing the account clears the projects that named it", async () => {
    addAccount("temp", "Temp", true);
    addProject("p-temp", "temp");
    const { removeAccount } = await import("../../lib/ai-accounts/server");
    removeAccount("temp");
    const row = db
      .prepare(`SELECT ai_account FROM projects WHERE id = 'p-temp'`)
      .get() as { ai_account: string | null };
    assert.equal(row.ai_account, null);
  });
});

describe("label matching on the machine", () => {
  test("match, no match, signed out, off", async () => {
    const { matchLabel, ranAsOf } = await import("../../lib/ai-accounts/match");
    const rows = [
      {
        id: "default",
        label: "Default",
        isDefault: true,
        signedIn: "unknown" as const,
      },
      {
        id: "work",
        label: "Work",
        isDefault: false,
        signedIn: "unknown" as const,
      },
      { id: "old", label: "Old", isDefault: false, signedIn: "no" as const },
    ];
    assert.deepEqual(matchLabel("WORK", rows, true), {
      id: "work",
      label: "Work",
      matched: true,
    });
    assert.deepEqual(matchLabel("default", rows, true), {
      id: null,
      label: "Default",
      matched: true,
    });
    assert.deepEqual(matchLabel("Personal", rows, true), {
      matched: false,
      why: "no_match",
    });
    assert.deepEqual(matchLabel("old", rows, true), {
      matched: false,
      why: "signed_out",
    });
    assert.deepEqual(matchLabel("Work", rows, false), {
      matched: false,
      why: "off",
    });
    assert.deepEqual(
      ranAsOf("Personal", matchLabel("Personal", rows, true), "Default"),
      { label: "Default", wanted: "Personal", why: "no_match" }
    );
  });

  test("a hostile label is cleaned, bounded and only ever looked up", async () => {
    const { labelFromLink, matchLabel } =
      await import("../../lib/ai-accounts/match");
    const { resolveLinkLabel } = await import("../../lib/ai-accounts/server");
    assert.equal(labelFromLink("x".repeat(500)), null);
    assert.equal(labelFromLink(42), null);
    assert.equal(labelFromLink("\u0000‮"), null);
    assert.equal(labelFromLink("Wo​rk\r\n"), "Work");
    const before = fs.readdirSync(ACCOUNTS).sort();
    for (const hostile of [
      "../../etc/passwd",
      "work/../spare",
      "/tmp/x",
      "work' OR 1=1 --",
      "%2e%2e%2f",
    ]) {
      const found = resolveLinkLabel(hostile, null);
      assert.equal(found.matched, false, hostile);
      assert.equal(found.id, null);
      assert.equal(found.ranAs.why, "no_match");
    }
    // Nothing made, moved or removed
    assert.deepEqual(fs.readdirSync(ACCOUNTS).sort(), before);
    assert.equal(
      matchLabel(
        "Work".padEnd(41, "!"),
        [
          {
            id: "w",
            label: "Work".padEnd(41, "!"),
            isDefault: false,
            signedIn: "yes",
          },
        ],
        true
      ).matched,
      false
    );
  });

  test("a start that came down the link from a hub that named acct1 runs as the label's account", async () => {
    const { ACCOUNT_LABEL_HEADER } =
      await import("../../lib/ai-accounts/match");
    const linked = (label: string) => ({
      ...chat("link:m_0123456789ab"),
      "x-agentos-link-local": linkMark,
      [ACCOUNT_LABEL_HEADER]: encodeURIComponent(label),
    });
    hub(true);
    try {
      const work = await start(linked("work"), { projectId: "p-none" });
      assert.equal(work.status, 201);
      assert.equal(work.session.ai_account, "work");
      assert.deepEqual(work.session.ranAs, {
        label: "Work",
        wanted: "work",
        why: "match",
      });
      // No account of that name: the project's, and it says so
      const none = await start(linked("Personal"), { projectId: "p-work" });
      assert.equal(none.session.ai_account, "work");
      assert.deepEqual(none.session.ranAs, {
        label: "Work",
        wanted: "Personal",
        why: "no_match",
      });
      // Signed out here: the default, and it says so
      const out = await start(linked("Spare"), { projectId: "p-none" });
      assert.equal(out.session.ai_account, null);
      assert.equal((out.session.ranAs as { why: string }).why, "signed_out");
      const { ranAsText } = await import("../../lib/ai-accounts/types");
      assert.equal(
        ranAsText(out.session.ranAs as never, "this Mac"),
        "Ran as Default: Spare is signed out on this Mac"
      );
      // A label that isn't one: as if none was sent
      const hostile = await start(linked("x".repeat(300)), {
        projectId: "p-work",
      });
      assert.equal(hostile.session.ai_account, "work");
      assert.equal(hostile.session.ranAs, undefined);
    } finally {
      hub(false);
    }
  });

  test("the label is ignored without the link's mark or from a hub that didn't name acct1", async () => {
    const { ACCOUNT_LABEL_HEADER } =
      await import("../../lib/ai-accounts/match");
    hub(true);
    try {
      // A chat here adding the header itself: no mark, no say
      const local = await start(
        { ...chat("claude-on-home"), [ACCOUNT_LABEL_HEADER]: "Work" },
        { projectId: "p-none" }
      );
      assert.equal(local.session.ai_account, "home");
      assert.equal(local.session.ranAs, undefined);
      const forged = await start(
        {
          ...chat("claude-on-home"),
          "x-agentos-link-local": "f".repeat(64),
          [ACCOUNT_LABEL_HEADER]: "Work",
        },
        { projectId: "p-none" }
      );
      assert.equal(forged.session.ai_account, "home");
    } finally {
      hub(false);
    }
    // An older hub (no acct1) passing a session's header on: ignored
    const older = await start(
      {
        ...chat("link:m_0123456789ab"),
        "x-agentos-link-local": linkMark,
        [ACCOUNT_LABEL_HEADER]: "Work",
      },
      { projectId: "p-none" }
    );
    assert.equal(older.session.ai_account, null);
    assert.equal(older.session.ranAs, undefined);
  });

  test("a job's chat runs as the label's account through AgentOS's own call", async () => {
    const { jobAccount, cleanPrepare } = await import("../../lib/jobs/runner");
    assert.deepEqual(jobAccount("WORK", "p-none"), {
      id: "work",
      ranAs: { label: "Work", wanted: "WORK", why: "match" },
    });
    assert.deepEqual(jobAccount("Nope", "p-work")?.ranAs, {
      label: "Work",
      wanted: "Nope",
      why: "no_match",
    });
    assert.equal(jobAccount(null, "p-work"), null);
    assert.equal(jobAccount("../../x".repeat(100), "p-work"), null);
    const prepared = cleanPrepare({
      title: "t",
      task: "do it",
      origin: { from: "hub" },
      repo: null,
      account: "Work\u0000",
    });
    assert.equal(prepared?.account, "Work");
    assert.equal(
      cleanPrepare({
        title: "t",
        task: "x",
        repo: null,
        account: "y".repeat(999),
      })?.account,
      undefined
    );
    // AgentOS's own call may name it; a chat's may not
    const { SERVER_CALL_HEADER, serverCallProof } =
      await import("../../lib/server-call");
    const own = await start(
      {
        ...chat("claude-job-x"),
        [SERVER_CALL_HEADER]: serverCallProof(),
      },
      { projectId: "p-none", aiAccount: "work" }
    );
    assert.equal(own.session.ai_account, "work");
    const notOwn = await start(chat("claude-job-x"), {
      projectId: "p-none",
      aiAccount: "work",
    });
    assert.equal(notOwn.session.ai_account, null);
  });
});

describe("capability gating", () => {
  test("the hub sends a label only to a machine that named acct1, for a chat off the default", async () => {
    const { labelHeaderFor, actorAccountLabel } =
      await import("../../lib/ai-accounts/actor-label");
    addSession("hub-chat", "work");
    addSession("hub-default", null);
    assert.equal(actorAccountLabel("claude-hub-chat"), "Work");
    assert.equal(actorAccountLabel("claude-hub-default"), null);
    assert.equal(actorAccountLabel("link:m_0123456789ab"), null);
    assert.equal(actorAccountLabel("bad name; DROP"), null);
    const base = {
      browser: false,
      method: "POST",
      path: "/api/sessions",
      machineNamed: true as boolean | null,
      actor: "claude-hub-chat",
    };
    assert.equal(labelHeaderFor(base), "Work");
    assert.equal(labelHeaderFor({ ...base, machineNamed: false }), null);
    assert.equal(labelHeaderFor({ ...base, machineNamed: null }), null);
    assert.equal(labelHeaderFor({ ...base, browser: true }), null);
    assert.equal(labelHeaderFor({ ...base, method: "GET" }), null);
    assert.equal(
      labelHeaderFor({ ...base, path: "/api/sessions/x/stop" }),
      null
    );
    assert.equal(
      labelHeaderFor({ ...base, label: () => "Wörk 💼" }),
      encodeURIComponent("Wörk 💼")
    );

    const { accountForMachine } = await import("../../lib/jobs/hub");
    const session = db
      .prepare(`SELECT * FROM sessions WHERE id = 'hub-chat'`)
      .get() as Session;
    assert.equal(
      accountForMachine({ caps: JSON.stringify(["jobs1", "acct1"]) }, session),
      "Work"
    );
    assert.equal(
      accountForMachine({ caps: JSON.stringify(["jobs1"]) }, session),
      null
    );
    assert.equal(accountForMachine({ caps: null }, session), null);
  });

  test("a machine's word on what it ran as is checked field by field", async () => {
    const { cleanReport } = await import("../../lib/jobs/types");
    const report = (ranAs: unknown) =>
      cleanReport({ state: "running", ranAs })?.ranAs;
    assert.deepEqual(report({ label: "Work", wanted: "work", why: "match" }), {
      label: "Work",
      wanted: "work",
      why: "match",
    });
    assert.equal(
      report({ label: "Work", wanted: "w", why: "pwned" }),
      undefined
    );
    assert.equal(
      report({ label: "x".repeat(99), wanted: "w", why: "match" }),
      undefined
    );
    assert.equal(report("nonsense"), undefined);
    assert.equal(
      "ranAs" in (cleanReport({ state: "running" }) ?? {}),
      false,
      "an older machine's report is as it was"
    );
  });
});

describe("every machine's accounts on the usage page", () => {
  test("the data shape, with an offline machine and one that doesn't share", async () => {
    const { accountsAcross } = await import("../../lib/usage/accounts-view");
    const now = Date.UTC(2026, 11, 7, 12);
    const limits = [
      {
        id: "default",
        label: "Default",
        isDefault: true,
        forNewChats: true,
        signedIn: "yes" as const,
        plan: "Max 5x",
        fiveHour: { pct: 62, resetsAt: "2026-12-07T15:00:00Z" },
        week: { pct: 40, resetsAt: "2026-12-10T00:00:00Z" },
        stale: false,
        missing: null,
      },
      {
        id: "work",
        label: "Work",
        isDefault: false,
        forNewChats: false,
        signedIn: "no" as const,
        plan: null,
        fiveHour: null,
        week: null,
        stale: false,
        missing: "signed_out" as const,
      },
    ];
    const total = (id: string, tokens: number) => ({
      id,
      label: id,
      tokens,
      cost: 1.5,
      unpriced: 0,
      chats: 3,
      messages: 9,
    });
    const view = accountsAcross(
      [
        {
          id: "m_000000000001",
          name: "Mac Studio",
          here: false,
          online: false,
          lastSeen: now - 3 * 3600_000,
          read: "loading",
          limits: null,
          totals: null,
        },
        {
          id: "hub",
          name: "This server",
          here: true,
          online: true,
          lastSeen: null,
          read: "ok",
          limits,
          totals: [total("default", 1200), total("other", 50)],
        },
        {
          id: "m_000000000002",
          name: "Old box",
          here: false,
          online: true,
          lastSeen: now,
          read: "off",
          limits: null,
          totals: null,
        },
      ],
      now
    );
    assert.deepEqual(
      view.map((v) => [v.name, v.status, v.line]),
      [
        ["This server", "ok", null],
        ["Mac Studio", "offline", "Offline, last seen 3 h ago"],
        [
          "Old box",
          "off",
          "Its AgentOS doesn't share its AI accounts: turn on AI accounts and Usage in Labs there, or let it update.",
        ],
      ]
    );
    const here = view[0];
    assert.equal(here.accounts.length, 2);
    assert.deepEqual(here.accounts[0].activity, {
      tokens: 1200,
      cost: 1.5,
      unpriced: 0,
      chats: 3,
      messages: 9,
    });
    assert.equal(here.accounts[1].activity, null);
    assert.equal(here.accounts[1].missing, "signed_out");
    assert.equal(here.other?.tokens, 50);
    // Labels and numbers only
    for (const a of here.accounts) {
      assert.deepEqual(Object.keys(a).sort(), [
        "activity",
        "fiveHour",
        "forNewChats",
        "id",
        "isDefault",
        "label",
        "missing",
        "plan",
        "signedIn",
        "stale",
        "week",
      ]);
    }
  });

  test("an account's figures: numbers, a signed-out one isn't asked, a waiting one says so", async () => {
    const { limitsOf } = await import("../../lib/usage/accounts");
    const account = {
      id: "work",
      label: "Work",
      isDefault: false,
      forNewChats: false,
      signedIn: "yes" as const,
    };
    const block = (utilization: number) => ({
      utilization,
      resets_at: "2026-12-07T15:00:00Z",
    });
    const ok = limitsOf(account, {
      status: 200,
      data: {
        five_hour: block(62.4),
        seven_day: block(140),
        seven_day_sonnet: null,
        seven_day_opus: null,
        extra_usage: {
          is_enabled: false,
          utilization: null,
          used_credits: null,
          monthly_limit: null,
        },
        plan: "Pro",
      },
    });
    assert.deepEqual(ok.fiveHour, {
      pct: 62,
      resetsAt: "2026-12-07T15:00:00Z",
    });
    assert.equal(ok.week?.pct, 100);
    assert.equal(ok.missing, null);
    assert.equal(
      limitsOf(account, { status: 503, error: "x", signIn: "waiting" }).missing,
      "waiting"
    );
    assert.equal(
      limitsOf({ ...account, signedIn: "no" }, null).missing,
      "signed_out"
    );
  });

  test("GET /api/usage/accounts is the owner's: no folders, a chat refused", async () => {
    const usage = await route("usage/accounts");
    setFlags({ usage: true });
    try {
      const res = await usage.GET(
        req("GET", "/api/usage/accounts", ownerGet())
      );
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        accounts: Record<string, unknown>[];
      };
      const ids = body.accounts.map((a) => a.id);
      assert.ok(ids.includes("default") && ids.includes("work"));
      const text = JSON.stringify(body);
      assert.ok(!text.includes(ACCOUNTS), "no folder");
      assert.ok(!text.includes("credentials"), "nothing of a sign-in");
      assert.equal(
        body.accounts.find((a) => a.id === "spare")?.missing,
        "signed_out"
      );
      const agent = await usage.GET(
        req("GET", "/api/usage/accounts", chat("claude-on-home"))
      );
      assert.equal(agent.status, 403);
      const fromMachine = await usage.GET(
        req("GET", "/api/usage/accounts", {
          ...ownerGet(),
          "x-agentos-from-machine": "hub",
        })
      );
      assert.equal(fromMachine.status, 403);
    } finally {
      setFlags({ usage: false });
    }
  });
});

describe("flags off: nothing changes", () => {
  test("projects, labels and the usage route are as they were", async () => {
    setFlags({ accounts: false });
    try {
      const inWork = await start(owner(), { projectId: "p-work" });
      assert.equal(inWork.session.ai_account, null);
      assert.equal(inWork.session.aiAccount, undefined);
      const { ACCOUNT_LABEL_HEADER } =
        await import("../../lib/ai-accounts/match");
      hub(true);
      try {
        const linked = await start(
          {
            ...chat("link:m_0123456789ab"),
            "x-agentos-link-local": linkMark,
            [ACCOUNT_LABEL_HEADER]: "Work",
          },
          { projectId: "p-none" }
        );
        assert.equal(linked.session.ai_account, null);
        assert.equal(linked.session.ran_as, null);
      } finally {
        hub(false);
      }
      const { actorAccountLabel } =
        await import("../../lib/ai-accounts/actor-label");
      assert.equal(actorAccountLabel("claude-hub-chat"), null);
      // The project route doesn't read it at all
      const one = await route("projects/[id]");
      const res = await one.PATCH(
        req("PATCH", "/api/projects/p-none", chat("claude-x"), {
          aiAccount: "work",
        }),
        { params: Promise.resolve({ id: "p-none" }) }
      );
      assert.equal(res.status, 200);
      const row = db
        .prepare(`SELECT ai_account FROM projects WHERE id = 'p-none'`)
        .get() as { ai_account: string | null };
      assert.equal(row.ai_account, null);
      const usage = await route("usage/accounts");
      setFlags({ usage: true });
      assert.equal(
        (await usage.GET(req("GET", "/api/usage/accounts", ownerGet()))).status,
        404
      );
      setFlags({ usage: false });
      assert.equal(
        (await usage.GET(req("GET", "/api/usage/accounts", ownerGet()))).status,
        404
      );
    } finally {
      setFlags({ accounts: true });
    }
  });
});
