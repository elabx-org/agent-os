/**
 * Labs' "Owner-only terminal and files" (lib/owner-doors.ts): with the
 * flag off every changed route acts as before; on, a loopback caller with
 * no proof is refused, the owner's proof passes, and a chat naming its own
 * session reaches only its own folders through the file and git routes.
 * The terminal socket's check: no Origin, another Origin, no proof, an
 * agent's marker are refused; the owner's page passes.
 */

import test, { before, after, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

// lib/db reads DB_PATH when it loads, so the env is set before the imports
const tmp = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "agentos-doors-"))
);
const HOME = path.join(tmp, "home");
const AGENT_OS = path.join(HOME, ".agent-os");
const PROJ = path.join(HOME, "proj");
const OTHER = path.join(HOME, "other");
const WT = path.join(AGENT_OS, "worktrees", "w1");
fs.mkdirSync(AGENT_OS, { recursive: true });
fs.mkdirSync(PROJ, { recursive: true });
fs.mkdirSync(OTHER, { recursive: true });
fs.mkdirSync(WT, { recursive: true });
fs.writeFileSync(path.join(PROJ, "a.txt"), "inside");
fs.writeFileSync(path.join(OTHER, "secret.txt"), "outside");
fs.writeFileSync(path.join(AGENT_OS, "flags-copy.json"), "{}");
fs.writeFileSync(path.join(WT, "w.txt"), "worktree");
fs.symlinkSync(path.join(OTHER, "secret.txt"), path.join(PROJ, "link.txt"));
process.env.HOME = HOME;
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = AGENT_OS;
process.env.AGENTOS_DISABLE_PUSH = "1";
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

type Handler = (r: Request, ctx?: unknown) => Promise<Response>;
let setFlags: (patch: Record<string, boolean>) => unknown;
let cookie = "";

before(async () => {
  const { getDb } = await import("../../lib/db");
  const db = getDb();
  db.prepare(
    "INSERT INTO projects (id, name, working_directory) VALUES ('p1', 'proj', ?)"
  ).run(PROJ);
  const add = db.prepare(
    `INSERT INTO sessions (id, name, tmux_name, agent_type, working_directory, project_id, worktree_path)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  add.run("s-proj", "proj chat", "claude-s-proj", "claude", PROJ, "p1", null);
  add.run("s-home", "home chat", "claude-s-home", "claude", HOME, null, null);
  add.run("s-wt", "wt chat", "claude-s-wt", "claude", PROJ, null, WT);
  add.run("sh-1", "a shell", "shell-sh-1", "shell", PROJ, null, null);
  ({ setFlags } = (await import("../../lib/flags")) as never);
  const { userSecret, USER_PROOF_COOKIE } =
    await import("../../lib/user-proof");
  cookie = `${USER_PROOF_COOKIE}=${userSecret()}`;
});

after(() => {
  setFlags?.({ ownerDoors: false });
  fs.rmSync(tmp, { recursive: true, force: true });
});

function flag(on: boolean) {
  setFlags({ ownerDoors: on });
}

/** No proof at all: what any process on this machine sends by default */
const bare = (): Record<string, string> => ({ host: HOST });
/** The owner's page: its proof cookie, same-origin, our own Origin */
const owner = (): Record<string, string> => ({
  host: HOST,
  origin: `http://${HOST}`,
  "sec-fetch-site": "same-origin",
  cookie,
});
/** A chat, as the MCP tools call: the marker and its own tmux name */
const chat = (tmux: string): Record<string, string> => ({
  host: HOST,
  "x-agentos-origin": "agent",
  "x-agentos-actor": tmux,
});

function req(
  method: string,
  url: string,
  headers: Record<string, string>,
  body?: unknown
): Request {
  // Routes read nextUrl, as Next hands them a NextRequest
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

async function refusal(res: Response): Promise<string | null> {
  if (res.status !== 403) return null;
  const body = (await res.json().catch(() => ({}))) as {
    error?: string;
    reason?: string;
  };
  return body.error === "user_only" ? (body.reason ?? "user_only") : null;
}

interface Case {
  name: string;
  file: string;
  method: string;
  url: string;
  body?: unknown;
  params?: Record<string, string>;
}

const enc = encodeURIComponent;

/** Every changed route, each with a call that does nothing harmful */
const CASES: Case[] = [
  {
    name: "read a file",
    file: "files/content",
    method: "GET",
    url: `/api/files/content?path=${enc(path.join(OTHER, "secret.txt"))}`,
  },
  {
    name: "write a file",
    file: "files/content",
    method: "POST",
    url: "/api/files/content",
    body: { path: path.join(OTHER, "written.txt"), content: "x" },
  },
  {
    name: "list a folder",
    file: "files",
    method: "GET",
    url: `/api/files?path=${enc(OTHER)}`,
  },
  {
    name: "copy a file",
    file: "files/copy",
    method: "POST",
    url: "/api/files/copy",
    body: { source: path.join(OTHER, "secret.txt"), destinationDir: OTHER },
  },
  {
    name: "an image",
    file: "files/image",
    method: "GET",
    url: `/api/files/image?path=${enc(path.join(OTHER, "none.png"))}`,
  },
  {
    name: "file suggestions",
    file: "files/suggest",
    method: "GET",
    url: `/api/files/suggest?cwd=${enc(OTHER)}`,
  },
  {
    name: "an upload to a folder",
    file: "files/upload-temp",
    method: "POST",
    url: "/api/files/upload-temp",
    body: { base64: "eA==", filename: "u.txt", destinationDir: OTHER },
  },
  {
    name: "code search",
    file: "code-search",
    method: "GET",
    url: `/api/code-search?path=${enc(OTHER)}`,
  },
  {
    name: "git status",
    file: "git/status",
    method: "GET",
    url: `/api/git/status?path=${enc(OTHER)}`,
  },
  {
    name: "git discard",
    file: "git/discard",
    method: "POST",
    url: "/api/git/discard",
    body: { path: OTHER, file: "secret.txt" },
  },
  {
    name: "git push",
    file: "git/push",
    method: "POST",
    url: "/api/git/push",
    body: { path: OTHER },
  },
  {
    name: "git file content",
    file: "git/file-content",
    method: "GET",
    url: `/api/git/file-content?path=${enc(OTHER)}&file=secret.txt`,
  },
  {
    name: "git multi-status",
    file: "git/multi-status",
    method: "GET",
    url: `/api/git/multi-status?fallbackPath=${enc(OTHER)}`,
  },
  {
    name: "install a CLI",
    file: "cli-install",
    method: "POST",
    url: "/api/cli-install",
    body: { providerId: "not-a-provider" },
  },
  {
    name: "start a dev server",
    file: "dev-servers",
    method: "POST",
    url: "/api/dev-servers",
    body: {},
  },
  {
    name: "stop a dev server",
    file: "dev-servers/[id]/stop",
    method: "POST",
    url: "/api/dev-servers/nope/stop",
    params: { id: "nope" },
  },
  {
    name: "restart a dev server",
    file: "dev-servers/[id]/restart",
    method: "POST",
    url: "/api/dev-servers/nope/restart",
    params: { id: "nope" },
  },
  {
    name: "remove a dev server",
    file: "dev-servers/[id]",
    method: "DELETE",
    url: "/api/dev-servers/nope",
    params: { id: "nope" },
  },
  {
    name: "save a dev server command",
    file: "projects/[id]/dev-servers",
    method: "POST",
    url: "/api/projects/nope/dev-servers",
    params: { id: "nope" },
    body: {},
  },
  {
    name: "change a saved dev server command",
    file: "projects/[id]/dev-servers/[dsId]",
    method: "PATCH",
    url: "/api/projects/nope/dev-servers/nope",
    params: { id: "nope", dsId: "nope" },
    body: {},
  },
  {
    name: "write a session's launch script",
    file: "sessions/init-script",
    method: "POST",
    url: "/api/sessions/init-script",
    body: {},
  },
  {
    name: "start a background agent",
    file: "background-agents",
    method: "POST",
    url: "/api/background-agents",
    body: {},
  },
];

async function call(c: Case, headers: Record<string, string>) {
  const mod = await route(c.file);
  const handler = mod[c.method];
  assert.ok(handler, `${c.file} exports ${c.method}`);
  return handler(
    req(c.method, c.url, headers, c.body),
    c.params ? ctx(c.params) : undefined
  );
}

describe("flag off: every changed route acts as before", () => {
  for (const c of CASES) {
    test(c.name, async () => {
      flag(false);
      for (const headers of [bare(), chat("claude-s-proj"), owner()]) {
        const res = await call(c, headers);
        assert.equal(await refusal(res), null, `${c.name} not refused`);
      }
    });
  }

  test("a file outside any chat's folder is read with no proof", async () => {
    flag(false);
    const res = await call(CASES[0], bare());
    assert.equal(res.status, 200);
    assert.equal((await res.json()).content, "outside");
  });

  test("doorCheck reads nothing with the flag off", async () => {
    const { doorCheck } = await import("../../lib/owner-doors-http");
    assert.deepEqual(doorCheck(req("GET", "/", bare()), null, false), {
      ok: true,
      by: "off",
    });
  });
});

describe("flag on: owner's proof, or a chat inside its own folder", () => {
  for (const c of CASES) {
    test(`${c.name}: no proof is refused, the owner passes`, async () => {
      flag(true);
      const without = await call(c, bare());
      assert.equal(without.status, 403);
      assert.ok(await refusal(without));
      const asOwner = await call(c, owner());
      assert.equal(await refusal(asOwner), null, `${c.name} for the owner`);
    });

    test(`${c.name}: a chat outside its folder is refused`, async () => {
      flag(true);
      const res = await call(c, chat("claude-s-proj"));
      assert.equal(res.status, 403);
      assert.ok(await refusal(res));
    });
  }

  test("an agent marker with a stolen proof cookie is still refused", async () => {
    flag(true);
    const res = await call(CASES[0], {
      ...owner(),
      "x-agentos-origin": "agent",
    });
    assert.equal(await refusal(res), "agent_origin");
  });

  test("no agent marker is not the owner: no proof, refused", async () => {
    flag(true);
    const res = await call(CASES[1], { host: HOST, origin: `http://${HOST}` });
    assert.equal(res.status, 403);
  });

  test("a chat reads and writes inside its own project", async () => {
    flag(true);
    const files = await route("files/content");
    const read = await files.GET(
      req(
        "GET",
        `/api/files/content?path=${enc(path.join(PROJ, "a.txt"))}`,
        chat("claude-s-proj")
      )
    );
    assert.equal(read.status, 200);
    assert.equal((await read.json()).content, "inside");
    const write = await files.POST(
      req("POST", "/api/files/content", chat("claude-s-proj"), {
        path: path.join(PROJ, "new", "b.txt"),
        content: "made",
      })
    );
    assert.equal(write.status, 200);
    assert.equal(
      fs.readFileSync(path.join(PROJ, "new", "b.txt"), "utf8"),
      "made"
    );
  });

  test("a chat's git call in its own folder gets past the door", async () => {
    flag(true);
    const git = await route("git/status");
    const res = await git.GET(
      req("GET", `/api/git/status?path=${enc(PROJ)}`, chat("claude-s-proj"))
    );
    // Not a repository: the route's own answer, not the door's
    assert.equal(await refusal(res), null);
  });

  test("a link out of the folder, ../ and ~ are refused", async () => {
    flag(true);
    const files = await route("files/content");
    for (const p of [
      path.join(PROJ, "link.txt"),
      `${PROJ}/../other/secret.txt`,
      "~/other/secret.txt",
      "relative/a.txt",
    ]) {
      const res = await files.GET(
        req("GET", `/api/files/content?path=${enc(p)}`, chat("claude-s-proj"))
      );
      assert.equal(await refusal(res), "outside_chat_folder", p);
    }
    const discard = await (
      await route("git/discard")
    ).POST(
      req("POST", "/api/git/discard", chat("claude-s-proj"), {
        path: PROJ,
        file: "../other/secret.txt",
      })
    );
    assert.equal(await refusal(discard), "outside_chat_folder");
  });

  test("a chat started in the home folder reaches nothing", async () => {
    flag(true);
    const files = await route("files/content");
    for (const p of [
      path.join(PROJ, "a.txt"),
      path.join(AGENT_OS, "flags-copy.json"),
    ]) {
      const res = await files.GET(
        req("GET", `/api/files/content?path=${enc(p)}`, chat("claude-s-home"))
      );
      assert.equal(await refusal(res), "outside_chat_folder", p);
    }
  });

  test("inside AgentOS's folder only the chat's own worktree", async () => {
    flag(true);
    const files = await route("files/content");
    const own = await files.GET(
      req(
        "GET",
        `/api/files/content?path=${enc(path.join(WT, "w.txt"))}`,
        chat("claude-s-wt")
      )
    );
    assert.equal(own.status, 200);
    const theirs = await files.GET(
      req(
        "GET",
        `/api/files/content?path=${enc(path.join(AGENT_OS, "flags-copy.json"))}`,
        chat("claude-s-wt")
      )
    );
    assert.equal(await refusal(theirs), "outside_chat_folder");
    // Another chat can't name that worktree
    const other = await files.GET(
      req(
        "GET",
        `/api/files/content?path=${enc(path.join(WT, "w.txt"))}`,
        chat("claude-s-proj")
      )
    );
    assert.equal(await refusal(other), "outside_chat_folder");
  });

  test("an unknown actor gets nothing", async () => {
    flag(true);
    const files = await route("files/content");
    const res = await files.GET(
      req(
        "GET",
        `/api/files/content?path=${enc(path.join(PROJ, "a.txt"))}`,
        chat("claude-nobody")
      )
    );
    assert.equal(res.status, 403);
  });

  test("commands stay the owner's even inside the chat's folder", async () => {
    flag(true);
    const res = await (
      await route("background-agents")
    ).POST(
      req("POST", "/api/background-agents", chat("claude-s-proj"), {
        cwd: PROJ,
        prompt: "hello",
      })
    );
    assert.equal(res.status, 403);
    const temp = await (
      await route("files/upload-temp")
    ).POST(
      req("POST", "/api/files/upload-temp", chat("claude-s-proj"), {
        base64: "eA==",
      })
    );
    assert.equal(temp.status, 403, "the temp folder is the page's");
  });
});

describe("typing into a shell session", () => {
  const send = async (headers: Record<string, string>) =>
    (await route("sessions/[id]/send-keys")).POST(
      req("POST", "/api/sessions/sh-1/send-keys", headers, { text: "ls" }),
      ctx({ id: "sh-1" })
    );

  test("flag off: not refused by the door", async () => {
    flag(false);
    assert.equal(await refusal(await send(chat("claude-s-proj"))), null);
    assert.equal(await refusal(await send(bare())), null);
  });

  test("flag on: a chat or a bare caller is refused", async () => {
    flag(true);
    assert.equal((await send(chat("claude-s-proj"))).status, 403);
    assert.equal((await send(bare())).status, 403);
  });
});

describe("the terminal socket", () => {
  const upgrade = (headers: Record<string, string>) => ({ headers });

  test("flag off: nothing more is asked, not even an Origin", async () => {
    const { terminalSocketRefusal } = await import("../../lib/owner-doors");
    assert.equal(terminalSocketRefusal(upgrade({ host: HOST }), false), null);
    assert.equal(
      terminalSocketRefusal(upgrade({ host: HOST, cookie }), false),
      null
    );
  });

  test("flag on: no Origin, another Origin, no proof are refused", async () => {
    const { terminalSocketRefusal } = await import("../../lib/owner-doors");
    assert.equal(
      terminalSocketRefusal(upgrade({ host: HOST, cookie }), true),
      "cross_site"
    );
    assert.equal(
      terminalSocketRefusal(
        upgrade({ host: HOST, origin: "http://evil.example", cookie }),
        true
      ),
      "cross_site"
    );
    assert.equal(
      terminalSocketRefusal(
        upgrade({ host: HOST, origin: `http://${HOST}` }),
        true
      ),
      "no_proof"
    );
    assert.equal(
      terminalSocketRefusal(
        upgrade({
          host: HOST,
          origin: `http://${HOST}`,
          cookie,
          "x-agentos-origin": "agent",
        }),
        true
      ),
      "agent_origin"
    );
    assert.equal(
      terminalSocketRefusal(
        upgrade({
          host: HOST,
          origin: `http://${HOST}`,
          cookie,
          "sec-fetch-site": "cross-site",
        }),
        true
      ),
      "cross_site"
    );
  });

  test("flag on: the owner's page passes", async () => {
    const { terminalSocketRefusal } = await import("../../lib/owner-doors");
    // A browser's handshake: no Sec-Fetch-*, its own Origin, the cookie
    assert.equal(
      terminalSocketRefusal(
        upgrade({ host: HOST, origin: `http://${HOST}`, cookie }),
        true
      ),
      null
    );
    // Behind a front door (the iOS app's web view on https)
    assert.equal(
      terminalSocketRefusal(
        upgrade({
          host: "127.0.0.1:3011",
          "x-forwarded-host": "agent.example.com",
          "x-forwarded-proto": "https",
          origin: "https://agent.example.com",
          cookie: `other=1; ${cookie}`,
        }),
        true
      ),
      null
    );
  });

  test("the flag's value is read from Labs", async () => {
    const { terminalSocketRefusal } = await import("../../lib/owner-doors");
    flag(false);
    assert.equal(terminalSocketRefusal(upgrade({ host: HOST })), null);
    flag(true);
    assert.equal(terminalSocketRefusal(upgrade({ host: HOST })), "cross_site");
    flag(false);
  });
});

describe("scope roots", () => {
  test("never the disk, the home folder or a folder holding AgentOS's", async () => {
    const { scopeRoots } = await import("../../lib/owner-doors");
    assert.deepEqual(scopeRoots(["/", HOME, "~", tmp, AGENT_OS]), []);
    assert.deepEqual(scopeRoots([path.join(AGENT_OS, "worktrees")]), []);
    assert.deepEqual(scopeRoots([PROJ, WT, PROJ, null]), [PROJ, WT]);
  });
});

describe("down the link to a machine", () => {
  // What the hub's page sends for a read: no Origin on a same-origin GET
  const pageRead = () =>
    ({
      method: "GET",
      headers: { host: HOST, "sec-fetch-site": "same-origin", cookie },
    }) as unknown as import("node:http").IncomingMessage;

  test("flag off: a page's read isn't marked the user's (as before)", async () => {
    const { isUser } = await import("../../lib/link/server");
    flag(false);
    assert.equal(isUser(pageRead()), false);
  });

  test("flag on: the owner's page read carries the proof down", async () => {
    const { isUser } = await import("../../lib/link/server");
    flag(true);
    assert.equal(isUser(pageRead()), true);
    const agent = pageRead();
    agent.headers["x-agentos-origin"] = "agent";
    assert.equal(isUser(agent), false);
    const write = pageRead();
    write.method = "POST";
    assert.equal(isUser(write), false, "a change still needs its Origin");
    assert.equal(isUser(pageRead(), true), false, "a socket still needs it");
    flag(false);
  });
});
