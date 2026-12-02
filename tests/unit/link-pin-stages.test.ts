/**
 * Staged hub pins (lib/link/hub-pin.ts): a machine first remembers its
 * hub's identity and still answers a hub build with no identity (a
 * rollback); it insists on it only once the hub that just proved it says
 * so inside the sealed link, after the hub key's soak period
 * (lib/link/hub-identity.ts). Every pairing of builds, and the ways
 * someone in between might try to make a machine insist or not.
 */

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import {
  PIN_SOAK_MS,
  enforceFrom,
  loadHubIdentity,
  pinSoakMs,
} from "../../lib/link/hub-identity";
import {
  HUB_PIN_UNREADABLE,
  HUB_UNPROVEN,
  HUB_UNRECOGNISED,
  enforceHubPin,
  hubRefusalText,
  hubsReason,
  readHubPin,
  writeHubPin,
} from "../../lib/link/hub-pin";
import { identityText, identityTextOnHub } from "../../lib/link/identity-text";
import { generateMachineKey, newNonce, signProof } from "../../lib/link/keys";
import { describeLink } from "../../lib/link/link-status";
import { LINK_PATH, LINK_VERSION, proofText } from "../../lib/link/protocol";
import { MACHINE_ID, rig } from "./link-rig";

type Rig = Awaited<ReturnType<typeof rig>>;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const HOUR = 60 * 60_000;
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "pinstage-"));

afterEach(() => {
  delete process.env.AGENTOS_LINK_PIN_SOAK_MS;
  delete process.env.AGENTOS_LINK_PIN_SETTLE_MS;
});

/** Both waits at once, as the rig sets them */
function noWait() {
  process.env.AGENTOS_LINK_PIN_SOAK_MS = "0";
  process.env.AGENTOS_LINK_PIN_SETTLE_MS = "0";
}

async function waitFor(check: () => boolean, what: string) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await sleep(10);
  }
  throw new Error(`never ${what}`);
}

/** Adds and approves the machine once, so later clients just connect */
async function approved(r: Rig) {
  const c = r.client(r.hub.createPairingCode().code);
  c.start();
  await r.until("pending");
  c.stop();
  while (r.hub.presence(MACHINE_ID) === "waiting") await sleep(10);
  r.hub.approve(MACHINE_ID);
  r.states.length = 0;
}

/**
 * The hub's identity: its key, made `age` ago, first settled then, and
 * this run started then too (lib/link/hub-identity.ts enforceFrom)
 */
const hubIdentityMade = (age: number) => ({
  ...generateMachineKey(),
  createdAt: Date.now() - age,
  startedAt: Date.now() - age,
  settledAt: Date.now() - age,
});

/** A machine's pin kept in a real file, as lib/link/machine.ts keeps it */
function pinFile(hubUrl: string, file = path.join(temp(), "pin.json")) {
  return {
    file,
    read: () => readHubPin(hubUrl, file),
    options: {
      hubUrl,
      hubPin: () => readHubPin(hubUrl, file),
      onHubKey: (key: string) => writeHubPin(hubUrl, key, "first-use", file),
      onHubEnforce: (key: string) => enforceHubPin(hubUrl, key, file),
    },
  };
}

/** One connection: started, linked or refused, then stopped */
async function connect(
  r: Rig,
  options: Parameters<Rig["client"]>[2],
  want: "linked" | "refused" = "linked"
) {
  r.states.length = 0;
  const c = r.client(undefined, r.key, options);
  c.start();
  const state = await r.until(want);
  return { c, state };
}

const userFetch = (r: Rig, p: string) =>
  fetch(`http://127.0.0.1:${r.hubPort}/m${p}`, {
    headers: { "x-test-user": "1" },
  });

const bytes = (data: RawData) =>
  Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);

/**
 * Something between the machine and the hub: passes everything on, as
 * the hub's address, through the hooks (null drops a message)
 */
async function relay(
  hubPort: number,
  hooks: {
    toHub?: (index: number, data: Buffer) => Buffer | string | null;
    fromHub?: (
      index: number,
      data: Buffer,
      isBinary: boolean,
      machine: WebSocket
    ) => Buffer | string | null;
  } = {}
) {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((resolve) => server.once("listening", resolve));
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  server.on("connection", (machine) => {
    const hub = new WebSocket(`ws://127.0.0.1:${hubPort}${LINK_PATH}`, {
      headers: { "x-forwarded-host": host },
    });
    const queued: [Buffer, boolean][] = [];
    let up = 0;
    let down = 0;
    const toHub = (data: Buffer, isBinary: boolean) => {
      const out = hooks.toHub ? hooks.toHub(up++, data) : data;
      if (out !== null) hub.send(out, { binary: isBinary });
    };
    machine.on("message", (data, isBinary) => {
      if (hub.readyState === WebSocket.OPEN) toHub(bytes(data), isBinary);
      else queued.push([bytes(data), isBinary]);
    });
    hub.on("open", () => {
      for (const [data, isBinary] of queued.splice(0)) toHub(data, isBinary);
    });
    hub.on("message", (data, isBinary) => {
      if (machine.readyState !== WebSocket.OPEN) return;
      const out = hooks.fromHub
        ? hooks.fromHub(down++, bytes(data), isBinary, machine)
        : bytes(data);
      if (out !== null) machine.send(out, { binary: isBinary });
    });
    hub.on("close", () => machine.terminate());
    machine.on("close", () => hub.terminate());
    hub.on("error", () => machine.terminate());
  });
  return {
    hubUrl: `http://${host}`,
    close: () =>
      new Promise((resolve) => {
        for (const ws of server.clients) ws.terminate();
        server.close(resolve);
      }),
  };
}

// --- 6a: hub from before hub identity, machine new, nothing pinned ---

test("old hub + new machine, nothing pinned: links as before, unsealed, pins nothing", async () => {
  const r = await rig({ sealed: false });
  await approved(r);
  const pin = pinFile(`http://127.0.0.1:${r.hubPort}`);
  const { c } = await connect(r, pin.options);
  assert.equal(c.hubProven, false);
  assert.equal(c.pinStage, null);
  assert.deepEqual(pin.read(), { status: "none" });
  assert.equal((await userFetch(r, "/api/sessions")).status, 200);
  assert.deepEqual(r.hub.identityOf(MACHINE_ID), {
    stage: null,
    from: null,
    sealed: false,
  });
  c.stop();
  await r.close();
});

// --- 6b, 6c: within the soak, then a rollback, then forward again ---

test("new hub within its soak: remembered and sealed; a rollback still links; forward again seals again", async () => {
  const identity = hubIdentityMade(HOUR);
  const seen: string[] = [];
  const r = await rig({
    deps: { hubKey: () => identity, onPinSeen: (id) => seen.push(id) },
  });
  await approved(r);
  const pin = pinFile(`http://127.0.0.1:${r.hubPort}`);

  // 6b
  const first = await connect(r, pin.options);
  assert.equal(first.c.hubProven, true);
  assert.equal(first.c.pinStage, "remembered");
  assert.equal(first.c.pinFrom, identity.settledAt + PIN_SOAK_MS);
  assert.deepEqual(pin.read(), {
    status: "pinned",
    publicKey: identity.publicKey,
    enforce: false,
  });
  await waitFor(
    () => r.hub.identityOf(MACHINE_ID)?.stage === "remembered",
    "told the hub"
  );
  assert.deepEqual(r.hub.identityOf(MACHINE_ID), {
    stage: "remembered",
    from: identity.settledAt + PIN_SOAK_MS,
    sealed: true,
  });
  // The hub keeps that it once checked, to notice when it stops
  assert.deepEqual(seen, [MACHINE_ID]);
  assert.equal((await userFetch(r, "/api/sessions")).status, 200);
  first.c.stop();

  // 6c: the hub goes back to a build with no identity
  r.deps.hubKey = undefined;
  const back = await connect(r, pin.options);
  assert.equal(back.c.hubProven, false);
  assert.equal(back.c.pinStage, "remembered");
  assert.equal((await userFetch(r, "/api/sessions")).status, 200);
  assert.deepEqual(r.hub.identityOf(MACHINE_ID), {
    stage: null,
    from: null,
    sealed: false,
  });
  back.c.stop();

  // And forward again: sealed again, the same pin
  r.deps.hubKey = () => identity;
  const again = await connect(r, pin.options);
  assert.equal(again.c.hubProven, true);
  assert.equal(again.c.pinStage, "remembered");
  assert.deepEqual(pin.read(), {
    status: "pinned",
    publicKey: identity.publicKey,
    enforce: false,
  });
  again.c.stop();
  await r.close();
});

// --- 6d: past the soak ---

test("new hub past its soak: the machine insists; then a hub with no proof, or another key, is refused", async () => {
  const identity = hubIdentityMade(PIN_SOAK_MS + HOUR);
  const r = await rig({ deps: { hubKey: () => identity } });
  await approved(r);
  const pin = pinFile(`http://127.0.0.1:${r.hubPort}`);

  const first = await connect(r, pin.options);
  assert.equal(first.c.hubProven, true);
  // Pinned on first use, then enforced by the same welcome
  assert.equal(first.c.pinStage, "enforced");
  assert.deepEqual(pin.read(), {
    status: "pinned",
    publicKey: identity.publicKey,
    enforce: true,
  });
  await waitFor(
    () => r.hub.identityOf(MACHINE_ID)?.stage === "enforced",
    "told the hub"
  );
  first.c.stop();

  // A rollback now strands nothing it shouldn't: it is refused
  r.deps.hubKey = undefined;
  const back = await connect(r, pin.options, "refused");
  assert.deepEqual(back.state, {
    status: "refused",
    reason: HUB_UNPROVEN,
  });
  assert.equal(r.hub.presence(MACHINE_ID), "offline");
  back.c.stop();

  // Another key: refused, enforced or only remembered
  const other = hubIdentityMade(HOUR);
  r.deps.hubKey = () => other;
  const impostor = await connect(r, pin.options, "refused");
  assert.deepEqual(impostor.state, {
    status: "refused",
    reason: HUB_UNRECOGNISED,
  });
  impostor.c.stop();
  const remembered = pinFile(`http://127.0.0.1:${r.hubPort}`);
  writeHubPin(
    `http://127.0.0.1:${r.hubPort}`,
    identity.publicKey,
    "invite",
    remembered.file
  );
  const impostor2 = await connect(r, remembered.options, "refused");
  assert.deepEqual(impostor2.state, {
    status: "refused",
    reason: HUB_UNRECOGNISED,
  });
  impostor2.c.stop();
  // Nothing moved either pin
  assert.equal(
    (pin.read() as { enforce: boolean }).enforce,
    true,
    "enforced pin changed"
  );
  assert.equal((remembered.read() as { enforce: boolean }).enforce, false);
  await r.close();
});

test("an invite's pin starts remembered; the proving hub says when it is enforced", async () => {
  noWait();
  const identity = hubIdentityMade(0);
  const r = await rig({ deps: { hubKey: () => identity } });
  await approved(r);
  const hubUrl = `http://127.0.0.1:${r.hubPort}`;
  const pin = pinFile(hubUrl);
  writeHubPin(hubUrl, identity.publicKey, "invite", pin.file);
  assert.equal((pin.read() as { enforce: boolean }).enforce, false);
  const { c } = await connect(r, pin.options);
  assert.equal(c.pinStage, "enforced");
  assert.equal((pin.read() as { enforce: boolean }).enforce, true);
  c.stop();
  await r.close();
});

test("soak: the hub says remember until the key is old enough, then insist", async () => {
  process.env.AGENTOS_LINK_PIN_SOAK_MS = String(10 * 60_000);
  const young = hubIdentityMade(10 * 60_000 - 30_000);
  const r = await rig({ deps: { hubKey: () => young } });
  await approved(r);
  const pin = pinFile(`http://127.0.0.1:${r.hubPort}`);
  const one = await connect(r, pin.options);
  assert.equal(one.c.pinStage, "remembered");
  one.c.stop();
  // The same key, now past the soak
  const old = {
    ...young,
    startedAt: Date.now() - HOUR,
    settledAt: Date.now() - 10 * 60_000 - 1,
  };
  r.deps.hubKey = () => old;
  const two = await connect(r, pin.options);
  assert.equal(two.c.pinStage, "enforced");
  two.c.stop();
  await r.close();
});

// --- 6e: new hub, machine from before hub identity ---

test("new hub + old machine (no hub nonce): links as before, unsealed; the short list still holds", async () => {
  process.env.AGENTOS_LINK_PIN_SOAK_MS = "0";
  const identity = hubIdentityMade(PIN_SOAK_MS * 2);
  const r = await rig({ deps: { hubKey: () => identity } });
  await approved(r);
  // What a machine from before hub identity says: no hubNonce, no linkKey
  const path_ = await relay(r.hubPort, {
    toHub: (index, data) => {
      if (index !== 0) return data;
      const hello = JSON.parse(String(data)) as Record<string, unknown>;
      delete hello.hubNonce;
      delete hello.linkKey;
      return JSON.stringify(hello);
    },
  });
  const { c } = await connect(r, { hubUrl: path_.hubUrl });
  assert.equal(c.hubProven, false);
  assert.equal(c.pinStage, null);
  assert.deepEqual(r.hub.identityOf(MACHINE_ID), {
    stage: null,
    from: null,
    sealed: false,
  });

  // The user's own call passes as it came
  assert.equal((await userFetch(r, "/api/sessions")).status, 200);
  // A session's call: refused by the machine itself while the switch is off
  const agent = (p: string) =>
    fetch(`http://127.0.0.1:${r.hubPort}/m${p}`, {
      headers: { "x-agentos-origin": "agent" },
    });
  const off = await agent("/api/sessions");
  assert.equal(off.status, 403);
  assert.equal(
    ((await off.json()) as { code: string }).code,
    "machine_agents_off"
  );
  r.deps.setMachineAgents(MACHINE_ID, true);
  r.hub.tellAgents(MACHINE_ID);
  await waitFor(() => c.agents === true, "heard the switch");
  const listed = await agent("/api/sessions?settled=1&x=2");
  assert.equal(
    ((await listed.json()) as { url: string }).url,
    "/api/sessions?settled=1"
  );
  const file = await agent("/api/files/image?path=x");
  assert.equal(file.status, 403);
  assert.equal(
    ((await file.json()) as { code: string }).code,
    "machine_agent_limited"
  );
  c.stop();
  await path_.close();
  await r.close();
});

test("a pin frame on a link the hub didn't seal is ignored", async () => {
  const r = await rig({ sealed: false });
  await approved(r);
  const ws = new WebSocket(`ws://127.0.0.1:${r.hubPort}${LINK_PATH}`);
  const next = () =>
    new Promise<Record<string, unknown>>((resolve) =>
      ws.once("message", (data) =>
        resolve(JSON.parse(String(data)) as Record<string, unknown>)
      )
    );
  await new Promise((resolve) => ws.once("open", resolve));
  const host = `127.0.0.1:${r.hubPort}`;
  const challenged = next();
  ws.send(
    JSON.stringify({
      t: "hello",
      v: LINK_VERSION,
      key: r.key.publicKey,
      name: "Old Mac",
      platform: "darwin",
      sha: null,
      hubHost: host,
    })
  );
  const challenge = await challenged;
  const welcomed = next();
  ws.send(
    JSON.stringify({
      t: "proof",
      sig: signProof(
        r.key.privateKey,
        proofText(host, String(challenge.nonce))
      ),
    })
  );
  const welcome = await welcomed;
  assert.equal(welcome.status, "approved");
  assert.equal("identity" in welcome, false);
  ws.send(JSON.stringify({ t: "pin", stage: "enforced" }));
  await sleep(100);
  assert.deepEqual(r.hub.identityOf(MACHINE_ID), {
    stage: null,
    from: null,
    sealed: false,
  });
  ws.close();
  await r.close();
});

// --- 6f: only a proven hub, inside the sealed link, moves a pin ---

test("an unproven hub can't make a machine insist, whatever its welcome says", async () => {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((resolve) => server.once("listening", resolve));
  server.on("connection", (ws) => {
    ws.on("message", (data) => {
      const frame = JSON.parse(String(data)) as { t: string };
      if (frame.t === "hello") {
        ws.send(JSON.stringify({ t: "challenge", nonce: newNonce() }));
      } else if (frame.t === "proof") {
        ws.send(
          JSON.stringify({
            t: "welcome",
            machineId: MACHINE_ID,
            status: "approved",
            sha: null,
            code: "x",
            identity: { enforce: true, from: 0 },
          })
        );
      }
    });
  });
  const hubUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const r = await rig({ sealed: false });
  const pin = pinFile(hubUrl);
  writeHubPin(hubUrl, generateMachineKey().publicKey, "invite", pin.file);
  let enforced = 0;
  const { c } = await connect(r, {
    ...pin.options,
    onHubEnforce: (key) => {
      enforced++;
      return enforceHubPin(hubUrl, key, pin.file);
    },
  });
  assert.equal(c.hubProven, false);
  assert.equal(c.pinStage, "remembered");
  assert.equal(enforced, 0);
  assert.equal((pin.read() as { enforce: boolean }).enforce, false);
  c.stop();
  for (const ws of server.clients) ws.terminate();
  await new Promise((resolve) => server.close(resolve));
  await r.close();
});

test("a relay can't add 'insist' to a rolled-back hub's welcome", async () => {
  const identity = hubIdentityMade(HOUR);
  const r = await rig({ sealed: false });
  await approved(r);
  const path_ = await relay(r.hubPort, {
    fromHub: (index, data) => {
      if (index !== 1) return data;
      const frame = JSON.parse(String(data)) as Record<string, unknown>;
      return JSON.stringify({
        ...frame,
        identity: { enforce: true, from: 0 },
      });
    },
  });
  const pin = pinFile(path_.hubUrl);
  writeHubPin(path_.hubUrl, identity.publicKey, "invite", pin.file);
  const { c } = await connect(r, pin.options);
  assert.equal(c.hubProven, false);
  assert.equal(c.pinStage, "remembered");
  assert.equal((pin.read() as { enforce: boolean }).enforce, false);
  c.stop();
  await path_.close();
  await r.close();
});

test("a sealed 'insist' replayed onto another connection, or a plain one slipped in, is dropped", async () => {
  const identity = hubIdentityMade(PIN_SOAK_MS + HOUR);
  const r = await rig({ deps: { hubKey: () => identity } });
  await approved(r);
  // A connection where the hub does say insist: its sealed welcome is kept
  let recorded: Buffer | null = null;
  const recorder = await relay(r.hubPort, {
    fromHub: (index, data) => {
      if (index === 1) recorded = data;
      return data;
    },
  });
  const seen = pinFile(recorder.hubUrl);
  const one = await connect(r, seen.options);
  assert.equal(one.c.pinStage, "enforced");
  one.c.stop();
  await recorder.close();
  assert.ok(recorded, "no welcome recorded");

  // Now within the soak: the hub says remember
  const fresh = { ...identity, settledAt: Date.now() };
  r.deps.hubKey = () => fresh;
  const replayer = await relay(r.hubPort, {
    fromHub: (index, data) => (index === 1 ? recorded : data),
  });
  const pin = pinFile(replayer.hubUrl);
  writeHubPin(replayer.hubUrl, identity.publicKey, "invite", pin.file);
  r.states.length = 0;
  const two = r.client(undefined, r.key, pin.options);
  two.start();
  await r.until("offline");
  assert.equal(
    r.states.some((s) => s.status === "linked"),
    false
  );
  assert.equal((pin.read() as { enforce: boolean }).enforce, false);
  two.stop();
  await replayer.close();

  // A plain-text welcome slipped in after the sealed one: dropped too
  const injector = await relay(r.hubPort, {
    fromHub: (index, data, _isBinary, machine) => {
      if (index === 1) {
        setImmediate(() =>
          machine.send(
            JSON.stringify({
              t: "welcome",
              machineId: MACHINE_ID,
              status: "approved",
              sha: null,
              code: "x",
              identity: { enforce: true, from: 0 },
            })
          )
        );
      }
      return data;
    },
  });
  const pin3 = pinFile(injector.hubUrl);
  writeHubPin(injector.hubUrl, identity.publicKey, "invite", pin3.file);
  r.states.length = 0;
  const three = r.client(undefined, r.key, pin3.options);
  three.start();
  await r.until("linked");
  await r.until("offline");
  assert.equal((pin3.read() as { enforce: boolean }).enforce, false);
  three.stop();
  await injector.close();
  await r.close();
});

test("a relay that strips the proof from a proving hub gets a remembered machine nowhere", async () => {
  const identity = hubIdentityMade(PIN_SOAK_MS + HOUR);
  const r = await rig({ deps: { hubKey: () => identity } });
  await approved(r);
  const path_ = await relay(r.hubPort, {
    fromHub: (index, data) => {
      if (index !== 0) return data;
      const frame = JSON.parse(String(data)) as Record<string, unknown>;
      return JSON.stringify({ t: frame.t, nonce: frame.nonce });
    },
  });
  const pin = pinFile(path_.hubUrl);
  writeHubPin(path_.hubUrl, identity.publicKey, "invite", pin.file);
  r.states.length = 0;
  const c = r.client(undefined, r.key, pin.options);
  c.start();
  await sleep(400);
  // Its proof doesn't cover the seal the hub made: the hub says no
  assert.equal(r.hub.presence(MACHINE_ID), "offline");
  assert.equal(
    r.states.some((s) => s.status === "linked"),
    false
  );
  assert.equal((pin.read() as { enforce: boolean }).enforce, false);
  c.stop();
  await path_.close();
  await r.close();
});

// --- 3: the key file's creation time and the soak ---

test("hub key: a new one records when it was made", () => {
  const file = path.join(temp(), "link-hub-key.json");
  const made = loadHubIdentity(file, 1_000);
  assert.equal(made.createdAt, 1_000);
  const saved = JSON.parse(fs.readFileSync(file, "utf8")) as {
    createdAt: number;
  };
  assert.equal(saved.createdAt, 1_000);
  const again = loadHubIdentity(file, 9_999);
  assert.equal(again.publicKey, made.publicKey);
  assert.equal(again.privateKey, made.privateKey);
  assert.equal(again.createdAt, 1_000);
  assert.equal(again.startedAt, 9_999);
});

test("hub key: an older file without a creation time counts from now, written back, same key", () => {
  const file = path.join(temp(), "link-hub-key.json");
  const key = generateMachineKey();
  fs.writeFileSync(file, JSON.stringify(key), { mode: 0o600 });
  const first = loadHubIdentity(file, 5_000);
  assert.equal(first.publicKey, key.publicKey);
  assert.equal(first.privateKey, key.privateKey);
  assert.equal(first.createdAt, 5_000);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), {
    ...key,
    createdAt: 5_000,
  });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["link-hub-key.json"]);
  // Later starts keep the first time
  assert.equal(loadHubIdentity(file, 99_000).createdAt, 5_000);
});

test("hub key: a creation time that can't be written back still loads the key", () => {
  const dir = temp();
  const file = path.join(dir, "link-hub-key.json");
  const key = generateMachineKey();
  fs.writeFileSync(file, JSON.stringify(key), { mode: 0o600 });
  const real = fs.renameSync;
  fs.renameSync = (() => {
    throw Object.assign(new Error("EROFS"), { code: "EROFS" });
  }) as typeof fs.renameSync;
  const quiet = console.error;
  console.error = () => {};
  try {
    const loaded = loadHubIdentity(file, 7_000);
    assert.equal(loaded.publicKey, key.publicKey);
    assert.equal(loaded.createdAt, 7_000);
  } finally {
    fs.renameSync = real;
    console.error = quiet;
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), key);
  assert.deepEqual(fs.readdirSync(dir), ["link-hub-key.json"]);
});

test("soak: 72 hours by default, the env var overrides it, 0 is at once", () => {
  assert.equal(pinSoakMs(), 72 * HOUR);
  assert.equal(
    enforceFrom({ startedAt: 1_000, settledAt: 1_000 }, 2_000),
    1_000 + 72 * HOUR
  );
  process.env.AGENTOS_LINK_PIN_SOAK_MS = "0";
  assert.equal(pinSoakMs(), 0);
  assert.equal(
    enforceFrom({ startedAt: 1_000 - 30 * 60_000, settledAt: 1_000 }, 2_000),
    1_000
  );
  process.env.AGENTOS_LINK_PIN_SOAK_MS = "5000";
  assert.equal(pinSoakMs(), 5000);
  for (const bad of ["-1", "soon", "NaN"]) {
    process.env.AGENTOS_LINK_PIN_SOAK_MS = bad;
    assert.equal(pinSoakMs(), PIN_SOAK_MS);
  }
});

// --- The pin file's stage ---

test("pin file: an older one with no stage reads as remembered; only enforceHubPin insists", () => {
  const file = path.join(temp(), "link-hub-pin.json");
  const hub = generateMachineKey();
  fs.writeFileSync(
    file,
    JSON.stringify({
      v: 1,
      hubHost: "hub.example",
      publicKey: hub.publicKey,
      from: "first-use",
      at: 1,
    })
  );
  assert.deepEqual(readHubPin("https://hub.example", file), {
    status: "pinned",
    publicKey: hub.publicKey,
    enforce: false,
  });
  // Not for another key or another hub
  assert.equal(
    enforceHubPin("https://hub.example", generateMachineKey().publicKey, file),
    false
  );
  assert.equal(
    enforceHubPin("https://other.example", hub.publicKey, file),
    false
  );
  assert.equal(enforceHubPin("https://hub.example", hub.publicKey, file), true);
  assert.deepEqual(readHubPin("https://hub.example", file), {
    status: "pinned",
    publicKey: hub.publicKey,
    enforce: true,
  });
  const saved = JSON.parse(fs.readFileSync(file, "utf8")) as {
    from: string;
    at: number;
  };
  assert.equal(saved.from, "first-use");
  assert.equal(saved.at, 1);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  // Already enforced: nothing to change
  assert.equal(
    enforceHubPin("https://hub.example", hub.publicKey, file),
    false
  );
  // No pin at all: nothing made
  const none = path.join(temp(), "none.json");
  assert.equal(
    enforceHubPin("https://hub.example", hub.publicKey, none),
    false
  );
  assert.equal(fs.existsSync(none), false);
});

// --- 5: what the owner reads ---

test("status: says how this machine holds the hub's identity", () => {
  const at = Date.UTC(2026, 11, 5, 12);
  const file = (identity?: {
    stage: "remembered" | "enforced";
    proven: boolean;
    from: number | null;
  }) => ({
    hubUrl: "https://hub.example",
    name: "Mac",
    state: { status: "linked" as const, machineId: "m", hubSha: null },
    updateTo: null,
    identity,
    at: 0,
  });
  assert.equal(describeLink(file()), "Linked to hub.example");
  assert.equal(
    describeLink(file({ stage: "enforced", proven: true, from: at })),
    "Linked to hub.example. Checks this hub's identity."
  );
  assert.equal(
    describeLink(file({ stage: "remembered", proven: true, from: at })),
    "Linked to hub.example. Remembers this hub's identity. It will insist on it from 5 Dec 2026."
  );
  assert.match(
    describeLink(file({ stage: "remembered", proven: false, from: null })),
    /^Linked to hub\.example\. Remembers this hub's identity, but the hub didn't prove it this time/
  );
  // The hub's Settings line: nothing for a machine that doesn't check
  assert.equal(identityText(null, true, at), null);
  assert.equal(
    identityText("enforced", true, at),
    "Checks this hub's identity."
  );
  // No proof looks the same for an older hub and for interference: say both
  assert.match(
    identityText("remembered", false, null) ?? "",
    /isn't checked or encrypted\. The hub may be running an older AgentOS\. If it is up to date, something on the network/
  );
  // As the hub says it about a machine
  assert.equal(
    identityTextOnHub("enforced", at, false),
    "Checks this server's identity."
  );
  assert.equal(
    identityTextOnHub("remembered", at, false),
    "Remembers this server's identity. It will insist on it from 5 Dec 2026."
  );
  assert.equal(identityTextOnHub(null, null, false), null);
  assert.match(
    identityTextOnHub(null, null, true) ?? "",
    /^Linked without the identity check it used before/
  );
});

test("a refusal from the hub is never read as this machine's own", () => {
  // Anyone at the hub's address can send these before proving anything
  assert.equal(hubsReason(HUB_UNRECOGNISED, false), "no reason given");
  assert.equal(hubsReason(HUB_PIN_UNREADABLE, true), "no reason given");
  assert.equal(hubsReason("removed", false), "removed (not confirmed)");
  assert.equal(hubsReason("removed", true), "removed");
  assert.equal(hubsReason(42, true), "no reason given");
  assert.equal(
    hubsReason("this machine isn't linked: add it from Settings", false),
    "this machine isn't linked: add it from Settings"
  );
  assert.equal(hubsReason("a\u001b[31mb\nc", true), "a [31mb c");
  assert.equal(hubsReason("x".repeat(500), true).length, 160);
  assert.equal(hubsReason(HUB_UNPROVEN, false), "no reason given");
  assert.match(
    hubRefusalText(HUB_UNPROVEN) ?? "",
    /update the hub and this machine links again by itself/
  );
  for (const reason of [HUB_UNRECOGNISED, HUB_PIN_UNREADABLE, HUB_UNPROVEN]) {
    const said = hubsReason(reason, false);
    assert.equal(hubRefusalText(said), null);
  }
});
