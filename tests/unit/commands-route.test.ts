/**
 * The command run routes (app/api/commands/*) and the switches on
 * /api/machines, for every kind of caller: the user's page, a chat here,
 * another chat, a script on this machine with no proof, a session on a
 * linked machine, and everyone with Labs' Runs off.
 */

import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-cmdroute-"));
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
const work = path.join(tmp, "work");
fs.mkdirSync(work, { recursive: true });

const HOST = "agent.example.com";
const MAC = "m_00000000000a";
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
const chat = async (tmux: string) => ({
  ...(await owner()),
  "x-agentos-origin": "agent",
  "x-agentos-actor": tmux,
});
const script = { host: "127.0.0.1:3011" };
const linked = async () => ({
  ...(await chat("claude-s1")),
  "x-agentos-from-machine": MAC,
});

type Route = Record<
  string,
  (r: Request, c?: { params: Promise<{ id: string }> }) => Promise<Response>
>;
let list: Route;
let one: Route;
let log: Route;
let targets: Route;
let settings: Route;
let machine: Route;
let machines: Route;
let setFlags: (f: Record<string, boolean>) => void;

before(async () => {
  const flags = await import("../../lib/flags");
  setFlags = flags.setFlags as typeof setFlags;
  (globalThis as unknown as Record<string, unknown>).__agentosLinkHub = {
    presence: (id: string) => (online.has(id) ? "online" : "offline"),
    hasCap: (id: string) => (online.has(id) ? true : null),
    tellAgents: () => {},
    tellUp: () => {},
    heldBack: () => null,
    identityOf: () => null,
  };
  list = (await import("../../app/api/commands/route")) as unknown as Route;
  one = (await import("../../app/api/commands/[id]/route")) as unknown as Route;
  log =
    (await import("../../app/api/commands/[id]/log/route")) as unknown as Route;
  targets =
    (await import("../../app/api/commands/targets/route")) as unknown as Route;
  settings =
    (await import("../../app/api/commands/settings/route")) as unknown as Route;
  machine =
    (await import("../../app/api/machines/[id]/route")) as unknown as Route;
  machines = (await import("../../app/api/machines/route")) as unknown as Route;
  const db = (await import("../../lib/db")).getDb();
  db.prepare(
    `INSERT INTO machines (id, name, public_key, status, created_at, agents) VALUES (?, 'Mac Studio', 'k', 'approved', 1, 0)`
  ).run(MAC);
  db.prepare(
    `INSERT INTO projects (id, name, working_directory) VALUES ('p1', 'proj', ?)`
  ).run(work);
  for (const id of ["s1", "s2"]) {
    db.prepare(
      `INSERT INTO sessions (id, name, project_id, working_directory, tmux_name) VALUES (?, ?, 'p1', ?, ?)`
    ).run(id, `Chat ${id}`, work, `claude-${id}`);
  }
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
      { cwd: work }
    );
  git("init", "-q");
  fs.writeFileSync(path.join(work, "a.txt"), "one\n");
  git("add", "a.txt");
  git("commit", "-qm", "one");
});

after(() => {
  const s = (
    globalThis as unknown as Record<string, { timer?: NodeJS.Timeout | null }>
  ).__agentosCommands;
  if (s?.timer) clearInterval(s.timer);
});

const req = (
  url: string,
  headers: Record<string, string>,
  method = "GET",
  body?: unknown
) =>
  new Request(`https://${HOST}${url}`, {
    method,
    headers: { ...headers, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

test("with Labs' Runs off, nothing is there", async () => {
  setFlags({ runs: false, machines: true });
  const who = await owner();
  assert.equal((await list.GET(req("/api/commands", who))).status, 404);
  assert.equal(
    (
      await list.POST(
        req("/api/commands", await chat("claude-s1"), "POST", {
          machine: "hub",
          command: "echo",
        })
      )
    ).status,
    404
  );
  assert.equal(
    (
      await one.GET(
        req("/api/commands/cmd_000000000001", who),
        ctx("cmd_000000000001")
      )
    ).status,
    404
  );
  assert.equal(
    (await log.GET(req("/api/commands/x/log", who), ctx("x"))).status,
    404
  );
  assert.equal(
    (await targets.GET(req("/api/commands/targets", who))).status,
    404
  );
  assert.equal(
    (
      await settings.PUT(
        req("/api/commands/settings", who, "PUT", { here: true })
      )
    ).status,
    404
  );
  // The machine switch too, and the list says nothing of it
  const patch = await machine.PATCH(
    req(`/api/machines/${MAC}`, who, "PATCH", { commands: true }),
    ctx(MAC)
  );
  assert.equal(patch.status, 404);
  assert.equal(
    ((await patch.json()) as { error: string }).error,
    "Runs are off. Turn them on in Labs."
  );
  const all = (await (
    await machines.GET(req("/api/machines", who))
  ).json()) as {
    commandsHere?: boolean;
    machines: Record<string, unknown>[];
  };
  assert.equal("commandsHere" in all, false);
  assert.equal("commands" in all.machines[0], false);
  // A PATCH without commands is as before
  const agentsOnly = (await (
    await machine.PATCH(
      req(`/api/machines/${MAC}`, who, "PATCH", { name: "Mac Studio" }),
      ctx(MAC)
    )
  ).json()) as Record<string, unknown>;
  assert.equal("commands" in agentsOnly, false);
  assert.equal("cancelled" in agentsOnly, false);
});

test("who may turn the switches", async () => {
  setFlags({ runs: true, machines: true });
  // Only the user's page, with fresh proof
  for (const headers of [await chat("claude-s1"), script, await linked()]) {
    const res = await settings.PUT(
      req("/api/commands/settings", headers, "PUT", { here: true })
    );
    assert.equal(res.status, 403);
    assert.equal(
      (await settings.GET(req("/api/commands/settings", headers))).status,
      403
    );
  }
  const who = await owner();
  assert.deepEqual(
    await (await settings.GET(req("/api/commands/settings", who))).json(),
    { here: false }
  );
  // The machine's: needs agents on first
  const no = await machine.PATCH(
    req(`/api/machines/${MAC}`, who, "PATCH", { commands: true }),
    ctx(MAC)
  );
  assert.equal(no.status, 409);
  for (const headers of [await chat("claude-s1"), script]) {
    const res = await machine.PATCH(
      req(`/api/machines/${MAC}`, headers, "PATCH", { commands: true }),
      ctx(MAC)
    );
    assert.equal(res.status, 403);
  }
  const on = await machine.PATCH(
    req(`/api/machines/${MAC}`, who, "PATCH", { agents: true, commands: true }),
    ctx(MAC)
  );
  assert.equal(on.status, 200);
  const body = (await on.json()) as { commands: boolean; cancelled: number };
  assert.equal(body.commands, true);
  assert.equal(body.cancelled, 0);
  online.add(MAC);
  const all = (await (
    await machines.GET(req("/api/machines", who))
  ).json()) as {
    commandsHere: boolean;
    machines: { commands: boolean; commandsReady: boolean | null }[];
  };
  assert.equal(all.commandsHere, false);
  assert.equal(all.machines[0].commands, true);
  assert.equal(all.machines[0].commandsReady, true);
  // Agents off takes commands with it
  await machine.PATCH(
    req(`/api/machines/${MAC}`, who, "PATCH", { agents: false }),
    ctx(MAC)
  );
  const after = (await (
    await machines.GET(req("/api/machines", who))
  ).json()) as {
    machines: { commands: boolean }[];
  };
  assert.equal(after.machines[0].commands, false);
  online.delete(MAC);
});

test("a chat runs one here, sees only its own, and never the raw log", async () => {
  const s1 = await chat("claude-s1");
  // The switch is off: refused
  const off = await list.POST(
    req("/api/commands", s1, "POST", {
      machine: "this server",
      command: "echo hi",
    })
  );
  assert.equal(off.status, 409);
  assert.match(
    ((await off.json()) as { error: string }).error,
    /can't run commands on/
  );
  // Scripts and linked sessions can't at all
  for (const headers of [script, await linked()]) {
    const res = await list.POST(
      req("/api/commands", headers, "POST", { machine: "hub", command: "echo" })
    );
    assert.equal(res.status, 403);
  }
  const who = await owner();
  await settings.PUT(req("/api/commands/settings", who, "PUT", { here: true }));
  // A chat can't pick whose code: its own, always
  const res = await list.POST(
    req("/api/commands", s1, "POST", {
      machine: "this server",
      command: "cat a.txt; printf '\\033[31mred\\033[0m\\n'",
      title: "Read it",
      code: { project: "p1" },
    })
  );
  assert.equal(res.status, 200);
  const { command } = (await res.json()) as {
    command: {
      id: string;
      via: string;
      codeFrom: { kind: string; id: string };
    };
  };
  assert.equal(command.via, "chat");
  assert.deepEqual(command.codeFrom.kind, "session");
  assert.equal(command.codeFrom.id, "s1");
  const got = (await (
    await one.GET(
      req(`/api/commands/${command.id}?wait=30&tail=20`, s1),
      ctx(command.id)
    )
  ).json()) as {
    command: { state: string; log: { final: boolean } };
    text: string;
    tail: { lines: string[] };
    live?: unknown;
  };
  assert.equal(got.command.state, "done");
  assert.equal(got.command.log.final, true);
  assert.match(got.text, /^Finished in/);
  // Plain text: the colour codes are gone
  assert.deepEqual(got.tail.lines, ["one", "red"]);
  assert.equal("live" in got, false);
  // Another chat: not there
  const s2 = await chat("claude-s2");
  assert.equal(
    (await one.GET(req(`/api/commands/${command.id}`, s2), ctx(command.id)))
      .status,
    404
  );
  assert.equal(
    (
      await one.DELETE(
        req(`/api/commands/${command.id}`, s2, "DELETE"),
        ctx(command.id)
      )
    ).status,
    403
  );
  const theirs = (await (await list.GET(req("/api/commands", s2))).json()) as {
    commands: unknown[];
  };
  assert.equal(theirs.commands.length, 0);
  // The raw log: the user's page only, as an attachment
  assert.equal(
    (await log.GET(req(`/api/commands/${command.id}/log`, s1), ctx(command.id)))
      .status,
    403
  );
  const raw = await log.GET(
    req(`/api/commands/${command.id}/log?from=0`, who),
    ctx(command.id)
  );
  assert.equal(raw.status, 200);
  assert.equal(raw.headers.get("content-type"), "application/octet-stream");
  assert.equal(raw.headers.get("x-content-type-options"), "nosniff");
  assert.match(raw.headers.get("content-disposition") ?? "", /^attachment/);
  assert.match(raw.headers.get("content-security-policy") ?? "", /sandbox/);
  assert.equal(raw.headers.get("x-log-final"), "1");
  assert.equal(await raw.text(), "one\n\u001b[31mred\u001b[0m\n");
  const past = await log.GET(
    req(`/api/commands/${command.id}/log?from=999`, who),
    ctx(command.id)
  );
  assert.equal(past.status, 416);
  const bad = await log.GET(
    req(`/api/commands/${command.id}/log?from=-1`, who),
    ctx(command.id)
  );
  assert.equal(bad.status, 400);
  // The user sees it, with the live tail field, and runs it again
  const mine = (await (
    await one.GET(req(`/api/commands/${command.id}`, who), ctx(command.id))
  ).json()) as { live: unknown };
  assert.equal(mine.live, null);
  const again = await list.POST(
    req("/api/commands", who, "POST", { again: command.id })
  );
  assert.equal(again.status, 200);
  const second = (
    (await again.json()) as { command: { id: string; via: string } }
  ).command;
  assert.equal(second.via, "again");
  // A chat can't use again
  const chatAgain = await list.POST(
    req("/api/commands", s1, "POST", { again: command.id })
  );
  assert.equal(chatAgain.status, 400);
  await one.GET(req(`/api/commands/${second.id}?wait=30`, who), ctx(second.id));
});

test("the switch off cancels what runs here", async () => {
  const who = await owner();
  const s1 = await chat("claude-s1");
  const res = await list.POST(
    req("/api/commands", s1, "POST", { machine: "hub", command: "sleep 30" })
  );
  const { command } = (await res.json()) as { command: { id: string } };
  const { waitForCommand } = await import("../../lib/commands/hub");
  for (let i = 0; i < 100; i++) {
    const run = await waitForCommand(command.id, 0);
    if (run?.state === "running") break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const off = (await (
    await settings.PUT(
      req("/api/commands/settings", who, "PUT", { here: false })
    )
  ).json()) as { here: boolean; cancelled: number };
  assert.deepEqual(off, { here: false, cancelled: 1 });
  const got = (await (
    await one.GET(
      req(`/api/commands/${command.id}?wait=20`, s1),
      ctx(command.id)
    )
  ).json()) as { command: { state: string; endReason: string }; text: string };
  assert.equal(got.command.state, "stopped");
  assert.equal(got.command.endReason, "switch_off");
  assert.match(got.text, /Cancelled when commands were turned off/);
  // The places and whose code: the user's form only, never a chat's
  assert.equal(
    (await targets.GET(req("/api/commands/targets", s1))).status,
    403
  );
  const t = (await (
    await targets.GET(req("/api/commands/targets", who))
  ).json()) as {
    targets: { id: string; on: boolean }[];
    code: { sessions: { id: string }[]; projects: { id: string }[] };
  };
  assert.deepEqual(t.code.sessions.map((x) => x.id).sort(), ["s1", "s2"]);
  assert.deepEqual(
    t.code.projects.map((x) => x.id),
    ["p1"]
  );
  assert.deepEqual(
    t.targets.map((x) => [x.id, x.on]),
    [
      ["hub", false],
      [MAC, false],
    ]
  );
});

test("forgetting a machine stops its command runs first", async () => {
  const M2 = "m_00000000000c";
  const db = (await import("../../lib/db")).getDb();
  db.prepare(
    `INSERT INTO machines (id, name, public_key, status, created_at, agents, commands) VALUES (?, 'Spare Mac', 'k2', 'approved', 1, 1, 1)`
  ).run(M2);
  const { insertJob, jobRow } = await import("../../lib/jobs/store");
  const id = "cmd_0000000f0001";
  insertJob({
    id,
    role: "sent",
    kind: "command",
    machine_id: M2,
    title: "long",
    task: "",
    command: "sleep 300",
    state: "running",
    via: "user" as never,
  });
  const hubLink = (
    globalThis as unknown as Record<string, Record<string, unknown>>
  ).__agentosLinkHub;
  const order: string[] = [];
  hubLink.remove = (mid: string) => {
    order.push(`remove ${jobRow(id, "sent")!.state}`);
    db.prepare(`DELETE FROM machines WHERE id = ?`).run(mid);
    return true;
  };
  // Not a chat's to do
  const chatTry = await machine.DELETE(
    req(`/api/machines/${M2}`, await chat("claude-s1"), "DELETE"),
    ctx(M2)
  );
  assert.equal(chatTry.status, 403);
  assert.equal(jobRow(id, "sent")!.state, "running");
  const res = await machine.DELETE(
    req(`/api/machines/${M2}`, await owner(), "DELETE"),
    ctx(M2)
  );
  assert.equal(res.status, 200);
  assert.deepEqual(order, ["remove stopped"]);
  assert.equal(jobRow(id, "sent")!.end_reason, "switch_off");
});

test("a keep list is checked when the run is asked for", async () => {
  setFlags({ runs: true, machines: true });
  const who = await owner();
  for (const keep of [
    ["../x"],
    ["/etc"],
    [".git"],
    ["a", "b", "c", "d", "e", "f"],
    "x",
  ]) {
    const res = await list.POST(
      req("/api/commands", who, "POST", {
        machine: "hub",
        command: "true",
        code: { session: "s1" },
        keep,
      })
    );
    assert.equal(res.status, 400, JSON.stringify(keep));
  }
});
