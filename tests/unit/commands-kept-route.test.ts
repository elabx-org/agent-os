/**
 * Kept files through the hub's routes (app/api/commands/[id]/kept/**) and
 * the machine's inbox routes: only the user's page gets a ticket, a ticket
 * works once, the bytes match, a changed file fails the download, removal,
 * an older machine, and the inbox only for the hub.
 */

import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-keptroute-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home", ".agent-os");
process.env.HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });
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
const MAC = "m_00000000000b";
const online = new Set<string>();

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
const chat = async () => ({
  ...(await owner()),
  "x-agentos-origin": "agent",
  "x-agentos-actor": "claude-s1",
});

type Handler = (r: Request, c: { params: Promise<never> }) => Promise<Response>;
let one: Record<string, Handler>;
let all: Record<string, Handler>;
let inboxOne: Record<string, Handler>;
let inboxAll: Record<string, Handler>;
let jobs: typeof import("../../lib/jobs/store");
let store: typeof import("../../lib/commands/kept-store");
let exec: typeof import("../../lib/commands/exec");
let keptHub: typeof import("../../lib/commands/kept-hub");
let workDir: string;
let count = 0;

before(async () => {
  const flags = await import("../../lib/flags");
  flags.setFlags({ runs: true, machines: true });
  (globalThis as unknown as Record<string, unknown>).__agentosLinkHub = {
    presence: (id: string) => (online.has(id) ? "online" : "offline"),
    hasCap: () => null,
    tellAgents: () => {},
    tellUp: () => {},
    heldBack: () => null,
    identityOf: () => null,
  };
  one =
    (await import("../../app/api/commands/[id]/kept/[n]/route")) as unknown as Record<
      string,
      Handler
    >;
  all =
    (await import("../../app/api/commands/[id]/kept/route")) as unknown as Record<
      string,
      Handler
    >;
  inboxOne =
    (await import("../../app/api/link/inbox/job/[job]/kept/[n]/route")) as unknown as Record<
      string,
      Handler
    >;
  inboxAll =
    (await import("../../app/api/link/inbox/job/[job]/kept/route")) as unknown as Record<
      string,
      Handler
    >;
  jobs = await import("../../lib/jobs/store");
  store = await import("../../lib/commands/kept-store");
  exec = await import("../../lib/commands/exec");
  keptHub = await import("../../lib/commands/kept-hub");
  workDir = (await import("../../lib/jobs/runner")).workDir();
  fs.mkdirSync(workDir, { recursive: true });
  (await import("../../lib/db"))
    .getDb()
    .prepare(
      `INSERT INTO machines (id, name, public_key, status, created_at, agents) VALUES (?, 'Mac Studio', 'k', 'approved', 1, 1)`
    )
    .run(MAC);
});

after(() => {
  const s = (
    globalThis as unknown as Record<string, { timer?: NodeJS.Timeout | null }>
  ).__agentosCommands;
  if (s?.timer) clearInterval(s.timer);
});

/** A run here that kept one file with these bytes */
async function keptHere(bytes: Buffer, machine = "hub") {
  const id = `cmd_${String(++count).padStart(12, "a")}`;
  const cwd = path.join(workDir, `p-${id}`);
  fs.mkdirSync(path.join(cwd, "out"), { recursive: true });
  fs.writeFileSync(path.join(cwd, "out", "app.bin"), bytes);
  fs.mkdirSync(exec.runPaths(id).dir, { recursive: true });
  fs.writeFileSync(exec.runPaths(id).spec, JSON.stringify({ cwd }));
  // A run here is one row, the hub's own
  jobs.insertJob({
    id,
    role: "sent",
    kind: "command",
    machine_id: machine,
    title: "Build",
    task: "",
    command: "make",
    state: "done",
    keep: JSON.stringify(["out/app.bin"]),
  });
  jobs.updateJob(id, "sent", {
    started_at: Date.now() - 5000,
    ended_at: Date.now(),
  });
  await store.keepAfterEnd(jobs.jobRow(id, "sent")!);
  return id;
}

const req = (url: string, headers: Record<string, string>, method = "GET") =>
  new Request(`https://${HOST}${url}`, { method, headers });
const ctx = (p: Record<string, string>) =>
  ({ params: Promise.resolve(p) }) as { params: Promise<never> };

async function download(id: string, headers: Record<string, string>) {
  const t = await one.POST(
    req(`/api/commands/${id}/kept/0`, headers, "POST"),
    ctx({ id, n: "0" })
  );
  return t;
}

test("only the user's page gets a ticket; a ticket works once; the bytes match", async () => {
  keptHub.resetKept();
  const bytes = Buffer.alloc(2.5 * 1024 * 1024, 7);
  bytes.write("start", 0);
  const id = await keptHere(bytes);
  // A chat, or a navigation without fresh proof, gets nothing
  assert.equal((await download(id, await chat())).status, 403);
  const ticket = await download(id, await owner());
  assert.equal(ticket.status, 200);
  const t = (await ticket.json()) as {
    url: string;
    name: string;
    size: number;
  };
  assert.equal(t.name, "app.bin");
  assert.equal(t.size, bytes.length);
  const url = new URL(t.url, `https://${HOST}`);
  const get = () =>
    one.GET(
      req(url.pathname + url.search, {
        ...(awaitedOwner as Record<string, string>),
      }),
      ctx({ id, n: "0" })
    );
  const awaitedOwner = await owner();
  const res = await get();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/octet-stream");
  assert.match(
    res.headers.get("content-disposition")!,
    /^attachment; filename="app.bin"/
  );
  const got = Buffer.from(await res.arrayBuffer());
  assert.equal(
    createHash("sha256").update(got).digest("hex"),
    createHash("sha256").update(bytes).digest("hex")
  );
  // Used: never again
  assert.equal((await get()).status, 403);
  // A bad n or id (a screenshots step keeps up to 10: 0 to 9)
  assert.equal(
    (
      await one.POST(
        req(`/api/commands/${id}/kept/10`, awaitedOwner, "POST"),
        ctx({ id, n: "10" })
      )
    ).status,
    400
  );
  // In range but nothing kept there
  assert.equal(
    (
      await one.POST(
        req(`/api/commands/${id}/kept/9`, awaitedOwner, "POST"),
        ctx({ id, n: "9" })
      )
    ).status,
    404
  );
});

test("a file changed after it was kept fails the download", async () => {
  keptHub.resetKept();
  const id = await keptHere(Buffer.from("hello world"));
  const t = (await (await download(id, await owner())).json()) as {
    url: string;
  };
  // Same size, other bytes: the hash says so
  fs.writeFileSync(path.join(store.keptDir(id), "0.bin"), "HELLO WORLD");
  const url = new URL(t.url, `https://${HOST}`);
  const res = await one.GET(
    req(url.pathname + url.search, await owner()),
    ctx({ id, n: "0" })
  );
  assert.equal(res.status, 200);
  await assert.rejects(res.arrayBuffer());
});

test("removal, from here; then nothing to download", async () => {
  keptHub.resetKept();
  const id = await keptHere(Buffer.from("bye"));
  assert.equal(
    (
      await all.DELETE(
        req(`/api/commands/${id}/kept`, await chat(), "DELETE"),
        ctx({ id })
      )
    ).status,
    403
  );
  const res = await all.DELETE(
    req(`/api/commands/${id}/kept`, await owner(), "DELETE"),
    ctx({ id })
  );
  assert.equal(res.status, 200);
  assert.equal(
    ((await res.json()) as { kept: { state: string } }).kept.state,
    "removed"
  );
  assert.ok(!fs.existsSync(store.keptDir(id)));
  const again = await download(id, await owner());
  assert.equal(again.status, 410);
  assert.equal(
    ((await again.json()) as { error: string }).error,
    "These files were removed."
  );
});

test("a run on a machine that is offline, or older", async () => {
  keptHub.resetKept();
  const id = await keptHere(Buffer.from("x"), MAC);
  const off = await download(id, await owner());
  assert.equal(off.status, 409);
  assert.match(
    ((await off.json()) as { error: string }).error,
    /Mac Studio is offline/
  );
  jobs.updateJob(id, "sent", {
    kept: JSON.stringify({ state: "unsupported", items: [], expiresAt: null }),
  });
  online.add(MAC);
  const old = await download(id, await owner());
  assert.equal(old.status, 409);
  assert.match(
    ((await old.json()) as { error: string }).error,
    /older AgentOS/
  );
  online.delete(MAC);
});

test("the inbox routes answer only the hub", async () => {
  const id = await keptHere(Buffer.from("abc"));
  const r1 = await inboxOne.GET(
    req(`/api/link/inbox/job/${id}/kept/0?from=0&max=10`, await owner()),
    ctx({ job: id, n: "0" })
  );
  assert.notEqual(r1.status, 200);
  const r2 = await inboxAll.DELETE(
    req(`/api/link/inbox/job/${id}/kept`, await owner(), "DELETE"),
    ctx({ job: id })
  );
  assert.notEqual(r2.status, 200);
  assert.ok(fs.existsSync(store.keptDir(id)));
});
