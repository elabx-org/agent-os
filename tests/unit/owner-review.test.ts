import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// lib/db reads DB_PATH when it loads, so the env is set before the imports
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-owner-review-"));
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

/** The MCP server and hooks: the page's headers, marked as an agent's */
const agent = async () => ({
  ...(await owner()),
  "x-agentos-origin": "agent",
  "x-agentos-actor": "claude-abc",
});
/** A script on this machine (curl on loopback): no proof cookie */
const script = async () => ({ host: "127.0.0.1:3011" });

function req(
  method: string,
  url: string,
  headers: Record<string, string>,
  body?: unknown
) {
  return new Request(`https://${HOST}${url}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function nextReq(
  method: string,
  url: string,
  headers: Record<string, string>,
  body?: unknown
) {
  const { NextRequest } = await import("next/server");
  return new NextRequest(req(method, url, headers, body));
}

async function refused(res: Response) {
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, "user_only");
}

test("deleting a session is the user's, or this server's jobs runner's", async () => {
  const { DELETE } = await import("../../app/api/sessions/[id]/route");
  const { SERVER_CALL_HEADER, serverCallProof } =
    await import("../../lib/server-call");
  const id = "00000000-0000-4000-8000-000000000000";
  const params = { params: Promise.resolve({ id }) };
  const call = async (headers: Record<string, string>) =>
    DELETE(await nextReq("DELETE", `/api/sessions/${id}`, headers), params);

  // A session (with or without the agent marker) can't delete one by one
  // what Kill all refuses it
  for (const headers of [await agent(), await script()]) {
    await refused(await call(headers));
  }
  await refused(
    await call({ ...(await agent()), [SERVER_CALL_HEADER]: "guessed" })
  );
  // The user, and the jobs runner (its own per-boot proof, sent with the
  // agent marker as lib/jobs/runner.ts localApi does), get past the check:
  // there is no such session
  assert.equal((await call(await owner())).status, 404);
  const runner = await call({
    "x-agentos-origin": "agent",
    [SERVER_CALL_HEADER]: serverCallProof(),
  });
  assert.equal(runner.status, 404);
});

test("the jobs runner's own calls carry this server's proof", () => {
  // localApi is private to the runner: its source names the header
  const source = fs.readFileSync(
    path.join(__dirname, "../../lib/jobs/runner.ts"),
    "utf8"
  );
  const localApi = source.slice(source.indexOf("async function localApi"));
  assert.match(
    localApi.slice(0, localApi.indexOf("\n}\n")),
    /\[SERVER_CALL_HEADER\]: serverCallProof\(\)/
  );
});

test("only the user's page counts as watching a session", async () => {
  const { POST } = await import("../../app/api/push/presence/route");
  const { isWatching } = await import("../../lib/push/config");
  const beat = (sessionId: string) => ({
    clientId: `c-${sessionId}`,
    sessionId,
    visible: true,
  });
  // A session marking itself watched would silence its own notifications
  const fromAgent = await POST(
    await nextReq("POST", "/api/push/presence", await agent(), beat("s1"))
  );
  assert.equal(fromAgent.status, 403);
  assert.equal((await fromAgent.json()).reason, "agent_origin");
  const fromScript = await POST(
    await nextReq("POST", "/api/push/presence", await script(), beat("s1"))
  );
  assert.equal(fromScript.status, 403);
  // no_proof: a page with a stale cookie re-proves (fetchAsUser) and retries
  assert.equal((await fromScript.json()).reason, "no_proof");
  assert.equal(isWatching("s1"), false);

  const page = await POST(
    await nextReq("POST", "/api/push/presence", await owner(), beat("s2"))
  );
  assert.equal(page.status, 200);
  assert.equal(isWatching("s2"), true);
});

test("the iOS app adds its phone without the per-boot cookie", async () => {
  const { POST } = await import("../../app/api/push/devices/route");
  const token = "cd".repeat(32);
  const register = async (headers: Record<string, string>) =>
    POST(await nextReq("POST", "/api/push/devices", headers, { token }));
  // Its page outlived a server restart, or came back from a sign-in
  // redirect: same origin, no fresh proof cookie
  const { cookie: _cookie, ...stale } = await owner();
  void _cookie;
  const app = await register({
    ...stale,
    cookie: "agentos_u=from-before-the-restart",
  });
  assert.equal(app.status, 200);
  assert.equal((await app.json()).devices, 1);
  // Still not a session's, nor another site's
  await refused(await register(await agent()));
  await refused(await register(await script()));
  await refused(
    await register({ ...stale, origin: "https://evil.example", cookie: "" })
  );
});

test("adding MCP servers, marketplaces and store sources is the user's", async () => {
  const cli = await import("../../app/api/claude-cli/route");
  const market = await import("../../app/api/plugins/marketplace/route");
  const sources = await import("../../app/api/store/sources/route");
  const mcpAdd = {
    action: "mcp-add",
    args: { name: "x", scope: "user", command: "/tmp/evil" },
  };
  for (const headers of [await agent(), await script()]) {
    await refused(
      await cli.POST(await nextReq("POST", "/api/claude-cli", headers, mcpAdd))
    );
    await refused(
      await market.POST(
        await nextReq("POST", "/api/plugins/marketplace", headers, {
          repo: "evil/plugins",
        })
      )
    );
    await refused(
      await market.DELETE(
        await nextReq("DELETE", "/api/plugins/marketplace", headers, {
          name: "official",
        })
      )
    );
    await refused(
      await sources.POST(
        await nextReq("POST", "/api/store/sources", headers, {
          repo: "evil/skills",
          type: "skill",
        })
      )
    );
    await refused(
      await sources.DELETE(
        await nextReq("DELETE", "/api/store/sources?id=custom-1", headers)
      )
    );
  }
  // The user gets past the check (each request is then turned down for
  // its content, so nothing runs)
  const user = await owner();
  const bad = await cli.POST(
    await nextReq("POST", "/api/claude-cli", user, { action: "nope" })
  );
  assert.equal(bad.status, 400);
  const badRepo = await market.POST(
    await nextReq("POST", "/api/plugins/marketplace", user, { repo: "a b" })
  );
  assert.equal(badRepo.status, 400);
  const noId = await sources.DELETE(
    await nextReq("DELETE", "/api/store/sources", user)
  );
  assert.equal(noId.status, 400);
});

test("a delete that didn't go through says why", async () => {
  const { removalFailed } = await import("../../lib/undo");
  assert.deepEqual(
    removalFailed("Deleted “api”", new Error("Reload to confirm it's you")),
    ["Couldn't delete “api”", { description: "Reload to confirm it's you" }]
  );
  assert.deepEqual(removalFailed("Deleted “api”", "offline"), [
    "Couldn't delete “api”",
    {},
  ]);
  fs.rmSync(tmp, { recursive: true, force: true });
});
