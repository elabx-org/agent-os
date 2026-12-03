/**
 * A hub with no AgentOS sign-in: the per-boot proof is all there is, and a
 * coding agent on the hub can get it by sending what a page navigation
 * sends. So approve and merge are refused there, before anything is read
 * or sent, and the confirm sheet says why. Its own process: lib/auth.ts
 * caches its config.
 */

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-pulls-signin-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;
for (const key of [
  "OIDC_ISSUER",
  "OIDC_CLIENT_ID",
  "OIDC_CLIENT_SECRET",
  "AGENT_OS_PUBLIC_URL",
  "AUTH_SECRET",
  "AGENTOS_MACHINE_MODE",
  "AGENTOS_HOSTS",
]) {
  delete process.env[key];
}
const FIXTURES = path.join(__dirname, "../fixtures/pulls");
const seam = path.join(tmp, "seam");
fs.cpSync(path.join(FIXTURES, "gh"), seam, { recursive: true });
process.env.AGENTOS_FAKE_GH_DIR = seam;
const writes = path.join(seam, "writes.jsonl");

const SLUG = "acme-labs/harbor";
const HEAD = "0401beef".repeat(5);
const PORT_HOST = "127.0.0.1:3011";

let gh: typeof import("../../lib/pulls/gh");
let proof: typeof import("../../lib/user-proof");
let approve: { POST: (r: Request) => Promise<Response> };
let merge: { POST: (r: Request) => Promise<Response> };
let sheet: { GET: (r: Request) => Promise<Response> };

before(async () => {
  const project = path.join(tmp, "harbor");
  fs.mkdirSync(project);
  execFileSync("git", ["init", "-q", project]);
  execFileSync("git", [
    "-C",
    project,
    "remote",
    "add",
    "origin",
    "https://github.com/acme-labs/harbor.git",
  ]);
  const log = console.log;
  console.log = () => {};
  try {
    (await import("../../lib/db")).getDb();
    const projects = await import("../../lib/projects");
    projects.createProject({ name: "Harbor", workingDirectory: project });
    (await import("../../lib/flags")).setFlags({ pullRequests: true });
    gh = await import("../../lib/pulls/gh");
    proof = await import("../../lib/user-proof");
    approve = await import("../../app/api/pulls/approve/route");
    merge = await import("../../app/api/pulls/merge/route");
    sheet = await import("../../app/api/pulls/sheet/route");
  } finally {
    console.log = log;
  }
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/**
 * What a coding agent on the hub does: a plain-http loopback GET that
 * looks like a navigation, which server.ts answers with the proof cookie
 */
function forgedProof(): string {
  const set: string[] = [];
  const req = {
    method: "GET",
    url: "/",
    headers: {
      host: PORT_HOST,
      "upgrade-insecure-requests": "1",
      accept: "text/html",
    },
    socket: { remoteAddress: "127.0.0.1" },
  } as unknown as IncomingMessage;
  const res = {
    getHeader: () => undefined,
    setHeader: (_: string, v: string) => set.push(v),
  } as unknown as ServerResponse;
  proof.issueUserProof(req, res);
  assert.equal(set.length, 1, "the agent got the proof cookie");
  return set[0].split(";")[0];
}

const forgedHeaders = () => ({
  host: PORT_HOST,
  origin: `http://${PORT_HOST}`,
  cookie: forgedProof(),
  "content-type": "application/json",
});

describe("a hub with no AgentOS sign-in", () => {
  test("an agent with a forged proof can't merge or approve; nothing is read or sent", async () => {
    const calls = gh.ghCallCount();
    const m = await merge.POST(
      new Request(`http://${PORT_HOST}/api/pulls/merge`, {
        method: "POST",
        headers: forgedHeaders(),
        body: JSON.stringify({
          repo: SLUG,
          number: 401,
          head: HEAD,
          base: "main",
          method: "merge",
          deleteBranch: true,
          fork: false,
          failing: 0,
        }),
      })
    );
    assert.equal(m.status, 403);
    assert.deepEqual(await m.json(), {
      error: "user_only",
      reason: "sign_in_needed",
    });
    const a = await approve.POST(
      new Request(`http://${PORT_HOST}/api/pulls/approve`, {
        method: "POST",
        headers: forgedHeaders(),
        body: JSON.stringify({
          repo: SLUG,
          number: 401,
          head: HEAD,
          base: "main",
        }),
      })
    );
    assert.equal(a.status, 403);
    assert.equal((await a.json()).reason, "sign_in_needed");
    assert.equal(gh.ghCallCount(), calls, "no gh call, not even a read");
    assert.equal(fs.existsSync(writes), false, "nothing sent");
  });

  test("the owner's sheet says so in place of the button", async () => {
    for (const action of ["approve", "merge"]) {
      const res = await sheet.GET(
        new Request(
          `http://${PORT_HOST}/api/pulls/sheet?repo=${SLUG}&number=401&action=${action}`,
          { headers: { host: PORT_HOST, cookie: forgedProof() } }
        )
      );
      const body = await res.json();
      assert.equal(res.status, 200);
      assert.equal(body.stop?.reason, "sign_in_needed", action);
      assert.match(body.stop?.line, /needs sign-in set up on this server/);
    }
    assert.equal(fs.existsSync(writes), false);
  });
});
