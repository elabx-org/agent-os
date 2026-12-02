import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// lib/db reads DB_PATH when it loads, so the env is set before the imports
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-owner-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;
for (const key of [
  "OIDC_ISSUER",
  "OIDC_CLIENT_ID",
  "OIDC_CLIENT_SECRET",
  "AGENT_OS_PUBLIC_URL",
  "AUTH_SECRET",
]) {
  delete process.env[key];
}

const HOST = "agent.example.com";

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

/** What sessions send: the MCP server, hooks and the jobs runner mark it */
const agent = async () => ({ ...(await owner()), "x-agentos-origin": "agent" });
/** A script on this machine (curl on loopback): no proof cookie */
const script = async () => ({ host: "127.0.0.1:3011" });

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

async function refused(res: Response) {
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, "user_only");
}

test("merging a PR is the user's alone", async () => {
  const { POST } = await import("../../app/api/git/pr/[number]/merge/route");
  const params = { params: Promise.resolve({ number: "7" }) };
  const body = { path: tmp, method: "squash" };
  for (const headers of [await agent(), await script()]) {
    await refused(
      await POST(
        req("POST", "/api/git/pr/7/merge", headers, body) as never,
        params
      )
    );
  }
  // The user gets past the check (tmp isn't a repository, so nothing merges)
  const res = await POST(
    req("POST", "/api/git/pr/7/merge", await owner(), body) as never,
    params
  );
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "Not a git repository");
});

test("stopping or deleting a background agent is the user's alone", async () => {
  const { DELETE } = await import("../../app/api/background-agents/[id]/route");
  // An id the route doesn't take, so the allowed path stops at "Unknown agent"
  const params = { params: Promise.resolve({ id: "not an id" }) };
  for (const url of [
    "/api/background-agents/x",
    "/api/background-agents/x?remove=1",
  ]) {
    for (const headers of [await agent(), await script()]) {
      await refused(await DELETE(req("DELETE", url, headers) as never, params));
    }
    const res = await DELETE(
      req("DELETE", url, await owner()) as never,
      params
    );
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, "Unknown agent");
  }
});

test("ending every session is the user's alone", async () => {
  const { POST } = await import("../../app/api/tmux/kill-all/route");
  // Only refusals here: the allowed path would end real tmux sessions
  for (const headers of [await agent(), await script()]) {
    await refused(await POST(req("POST", "/api/tmux/kill-all", headers)));
  }
});

test("deleting a file or folder is the user's alone", async () => {
  const { DELETE } = await import("../../app/api/files/content/route");
  const dir = path.join(tmp, "skill");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "SKILL.md"), "x");
  const url = `/api/files/content?path=${encodeURIComponent(dir)}`;
  const { NextRequest } = await import("next/server");
  const call = (headers: Record<string, string>) =>
    DELETE(new NextRequest(req("DELETE", url, headers)));
  for (const headers of [await agent(), await script()]) {
    await refused(await call(headers));
    assert.ok(fs.existsSync(dir));
  }
  const res = await call(await owner());
  assert.equal(res.status, 200);
  assert.ok(!fs.existsSync(dir));
});

test("deleting a project is the user's alone", async () => {
  const { DELETE } = await import("../../app/api/projects/[id]/route");
  const params = { params: Promise.resolve({ id: "no-such-project" }) };
  for (const headers of [await agent(), await script()]) {
    await refused(
      await DELETE(
        req("DELETE", "/api/projects/no-such-project", headers) as never,
        params
      )
    );
  }
  // The user gets past the check: there is no such project
  const res = await DELETE(
    req("DELETE", "/api/projects/no-such-project", await owner()) as never,
    params
  );
  assert.equal(res.status, 404);
  fs.rmSync(tmp, { recursive: true, force: true });
});
