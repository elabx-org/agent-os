import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// push.json lives in the AgentOS folder: a fresh one for this file
const home = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-push-"));
process.env.AGENT_OS_HOME = home;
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

async function ownerHeaders(): Promise<Record<string, string>> {
  const { userSecret, USER_PROOF_COOKIE } =
    await import("../../lib/user-proof");
  return {
    host: HOST,
    origin: `https://${HOST}`,
    "sec-fetch-site": "same-origin",
    cookie: `${USER_PROOF_COOKIE}=${userSecret()}`,
  };
}

const message = {
  kind: "needsYou" as const,
  title: "Needs you · my-project",
  body: "Should I delete the old migrations?",
  sessionId: "s1",
};

test("off: the message goes out as written", async () => {
  const { outgoing } = await import("../../lib/push/send");
  assert.deepEqual(outgoing(message, false), message);
});

test("on: the title stays, the session's words don't", async () => {
  const { outgoing, TITLE_ONLY_BODY } = await import("../../lib/push/send");
  const out = outgoing(message, true);
  assert.equal(out.title, message.title);
  assert.equal(out.body, TITLE_ONLY_BODY);
  assert.ok(!JSON.stringify(out).includes("migrations"));
  // The caller's message is left alone (history keeps the full text)
  assert.equal(message.body, "Should I delete the old migrations?");
});

test("a new install has it off; a bad value in the file reads as off", async () => {
  const { readPushConfig } = await import("../../lib/push/config");
  assert.equal(readPushConfig().titleOnly, false);
  const file = path.join(home, "push.json");
  const stored = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...stored, titleOnly: "yes" }));
  assert.equal(readPushConfig().titleOnly, false);
});

test("sendPush hands ntfy only the title when it is on", async () => {
  const { readPushConfig, writePushConfig } =
    await import("../../lib/push/config");
  const { sendPush } = await import("../../lib/push/send");
  const config = readPushConfig();
  config.ntfy = {
    enabled: true,
    server: "https://ntfy.test",
    topic: "t",
    token: "",
  };
  const sent: { body: string; title: string | null }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    sent.push({ body: String(init.body), title: headers.Title ?? null });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  try {
    config.titleOnly = false;
    writePushConfig(config);
    await sendPush({ ...message });
    config.titleOnly = true;
    writePushConfig(config);
    const report = await sendPush({ ...message });
    assert.equal(report.ntfy, "sent");
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(sent.length, 2);
  assert.equal(sent[0].body, message.body);
  assert.ok(!sent[1].body.includes("migrations"));
  // "·" goes as an RFC 2047 encoded word
  const title = sent[1].title?.match(/^=\?UTF-8\?B\?(.+)\?=$/)?.[1];
  assert.equal(Buffer.from(title ?? "", "base64").toString(), message.title);
});

test("only the user may change the settings or add a phone", async () => {
  const { PUT, GET } = await import("../../app/api/push/route");
  const devices = await import("../../app/api/push/devices/route");
  const put = (headers: Record<string, string>, body: unknown) =>
    PUT(
      new Request(`https://${HOST}/api/push`, {
        method: "PUT",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      }) as never
    );
  const owner = await ownerHeaders();

  // A session's tool (the MCP server, a hook) says it's an agent
  const agent = await put(
    { ...owner, "x-agentos-origin": "agent" },
    { ntfy: { topic: "elsewhere" } }
  );
  assert.equal(agent.status, 403);
  assert.equal((await agent.json()).error, "user_only");
  // A script on this machine: no proof cookie
  const bare = await put({}, { ntfy: { server: "https://evil.test" } });
  assert.equal(bare.status, 403);
  assert.equal((await bare.json()).reason, "cross_site");
  const before = await (await GET()).json();
  assert.notEqual(before.ntfy.topic, "elsewhere");
  assert.notEqual(before.ntfy.server, "https://evil.test");

  // The user's page
  const ok = await put(owner, { titleOnly: false });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).titleOnly, false);
  const on = await put(owner, { titleOnly: true });
  assert.equal((await on.json()).titleOnly, true);

  const token = "ab".repeat(32);
  const register = (headers: Record<string, string>) =>
    devices.POST(
      new Request(`https://${HOST}/api/push/devices`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ token }),
      }) as never
    );
  assert.equal((await register({ "x-agentos-origin": "agent" })).status, 403);
  assert.equal((await register({})).status, 403);
  assert.equal((await (await GET()).json()).devices, 0);
  // The iOS app's page registers as the user
  const app = await register(owner);
  assert.equal(app.status, 200);
  assert.equal((await app.json()).devices, 1);
  fs.rmSync(home, { recursive: true, force: true });
});
