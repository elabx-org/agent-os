/**
 * Labs' "Bring in chats from the terminal" (lib/outside-chats.ts,
 * /api/sessions/outside): the list of Claude Code chats no AgentOS session
 * owns, its guards, and bringing one in. Everything lives in a temp
 * Claude folder of the test's own (CLAUDE_CONFIG_DIR); nothing real is read.
 */

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// lib/db reads DB_PATH when it loads, so the env is set before the imports
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-outside-"));
const claude = path.join(tmp, "claude");
const root = path.join(claude, "projects");
const work = path.join(tmp, "work");
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "aos");
process.env.CLAUDE_CONFIG_DIR = claude;
process.env.AGENTOS_DISABLE_PUSH = "1";
delete process.env.AGENTOS_MACHINE_MODE;
delete process.env.OIDC_ISSUER;
delete process.env.AUTH_SECRET;

const HOST = "agent.example.com";
const id = (n: number) =>
  `0b9e6a52-1111-4aaa-8bbb-${String(n).padStart(12, "0")}`;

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
const chat = () => ({
  host: "127.0.0.1:3011",
  "x-agentos-origin": "agent",
  "x-agentos-actor": "claude-s1",
});
const fromMac = async () => ({
  ...(await owner()),
  "x-agentos-from-machine": "m_0123456789ab",
});

type Handler = (r: Request) => Promise<Response>;
let route: { GET: Handler; POST: Handler };
let lib: typeof import("../../lib/outside-chats");
let types: typeof import("../../lib/outside-chats-types");
let flags: typeof import("../../lib/flags");
let dbm: typeof import("../../lib/db");

function req(
  url: string,
  method: string,
  headers: Record<string, string>,
  body?: unknown
) {
  return new Request(`https://${HOST}${url}`, {
    method,
    headers:
      body === undefined
        ? headers
        : { ...headers, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
async function json(res: Response) {
  return {
    status: res.status,
    body: (await res.json()) as Record<string, any>,
  };
}
const list = async (h: Record<string, string>, query = "") =>
  json(await route.GET(req(`/api/sessions/outside${query}`, "GET", h)));
const bring = async (h: Record<string, string>, body: unknown) =>
  json(await route.POST(req("/api/sessions/outside", "POST", h, body)));

const encode = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, "-");

/** A synthetic transcript: lines of {type, message} with cwd and times */
function transcript(
  sid: string,
  cwd: string,
  messages: { role: "user" | "assistant"; text: string; sidechain?: boolean }[],
  at = Date.now()
): string {
  const dir = path.join(root, encode(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${sid}.jsonl`);
  const lines = messages.map((m, i) =>
    JSON.stringify({
      type: m.role,
      uuid: `${sid}-${i}`,
      sessionId: sid,
      cwd,
      isSidechain: m.sidechain === true,
      timestamp: new Date(at - (messages.length - i) * 1000).toISOString(),
      message:
        m.role === "user"
          ? { role: "user", content: m.text }
          : { role: "assistant", content: [{ type: "text", text: m.text }] },
    })
  );
  fs.writeFileSync(file, lines.join("\n") + "\n");
  const t = new Date(at);
  fs.utimesSync(file, t, t);
  return file;
}

const hash = (file: string) =>
  crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

function ownSession(sid: string, name = "Mine") {
  const db = dbm.getDb();
  const sessionId = crypto.randomUUID();
  dbm.queries
    .createSession(db)
    .run(
      sessionId,
      name,
      `claude-${sessionId}`,
      work,
      null,
      "sonnet",
      null,
      "sessions",
      "claude",
      0,
      0,
      "uncategorized"
    );
  db.prepare("UPDATE sessions SET claude_session_id = ? WHERE id = ?").run(
    sid,
    sessionId
  );
  return sessionId;
}

before(async () => {
  fs.mkdirSync(work, { recursive: true });
  dbm = await import("../../lib/db");
  flags = await import("../../lib/flags");
  lib = await import("../../lib/outside-chats");
  types = await import("../../lib/outside-chats-types");
  route =
    (await import("../../app/api/sessions/outside/route")) as unknown as typeof route;
  flags.setFlags({ bringIn: true });
});

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("titles: control characters, bidi and long lines are cleaned", () => {
  const { cleanTitle } = types;
  assert.equal(
    cleanTitle("  fix\tthe\r\n\x1b[31mbuild\x07  ‮evil​ "),
    "fix the [31mbuild evil"
  );
  const long = cleanTitle("x".repeat(5000));
  assert.equal(Array.from(long).length, types.TITLE_MAX);
  assert.ok(long.endsWith("…"));
  assert.equal(cleanTitle("\n\n\t"), "");
});

test("the list: owned excluded, sidechains, sub-agents and empty skipped, newest first", async () => {
  const now = Date.now();
  transcript(
    id(1),
    work,
    [
      { role: "user", text: "/clear" },
      { role: "user", text: "Fix the\nlogin\x1b page ‮please" },
      { role: "assistant", text: "Done." },
    ],
    now - 60_000
  );
  transcript(id(2), work, [{ role: "user", text: "Newer one" }], now);
  // Owned by an AgentOS session
  transcript(id(3), work, [{ role: "user", text: "Mine already" }], now);
  ownSession(id(3));
  // A side chain (an old-style sub-agent file under a session id name)
  transcript(id(4), work, [
    { role: "user", text: "sub task", sidechain: true },
  ]);
  // A sub-agent's own folder and file name
  const sub = path.join(root, encode(work), id(1), "subagents");
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, "agent-abc.jsonl"), "{}\n");
  fs.writeFileSync(path.join(root, encode(work), "agent-abc.jsonl"), "{}\n");
  // Empty, and no user message
  fs.writeFileSync(path.join(root, encode(work), `${id(5)}.jsonl`), "");
  transcript(id(6), work, [{ role: "assistant", text: "Only Claude" }]);

  const { status, body } = await list(await owner());
  assert.equal(status, 200);
  const ids = body.chats.map(
    (c: { claudeSessionId: string }) => c.claudeSessionId
  );
  assert.deepEqual(ids, [id(2), id(1)]);
  const one = body.chats[1];
  assert.equal(one.title, "Fix the login page please");
  assert.equal(one.cwd, work);
  assert.equal(one.messages, 3);
  assert.equal(one.messagesExact, true);
  assert.equal(one.folderExists, true);
  assert.equal(one.openInTerminal, false);
  assert.equal(body.capped, false);
  // Titles and counts only: no message text beyond the title
  assert.ok(!JSON.stringify(body).includes("Done."));
});

test("the list is capped at the newest files and says so", () => {
  const capRoot = path.join(tmp, "cap-projects");
  const dir = path.join(capRoot, "-cap");
  fs.mkdirSync(dir, { recursive: true });
  for (let n = 0; n < 5; n++) {
    const file = path.join(dir, `${id(100 + n)}.jsonl`);
    fs.writeFileSync(
      file,
      JSON.stringify({
        type: "user",
        uuid: `u${n}`,
        cwd: work,
        message: { role: "user", content: `chat ${n}` },
      }) + "\n"
    );
    const t = new Date(Date.now() - (5 - n) * 60_000);
    fs.utimesSync(file, t, t);
  }
  const out = lib.listOutsideChats({ root: capRoot, cap: 2 });
  assert.equal(out.capped, true);
  assert.deepEqual(
    out.chats.map((c) => c.title),
    ["chat 4", "chat 3"]
  );
});

test("links are never followed out of the projects folder", () => {
  const linkRoot = path.join(tmp, "link-projects");
  const outside = path.join(tmp, "elsewhere");
  fs.mkdirSync(path.join(linkRoot, "-real"), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  const line =
    JSON.stringify({
      type: "user",
      uuid: "u",
      cwd: work,
      message: { role: "user", content: "secret outside" },
    }) + "\n";
  fs.writeFileSync(path.join(outside, `${id(200)}.jsonl`), line);
  // A folder link and a file link, both pointing out
  fs.symlinkSync(outside, path.join(linkRoot, "-linked"));
  fs.symlinkSync(
    path.join(outside, `${id(200)}.jsonl`),
    path.join(linkRoot, "-real", `${id(201)}.jsonl`)
  );
  const out = lib.listOutsideChats({ root: linkRoot });
  assert.deepEqual(out.chats, []);
  assert.equal(lib.findOutsideFile(id(200), linkRoot), null);
  assert.equal(lib.findOutsideFile(id(201), linkRoot), null);
});

test("a long transcript: only its ends are read, the count says at least", () => {
  const big = id(300);
  const msgs: { role: "user" | "assistant"; text: string }[] = [
    { role: "user", text: "Start of a long one" },
  ];
  for (let i = 0; i < 400; i++)
    msgs.push({ role: "assistant", text: `reply ${i} ${"y".repeat(500)}` });
  const bigRoot = path.join(tmp, "big-projects");
  const dir = path.join(bigRoot, "-big");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${big}.jsonl`);
  fs.writeFileSync(
    file,
    msgs
      .map((m, i) =>
        JSON.stringify({
          type: m.role,
          uuid: `b${i}`,
          cwd: work,
          timestamp: new Date(1_700_000_000_000 + i * 1000).toISOString(),
          message:
            m.role === "user"
              ? { role: "user", content: m.text }
              : {
                  role: "assistant",
                  content: [{ type: "text", text: m.text }],
                },
        })
      )
      .join("\n") + "\n"
  );
  const [one] = lib.listOutsideChats({ root: bigRoot }).chats;
  assert.equal(one.title, "Start of a long one");
  assert.equal(one.messagesExact, false);
  assert.ok(one.messages > 10 && one.messages < 401);
  assert.equal(one.lastActivity, 1_700_000_000_000 + 400 * 1000);
  const preview = lib.previewOutsideChat(big, bigRoot)!;
  assert.equal(preview.first[0].text, "Start of a long one");
  assert.match(preview.last.at(-1)!.text, /^reply 399 /);
});

test("guards: flag off 404, a chat and a linked machine 403", async () => {
  flags.setFlags({ bringIn: false });
  try {
    assert.equal((await list(await owner())).status, 404);
    assert.equal(
      (await bring(await owner(), { claudeSessionId: id(1) })).status,
      404
    );
  } finally {
    flags.setFlags({ bringIn: true });
  }
  assert.equal((await list(chat())).status, 403);
  assert.equal((await list(chat(), `?preview=${id(1)}`)).status, 403);
  assert.equal((await bring(chat(), { claudeSessionId: id(1) })).status, 403);
  assert.equal((await list(await fromMac())).status, 403);
  assert.equal(
    (await bring(await fromMac(), { claudeSessionId: id(1) })).status,
    403
  );
  // A page without the owner's proof
  assert.equal((await list({ host: HOST })).status, 403);
});

test("preview: first and last messages, owner's page only", async () => {
  const { status, body } = await list(await owner(), `?preview=${id(1)}`);
  assert.equal(status, 200);
  assert.deepEqual(
    body.first.map((m: { text: string }) => m.text),
    ["/clear", "Fix the\nlogin\x1b page ‮please", "Done."]
  );
  assert.equal((await list(await owner(), "?preview=nope")).status, 400);
  assert.equal((await list(await owner(), `?preview=${id(99)}`)).status, 404);
});

test("bringing in makes a session that resumes it, transcript untouched", async () => {
  const { createProject } = await import("../../lib/projects");
  const project = createProject({ name: "Work", workingDirectory: work });
  const file = transcript(id(10), path.join(work, "app"), [
    { role: "user", text: "Carry this on" },
    { role: "assistant", text: "Sure." },
  ]);
  fs.mkdirSync(path.join(work, "app"), { recursive: true });
  const before = hash(file);
  const stat = fs.statSync(file);

  const listed = (await list(await owner())).body.chats.find(
    (c: { claudeSessionId: string }) => c.claudeSessionId === id(10)
  );
  assert.equal(listed.projectId, project.id);
  assert.equal(listed.projectName, "Work");

  const { status, body } = await bring(await owner(), {
    claudeSessionId: id(10),
  });
  assert.equal(status, 201, JSON.stringify(body));
  const row = dbm.queries.getSession(dbm.getDb()).get(body.session.id) as {
    claude_session_id: string;
    working_directory: string;
    project_id: string;
    name: string;
    agent_type: string;
    auto_approve: number;
  };
  assert.equal(row.claude_session_id, id(10));
  assert.equal(row.working_directory, path.join(work, "app"));
  assert.equal(row.project_id, project.id);
  assert.equal(row.name, "Carry this on");
  assert.equal(row.agent_type, "claude");
  assert.equal(row.auto_approve, 0);
  // It starts the way AgentOS reopens its own: --resume <id>
  const { getProvider } = await import("../../lib/providers");
  const flagsOut = getProvider("claude").buildFlags({
    sessionId: row.claude_session_id,
  });
  assert.ok(flagsOut.includes(`--resume ${id(10)}`), flagsOut.join(" "));

  // Untouched, and no longer listed
  assert.equal(hash(file), before);
  assert.equal(fs.statSync(file).mtimeMs, stat.mtimeMs);
  const after = (await list(await owner())).body.chats.map(
    (c: { claudeSessionId: string }) => c.claudeSessionId
  );
  assert.ok(!after.includes(id(10)));

  // Twice: already in AgentOS, with that session
  const again = await bring(await owner(), { claudeSessionId: id(10) });
  assert.equal(again.status, 409);
  assert.equal(again.body.error, "Already in AgentOS");
  assert.equal(again.body.sessionId, body.session.id);
  assert.equal(hash(file), before);
});

test("a chosen project wins; an unknown one is refused", async () => {
  const { createProject } = await import("../../lib/projects");
  const other = createProject({ name: "Other", workingDirectory: tmp });
  transcript(id(11), work, [{ role: "user", text: "Into other" }]);
  const ok = await bring(await owner(), {
    claudeSessionId: id(11),
    projectId: other.id,
  });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.session.project_id, other.id);
  transcript(id(12), work, [{ role: "user", text: "Nowhere" }]);
  const bad = await bring(await owner(), {
    claudeSessionId: id(12),
    projectId: "no-such-project",
  });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, "bad_project");
});

test("refused: transcript gone, folder gone, open in a terminal", async () => {
  // Gone
  const gone = await bring(await owner(), { claudeSessionId: id(20) });
  assert.equal(gone.status, 404);
  assert.equal(gone.body.code, "gone");

  // Folder gone
  const lost = path.join(tmp, "deleted-folder");
  const file = transcript(id(21), lost, [{ role: "user", text: "Lost" }]);
  const before = hash(file);
  const noFolder = await bring(await owner(), { claudeSessionId: id(21) });
  assert.equal(noFolder.status, 409);
  assert.equal(noFolder.body.code, "no_folder");
  assert.equal(hash(file), before);
  const listed = (await list(await owner())).body.chats.find(
    (c: { claudeSessionId: string }) => c.claudeSessionId === id(21)
  );
  assert.equal(listed.folderExists, false);

  // Open in a terminal: Claude Code's own record, for a live process
  transcript(id(22), work, [{ role: "user", text: "Still running" }]);
  const sessions = path.join(claude, "sessions");
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(
    path.join(sessions, `${process.pid}.json`),
    JSON.stringify({ pid: process.pid, sessionId: id(22), cwd: work })
  );
  const open = await bring(await owner(), { claudeSessionId: id(22) });
  assert.equal(open.status, 409);
  assert.equal(open.body.code, "open");
  const shown = (await list(await owner())).body.chats.find(
    (c: { claudeSessionId: string }) => c.claudeSessionId === id(22)
  );
  assert.equal(shown.openInTerminal, true);

  // A bad id
  const bad = await bring(await owner(), { claudeSessionId: "../../x" });
  assert.equal(bad.status, 400);
});

test("nothing outside AgentOS: an empty list", async () => {
  const emptyRoot = path.join(tmp, "empty-projects");
  assert.deepEqual(lib.listOutsideChats({ root: emptyRoot }), {
    chats: [],
    capped: false,
    cap: lib.OUTSIDE_CAP,
  });
});

test("a linked machine's tab reaches that machine's own list and bring-in", async () => {
  const { machineTarget } = await import("../../lib/link/server");
  const mac = "m_0123456789ab";
  for (const search of ["", `?preview=${id(1)}`]) {
    assert.deepEqual(machineTarget("/api/sessions/outside", search, mac), {
      machineId: mac,
      path: `/api/sessions/outside${search}`,
    });
  }
  // On this server's own tab it stays here
  assert.equal(machineTarget("/api/sessions/outside", "", null), null);
});
