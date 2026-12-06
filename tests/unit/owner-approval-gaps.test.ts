/**
 * Phone approval, closing the gaps: every route that can raise a chat's
 * powers, expose a machine or turn a safety off asks the owner's phone
 * with ask-first on (lib/owner-approval/raise.ts and actions.ts's table).
 * Each: 428 with ask-first on, straight on with it off, a lowering never
 * asks, and an agent goes on to the route's own refusal as before.
 */

import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateKeyPairSync } from "node:crypto";

// lib/db reads DB_PATH when it loads, so the env is set before the imports
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-gaps-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;
process.env.AGENTOS_DISABLE_PUSH = "1";
delete process.env.AGENTOS_APPROVAL_TEST_KEY;
for (const key of [
  "OIDC_ISSUER",
  "OIDC_CLIENT_ID",
  "OIDC_CLIENT_SECRET",
  "AGENT_OS_PUBLIC_URL",
  "AUTH_SECRET",
]) {
  delete process.env[key];
}

import type Database from "better-sqlite3";
import type { Session } from "../../lib/db";
import type { TierAAction } from "../../lib/owner-approval/actions";
import type { SessionIo } from "../../lib/owner-approval/raise";

const HOST = "agent.example.com";
const MAC = "m_0123456789ab";
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

let db: Database.Database;
let store: typeof import("../../lib/owner-approval/store");
let gate: typeof import("../../lib/owner-approval/gate");
let raise: typeof import("../../lib/owner-approval/raise");

before(async () => {
  db = (await import("../../lib/db")).getDb();
  store = await import("../../lib/owner-approval/store");
  gate = await import("../../lib/owner-approval/gate");
  raise = await import("../../lib/owner-approval/raise");
  const { setFlags } = await import("../../lib/flags");
  setFlags({ phoneApproval: true, machines: true });
});

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

async function owner(): Promise<Record<string, string>> {
  const { userSecret, USER_PROOF_COOKIE } =
    await import("../../lib/user-proof");
  return {
    host: HOST,
    origin: `https://${HOST}`,
    "sec-fetch-site": "same-origin",
    "user-agent": IPHONE,
    cookie: `${USER_PROOF_COOKIE}=${userSecret()}`,
  };
}
const agent = async () => ({ ...(await owner()), "x-agentos-origin": "agent" });

function req(
  method: string,
  url: string,
  headers: Record<string, string>,
  body?: unknown
): Request {
  return new Request(`https://${HOST}${url}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** Ask-first on (or off), one iPhone enrolled, nothing waiting */
function askFirst(on: boolean) {
  db.exec(`DELETE FROM owner_keys; DELETE FROM approval_challenges;
    DELETE FROM owner_approval_state;`);
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = publicKey.export({ format: "jwk" });
  const point = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x!, "base64url"),
    Buffer.from(jwk.y!, "base64url"),
  ]);
  store.addKey(db, {
    point,
    deviceName: "Test iPhone",
    test: false,
    approvedBy: null,
    now: Date.now(),
  });
  store.setMode(db, on ? "on" : "off", Date.now(), {
    keyId: null,
    asker: null,
  });
}

async function summaryOf(res: Response | unknown): Promise<string> {
  const r = res as Response;
  assert.equal(r.status, 428, `expected 428, got ${r.status}`);
  const body = await r.json();
  assert.equal(body.error, "approval_needed");
  return body.summary;
}

/** A pretend route behind the same gate: counts what got through */
function fake(
  action?: (
    r: Request,
    b: unknown
  ) => Promise<TierAAction | null> | TierAAction | null
) {
  let calls = 0;
  const handler = gate.ownerApproved(
    async () => {
      calls++;
      return Response.json({ done: true });
    },
    action ? { action } : {}
  );
  return { call: (r: Request) => handler(r), calls: () => calls };
}

function session(
  id: string,
  over: Partial<{
    name: string;
    mode: string | null;
    pending: string | null;
    autoApprove: number;
    caps: string | null;
    agent: string;
  }> = {}
) {
  db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
  db.prepare(
    `INSERT INTO sessions (id, name, tmux_name, working_directory, agent_type,
       permission_mode, permission_pending, auto_approve, launch_caps)
     VALUES (?, ?, ?, '/tmp', ?, ?, ?, ?, ?)`
  ).run(
    id,
    over.name ?? "Fix the login",
    `claude-${id}`,
    over.agent ?? "claude",
    over.mode ?? null,
    over.pending ?? null,
    over.autoApprove ?? 0,
    over.caps ?? null
  );
}

const ctxOf = (id: string) => ({ params: Promise.resolve({ id }) });
const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;

// ---------------------------------------------------------------------------

test("every newly wrapped route goes through the gate", () => {
  const root = path.join(__dirname, "..", "..");
  for (const [file, line] of [
    [
      "app/api/sessions/route.ts",
      "POST = ownerApproved(handlePost, { action: newSessionAsk })",
    ],
    [
      "app/api/sessions/[id]/fork/route.ts",
      "POST = ownerApproved(handlePost, { action: forkAsk })",
    ],
    [
      "app/api/sessions/[id]/summarize/route.ts",
      "POST = ownerApproved(handlePost, { action: summarizeAsk })",
    ],
    [
      "app/api/sessions/[id]/handoff/route.ts",
      "POST = ownerApproved(handlePost, { action: handoffAsk })",
    ],
    [
      "app/api/sessions/[id]/restart/route.ts",
      "POST = ownerApproved(handlePost, { action: restartAsk })",
    ],
    [
      "app/api/sessions/[id]/keys/route.ts",
      "POST = ownerApproved(handlePost, { action: keysAsk })",
    ],
    [
      "app/api/machines/[id]/sync/route.ts",
      "PUT = ownerApproved(handlePut, { action: syncAsk })",
    ],
    [
      "app/api/machines/[id]/backups/[session]/take/route.ts",
      "POST = ownerApproved(handlePost, { action: takeAsk })",
    ],
    [
      "app/api/projects/[id]/route.ts",
      "PATCH = ownerApproved(handlePatch, { action: projectPatchAsk })",
    ],
    ["app/api/orchestrate/spawn/route.ts", "POST = ownerApproved(handlePost)"],
    ["app/api/claude-cli/route.ts", "POST = ownerApproved(handlePost)"],
    [
      "app/api/plugins/marketplace/route.ts",
      "POST = ownerApproved(handlePost)",
    ],
    ["app/api/store/sources/route.ts", "POST = ownerApproved(handlePost)"],
    ["app/api/browser/settings/route.ts", "POST = ownerApproved(handlePost)"],
    [
      "app/api/machines/[id]/claude-setup/route.ts",
      "POST = ownerApproved(handlePost)",
    ],
  ]) {
    const text = fs
      .readFileSync(path.join(root, file), "utf8")
      .replace(/\s+/g, " ");
    assert.ok(text.includes(`export const ${line};`), file);
  }
});

test("a new session: full access asks, an ordinary start doesn't, agents go on", async () => {
  askFirst(true);
  const { POST } = await import("../../app/api/sessions/route");
  const before = count("SELECT COUNT(*) AS n FROM sessions");
  const asked = await POST(
    req("POST", "/api/sessions", await owner(), {
      name: "Night run",
      agentType: "claude",
      permissionMode: "bypassPermissions",
    }) as never
  );
  assert.equal(await summaryOf(asked), "Start Night run with full access");
  assert.equal(
    await summaryOf(
      await POST(
        req("POST", "/api/sessions", await owner(), {
          autoApprove: true,
        }) as never
      )
    ),
    "Start a new session with full access"
  );
  assert.equal(count("SELECT COUNT(*) AS n FROM sessions"), before);

  const f = fake(raise.newSessionAsk);
  for (const body of [
    { name: "Plain", agentType: "claude" },
    { permissionMode: "auto" },
    { permissionMode: "acceptEdits", autoApprove: false },
    { agentType: "shell", autoApprove: true },
  ])
    assert.equal(
      (await f.call(req("POST", "/api/sessions", await owner(), body))).status,
      200,
      JSON.stringify(body)
    );
  // An agent's ask goes on, to be capped by the route as before
  assert.equal(
    (
      await f.call(
        req("POST", "/api/sessions", await agent(), {
          permissionMode: "bypassPermissions",
        })
      )
    ).status,
    200
  );
  // Ask-first off: straight on
  askFirst(false);
  assert.equal(
    (
      await f.call(
        req("POST", "/api/sessions", await owner(), { autoApprove: true })
      )
    ).status,
    200
  );
  assert.equal(f.calls(), 6);
});

test("a fork of a session in full access asks; the real route, both ways", async () => {
  const { POST } = await import("../../app/api/sessions/[id]/fork/route");
  session("full1", { mode: "bypassPermissions", autoApprove: 1 });
  session("plain1", { mode: "manual" });
  askFirst(true);
  const before = count("SELECT COUNT(*) AS n FROM sessions");
  assert.equal(
    await summaryOf(
      await POST(
        req("POST", "/api/sessions/full1/fork", await owner(), {}) as never,
        ctxOf("full1")
      )
    ),
    "Start a new session from Fix the login, with full access"
  );
  assert.equal(count("SELECT COUNT(*) AS n FROM sessions"), before);
  // An ordinary one forks at once
  let res = (await POST(
    req("POST", "/api/sessions/plain1/fork", await owner(), {}) as never,
    ctxOf("plain1")
  )) as Response;
  assert.equal(res.status, 201);
  // An agent's fork goes on, capped as before (never full access)
  res = (await POST(
    req("POST", "/api/sessions/full1/fork", await agent(), {}) as never,
    ctxOf("full1")
  )) as Response;
  assert.equal(res.status, 201);
  const forked = (await res.json()).session as Session;
  assert.notEqual(forked.permission_mode, "bypassPermissions");
  // Ask-first off: the owner's fork of full access goes straight on
  askFirst(false);
  res = (await POST(
    req("POST", "/api/sessions/full1/fork", await owner(), {}) as never,
    ctxOf("full1")
  )) as Response;
  assert.equal(res.status, 201);
});

test("summarize and hand off: full access carried over asks; less never", async () => {
  session("full2", { mode: "bypassPermissions", autoApprove: 1 });
  session("plain2", { mode: "acceptEdits" });
  askFirst(true);
  const sum = fake(raise.summarizeAsk);
  assert.equal(
    await summaryOf(
      await sum.call(
        req("POST", "/api/sessions/full2/summarize", await owner(), {})
      )
    ),
    "Start a new session from Fix the login, with full access"
  );
  for (const [id, body] of [
    ["full2", { createFork: false }],
    ["plain2", {}],
  ] as const)
    assert.equal(
      (
        await sum.call(
          req("POST", `/api/sessions/${id}/summarize`, await owner(), body)
        )
      ).status,
      200
    );
  const hand = fake(raise.handoffAsk);
  const url = (id: string) => `/api/sessions/${id}/handoff`;
  assert.equal(
    await summaryOf(
      await hand.call(
        req("POST", url("full2"), await owner(), { agentType: "codex" })
      )
    ),
    "Start a new session from Fix the login, with full access"
  );
  assert.equal(
    await summaryOf(
      await hand.call(
        req("POST", url("plain2"), await owner(), {
          agentType: "claude",
          permissionMode: "bypassPermissions",
        })
      )
    ),
    "Start a new session from Fix the login, with full access"
  );
  // Handing off a full-access session at a lower mode: no ask
  for (const [id, body] of [
    ["full2", { agentType: "claude", permissionMode: "auto" }],
    ["plain2", { agentType: "claude" }],
  ] as const)
    assert.equal(
      (await hand.call(req("POST", url(id), await owner(), body))).status,
      200
    );
  // The real handoff route still refuses an agent
  const { POST } = await import("../../app/api/sessions/[id]/handoff/route");
  const res = (await POST(
    req("POST", url("full2"), await agent(), { agentType: "codex" }) as never,
    ctxOf("full2")
  )) as Response;
  assert.equal(res.status, 403);
});

test("restart: going up to the stored mode asks, unless the phone just approved it", async () => {
  const io = (running: boolean, live: string | null): SessionIo => ({
    running: async () => running,
    live: async () => live as never,
  });
  const at = (id: string) => req("POST", `/api/sessions/${id}/restart`, {});
  session("r1", { mode: "bypassPermissions", autoApprove: 1 });
  let action = await raise.restartAsk(at("r1"), null, io(true, "manual"));
  assert.equal(action?.kind, "session.fullAccess");
  // Unreadable footer: counted as the lowest, so it asks
  assert.equal(
    (await raise.restartAsk(at("r1"), null, io(true, null)))?.kind,
    "session.fullAccess"
  );
  // Already in full access, or not running: nothing goes up here
  assert.equal(
    await raise.restartAsk(at("r1"), null, io(true, "bypassPermissions")),
    null
  );
  assert.equal(
    await raise.restartAsk(at("r1"), null, io(false, "manual")),
    null
  );
  // A smaller raise in the mode route's words
  session("r2", { mode: "auto" });
  action = await raise.restartAsk(at("r2"), null, io(true, "acceptEdits"));
  assert.equal(action?.kind, "session.raise");
  // Lowering at restart: never
  session("r3", { mode: "manual", pending: "manual" });
  assert.equal(await raise.restartAsk(at("r3"), null, io(true, "auto")), null);
  // The mode route's approved raise waits for this restart: that one
  // doesn't ask again, and once spent (or forgotten) the next one does
  session("r4", {
    mode: "bypassPermissions",
    pending: "bypassPermissions",
    autoApprove: 1,
  });
  raise.notePendingApproved("r4", "bypassPermissions");
  assert.equal(
    await raise.restartAsk(at("r4"), null, io(true, "manual")),
    null
  );
  raise.spendPendingApproved("r4");
  assert.equal(
    (await raise.restartAsk(at("r4"), null, io(true, "manual")))?.kind,
    "session.fullAccess"
  );
  // A pass for another mode doesn't count
  raise.notePendingApproved("r4", "auto");
  assert.equal(
    (await raise.restartAsk(at("r4"), null, io(true, "manual")))?.kind,
    "session.fullAccess"
  );
  raise.forgetPendingApproved("r4");

  // Through the gate: 428 on, straight on off, agents on to the route
  askFirst(true);
  const f = fake((r, b) => raise.restartAsk(r, b, io(true, "manual")));
  const url = "/api/sessions/r1/restart";
  assert.equal(
    await summaryOf(await f.call(req("POST", url, await owner(), {}))),
    "Give Fix the login full access"
  );
  assert.equal((await f.call(req("POST", url, await agent(), {}))).status, 200);
  askFirst(false);
  assert.equal((await f.call(req("POST", url, await owner(), {}))).status, 200);
  // The real route still refuses an agent's raise
  const { POST } = await import("../../app/api/sessions/[id]/restart/route");
  session("r5", {
    mode: "bypassPermissions",
    pending: "bypassPermissions",
    autoApprove: 1,
  });
  const res = (await POST(
    req("POST", "/api/sessions/r5/restart", await agent(), {}) as never,
    ctxOf("r5")
  )) as Response;
  assert.equal(res.status, 403);
});

test("Shift+Tab with full access in its cycle asks; out of it, or other keys, never", async () => {
  const io = (live: string | null): SessionIo => ({
    running: async () => true,
    live: async () => live as never,
  });
  const at = (id: string) => req("POST", `/api/sessions/${id}/keys`, {});
  const caps = JSON.stringify({ allowBypassCycle: true });
  session("k1", { mode: "manual", caps });
  assert.equal(
    (await raise.keysAsk(at("k1"), { key: "shift-tab" }, io("plan")))?.kind,
    "session.cycle"
  );
  // In full access now: a press lowers it
  assert.equal(
    await raise.keysAsk(
      at("k1"),
      { key: "shift-tab" },
      io("bypassPermissions")
    ),
    null
  );
  // Other keys, or a cycle without full access in it
  assert.equal(await raise.keysAsk(at("k1"), { key: "esc" }, io("plan")), null);
  session("k2", { mode: "auto" });
  assert.equal(
    await raise.keysAsk(at("k2"), { key: "shift-tab" }, io("plan")),
    null
  );
  // Launched with full access: the cycle comes back to it
  session("k3", { mode: "bypassPermissions", autoApprove: 1 });
  assert.equal(
    (await raise.keysAsk(at("k3"), { key: "shift-tab" }, io("acceptEdits")))
      ?.kind,
    "session.cycle"
  );
  askFirst(true);
  const f = fake((r, b) => raise.keysAsk(r, b, io("plan")));
  assert.equal(
    await summaryOf(
      await f.call(
        req("POST", "/api/sessions/k1/keys", await owner(), {
          key: "shift-tab",
        })
      )
    ),
    "Press Shift+Tab in Fix the login, which can turn on full access"
  );
  // The real route still refuses an agent's Shift+Tab
  const { POST } = await import("../../app/api/sessions/[id]/keys/route");
  const res = (await POST(
    req("POST", "/api/sessions/k1/keys", await agent(), {
      key: "shift-tab",
    }) as never,
    ctxOf("k1")
  )) as Response;
  assert.equal(res.status, 403);
});

test("a machine's copies, a copy's settings, a project's job rule: only the way that gives more", async () => {
  db.prepare("DELETE FROM machines WHERE id = ?").run(MAC);
  db.prepare(
    `INSERT INTO machines (id, name, public_key, status, created_at, share)
     VALUES (?, 'Mac Studio', 'k', 'approved', 1, ?)`
  ).run(MAC, JSON.stringify({ level: "some", projects: ["p_a"] }));
  askFirst(true);
  const sync = await import("../../app/api/machines/[id]/sync/route");
  const syncUrl = `/api/machines/${MAC}/sync`;
  assert.equal(
    await summaryOf(
      await sync.PUT(
        req("PUT", syncUrl, await owner(), { level: "all", projects: [] }),
        ctxOf(MAC)
      )
    ),
    "Give Mac Studio copies of every project's sessions"
  );
  assert.equal(
    await summaryOf(
      await sync.PUT(
        req("PUT", syncUrl, await owner(), {
          level: "some",
          projects: ["p_a", "p_b"],
        }),
        ctxOf(MAC)
      )
    ),
    "Give Mac Studio copies of the sessions of p_b"
  );
  const f = fake(raise.syncAsk);
  for (const body of [
    { level: "none", projects: [] },
    { level: "some", projects: [] },
    { level: "some", projects: ["p_a"] },
  ])
    assert.equal(
      (await f.call(req("PUT", syncUrl, await owner(), body))).status,
      200
    );
  assert.equal(
    (
      await sync.PUT(
        req("PUT", syncUrl, await agent(), { level: "all", projects: [] }),
        ctxOf(MAC)
      )
    ).status,
    403
  );

  // A copy whose Claude settings can run commands
  db.prepare("DELETE FROM machine_backups").run();
  db.prepare(
    `INSERT INTO machine_backups (machine_id, session_id, machine_name, name,
       claude_session_id, manifest, copied_at, has_settings)
     VALUES (?, ?, 'Mac Studio', 'Old chat', 'c1', '{}', 1, ?)`
  ).run(MAC, "with", 1);
  db.prepare(
    `INSERT INTO machine_backups (machine_id, session_id, machine_name, name,
       claude_session_id, manifest, copied_at, has_settings)
     VALUES (?, ?, 'Mac Studio', 'Plain', 'c2', '{}', 1, ?)`
  ).run(MAC, "without", 0);
  const take =
    await import("../../app/api/machines/[id]/backups/[session]/take/route");
  const takeCtx = (s: string) => ({
    params: Promise.resolve({ id: MAC, session: s }),
  });
  const takeUrl = (s: string) => `/api/machines/${MAC}/backups/${s}/take`;
  assert.equal(
    await summaryOf(
      await take.POST(
        req("POST", takeUrl("with"), await owner(), { settingsOk: true }),
        takeCtx("with")
      )
    ),
    "Continue Old chat here with Claude settings that run commands"
  );
  const t = fake(raise.takeAsk);
  for (const [s, body] of [
    ["with", { settingsOk: false }],
    ["without", { settingsOk: true }],
  ] as const)
    assert.equal(
      (await t.call(req("POST", takeUrl(s), await owner(), body))).status,
      200
    );
  assert.equal(
    (
      await take.POST(
        req("POST", takeUrl("with"), await agent(), { settingsOk: true }),
        takeCtx("with")
      )
    ).status,
    403
  );

  // A project's job rule
  const { createProject } = await import("../../lib/projects");
  const project = createProject({
    name: "AgentOS",
    workingDirectory: tmp,
    agentType: "claude",
  });
  db.prepare("UPDATE projects SET job_rule = ? WHERE id = ?").run(
    JSON.stringify({ send: "ask", off: "wait" }),
    project.id
  );
  const proj = await import("../../app/api/projects/[id]/route");
  const pUrl = `/api/projects/${project.id}`;
  assert.equal(
    await summaryOf(
      await proj.PATCH(
        req("PATCH", pUrl, await owner(), {
          jobRule: { send: "auto", off: "wait" },
        }) as never,
        ctxOf(project.id)
      )
    ),
    "Let chats in AgentOS send work to other machines without asking"
  );
  // A rename, or a rule that asks more: the real route, at once
  for (const body of [
    { name: "AgentOS 2" },
    { jobRule: { send: "ask", off: "wait" } },
  ]) {
    const res = (await proj.PATCH(
      req("PATCH", pUrl, await owner(), body) as never,
      ctxOf(project.id)
    )) as Response;
    assert.equal(res.status, 200, JSON.stringify(body));
  }
  const refused = (await proj.PATCH(
    req("PATCH", pUrl, await agent(), {
      jobRule: { send: "auto", off: "actions" },
    }) as never,
    ctxOf(project.id)
  )) as Response;
  assert.equal(refused.status, 403);
});

test("Claude's setup, the chats' browser and workers: the real routes ask, agents are refused", async () => {
  askFirst(true);
  const cli = await import("../../app/api/claude-cli/route");
  const mcp = { action: "mcp-add", args: { name: "github", command: "npx" } };
  assert.equal(
    await summaryOf(
      await cli.POST(
        req("POST", "/api/claude-cli", await owner(), mcp) as never
      )
    ),
    "Add the MCP server “github” to Claude, running npx"
  );
  assert.equal(
    (
      (await cli.POST(
        req("POST", "/api/claude-cli", await agent(), mcp) as never
      )) as Response
    ).status,
    403
  );
  const market = await import("../../app/api/plugins/marketplace/route");
  assert.equal(
    await summaryOf(
      await market.POST(
        req("POST", "/api/plugins/marketplace", await owner(), {
          repo: "a/b",
        }) as never
      )
    ),
    "Add the plugin marketplace a/b"
  );
  assert.equal(
    (
      (await market.POST(
        req("POST", "/api/plugins/marketplace", await agent(), {
          repo: "a/b",
        }) as never
      )) as Response
    ).status,
    403
  );
  const sources = await import("../../app/api/store/sources/route");
  const src = { repo: "a/skills", type: "skills" };
  assert.equal(
    await summaryOf(
      await sources.POST(
        req("POST", "/api/store/sources", await owner(), src) as never
      )
    ),
    "Get skills and agents from a/skills"
  );
  assert.equal(
    (
      (await sources.POST(
        req("POST", "/api/store/sources", await agent(), src) as never
      )) as Response
    ).status,
    403
  );
  const browser = await import("../../app/api/browser/settings/route");
  assert.equal(
    await summaryOf(
      await browser.POST(
        req("POST", "/api/browser/settings", await owner(), { noSandbox: true })
      )
    ),
    "Run the chats' browser without Chrome's sandbox"
  );
  const agentBrowser = (await browser.POST(
    req("POST", "/api/browser/settings", await agent(), { noSandbox: true })
  )) as Response;
  assert.ok(
    [403, 404].includes(agentBrowser.status),
    String(agentBrowser.status)
  );
  const setup = await import("../../app/api/machines/[id]/claude-setup/route");
  assert.equal(
    await summaryOf(
      await setup.POST(
        req("POST", `/api/machines/${MAC}/claude-setup`, await owner(), {
          follow: true,
        }),
        ctxOf(MAC)
      )
    ),
    "Keep Mac Studio's Claude setup matching this server's"
  );
  const spawn = await import("../../app/api/orchestrate/spawn/route");
  assert.equal(
    await summaryOf(
      await spawn.POST(
        req("POST", "/api/orchestrate/spawn", await owner(), {
          conductorSessionId: "full1",
          task: "x",
          workingDirectory: tmp,
        })
      )
    ),
    "Start a worker for Fix the login with full access"
  );
  // Turning things off and removing never ask (the table's own route)
  const f = fake();
  for (const [method, url, body] of [
    [
      "POST",
      "/api/claude-cli",
      { action: "mcp-remove", args: { name: "github" } },
    ],
    ["POST", "/api/browser/settings", { noSandbox: false }],
    ["POST", "/api/browser/settings", { chats: false }],
    ["POST", `/api/machines/${MAC}/claude-setup`, { follow: false }],
    ["DELETE", "/api/plugins/marketplace", undefined],
  ] as const)
    assert.equal(
      (await f.call(req(method, url, await owner(), body))).status,
      200,
      url
    );
  // Ask-first off: the owner's raise goes straight on
  askFirst(false);
  assert.equal(
    (
      await f.call(
        req("POST", "/api/browser/settings", await owner(), { noSandbox: true })
      )
    ).status,
    200
  );
});

test("plugins, a project's hooks and an approving review: owner-only, and adding asks", async () => {
  askFirst(true);
  const plugin = await import("../../app/api/plugins/[name]/route");
  const pctx = (name: string) => ({ params: Promise.resolve({ name }) });
  const pUrl = "/api/plugins/pr-tools";
  assert.equal(
    await summaryOf(
      await plugin.POST(
        req("POST", pUrl, await owner(), { action: "install" }) as never,
        pctx("pr-tools")
      )
    ),
    "Let Claude load the plugin pr-tools (install)"
  );
  for (const action of ["install", "uninstall"]) {
    const res = (await plugin.POST(
      req("POST", pUrl, await agent(), { action }) as never,
      pctx("pr-tools")
    )) as Response;
    assert.equal(res.status, 403, action);
  }
  const sync = await import("../../app/api/plugins/sync/route");
  assert.equal(
    (await sync.POST(req("POST", "/api/plugins/sync", await agent(), {})))
      .status,
    403
  );
  // Removing or turning off: through the same table, never asks
  const f = fake();
  for (const action of ["uninstall", "disable"])
    assert.equal(
      (await f.call(req("POST", pUrl, await owner(), { action }))).status,
      200
    );

  // A project's hooks
  const { createProject } = await import("../../lib/projects");
  const project = createProject({
    name: "Hooked",
    workingDirectory: tmp,
    agentType: "claude",
  });
  const keep = { event: "Stop", command: "echo done" };
  db.prepare("UPDATE projects SET hooks = ? WHERE id = ?").run(
    JSON.stringify([keep]),
    project.id
  );
  const proj = await import("../../app/api/projects/[id]/route");
  const url = `/api/projects/${project.id}`;
  const patch = async (headers: Record<string, string>, body: unknown) =>
    (await proj.PATCH(
      req("PATCH", url, headers, body) as never,
      ctxOf(project.id)
    )) as Response;
  const added = [
    keep,
    { event: "PostToolUse", matcher: "Edit", command: "npm run lint" },
  ];
  assert.equal(
    await summaryOf(await patch(await owner(), { hooks: added })),
    "Let Hooked run “npm run lint” in its Claude chats"
  );
  // A changed command asks too
  assert.equal(
    await summaryOf(
      await patch(await owner(), {
        hooks: [{ event: "Stop", command: "rm -rf ~" }],
      })
    ),
    "Let Hooked run “rm -rf ~” in its Claude chats"
  );
  // An agent: refused when the hooks change, as the job rule is
  assert.equal((await patch(await agent(), { hooks: added })).status, 403);
  assert.equal((await patch(await agent(), { hooks: [] })).status, 403);
  // Unchanged hooks and other fields stay open to a chat's rename
  assert.equal(
    (await patch(await agent(), { hooks: [keep], name: "Hooked" })).status,
    200
  );
  // Removing: the real route, at once
  assert.equal((await patch(await owner(), { hooks: [] })).status, 200);
  assert.equal(
    (
      db.prepare("SELECT hooks FROM projects WHERE id = ?").get(project.id) as {
        hooks: string | null;
      }
    ).hooks,
    null
  );
  // Ask-first off: adding goes straight on for the owner
  askFirst(false);
  assert.equal((await patch(await owner(), { hooks: added })).status, 200);
  askFirst(true);

  // An approving review is the owner's, and asks; a comment doesn't
  const review = await import("../../app/api/git/pr/[number]/review/route");
  const rctx = { params: Promise.resolve({ number: "12" }) };
  const rUrl = "/api/git/pr/12/review";
  assert.equal(
    await summaryOf(
      await review.POST(
        req("POST", rUrl, await owner(), {
          path: tmp,
          event: "APPROVE",
        }) as never,
        rctx
      )
    ),
    `Approve pull request #12 in ${path.basename(tmp)}`
  );
  assert.equal(
    (
      (await review.POST(
        req("POST", rUrl, await agent(), {
          path: tmp,
          event: "APPROVE",
        }) as never,
        rctx
      )) as Response
    ).status,
    403
  );
  // A comment goes on to the route (not a repository here: 400)
  assert.equal(
    (
      (await review.POST(
        req("POST", rUrl, await agent(), {
          path: tmp,
          event: "COMMENT",
        }) as never,
        rctx
      )) as Response
    ).status,
    400
  );
});
