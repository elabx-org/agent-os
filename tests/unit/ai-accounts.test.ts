/**
 * Labs' "Several AI accounts" (lib/ai-accounts): an account is a Claude
 * config folder linked to the default's for what is shared; with the flag
 * off nothing changes (no env exported, routes 404, a body's aiAccount
 * ignored); with it on, both launch paths export CLAUDE_CONFIG_DIR for a
 * chat on another account only, chats can neither pick nor switch one,
 * copies and workers inherit, usage and limits are per account, a switch
 * waits for the turn, and an account in use can't be removed.
 *
 * Runs on a private tmux server (TMUX_TMPDIR, TMUX unset) with a fake
 * `claude`: the live server and a real Claude are never reached.
 */

import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import type { Session } from "../../lib/db";

// lib/db reads DB_PATH when it loads, so the env is set before the imports
const tmp = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "agentos-accounts-"))
);
const HOME = path.join(tmp, "home");
const AGENT_OS = path.join(HOME, ".agent-os");
const CLAUDE = path.join(tmp, "claude");
const ACCOUNTS = path.join(HOME, ".claude-accounts");
const TMUX_DIR = path.join(tmp, "tmux");
const FAKE_ENV = path.join(tmp, "fake-env.txt");
const PROJ = path.join(HOME, "proj");
fs.mkdirSync(AGENT_OS, { recursive: true });
fs.mkdirSync(PROJ, { recursive: true });
fs.mkdirSync(TMUX_DIR, { recursive: true, mode: 0o700 });
// The default config: what an account shares and what it never does
fs.mkdirSync(path.join(CLAUDE, "skills"), { recursive: true });
fs.mkdirSync(path.join(CLAUDE, "commands"), { recursive: true });
fs.mkdirSync(path.join(CLAUDE, "sessions"), { recursive: true });
fs.writeFileSync(path.join(CLAUDE, "settings.json"), '{"model":"opus"}');
fs.writeFileSync(path.join(CLAUDE, "CLAUDE.md"), "# memory");
fs.writeFileSync(path.join(CLAUDE, ".credentials.json"), "{}");
fs.writeFileSync(path.join(CLAUDE, ".claude.json"), "{}");
fs.writeFileSync(path.join(CLAUDE, "history.jsonl"), "");
// A fake `claude` first on the sign-in terminal's PATH ($HOME/.local/bin)
fs.mkdirSync(path.join(HOME, ".local", "bin"), { recursive: true });
fs.writeFileSync(
  path.join(HOME, ".local", "bin", "claude"),
  `#!/bin/sh\nprintf '%s\\n' "$CLAUDE_CONFIG_DIR" > '${FAKE_ENV}'\nexec sleep 30\n`,
  { mode: 0o755 }
);
process.env.HOME = HOME;
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = AGENT_OS;
process.env.CLAUDE_CONFIG_DIR = CLAUDE;
process.env.AGENTOS_DISABLE_PUSH = "1";
process.env.AGENTOS_MCP_REGISTER = "0";
// Every tmux call here goes to a private server
delete process.env.TMUX;
process.env.TMUX_TMPDIR = TMUX_DIR;
for (const key of [
  "OIDC_ISSUER",
  "OIDC_CLIENT_ID",
  "OIDC_CLIENT_SECRET",
  "AGENT_OS_PUBLIC_URL",
  "AUTH_SECRET",
]) {
  delete process.env[key];
}

const HOST = "localhost:3011";
const SOCKET = path.join(
  TMUX_DIR,
  `tmux-${process.getuid?.() ?? 0}`,
  "default"
);

type Handler = (r: Request, ctx?: unknown) => Promise<Response>;
let setFlags: (patch: Record<string, boolean>) => unknown;
let cookie = "";
let db: import("better-sqlite3").Database;
const tmuxToKill: string[] = [];

before(async () => {
  const mod = await import("../../lib/db");
  db = mod.getDb();
  ({ setFlags } = (await import("../../lib/flags")) as never);
  const { userSecret, USER_PROOF_COOKIE } =
    await import("../../lib/user-proof");
  cookie = `${USER_PROOF_COOKIE}=${userSecret()}`;
});

after(() => {
  setFlags?.({ accounts: false });
  for (const name of tmuxToKill) {
    try {
      execFileSync("tmux", ["-S", SOCKET, "kill-session", "-t", `=${name}`], {
        stdio: "ignore",
      });
    } catch {
      // Gone already
    }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

const flag = (on: boolean) => setFlags({ accounts: on });

const owner = (): Record<string, string> => ({
  host: HOST,
  origin: `http://${HOST}`,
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

const ctx = (params: Record<string, string>) => ({
  params: Promise.resolve(params),
});

async function route(file: string): Promise<Record<string, Handler>> {
  return (await import(`../../app/api/${file}/route`)) as never;
}

function addSession(
  id: string,
  opts: { agent?: string; account?: string | null; cwd?: string } = {}
): void {
  const agent = opts.agent ?? "claude";
  db.prepare(
    `INSERT INTO sessions (id, name, tmux_name, agent_type, working_directory, ai_account)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    `chat ${id}`,
    `${agent}-${id}`,
    agent,
    opts.cwd ?? PROJ,
    opts.account ?? null
  );
}

const row = (id: string) =>
  db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as Session;

const scriptOf = (command: string | null) =>
  fs.readFileSync(String(command).replace(/^bash /, ""), "utf8");

describe("links", () => {
  test("shared entries are linked, separate ones never", async () => {
    const { linkAccount, SEPARATE_ENTRIES } =
      await import("../../lib/ai-accounts/links");
    const from = path.join(tmp, "l1-default");
    const dir = path.join(tmp, "l1-accounts", "work");
    fs.mkdirSync(path.join(from, "skills"), { recursive: true });
    fs.writeFileSync(path.join(from, "settings.json"), "{}");
    fs.writeFileSync(path.join(from, ".credentials.json"), "{}");
    fs.writeFileSync(path.join(from, ".claude.json"), "{}");
    fs.mkdirSync(path.join(from, "sessions"));
    fs.writeFileSync(path.join(from, "history.jsonl"), "");

    const report = linkAccount(from, dir);
    assert.deepEqual(report.linked.sort(), [
      "projects",
      "settings.json",
      "skills",
    ]);
    assert.ok(report.missing.includes("CLAUDE.md"));
    assert.ok(report.missing.includes("todos"));
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
    // projects/ is made in the default's config so the link exists from
    // the start
    assert.ok(fs.statSync(path.join(from, "projects")).isDirectory());
    for (const name of ["settings.json", "skills", "projects"])
      assert.equal(
        fs.readlinkSync(path.join(dir, name)),
        path.join(from, name)
      );
    for (const name of SEPARATE_ENTRIES)
      assert.equal(fs.existsSync(path.join(dir, name)), false, name);

    // Again: nothing to do
    const again = linkAccount(from, dir);
    assert.deepEqual(again.linked, []);
    assert.deepEqual(again.ok.sort(), ["projects", "settings.json", "skills"]);
  });

  test("a real file is never overwritten; a stray link is put right", async () => {
    const { linkAccount } = await import("../../lib/ai-accounts/links");
    const from = path.join(tmp, "l2-default");
    const dir = path.join(tmp, "l2-accounts", "work");
    const elsewhere = path.join(tmp, "l2-elsewhere");
    fs.mkdirSync(path.join(from, "skills"), { recursive: true });
    fs.mkdirSync(path.join(from, "agents"), { recursive: true });
    fs.writeFileSync(path.join(from, "settings.json"), '{"a":1}');
    fs.mkdirSync(elsewhere, { recursive: true });
    fs.writeFileSync(path.join(elsewhere, "keep.md"), "mine");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "settings.json"), '{"own":true}');
    fs.symlinkSync(elsewhere, path.join(dir, "agents"));

    const report = linkAccount(from, dir);
    assert.deepEqual(report.blocked, ["settings.json"]);
    assert.equal(
      fs.readFileSync(path.join(dir, "settings.json"), "utf8"),
      '{"own":true}'
    );
    assert.ok(report.linked.includes("agents"));
    assert.equal(
      fs.readlinkSync(path.join(dir, "agents")),
      path.join(from, "agents")
    );
    // Only the link was replaced: what it pointed at is as it was
    assert.equal(
      fs.readFileSync(path.join(elsewhere, "keep.md"), "utf8"),
      "mine"
    );
  });

  test("an account folder that is a link is refused", async () => {
    const { linkAccount } = await import("../../lib/ai-accounts/links");
    const from = path.join(tmp, "l3-default");
    const real = path.join(tmp, "l3-real");
    const dir = path.join(tmp, "l3-accounts", "work");
    fs.mkdirSync(from, { recursive: true });
    fs.mkdirSync(real, { recursive: true });
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    fs.symlinkSync(real, dir);
    assert.throws(() => linkAccount(from, dir), /plain folder/);
    // Nor to itself
    assert.throws(() => linkAccount(from, from), /itself/);
  });

  test("removing moves the folder aside without following its links", async () => {
    const { linkAccount, moveAccountDirAside } =
      await import("../../lib/ai-accounts/links");
    const from = path.join(tmp, "l4-default");
    const root = path.join(tmp, "l4-accounts");
    const dir = path.join(root, "work");
    fs.mkdirSync(path.join(from, "projects", "p"), { recursive: true });
    fs.writeFileSync(path.join(from, "projects", "p", "t.jsonl"), "talk");
    fs.writeFileSync(path.join(from, "settings.json"), "{}");
    linkAccount(from, dir);
    fs.writeFileSync(path.join(dir, ".credentials.json"), "{}");

    const aside = moveAccountDirAside(dir, root, 1234);
    assert.equal(aside, `${dir}.removed-1234`);
    assert.equal(fs.existsSync(dir), false);
    assert.ok(fs.lstatSync(path.join(aside!, "projects")).isSymbolicLink());
    assert.ok(fs.existsSync(path.join(aside!, ".credentials.json")));
    // The shared targets are untouched
    assert.equal(
      fs.readFileSync(path.join(from, "projects", "p", "t.jsonl"), "utf8"),
      "talk"
    );
    assert.ok(fs.existsSync(path.join(from, "settings.json")));

    // Never outside the accounts folder, never a link
    assert.throws(() => moveAccountDirAside(from, root), /account folder/);
    const linkDir = path.join(root, "linked");
    fs.symlinkSync(from, linkDir);
    assert.throws(() => moveAccountDirAside(linkDir, root), /plain folder/);
    assert.equal(moveAccountDirAside(path.join(root, "gone"), root), null);
  });

  test("signed in is the login file's existence; unknown on macOS", async () => {
    const { signedInState } = await import("../../lib/ai-accounts/links");
    const dir = path.join(tmp, "l5");
    fs.mkdirSync(dir, { recursive: true });
    assert.equal(signedInState(dir, "linux"), "no");
    fs.writeFileSync(path.join(dir, ".credentials.json"), "{}");
    assert.equal(signedInState(dir, "linux"), "yes");
    assert.equal(signedInState(dir, "darwin"), "unknown");
  });

  test("ids are made from labels, never paths", async () => {
    const { slugFor, cleanLabel } = await import("../../lib/ai-accounts/types");
    assert.equal(slugFor("Work laptop"), "work-laptop");
    assert.equal(slugFor("../../etc"), "etc");
    assert.equal(slugFor("Default"), "");
    assert.equal(slugFor("!!!"), "");
    assert.equal(cleanLabel("  Work \n two "), "Work two");
    assert.equal(cleanLabel(""), null);
    assert.equal(cleanLabel("x".repeat(41)), null);
    assert.equal(cleanLabel(3), null);
  });
});

describe("flag off: nothing changes", () => {
  test("the routes are 404 and a body's aiAccount is ignored", async () => {
    flag(false);
    const list = await route("ai-accounts");
    assert.equal(
      (await list.GET(req("GET", "/api/ai-accounts", owner()))).status,
      404
    );
    assert.equal(
      (
        await list.POST(
          req("POST", "/api/ai-accounts", owner(), { label: "Work" })
        )
      ).status,
      404
    );
    addSession("off-1");
    const sw = await route("sessions/[id]/account");
    assert.equal(
      (
        await sw.POST(
          req("POST", "/api/sessions/off-1/account", owner(), {
            account: "default",
          }),
          ctx({ id: "off-1" })
        )
      ).status,
      404
    );
    assert.equal(
      (
        await (
          await route("ai-accounts/[id]/sign-in-session")
        ).POST(
          req("POST", "/api/ai-accounts/x/sign-in-session", owner()),
          ctx({ id: "x" })
        )
      ).status,
      404
    );

    assert.equal(
      (
        await (
          await route("ai-accounts/[id]")
        ).PATCH(
          req("PATCH", "/api/ai-accounts/x", owner(), { forNewChats: true }),
          ctx({ id: "x" })
        )
      ).status,
      404
    );

    const sessions = await route("sessions");
    const res = await sessions.POST(
      req("POST", "/api/sessions", owner(), {
        name: "Plain",
        agentType: "claude",
        workingDirectory: PROJ,
        aiAccount: "work",
      })
    );
    assert.equal(res.status, 201);
    const made = (await res.json()).session;
    assert.equal(made.ai_account, null);
    assert.equal("aiAccount" in made, false);
    const listed = await (
      await sessions.GET(req("GET", "/api/sessions", owner()))
    ).json();
    assert.ok(
      listed.sessions.every((s: Record<string, unknown>) => !("aiAccount" in s))
    );
  });

  test("no launch exports CLAUDE_CONFIG_DIR, whatever a row says", async () => {
    flag(false);
    db.prepare(
      `INSERT OR IGNORE INTO ai_accounts (id, label, dir, created_at) VALUES ('stale', 'Stale', ?, 1)`
    ).run(path.join(ACCOUNTS, "stale"));
    addSession("off-2", { account: "stale" });
    const { buildLaunchCommand } = await import("../../lib/session-launch");
    const script = scriptOf((await buildLaunchCommand(row("off-2"))).command);
    assert.doesNotMatch(script, /CLAUDE_CONFIG_DIR/);
    assert.match(script, /\nexec claude /);

    const init = await route("sessions/init-script");
    const data = await (
      await init.POST(
        req("POST", "/api/sessions/init-script", owner(), {
          agentCommand: "claude --model sonnet",
          cwd: PROJ,
          sessionId: "off-2",
        })
      )
    ).json();
    assert.doesNotMatch(scriptOf(data.command), /CLAUDE_CONFIG_DIR/);

    const { withAccounts, claudeDirFor } =
      await import("../../lib/ai-accounts/server");
    const rows = [row("off-2")];
    assert.equal(withAccounts(rows), rows);
    assert.equal(claudeDirFor(row("off-2")), CLAUDE);
    db.prepare("DELETE FROM ai_accounts WHERE id = 'stale'").run();
  });

  test("a default chat's limit card and notice keys are as they were", async () => {
    const { limitGroupKey } = await import("../../lib/limits/card");
    const { noticeKey } = await import("../../lib/limits/notice");
    const until = 1_800_000_000_000;
    const s = { limited_at: 1, limited_until: until, limit_kind: "session" };
    assert.equal(
      limitGroupKey(s, "", 0),
      `|session|${Math.round(until / 60_000)}`
    );
    assert.equal(
      noticeKey("session", until),
      `session|${Math.round(until / 60_000)}`
    );
  });
});

describe("flag on", () => {
  let workDir = "";

  test("only the owner adds an account; its folder sits beside AgentOS's home", async () => {
    flag(true);
    const list = await route("ai-accounts");
    for (const headers of [chat("claude-x"), bare()]) {
      const res = await list.POST(
        req("POST", "/api/ai-accounts", headers, { label: "Work" })
      );
      assert.equal(res.status, 403);
    }
    const res = await list.POST(
      req("POST", "/api/ai-accounts", owner(), {
        label: "Work",
        dir: "/etc",
      })
    );
    assert.equal(res.status, 201);
    const { account } = await res.json();
    workDir = path.join(ACCOUNTS, "work");
    assert.equal(account.id, "work");
    assert.equal(account.label, "Work");
    assert.equal(account.dir, workDir);
    assert.equal(account.signedIn, "no");
    assert.equal(account.isDefault, false);
    assert.equal(fs.statSync(workDir).mode & 0o777, 0o700);
    assert.ok(!workDir.startsWith(AGENT_OS + path.sep));
    for (const name of [
      "settings.json",
      "CLAUDE.md",
      "skills",
      "commands",
      "projects",
    ])
      assert.equal(
        fs.readlinkSync(path.join(workDir, name)),
        path.join(CLAUDE, name),
        name
      );
    for (const name of [
      ".credentials.json",
      ".claude.json",
      "sessions",
      "history.jsonl",
    ])
      assert.equal(fs.existsSync(path.join(workDir, name)), false, name);

    const second = await (
      await list.POST(
        req("POST", "/api/ai-accounts", owner(), { label: "Work" })
      )
    ).json();
    assert.equal(second.account.id, "work-2");
    assert.equal(
      (await list.POST(req("POST", "/api/ai-accounts", owner(), { label: "" })))
        .status,
      400
    );
  });

  test("the owner lists folders and sign-in; a chat gets labels only", async () => {
    const list = await route("ai-accounts");
    const mine = (
      await (await list.GET(req("GET", "/api/ai-accounts", owner()))).json()
    ).accounts;
    assert.deepEqual(
      mine.map((a: { id: string }) => a.id),
      ["default", "work", "work-2"]
    );
    assert.equal(mine[0].dir, null);
    // The default's login: the server's CLAUDE_CONFIG_DIR has one
    assert.equal(mine[0].signedIn, "yes");
    fs.writeFileSync(path.join(workDir, ".credentials.json"), "{}");
    const again = (
      await (await list.GET(req("GET", "/api/ai-accounts", owner()))).json()
    ).accounts;
    assert.equal(again[1].signedIn, "yes");

    const theirs = (
      await (
        await list.GET(req("GET", "/api/ai-accounts", chat("claude-x")))
      ).json()
    ).accounts;
    assert.deepEqual(theirs[1], {
      id: "work",
      label: "Work",
      isDefault: false,
    });
    assert.ok(theirs.every((a: Record<string, unknown>) => !("dir" in a)));
  });

  test("renaming is the owner's", async () => {
    const one = await route("ai-accounts/[id]");
    assert.equal(
      (
        await one.PATCH(
          req("PATCH", "/api/ai-accounts/work-2", chat("claude-x"), {
            label: "X",
          }),
          ctx({ id: "work-2" })
        )
      ).status,
      403
    );
    const res = await one.PATCH(
      req("PATCH", "/api/ai-accounts/work-2", owner(), { label: "Spare" }),
      ctx({ id: "work-2" })
    );
    assert.equal((await res.json()).account.label, "Spare");
  });

  test("the server's launch exports the account for a Claude chat on it only", async () => {
    addSession("on-work", { account: "work" });
    addSession("on-default");
    addSession("codex-work", { agent: "codex", account: "work" });
    const { buildLaunchCommand } = await import("../../lib/session-launch");
    const work = scriptOf((await buildLaunchCommand(row("on-work"))).command);
    const exported = work.indexOf(`export CLAUDE_CONFIG_DIR='${workDir}'`);
    assert.ok(exported > 0, work);
    assert.ok(exported < work.indexOf("\nexec claude "));
    // Before the background-agent check, which runs `claude agents`
    assert.ok(
      !work.includes("claude agents") ||
        exported < work.indexOf("claude agents")
    );
    const plain = scriptOf(
      (await buildLaunchCommand(row("on-default"))).command
    );
    assert.doesNotMatch(plain, /CLAUDE_CONFIG_DIR/);
    const codex = (await buildLaunchCommand(row("codex-work"))).command;
    assert.doesNotMatch(scriptOf(codex), /CLAUDE_CONFIG_DIR/);
  });

  test("the page's launch gets the account from the server by session id", async () => {
    const init = await route("sessions/init-script");
    const ask = async (body: Record<string, unknown>) =>
      scriptOf(
        (
          await (
            await init.POST(
              req("POST", "/api/sessions/init-script", owner(), body)
            )
          ).json()
        ).command
      );
    const base = { agentCommand: "claude --model sonnet", cwd: PROJ };
    assert.match(
      await ask({ ...base, sessionId: "on-work" }),
      new RegExp(`export CLAUDE_CONFIG_DIR='${workDir}'`)
    );
    assert.doesNotMatch(
      await ask({ ...base, sessionId: "on-default" }),
      /CLAUDE_CONFIG_DIR/
    );
    assert.doesNotMatch(await ask(base), /CLAUDE_CONFIG_DIR/);
    // Not a Claude command: never exported
    assert.doesNotMatch(
      await ask({ agentCommand: "codex", cwd: PROJ, sessionId: "on-work" }),
      /CLAUDE_CONFIG_DIR/
    );
    // A folder in the body is never used: there is no such field
    assert.doesNotMatch(
      await ask({ ...base, sessionId: "on-default", dir: "/etc" }),
      /\/etc/
    );
  });

  test("the owner picks a new chat's account; a chat can't, it inherits", async () => {
    const sessions = await route("sessions");
    const start = async (
      headers: Record<string, string>,
      body: Record<string, unknown>
    ) =>
      sessions.POST(
        req("POST", "/api/sessions", headers, {
          agentType: "claude",
          workingDirectory: PROJ,
          ...body,
        })
      );
    const mine = await start(owner(), { name: "Mine", aiAccount: "work" });
    assert.equal(mine.status, 201);
    const made = (await mine.json()).session;
    assert.equal(made.ai_account, "work");
    assert.deepEqual(made.aiAccount, { id: "work", label: "Work" });
    assert.equal((await start(owner(), { aiAccount: "nope" })).status, 400);
    const shell = await (
      await start(owner(), { agentType: "shell", aiAccount: "work" })
    ).json();
    assert.equal(shell.session.ai_account, null);

    // A chat on Work starts a worker: it is on Work, whatever it asks
    const worker = await (
      await start(chat("claude-on-work"), { name: "W", aiAccount: "default" })
    ).json();
    assert.equal(worker.session.ai_account, "work");
    // A chat on the default can't move its worker to Work
    const other = await (
      await start(chat("claude-on-default"), { name: "D", aiAccount: "work" })
    ).json();
    assert.equal(other.session.ai_account, null);
    // Neither proof nor marker: naming one is refused, as full access is
    assert.equal((await start(bare(), { aiAccount: "work" })).status, 403);
  });

  test("the default for new chats is the owner's stored choice", async () => {
    const one = await route("ai-accounts/[id]");
    const list = await route("ai-accounts");
    const sessions = await route("sessions");
    const prefs = await route("preferences");
    const patch = (
      headers: Record<string, string>,
      id: string,
      body: unknown
    ) =>
      one.PATCH(
        req("PATCH", `/api/ai-accounts/${id}`, headers, body),
        ctx({ id })
      );
    const start = async (headers: Record<string, string>, body = {}) =>
      (
        await (
          await sessions.POST(
            req("POST", "/api/sessions", headers, {
              agentType: "claude",
              workingDirectory: PROJ,
              ...body,
            })
          )
        ).json()
      ).session as Session;
    const accounts = async () =>
      (await (await list.GET(req("GET", "/api/ai-accounts", owner()))).json())
        .accounts as { id: string; forNewChats: boolean; isDefault: boolean }[];

    // Unset: the default, which is also Claude's own config
    let all = await accounts();
    assert.deepEqual(
      all.filter((a) => a.forNewChats).map((a) => a.id),
      ["default"]
    );

    // Only the owner chooses; only true is taken; an unknown account is 404
    assert.equal(
      (await patch(chat("claude-x"), "work", { forNewChats: true })).status,
      403
    );
    assert.equal(
      (await patch(bare(), "work", { forNewChats: true })).status,
      403
    );
    assert.equal(
      (await patch(owner(), "work", { forNewChats: false })).status,
      400
    );
    assert.equal(
      (await patch(owner(), "nope", { forNewChats: true })).status,
      404
    );
    // Not through the preferences route either
    const put = await prefs.PUT(
      req("PUT", "/api/preferences", owner(), {
        key: "aiAccountForNewChats",
        value: "work",
      })
    );
    assert.equal(put.status, 400);

    const res = await patch(owner(), "work", { forNewChats: true });
    assert.equal(res.status, 200);
    const made = (await res.json()).account;
    assert.equal(made.forNewChats, true);
    assert.equal(made.label, "Work");
    all = await accounts();
    assert.deepEqual(
      all.filter((a) => a.forNewChats).map((a) => a.id),
      ["work"]
    );
    // Which account is Claude's own config never moves
    assert.deepEqual(
      all.filter((a) => a.isDefault).map((a) => a.id),
      ["default"]
    );

    // A new chat naming none starts on Work; naming the default stays there
    assert.equal((await start(owner(), { name: "N" })).ai_account, "work");
    assert.equal(
      (await start(owner(), { name: "D", aiAccount: "default" })).ai_account,
      null
    );
    // A chat's own worker still inherits its parent's
    assert.equal(
      (await start(chat("claude-on-default"), { name: "C" })).ai_account,
      null
    );
    // Another agent has no account
    assert.equal(
      (await start(owner(), { agentType: "shell" })).ai_account,
      null
    );

    // Rename and choose together
    const both = await (
      await patch(owner(), "work-2", { label: "Spare", forNewChats: true })
    ).json();
    assert.equal(both.account.label, "Spare");
    assert.equal(both.account.forNewChats, true);

    // Back to the default for the tests after this one
    await patch(owner(), "default", { forNewChats: true });
    assert.equal((await start(owner(), { name: "B" })).ai_account, null);
  });

  test("a fork keeps the parent's account unless the owner picks", async () => {
    const fork = await route("sessions/[id]/fork");
    const go = async (headers: Record<string, string>, body = {}) =>
      (
        await (
          await fork.POST(
            req("POST", "/api/sessions/on-work/fork", headers, body),
            ctx({ id: "on-work" })
          )
        ).json()
      ).session as Session;
    assert.equal((await go(owner())).ai_account, "work");
    assert.equal(
      (await go(owner(), { aiAccount: "default" })).ai_account,
      null
    );
    assert.equal(
      (await go(chat("claude-on-default"), { aiAccount: "default" }))
        .ai_account,
      "work"
    );
  });

  test("a handoff's Claude successor keeps the account; another agent has none", async () => {
    const { successorFields } = await import("../../lib/handoff");
    assert.equal(
      successorFields(row("on-work"), { agentType: "claude" }).aiAccount,
      "work"
    );
    assert.equal(
      successorFields(row("on-work"), { agentType: "claude", aiAccount: null })
        .aiAccount,
      undefined
    );
    assert.equal(
      successorFields(row("on-work"), { agentType: "codex" }).aiAccount,
      undefined
    );
  });

  test("readers follow the chat's account where it isn't shared", async () => {
    const { claudeDirFor, claudeJsonFiles, allClaudeDirs } =
      await import("../../lib/ai-accounts/server");
    const { sessionMetaDirs } = await import("../../lib/claude-transcript");
    assert.equal(claudeDirFor(row("on-work")), workDir);
    assert.equal(claudeDirFor("work"), workDir);
    assert.equal(claudeDirFor(row("on-default")), CLAUDE);
    assert.deepEqual(claudeJsonFiles(row("on-work")), [
      path.join(workDir, ".claude.json"),
    ]);
    assert.equal(
      claudeJsonFiles(row("on-default"))[0],
      path.join(CLAUDE, ".claude.json")
    );
    assert.ok(allClaudeDirs().includes(workDir));
    // A pane's own record is looked for in its account's folder first, then
    // everywhere else
    assert.deepEqual(sessionMetaDirs(workDir).slice(0, 2), [workDir, CLAUDE]);
    assert.ok(sessionMetaDirs().includes(workDir));
  });

  test("usage: each account has its own sign-in path and cache file", async () => {
    const usage = await import("../../lib/claude-usage");
    const figures = (plan: string) => ({
      five_hour: { utilization: 10, resets_at: null },
      seven_day: { utilization: 5, resets_at: null },
      seven_day_sonnet: null,
      seven_day_opus: null,
      extra_usage: {
        is_enabled: false,
        utilization: null,
        used_credits: null,
        monthly_limit: null,
      },
      plan,
    });
    const spare = path.join(ACCOUNTS, "work-2");
    fs.writeFileSync(
      usage.accountCacheFile("work-2"),
      JSON.stringify({ data: figures("Max 5x"), timestamp: Date.now() })
    );
    assert.equal(
      usage.accountCacheFile("work-2"),
      path.join(AGENT_OS, "usage-cache-work-2.json")
    );
    assert.equal(
      usage.cachedClaudeUsage({ id: "work-2", dir: spare })?.plan,
      "Max 5x"
    );
    // The default's is its own
    assert.notEqual(usage.cachedClaudeUsage()?.plan, "Max 5x");
    // No sign-in in that folder: said so, without asking anyone
    fs.rmSync(path.join(spare, ".credentials.json"), { force: true });
    const none = await usage.getClaudeUsage({ id: "fresh", dir: spare });
    assert.equal(none.status, 404);

    const r = await route("claude-usage");
    const got = await r.GET(
      req("GET", "/api/claude-usage?account=work-2", owner())
    );
    assert.equal(got.status, 200);
    assert.equal((await got.json()).plan, "Max 5x");
    assert.equal(
      (await r.GET(req("GET", "/api/claude-usage?account=nope", owner())))
        .status,
      404
    );
  });

  test("limits: one account's limit is its own card and notice", async () => {
    const { groupLimits, limitGroupKey, otherAccountsFor } =
      await import("../../lib/limits/card");
    const { createLimitNotices } = await import("../../lib/limits/notice");
    const now = 1_700_000_000_000;
    const until = now + 3_600_000;
    const a = {
      limited_at: now - 1000,
      limited_until: until,
      limit_kind: "session",
      ai_account: null as string | null,
    };
    const b = { ...a, ai_account: "work" };
    assert.notEqual(limitGroupKey(a, "", now), limitGroupKey(b, "", now));
    const groups = groupLimits([{ session: a }, { session: b }], now);
    assert.equal(groups.length, 2);
    assert.deepEqual(
      groups.map((g) => g.account).sort(),
      [null, "work"].sort()
    );

    const sent: string[] = [];
    const timers: (() => void)[] = [];
    const notices = createLimitNotices({
      send: (m) => sent.push(m.title),
      now: () => now,
      later: (fn) => timers.push(fn),
    });
    notices.add({ sessionId: "1", title: "One" }, "session", until, null);
    notices.add({ sessionId: "2", title: "Two" }, "session", until, "work");
    notices.add({ sessionId: "3", title: "Three" }, "session", until, "work");
    for (const t of timers) t();
    assert.equal(sent.length, 2);
    // Two events: the default's chat alone, Work's two together
    assert.ok(sent.some((t) => t === "One reached the usage limit"));
    assert.ok(
      sent.some((t) => t.startsWith("2 chats reached the usage limit"))
    );

    assert.deepEqual(
      otherAccountsFor(
        "work",
        [
          { id: "default", label: "Default" },
          { id: "work", label: "Work" },
          { id: "work-2", label: "Spare" },
        ],
        new Set(["default"])
      ),
      [
        { id: "work-2", label: "Spare", limited: false },
        { id: "default", label: "Default", limited: true },
      ]
    );
  });

  test("a limited chat lists the other accounts with which are limited", async () => {
    const { withAccounts } = await import("../../lib/ai-accounts/server");
    const now = Date.now();
    addSession("lim-work", { account: "work" });
    addSession("lim-default");
    db.prepare(
      "UPDATE sessions SET limited_at = ?, limited_until = ?, limit_kind = 'session' WHERE id IN ('lim-work', 'lim-default')"
    ).run(now - 1000, now + 3_600_000);
    const [w] = withAccounts([row("lim-work")], now);
    assert.deepEqual(w.aiAccount, { id: "work", label: "Work" });
    const others = withAccounts([row("lim-work"), row("lim-default")], now)[0]
      .otherAccounts!;
    assert.deepEqual(
      others.map((o) => [o.id, o.limited]),
      [
        ["work-2", false],
        ["default", true],
      ]
    );
    assert.equal(
      withAccounts([row("on-work")], now)[0].otherAccounts,
      undefined
    );
    db.prepare(
      "UPDATE sessions SET limited_at = NULL, limited_until = NULL, limit_kind = NULL WHERE id IN ('lim-work', 'lim-default')"
    ).run();
  });

  test("a chat can't switch an account; the owner can, with a line in its activity", async () => {
    const sw = await route("sessions/[id]/account");
    addSession("sw-1");
    const ask = (headers: Record<string, string>, body: unknown) =>
      sw.POST(
        req("POST", "/api/sessions/sw-1/account", headers, body),
        ctx({ id: "sw-1" })
      );
    const refused = await ask(chat("claude-sw-1"), { account: "work" });
    assert.equal(refused.status, 403);
    assert.equal(row("sw-1").ai_account, null);
    assert.equal((await ask(bare(), { account: "work" })).status, 403);
    assert.equal((await ask(owner(), { account: "nope" })).status, 400);
    assert.equal((await ask(owner(), {})).status, 400);

    // Not running (no tmux here): the next launch takes it
    const res = await ask(owner(), { account: "work" });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.changed, true);
    assert.equal(data.restarted, false);
    assert.equal(row("sw-1").ai_account, "work");
    assert.deepEqual(data.session.aiAccount, { id: "work", label: "Work" });
    const history = fs.readFileSync(
      path.join(AGENT_OS, "notifications.json"),
      "utf8"
    );
    assert.match(history, /Now on Work/);
    // The same again: nothing to do
    assert.equal(
      (await (await ask(owner(), { account: "work" })).json()).changed,
      false
    );
    // A shell has none
    addSession("sw-shell", { agent: "shell" });
    assert.equal(
      (
        await sw.POST(
          req("POST", "/api/sessions/sw-shell/account", owner(), {
            account: "work",
          }),
          ctx({ id: "sw-shell" })
        )
      ).status,
      400
    );
  });

  test("a switch waits for the turn; force restarts it resuming under the new account", async () => {
    const { switchAccount } = await import("../../lib/ai-accounts/switch");
    addSession("sw-2");
    db.prepare(
      "UPDATE sessions SET claude_session_id = ? WHERE id = 'sw-2'"
    ).run("11111111-2222-4333-8444-555555555555");
    const calls: string[] = [];
    const deps = {
      running: async () => true,
      busy: async () => true,
      restart: async (s: Session, metaDir: string) => {
        calls.push(`restart ${s.ai_account} ${metaDir}`);
        return { ok: true as const, session: row(s.id) };
      },
      launch: async (s: Session) => {
        calls.push(`launch ${s.ai_account}`);
      },
      log: (_s: Session, label: string) => calls.push(`log ${label}`),
    };
    const busy = await switchAccount(row("sw-2"), "work", {}, deps);
    assert.equal(busy.ok, false);
    assert.equal(!busy.ok && busy.status, 409);
    assert.equal(!busy.ok && busy.busy, true);
    assert.equal(row("sw-2").ai_account, null);
    assert.deepEqual(calls, []);

    const forced = await switchAccount(
      row("sw-2"),
      "work",
      { force: true },
      deps
    );
    assert.ok(forced.ok && forced.restarted);
    // Read where it ran (the default), restarted and launched on Work
    assert.deepEqual(calls, [
      `restart work ${CLAUDE}`,
      "log Work",
      "launch work",
    ]);

    // A restart that can't find the conversation puts the account back
    const failing = {
      ...deps,
      busy: async () => false,
      restart: async () => ({ ok: false as const, error: "no conversation" }),
    };
    const back = await switchAccount(row("sw-2"), null, {}, failing);
    assert.equal(back.ok, false);
    assert.equal(row("sw-2").ai_account, "work");
  });

  test("an account in use can't be removed; removing moves its folder aside", async () => {
    const one = await route("ai-accounts/[id]");
    const del = (id: string, headers = owner()) =>
      one.DELETE(req("DELETE", `/api/ai-accounts/${id}`, headers), ctx({ id }));
    assert.equal((await del("work", chat("claude-x"))).status, 403);
    assert.equal((await del("default")).status, 400);
    assert.equal((await del("nope")).status, 404);
    const inUse = await del("work");
    assert.equal(inUse.status, 409);
    assert.ok((await inUse.json()).chats.length > 0);
    assert.ok(fs.existsSync(workDir));

    // Spare has no chats: it goes, its folder renamed beside it. It was
    // the default for new chats: that goes back to the default, and stays
    // there should an account of the same id come again
    await one.PATCH(
      req("PATCH", "/api/ai-accounts/work-2", owner(), { forNewChats: true }),
      ctx({ id: "work-2" })
    );
    const spareDir = path.join(ACCOUNTS, "work-2");
    const res = await del("work-2");
    assert.equal(res.status, 200);
    const { newChatsAccountId } = await import("../../lib/ai-accounts/server");
    assert.equal(newChatsAccountId(), "default");
    const pref = db
      .prepare(
        "SELECT value FROM preferences WHERE key = 'aiAccountForNewChats'"
      )
      .get() as { value: string };
    assert.equal(JSON.parse(pref.value), "default");
    const { movedTo } = await res.json();
    assert.match(movedTo, /work-2\.removed-\d+$/);
    assert.equal(fs.existsSync(spareDir), false);
    assert.ok(fs.lstatSync(path.join(movedTo, "projects")).isSymbolicLink());
    // What it linked to is as it was
    assert.equal(
      fs.readFileSync(path.join(CLAUDE, "settings.json"), "utf8"),
      '{"model":"opus"}'
    );
    assert.ok(fs.statSync(path.join(CLAUDE, "projects")).isDirectory());
    const left = db
      .prepare("SELECT COUNT(*) AS n FROM ai_accounts WHERE id = 'work-2'")
      .get() as { n: number };
    assert.equal(left.n, 0);
    // A folder moved aside is never taken for an account's
    const { accountDirsOnDisk } = await import("../../lib/ai-accounts/links");
    assert.ok(!accountDirsOnDisk().some((d) => d.includes(".removed-")));
  });

  test("the sign-in terminal runs Claude under the account's config", async () => {
    const signIn = await route("ai-accounts/[id]/sign-in-session");
    assert.equal(
      (
        await signIn.POST(
          req(
            "POST",
            "/api/ai-accounts/work/sign-in-session",
            chat("claude-x")
          ),
          ctx({ id: "work" })
        )
      ).status,
      403
    );
    assert.equal(
      (
        await signIn.POST(
          req("POST", "/api/ai-accounts/default/sign-in-session", owner()),
          ctx({ id: "default" })
        )
      ).status,
      400
    );
    const res = await signIn.POST(
      req("POST", "/api/ai-accounts/work/sign-in-session", owner()),
      ctx({ id: "work" })
    );
    const data = await res.json();
    assert.equal(res.status, 201, JSON.stringify(data));
    tmuxToKill.push(`shell-${data.sessionId}`);
    assert.equal(data.session.agent_type, "shell");
    assert.equal(data.session.ai_account, "work");
    let seen = "";
    for (let i = 0; i < 50 && !seen; i++) {
      await new Promise((r) => setTimeout(r, 100));
      seen = fs.existsSync(FAKE_ENV)
        ? fs.readFileSync(FAKE_ENV, "utf8").trim()
        : "";
    }
    assert.equal(seen, workDir);
    // The sign-in terminal isn't a chat on the account
    const { accountStore } = await import("../../lib/ai-accounts/server");
    assert.ok(
      !accountStore()
        .chatsOn("work")
        .some((c) => c.id === data.sessionId)
    );
  });

  test("the agent-os MCP server is registered for a new config folder", async () => {
    const { registerMcpFor } = await import("../../lib/register-mcp");
    const launcher = path.join(tmp, "agent-os-launcher");
    fs.writeFileSync(launcher, "#!/bin/sh\n", { mode: 0o755 });
    const seen: { args: string[]; dir?: string }[] = [];
    const deps = (registered: boolean) => ({
      realInstall: true,
      launcher,
      claudeBin: async () => "/fake/claude",
      run: async (
        _bin: string,
        args: string[],
        options: { env: NodeJS.ProcessEnv }
      ) => {
        seen.push({ args, dir: options.env.CLAUDE_CONFIG_DIR });
        if (args[1] === "get" && !registered) throw new Error("not found");
        return {};
      },
    });
    const was = process.env.AGENTOS_MCP_REGISTER;
    delete process.env.AGENTOS_MCP_REGISTER;
    try {
      assert.equal(
        await registerMcpFor(workDir, 3011, deps(false)),
        "registered"
      );
      assert.equal(seen.length, 2);
      assert.ok(seen.every((s) => s.dir === workDir));
      assert.deepEqual(seen[1].args, [
        "mcp",
        "add",
        "-s",
        "user",
        "agent-os",
        "--",
        launcher,
        "mcp",
      ]);
      seen.length = 0;
      assert.equal(await registerMcpFor(workDir, 3011, deps(true)), "present");
      assert.equal(seen.length, 1);
      assert.equal(
        await registerMcpFor(workDir, 3011, {
          ...deps(false),
          realInstall: false,
        }),
        "skipped"
      );
    } finally {
      if (was !== undefined) process.env.AGENTOS_MCP_REGISTER = was;
    }
    process.env.AGENTOS_MCP_REGISTER = "0";
    assert.equal(await registerMcpFor(workDir, 3011, deps(false)), "skipped");
  });
});
