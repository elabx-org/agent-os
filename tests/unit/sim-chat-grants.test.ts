/**
 * Which simulator a chat may use (lib/sim/chat-grants.ts on the hub and
 * lib/sim/chat-temp.ts on the Mac): a chat's first call asks the owner and
 * is refused; the owner's three answers; a granted chat touches only its
 * simulator; and a temporary simulator is deleted on every way a grant
 * ends (Stop, the chat's end, idle, chats off, the server's start), with
 * the Mac's side driven by the fake simctl.
 */
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { createSchema } from "../../lib/db/schema";
import { runMigrations } from "../../lib/db/migrations";
import {
  answerAsk,
  asksView,
  endMachineGrants,
  gateCall,
  pendingAsks,
  resetGrants,
  revokeGrant,
  sweepGrants,
  wantWords,
  type GrantDeps,
} from "../../lib/sim/chat-grants";
import {
  chatSimName,
  chatSimTypes,
  deleteChatSim,
  makeChatSim,
  readChatSims,
  type ChatTempDeps,
} from "../../lib/sim/chat-temp";
import {
  ASK_NOT_NOW_MS,
  TEMP_IDLE_MS,
  type ChatOp,
} from "../../lib/sim/chat-types";
import { hubChatCall, resetChatHub } from "../../lib/sim/chat-hub";
import { CHAT_SIM_NAME, fakeSimctl, type Simctl } from "../../lib/sim/simctl";
import type { FakeSim } from "../../lib/sim/platform";

const MAC = "m_0123456789ab";
const OWNER_UDID = "A27E077A-EB5C-4588-99A7-0567DA63FCEB";
const OTHER_UDID = "B27E077A-EB5C-4588-99A7-0567DA63FCEB";

function freshDb() {
  const db = new Database(":memory:");
  createSchema(db);
  runMigrations(db);
  return db;
}

/** The Mac: a temp folder for its record and the fake simctl */
function mac() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-chatsim-"));
  const still = path.join(dir, "still.png");
  fs.writeFileSync(still, "x");
  const fake: FakeSim = {
    name: "Mac Studio",
    devices: [
      {
        udid: OWNER_UDID,
        name: "iPhone Air",
        runtime: "iOS 27.1",
        state: "Booted",
      },
      {
        udid: OTHER_UDID,
        name: "iPad Air",
        runtime: "iOS 27.1",
        state: "Shutdown",
      },
    ],
    helper: ["/x"],
    still,
    deviceTypes: ["iPhone Air", "iPhone Duo"],
  };
  const simctl = fakeSimctl(fake, 5);
  const stopped: string[] = [];
  const temp: ChatTempDeps = {
    dir,
    simctl,
    now: () => Date.now(),
    stop: async (d) => {
      stopped.push(d.udid);
      return (await simctl.shutdown(d.udid)).code === 0;
    },
  };
  return { dir, fake, simctl, temp, stopped };
}

type Mac = ReturnType<typeof mac>;

/** The hub's deps, with the Mac's inbox route played by chat-temp itself */
function hub(m: Mac, o: Partial<GrantDeps> = {}) {
  const db = freshDb();
  let t = 1_000_000;
  const sessions = new Map<string, string>([
    ["s_toolbar", "Toolbar fix"],
    ["s_login", "Login screen"],
  ]);
  const machine = { name: "Mac Studio", online: true, temp: true };
  const macCalls: { op: string; body: Record<string, unknown> }[] = [];
  const ended: string[] = [];
  const deps: GrantDeps = {
    db,
    now: () => t,
    sessionName: (id) => sessions.get(id) ?? null,
    machine: (id) => (id === MAC ? machine : null),
    macTemp: async (_id, op, body) => {
      macCalls.push({ op, body });
      if (op === "create") {
        const r = await makeChatSim(
          {
            session: body.session as string,
            type: body.type as string,
            name: body.name as string,
          },
          m.temp
        );
        return r.ok
          ? {
              status: 200,
              json: {
                ok: true,
                udid: r.rec.udid,
                name: r.rec.name,
                device: r.rec.device,
                runtime: r.rec.runtime,
              },
            }
          : {
              status: r.code === "create_failed" ? 502 : 409,
              json: { code: r.code },
            };
      }
      const gone = await deleteChatSim(
        body as { udid?: string; name?: string },
        m.temp
      );
      return gone
        ? { status: 200, json: { ok: true } }
        : { status: 502, json: { code: "delete_failed" } };
    },
    onEnded: (s) => ended.push(s),
    ...o,
  };
  return {
    deps,
    db,
    sessions,
    machine,
    macCalls,
    ended,
    tick: (ms: number) => (t += ms),
  };
}

const call = (
  session: string,
  op: ChatOp,
  named = ""
): Parameters<typeof gateCall>[0] => ({
  session,
  title: session === "s_toolbar" ? "Toolbar fix" : "Login screen",
  machineId: MAC,
  machineName: "Mac Studio",
  op,
  named,
});

beforeEach(() => {
  resetGrants();
  resetChatHub();
});

test("wantWords: what the chat wants, in plain words", () => {
  assert.equal(wantWords(["list"]), "use a simulator");
  assert.equal(
    wantWords(["screenshot"]),
    "use a simulator to take screenshots"
  );
  assert.equal(
    wantWords(["tap", "screenshot", "type"]),
    "use a simulator to take screenshots and tap and type"
  );
  assert.equal(
    wantWords(["install", "rotate", "tap"]),
    "use a simulator to tap and type, install and open its app and fold and turn it"
  );
});

test("first call: refused with ask_owner, one ask for the owner, later calls add to it", () => {
  const h = hub(mac());
  const r = gateCall(call("s_toolbar", "screenshot", "iPhone Air"), h.deps);
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.status, 409);
  assert.equal(r.body.code, "ask_owner");
  assert.match(String(r.body.error), /hasn't said which simulator/);
  assert.match(String(r.body.error), /Never pick a simulator yourself/);
  let asks = pendingAsks(1_000_000);
  assert.equal(asks.length, 1);
  assert.equal(asks[0].title, "Toolbar fix");
  assert.equal(asks[0].named, "iPhone Air");
  assert.equal(asks[0].want, "use a simulator to take screenshots");
  const again = gateCall(call("s_toolbar", "tap"), h.deps);
  assert.equal(!again.ok && again.body.code, "ask_owner");
  assert.match(String(!again.ok && again.body.error), /hasn't answered yet/);
  asks = pendingAsks(1_000_000);
  assert.equal(asks.length, 1, "still one ask");
  assert.equal(
    asks[0].want,
    "use a simulator to take screenshots and tap and type"
  );
  // The owner sees it; the chat that named a device never got it
  const view = asksView(h.deps, [MAC]);
  assert.equal(view.asks.length, 1);
  assert.equal(view.grants.length, 0);
  assert.deepEqual(asksView(h.deps, []).asks, [], "only Macs that allow chats");
  // An ask nobody answers goes after an hour
  assert.equal(pendingAsks(1_000_000 + 3600_000).length, 0);
});

test("Not now: refused for 10 minutes, then the chat may ask again", async () => {
  const h = hub(mac());
  gateCall(call("s_toolbar", "list"), h.deps);
  const ask = pendingAsks(1_000_000)[0];
  const a = await answerAsk({ ask: ask.id, choice: "no" }, h.deps);
  assert.equal(a.status, 200);
  assert.equal(pendingAsks(1_000_000).length, 0);
  const r = gateCall(call("s_toolbar", "screenshot"), h.deps);
  assert.equal(!r.ok && r.status, 403);
  assert.equal(!r.ok && r.body.code, "owner_said_no");
  assert.match(String(!r.ok && r.body.error), /said not now.*10 minutes/);
  assert.equal(pendingAsks(1_000_000).length, 0, "no new ask while refused");
  h.tick(ASK_NOT_NOW_MS);
  const later = gateCall(call("s_toolbar", "screenshot"), h.deps);
  assert.equal(!later.ok && later.body.code, "ask_owner");
  assert.equal(pendingAsks(1_000_000 + ASK_NOT_NOW_MS).length, 1);
});

test("One of mine: only that simulator, only for that chat", async () => {
  const h = hub(mac());
  gateCall(call("s_toolbar", "screenshot"), h.deps);
  const ask = pendingAsks(1_000_000)[0];
  const bad = await answerAsk(
    { ask: ask.id, choice: "device", udid: "nope", name: "iPhone Air" },
    h.deps
  );
  assert.equal(bad.status, 400);
  const a = await answerAsk(
    { ask: ask.id, choice: "device", udid: OWNER_UDID, name: "iPhone Air" },
    h.deps
  );
  assert.equal(a.status, 200);
  // By its name, its id, or none at all
  for (const named of ["iPhone Air", "iphone air", OWNER_UDID, ""]) {
    const r = gateCall(call("s_toolbar", "tap", named), h.deps);
    assert.deepEqual(r, { ok: true, udid: OWNER_UDID, name: "iPhone Air" });
  }
  // Any other: refused, and told which one it may use
  const other = gateCall(call("s_toolbar", "tap", "iPad Air"), h.deps);
  assert.equal(!other.ok && other.status, 403);
  assert.equal(!other.ok && other.body.code, "not_granted");
  assert.match(String(!other.ok && other.body.error), /only "iPhone Air"/);
  // Another chat has no grant: it asks for itself
  const login = gateCall(call("s_login", "tap", "iPhone Air"), h.deps);
  assert.equal(!login.ok && login.body.code, "ask_owner");
  const view = asksView(h.deps);
  assert.equal(view.grants.length, 1);
  assert.equal(view.grants[0].kind, "device");
  assert.equal(view.grants[0].title, "Toolbar fix");
  // Stop: gone at once, and the chat waits before asking again; the
  // owner's own simulator is never touched
  const stop = await revokeGrant("s_toolbar", MAC, h.deps);
  assert.equal(stop.status, 200);
  assert.equal(asksView(h.deps).grants.length, 0);
  assert.deepEqual(
    h.macCalls,
    [],
    "nothing asked of the Mac for one of theirs"
  );
  const after = gateCall(call("s_toolbar", "tap"), h.deps);
  assert.equal(!after.ok && after.body.code, "owner_said_no");
  assert.match(
    String(!after.ok && after.body.error),
    /stopped this chat's use/
  );
});

test("A temporary simulator: made on the Mac, granted, deleted on Stop", async () => {
  const m = mac();
  const h = hub(m);
  gateCall(call("s_toolbar", "screenshot"), h.deps);
  const ask = pendingAsks(1_000_000)[0];
  const a = await answerAsk(
    { ask: ask.id, choice: "temp", type: "iPhone Duo" },
    h.deps
  );
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const sim = a.body.simulator as { name: string; id: string; type: string };
  assert.match(sim.name, CHAT_SIM_NAME);
  assert.equal(sim.type, "iPhone Duo");
  // Made, not started, and recorded on the Mac
  const made = (await m.simctl.list()).find((d) => d.udid === sim.id);
  assert.equal(made?.state, "shutdown");
  assert.equal(readChatSims(m.dir)[0].udid, sim.id);
  assert.equal(readChatSims(m.dir)[0].session, "s_toolbar");
  const r = gateCall(call("s_toolbar", "tap", sim.name), h.deps);
  assert.deepEqual(r, { ok: true, udid: sim.id, name: sim.name });
  const own = gateCall(call("s_toolbar", "tap", "iPhone Air"), h.deps);
  assert.equal(!own.ok && own.body.code, "not_granted", "never the owner's");
  // Booted by the chat, then stopped by the owner: shut down and deleted
  await m.simctl.boot(sim.id);
  const stop = await revokeGrant("s_toolbar", MAC, h.deps);
  assert.deepEqual(stop.body, { ok: true, deleted: true });
  assert.ok(m.stopped.includes(sim.id));
  assert.equal(
    (await m.simctl.list()).find((d) => d.udid === sim.id),
    undefined
  );
  assert.equal(readChatSims(m.dir).length, 0);
  assert.equal(asksView(h.deps).grants.length, 0);
  assert.deepEqual(h.ended, ["s_toolbar"]);
  // The owner's own simulators are all still there
  assert.equal((await m.simctl.list()).length, 2);
});

test("A temporary simulator of a type the Mac hasn't: the ask comes back", async () => {
  const h = hub(mac());
  gateCall(call("s_toolbar", "screenshot"), h.deps);
  const ask = pendingAsks(1_000_000)[0];
  const a = await answerAsk(
    { ask: ask.id, choice: "temp", type: "iPhone 3G" },
    h.deps
  );
  assert.equal(a.status, 502);
  assert.match(String(a.body.error), /has no iPhone 3G simulator/);
  assert.equal(pendingAsks(1_000_000).length, 1, "asked again");
  assert.equal(asksView(h.deps).grants.length, 0);
  // An older Mac, or one that is away: not even tried
  h.machine.temp = false;
  const old = await answerAsk(
    { ask: ask.id, choice: "temp", type: "iPhone Duo" },
    h.deps
  );
  assert.equal(old.body.code, "old_mac");
  h.machine.temp = true;
  h.machine.online = false;
  const away = await answerAsk(
    { ask: ask.id, choice: "temp", type: "iPhone Duo" },
    h.deps
  );
  assert.equal(away.body.code, "offline");
});

test("While it is being made, the chat is told to wait", async () => {
  const m = mac();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const base = hub(m);
  const h = hub(m, {
    macTemp: async (id, op, body) => {
      await gate;
      return base.deps.macTemp(id, op, body);
    },
  });
  gateCall(call("s_toolbar", "screenshot"), h.deps);
  const ask = pendingAsks(1_000_000)[0];
  const answering = answerAsk(
    { ask: ask.id, choice: "temp", type: "iPhone Air" },
    h.deps
  );
  const r = gateCall(call("s_toolbar", "screenshot"), h.deps);
  assert.equal(!r.ok && r.body.code, "making");
  assert.equal(asksView(h.deps).grants[0].state, "making");
  release();
  assert.equal((await answering).status, 200);
  assert.equal(gateCall(call("s_toolbar", "screenshot"), h.deps).ok, true);
});

test("Cleanup: the chat's end, idle, chats off, and the server's start", async () => {
  const m = mac();
  const h = hub(m);
  const grantTemp = async (session: string) => {
    gateCall(call(session, "screenshot"), h.deps);
    const ask = pendingAsks(h.deps.now()).find((a) => a.session === session)!;
    const a = await answerAsk(
      { ask: ask.id, choice: "temp", type: "iPhone Air" },
      h.deps
    );
    assert.equal(a.status, 200);
    return (a.body.simulator as { id: string }).id;
  };
  const exists = async (udid: string) =>
    (await m.simctl.list()).some((d) => d.udid === udid);

  // The chat ends: its simulator goes at the next sweep
  const one = await grantTemp("s_toolbar");
  assert.equal(await sweepGrants(h.deps), 0, "nothing to do yet");
  h.sessions.delete("s_toolbar");
  assert.equal(await sweepGrants(h.deps), 1);
  assert.equal(await exists(one), false);

  // Idle: 30 minutes unused
  const two = await grantTemp("s_login");
  h.tick(TEMP_IDLE_MS - 60_000);
  gateCall(call("s_login", "tap"), h.deps); // used: the clock starts again
  h.tick(TEMP_IDLE_MS - 60_000);
  assert.equal(await sweepGrants(h.deps), 0);
  h.tick(60_000);
  assert.equal(await sweepGrants(h.deps), 1);
  assert.equal(await exists(two), false);
  const idle = gateCall(call("s_login", "tap"), h.deps);
  assert.equal(
    !idle.ok && idle.body.code,
    "ask_owner",
    "asks again after idle"
  );

  // The Mac is away when it ends: kept as 'ending', deleted once it is back
  resetGrants();
  const three = await grantTemp("s_login");
  h.machine.online = false;
  h.sessions.delete("s_login");
  assert.equal(await sweepGrants(h.deps), 0);
  assert.equal(asksView(h.deps).grants[0].state, "ending");
  assert.equal(await exists(three), true);
  h.machine.online = true;
  assert.equal(await sweepGrants(h.deps), 1);
  assert.equal(await exists(three), false);

  // Chats turned off for the Mac: every grant there ends
  h.sessions.set("s_login", "Login screen");
  resetGrants();
  const four = await grantTemp("s_login");
  await endMachineGrants(MAC, h.deps);
  assert.equal(await exists(four), false);
  assert.equal(asksView(h.deps).grants.length, 0);

  // A crash: the server starts again with a temporary one still recorded
  resetGrants();
  const five = await grantTemp("s_login");
  h.tick(1000);
  assert.equal(await sweepGrants(h.deps, h.deps.now()), 1);
  assert.equal(await exists(five), false);
  assert.equal(readChatSims(m.dir).length, 0);
  assert.equal((await m.simctl.list()).length, 2, "the owner's two remain");
});

test("A create whose answer was lost: found by its name and deleted", async () => {
  const m = mac();
  const base = hub(m);
  const h = hub(m, {
    macTemp: async (id, op, body) => {
      const r = await base.deps.macTemp(id, op, body);
      if (op === "create") throw new Error("the link dropped");
      return r;
    },
  });
  gateCall(call("s_toolbar", "screenshot"), h.deps);
  const ask = pendingAsks(1_000_000)[0];
  const a = await answerAsk(
    { ask: ask.id, choice: "temp", type: "iPhone Air" },
    h.deps
  );
  assert.equal(a.status, 502);
  // Made on the Mac, but the hub never heard: deleted by its name at once
  assert.equal(readChatSims(m.dir).length, 0);
  assert.equal((await m.simctl.list()).length, 2);
  assert.equal(asksView(h.deps).grants.length, 0);
  assert.equal(pendingAsks(1_000_000).length, 1, "the owner may choose again");
});

test("Mac side: only what its record holds is ever deleted", async () => {
  const m = mac();
  // Not in the record: the owner's simulator is never touched
  assert.equal(await deleteChatSim({ udid: OWNER_UDID }, m.temp), true);
  assert.equal((await m.simctl.list()).length, 2);
  const r = await makeChatSim({ session: "s_x", type: "iphone duo" }, m.temp);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.rec.device, "iPhone Duo");
  // The hub asks again with the same name: the same one, not a second
  const again = await makeChatSim(
    { session: "s_x", type: "iPhone Duo", name: r.rec.name },
    m.temp
  );
  assert.ok(again.ok && again.rec.udid === r.rec.udid);
  assert.equal((await m.simctl.list()).length, 3);
  assert.deepEqual(
    await makeChatSim({ session: "s_x", type: "iPhone 3G" }, m.temp),
    { ok: false, code: "no_type" }
  );
  assert.equal(await deleteChatSim({ name: r.rec.name }, m.temp), true);
  assert.equal((await m.simctl.list()).length, 2);
  assert.deepEqual(await chatSimTypes(m.simctl), ["iPhone Air", "iPhone Duo"]);
  assert.match(chatSimName(), CHAT_SIM_NAME);
  // A simctl without create: no simulator can be made
  const bare = { ...m.simctl, create: undefined } as Simctl;
  assert.deepEqual(
    await makeChatSim(
      { session: "s_x", type: "iPhone Air" },
      { ...m.temp, simctl: bare }
    ),
    { ok: false, code: "no_sim" }
  );
});

test("hub call: the gate comes after the switches, and a list shows only the grant", async () => {
  const m = mac();
  const h = hub(m);
  const sent: Record<string, unknown>[] = [];
  const chatDeps = {
    now: () => 1_000_000,
    hubName: () => "Unraid",
    sessionName: () => "Toolbar fix",
    findMachine: (w: string) =>
      w === "Mac Studio"
        ? { id: MAC, name: "Mac Studio", agents: 1, commands: 1 }
        : null,
    presence: () => "online",
    hasCap: () => true,
    commandsOn: () => true,
    chatsAllowed: () => true,
    run: () => null,
    gate: (c: Parameters<typeof gateCall>[0]) => gateCall(c, h.deps),
    call: async (_m: string, op: string, body: Buffer) => {
      sent.push(JSON.parse(body.toString()));
      if (op === "list")
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: Buffer.from(
            JSON.stringify({
              most: 2,
              running: 1,
              simulators: [OWNER_UDID, OTHER_UDID].map((udid, i) => ({
                udid,
                name: i ? "iPad Air" : "iPhone Air",
                system: "iOS 27.1",
                running: !i,
                startedByAgentOS: false,
                ownerWatching: false,
                usedBy: null,
              })),
            })
          ),
        };
      return {
        status: 200,
        headers: { "content-type": "application/json" },
        body: Buffer.from(
          JSON.stringify({
            ok: true,
            device: { udid: OWNER_UDID, name: "iPhone Air" },
          })
        ),
      };
    },
  };
  // Chats off: refused as before, and nobody is asked
  const off = await hubChatCall(
    "s_toolbar",
    { op: "list", machine: "Mac Studio" },
    { ...chatDeps, chatsAllowed: () => false }
  );
  assert.equal(off.body.code, "chats_off");
  assert.equal(pendingAsks(1_000_000).length, 0);
  // No answer yet: nothing goes down the link
  const first = await hubChatCall(
    "s_toolbar",
    { op: "tap", machine: "Mac Studio", device: "iPhone Air", x: 1, y: 1 },
    chatDeps
  );
  assert.equal(first.status, 409);
  assert.equal(first.body.code, "ask_owner");
  assert.equal(sent.length, 0);
  const ask = pendingAsks(1_000_000)[0];
  await answerAsk(
    { ask: ask.id, choice: "device", udid: OWNER_UDID, name: "iPhone Air" },
    h.deps
  );
  const list = await hubChatCall(
    "s_toolbar",
    { op: "list", machine: "Mac Studio" },
    chatDeps
  );
  const sims = list.body.simulators as { id: string }[];
  assert.deepEqual(
    sims.map((s) => s.id),
    [OWNER_UDID]
  );
  const tap = await hubChatCall(
    "s_toolbar",
    { op: "tap", machine: "Mac Studio", device: "iPhone Air", x: 1, y: 1 },
    chatDeps
  );
  assert.equal(tap.status, 200);
  assert.equal(sent[sent.length - 1].device, OWNER_UDID, "by its UDID");
  const other = await hubChatCall(
    "s_toolbar",
    { op: "tap", machine: "Mac Studio", device: "iPad Air", x: 1, y: 1 },
    chatDeps
  );
  assert.equal(other.status, 403);
  assert.equal(other.body.code, "not_granted");
  assert.equal(sent.length, 2, "the refused one never went down the link");
});

test("the chat's tools say to wait for the owner and never pick a simulator", () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), "scripts", "agentos-mcp.mjs"),
    "utf8"
  );
  const rule = source.slice(
    source.indexOf("const SIM_RULE"),
    source.indexOf('";', source.indexOf("const SIM_RULE"))
  );
  assert.match(rule, /ask_owner/);
  assert.match(
    rule,
    /a temporary simulator made for this chat, one of theirs, or not now/
  );
  assert.match(rule, /never pick or name another/);
  assert.match(rule, /Then wait/);
});

test("the sign: a chat waiting for the owner comes first", async () => {
  const view = await import("../../lib/sim/client/chat-view");
  assert.deepEqual(view.parseSignAsks({ asks: [{ session: "s1" }] }), []);
  const asks = view.parseSignAsks({
    asks: [
      { session: "s1", title: "Toolbar fix", machineId: MAC },
      { session: "bad id", title: "x", machineId: MAC },
    ],
  });
  assert.equal(asks.length, 1);
  const one = view.askSignWords(asks)!;
  assert.equal(one.line, "Toolbar fix asks which simulator it may use");
  assert.deepEqual(one.open, { machineId: MAC });
  const two = view.askSignWords([...asks, { ...asks[0], session: "s2" }])!;
  assert.equal(two.line, "2 chats ask which simulator they may use");
  assert.equal(view.askSignWords([]), null);
});
