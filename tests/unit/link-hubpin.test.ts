import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { WebSocket, WebSocketServer } from "ws";
import { LinkClient, type LinkState } from "../../lib/link/client";
import { decodeInvite, encodeInvite } from "../../lib/link/hub-config";
import { loadHubIdentity } from "../../lib/link/hub-identity";
import {
  HUB_PIN_UNREADABLE,
  HUB_UNPROVEN,
  HUB_UNRECOGNISED,
  checkHub,
  clearHubPin,
  hubRefusalText,
  readHubPin,
  writeHubPin,
  type HubPin,
} from "../../lib/link/hub-pin";
import {
  generateMachineKey,
  newNonce,
  signProof,
  type MachineKey,
} from "../../lib/link/keys";
import { linkSeal, newLinkKey } from "../../lib/link/seal";
import {
  LINK_PATH,
  LINK_VERSION,
  hubProofText,
  proofText,
  type HubFrame,
} from "../../lib/link/protocol";
import { MACHINE_ID, rig } from "./link-rig";

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hubpin-"));
const NONE: HubPin = { status: "none" };
/** Enforced unless said otherwise: hubpin's own behaviour */
const pinned = (key: MachineKey, enforce = true): HubPin => ({
  status: "pinned",
  publicKey: key.publicKey,
  enforce,
});

// --- The check itself ---

/** The machine's one-time key in the checks below */
const MACHINE_LINK = newLinkKey().publicKey;

function signed(
  hub: MachineKey,
  machineNonce: string,
  machineKey: string,
  host = "hub.example",
  machineLinkKey = MACHINE_LINK
) {
  const nonce = newNonce();
  const linkKey = newLinkKey().publicKey;
  return {
    nonce,
    hubKey: hub.publicKey,
    linkKey,
    hubSig: signProof(
      hub.privateKey,
      hubProofText(
        host,
        machineNonce,
        nonce,
        machineKey,
        machineLinkKey,
        linkKey
      )
    ),
  };
}

test("check: every pin against every kind of hub", () => {
  const hub = generateMachineKey();
  const other = generateMachineKey();
  const mac = generateMachineKey();
  const mine = newNonce();
  const base = {
    hubHost: "hub.example",
    machineNonce: mine,
    machineKey: mac.publicKey,
    machineLinkKey: MACHINE_LINK,
  };
  const good = signed(hub, mine, mac.publicKey);
  const old = { nonce: newNonce() };

  // New hub, nothing pinned: carry on and pin its key
  assert.deepEqual(checkHub({ ...base, pin: NONE, challenge: good }), {
    ok: true,
    proven: true,
    pinNow: hub.publicKey,
    linkKey: good.linkKey,
  });
  // New hub, its key pinned: carry on
  assert.deepEqual(checkHub({ ...base, pin: pinned(hub), challenge: good }), {
    ok: true,
    proven: true,
    pinNow: null,
    linkKey: good.linkKey,
  });
  // Older hub, nothing pinned: carry on, pin nothing
  assert.deepEqual(checkHub({ ...base, pin: NONE, challenge: old }), {
    ok: true,
    proven: false,
    pinNow: null,
    linkKey: null,
  });
  // Older hub (or one that hides its proof), a key enforced: refuse
  assert.deepEqual(checkHub({ ...base, pin: pinned(hub), challenge: old }), {
    ok: false,
    reason: HUB_UNPROVEN,
  });
  // The same, a key only remembered: carry on, unsealed (a rollback)
  assert.deepEqual(
    checkHub({ ...base, pin: pinned(hub, false), challenge: old }),
    { ok: true, proven: false, pinNow: null, linkKey: null }
  );
  // Remembered, its key proven: carry on, sealed
  assert.deepEqual(
    checkHub({ ...base, pin: pinned(hub, false), challenge: good }),
    { ok: true, proven: true, pinNow: null, linkKey: good.linkKey }
  );
  // Another hub's valid proof against the pin: refuse, in either stage
  const impostor = signed(other, mine, mac.publicKey);
  for (const enforce of [true, false]) {
    assert.deepEqual(
      checkHub({ ...base, pin: pinned(hub, enforce), challenge: impostor }),
      { ok: false, reason: HUB_UNRECOGNISED }
    );
  }
  // A pin that can't be read: refuse, even an otherwise good hub
  assert.deepEqual(
    checkHub({
      ...base,
      pin: { status: "unreadable", error: "EACCES" },
      challenge: good,
    }),
    { ok: false, reason: HUB_PIN_UNREADABLE }
  );
});

test("check: a proof can't be replayed, relayed or bent", () => {
  const hub = generateMachineKey();
  const mac = generateMachineKey();
  const other = generateMachineKey();
  const earlier = newNonce();
  const now = newNonce();
  const base = {
    hubHost: "hub.example",
    machineNonce: now,
    machineKey: mac.publicKey,
    machineLinkKey: MACHINE_LINK,
  };
  for (const pin of [NONE, pinned(hub, false), pinned(hub)]) {
    // Replayed from an earlier connection (another machine nonce)
    const replay = signed(hub, earlier, mac.publicKey);
    assert.equal(checkHub({ ...base, pin, challenge: replay }).ok, false);
    // Made for another machine, relayed to this one
    const relay = signed(hub, now, other.publicKey);
    assert.equal(checkHub({ ...base, pin, challenge: relay }).ok, false);
    // Made for another hub address
    const elsewhere = signed(hub, now, mac.publicKey, "evil.example");
    assert.equal(checkHub({ ...base, pin, challenge: elsewhere }).ok, false);
    // The hub nonce swapped after signing
    const swapped = { ...signed(hub, now, mac.publicKey), nonce: newNonce() };
    assert.equal(checkHub({ ...base, pin, challenge: swapped }).ok, false);
    // A key with someone else's signature, or none
    const forged = {
      ...signed(other, now, mac.publicKey),
      hubKey: hub.publicKey,
    };
    assert.equal(checkHub({ ...base, pin, challenge: forged }).ok, false);
    const bare = { nonce: newNonce(), hubKey: hub.publicKey };
    assert.equal(checkHub({ ...base, pin, challenge: bare }).ok, false);
    const junk = { nonce: newNonce(), hubKey: "nope", hubSig: "x" };
    assert.equal(checkHub({ ...base, pin, challenge: junk }).ok, false);
    // Someone in between swapped either one-time key
    const theirs = signed(hub, now, mac.publicKey, "hub.example", MACHINE_LINK);
    const swappedHubLink = { ...theirs, linkKey: newLinkKey().publicKey };
    assert.equal(
      checkHub({ ...base, pin, challenge: swappedHubLink }).ok,
      false
    );
    const swappedMine = signed(
      hub,
      now,
      mac.publicKey,
      "hub.example",
      newLinkKey().publicKey
    );
    assert.equal(checkHub({ ...base, pin, challenge: swappedMine }).ok, false);
    // A proof with the one-time key left out
    const { linkKey: _dropped, ...unsealed } = theirs;
    void _dropped;
    assert.equal(checkHub({ ...base, pin, challenge: unsealed }).ok, false);
  }
});

test("refusal reasons read as plain words; others aren't looked up", () => {
  assert.equal(
    hubRefusalText(HUB_UNRECOGNISED),
    "This machine no longer recognises the hub. Link it again."
  );
  assert.match(hubRefusalText(HUB_PIN_UNREADABLE)!, /Link it again/);
  assert.equal(hubRefusalText("removed"), null);
  assert.equal(hubRefusalText("constructor"), null);
});

// --- Where the pin and the hub's key are kept ---

test("pin file: saved private and whole, read back, cleared", () => {
  const dir = temp();
  const file = path.join(dir, "link-hub-pin.json");
  const hub = generateMachineKey();
  assert.deepEqual(readHubPin("https://hub.example", file), NONE);
  writeHubPin("https://hub.example", hub.publicKey, "invite", file);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  // An invite never makes it enforced: the hub says so when it proves it
  assert.deepEqual(
    readHubPin("https://HUB.example/x", file),
    pinned(hub, false)
  );
  assert.deepEqual(fs.readdirSync(dir), ["link-hub-pin.json"]);
  // A pin for another hub's address is no pin for this one
  assert.deepEqual(readHubPin("https://other.example", file), NONE);
  assert.throws(() =>
    writeHubPin("https://hub.example", "nope", "first-use", file)
  );
  assert.deepEqual(readHubPin("https://hub.example", file), pinned(hub, false));
  clearHubPin(file);
  assert.deepEqual(readHubPin("https://hub.example", file), NONE);
  clearHubPin(file);
});

test("pin file: damaged or unreadable is never taken as no pin", () => {
  const dir = temp();
  const file = path.join(dir, "link-hub-pin.json");
  fs.writeFileSync(file, "{not json");
  assert.equal(readHubPin("https://hub.example", file).status, "unreadable");
  fs.writeFileSync(file, JSON.stringify({ hubHost: "hub.example" }));
  assert.equal(readHubPin("https://hub.example", file).status, "unreadable");
  // A directory where the file should be: can't be read
  fs.rmSync(file);
  fs.mkdirSync(file);
  assert.equal(readHubPin("https://hub.example", file).status, "unreadable");
});

test("hub key: made once, private, kept; a damaged one is never replaced", () => {
  const dir = temp();
  const file = path.join(dir, "sub", "link-hub-key.json");
  const first = loadHubIdentity(file, 1_000);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(loadHubIdentity(file, 1_000), first);
  fs.writeFileSync(file, "{}");
  assert.throws(() => loadHubIdentity(file), /damaged/);
  assert.equal(fs.readFileSync(file, "utf8"), "{}");
});

test("invite: carries the hub's key; a damaged key spoils the invite", () => {
  const hub = generateMachineKey();
  const base = { hubUrl: "https://hub.example", code: "ABCDEFGHJK" };
  assert.equal(
    decodeInvite(encodeInvite({ ...base, hubKey: hub.publicKey }))?.hubKey,
    hub.publicKey
  );
  // From an older hub: no key, still good
  assert.equal(decodeInvite(encodeInvite(base))?.hubKey, undefined);
  assert.equal(decodeInvite(encodeInvite({ ...base, hubKey: "nope" })), null);
});

// --- The handshake end to end, all four version pairs ---

type Rig = Awaited<ReturnType<typeof rig>>;

/** Adds and approves the machine once, so later clients just connect */
async function approved(r: Rig) {
  const c = r.client(r.hub.createPairingCode().code);
  c.start();
  await r.until("pending");
  c.stop();
  // Gone from the hub first, so approving can't open the old connection
  while (r.hub.presence(MACHINE_ID) === "waiting") {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  r.hub.approve(MACHINE_ID);
  r.states.length = 0;
}

function pinStore(initial: HubPin = NONE) {
  const store = { pin: initial, saved: [] as string[] };
  return {
    store,
    options: {
      hubPin: () => store.pin,
      onHubKey: (key: string) => {
        store.saved.push(key);
        store.pin = { status: "pinned", publicKey: key, enforce: false };
      },
    },
  };
}

test("updated hub + updated machine: pins on first use, then holds", async () => {
  const hubKey = generateMachineKey();
  const r = await rig({ deps: { hubKey: () => hubKey } });
  await approved(r);
  const { store, options } = pinStore();
  const c1 = r.client(undefined, r.key, options);
  c1.start();
  await r.until("linked");
  assert.equal(c1.hubProven, true);
  assert.deepEqual(store.saved, [hubKey.publicKey]);
  c1.stop();

  // Pinned now: the same hub is answered, nothing pinned again
  r.states.length = 0;
  const c2 = r.client(undefined, r.key, options);
  c2.start();
  await r.until("linked");
  assert.deepEqual(store.saved, [hubKey.publicKey]);
  // The user's own call: a hub that keeps sessions to the short list
  // (lib/link/agent-routes.ts) still passes it as it came
  const res = await fetch(`http://127.0.0.1:${r.hubPort}/m/api/sessions`, {
    headers: { "x-test-user": "1" },
  });
  assert.equal(res.status, 200);
  c2.stop();
  await r.close();
});

test("updated hub + updated machine pinned elsewhere: refused before anything", async () => {
  const r = await rig({ deps: { hubKey: () => generateMachineKey() } });
  await approved(r);
  const { store, options } = pinStore(pinned(generateMachineKey()));
  const c = r.client(undefined, r.key, options);
  c.start();
  const state = await r.until("refused");
  assert.deepEqual(state, { status: "refused", reason: HUB_UNRECOGNISED });
  // It never proved its own key, so the hub never let it in
  assert.equal(r.hub.presence(MACHINE_ID), "offline");
  assert.deepEqual(store.saved, []);
  assert.equal(r.seen.length, 0);
  c.stop();
  await r.close();
});

test("updated hub + older machine (no nonce): still links", async () => {
  const r = await rig({ deps: { hubKey: () => generateMachineKey() } });
  await approved(r);
  const ws = new WebSocket(`ws://127.0.0.1:${r.hubPort}${LINK_PATH}`);
  const frames: HubFrame[] = [];
  const next = () =>
    new Promise<HubFrame>((resolve) =>
      ws.once("message", (data) => {
        const frame = JSON.parse(String(data)) as HubFrame;
        frames.push(frame);
        resolve(frame);
      })
    );
  await new Promise((resolve) => ws.once("open", resolve));
  const host = `127.0.0.1:${r.hubPort}`;
  const challenged = next();
  // Exactly what an older machine sends: no hubNonce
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
  assert.equal(challenge.t, "challenge");
  assert.equal("hubKey" in challenge, false);
  assert.equal("hubSig" in challenge, false);
  const welcomed = next();
  ws.send(
    JSON.stringify({
      t: "proof",
      sig: signProof(
        r.key.privateKey,
        proofText(host, (challenge as { nonce: string }).nonce)
      ),
    })
  );
  const welcome = await welcomed;
  assert.equal(welcome.t, "welcome");
  assert.equal((welcome as { status: string }).status, "approved");
  ws.close();
  await r.close();
});

test("older hub + updated machine, nothing pinned: links, pins nothing", async () => {
  // No hubKey dep: the hub's challenge is the older one
  const r = await rig();
  await approved(r);
  const { store, options } = pinStore();
  const c = r.client(undefined, r.key, options);
  c.start();
  await r.until("linked");
  assert.equal(c.hubProven, false);
  assert.deepEqual(store.saved, []);
  c.stop();
  await r.close();
});

test("older hub + updated machine with a pin: refused", async () => {
  const r = await rig();
  await approved(r);
  const { options } = pinStore(pinned(generateMachineKey()));
  const c = r.client(undefined, r.key, options);
  c.start();
  const state = await r.until("refused");
  assert.deepEqual(state, { status: "refused", reason: HUB_UNPROVEN });
  assert.equal(r.hub.presence(MACHINE_ID), "offline");
  c.stop();
  await r.close();
});

test("a pin that can't be read refuses loudly; one that can't be saved doesn't break the link", async () => {
  const hubKey = generateMachineKey();
  const r = await rig({ deps: { hubKey: () => hubKey } });
  await approved(r);
  const unreadable = r.client(undefined, r.key, {
    hubPin: () => {
      throw new Error("EACCES");
    },
  });
  unreadable.start();
  assert.deepEqual(await r.until("refused"), {
    status: "refused",
    reason: HUB_PIN_UNREADABLE,
  });
  unreadable.stop();

  r.states.length = 0;
  const unsaved = r.client(undefined, r.key, {
    hubPin: () => NONE,
    onHubKey: () => {
      throw new Error("disk full");
    },
  });
  unsaved.start();
  await r.until("linked");
  unsaved.stop();
  await r.close();
});

// --- A hub that isn't the machine's own ---

/** Something answering at the hub's address, scripted by the test */
async function fakeHub(
  onHello: (ws: WebSocket, hello: Record<string, unknown>) => void
) {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((resolve) => server.once("listening", resolve));
  server.on("connection", (ws) =>
    ws.once("message", (data) => onHello(ws, JSON.parse(String(data))))
  );
  const port = (server.address() as AddressInfo).port;
  return {
    hubUrl: `http://127.0.0.1:${port}`,
    host: `127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve) => {
        for (const ws of server.clients) ws.terminate();
        server.close(resolve);
      }),
  };
}

/** A machine whose local AgentOS records anything it is asked */
async function machineAgainst(
  hubUrl: string,
  key: MachineKey,
  pin: HubPin
): Promise<{
  client: LinkClient;
  asked: string[];
  until: (status: string) => Promise<LinkState>;
  close: () => Promise<unknown>;
}> {
  const http = await import("node:http");
  const asked: string[] = [];
  const local = http.createServer((req, res) => {
    asked.push(req.url ?? "");
    res.end("{}");
  });
  await new Promise<void>((resolve) =>
    local.listen(0, "127.0.0.1", () => resolve())
  );
  const states: LinkState[] = [];
  const client = new LinkClient({
    hubUrl,
    key,
    name: "Test Mac",
    localPort: (local.address() as AddressInfo).port,
    sha: null,
    userCookie: () => "agentos_u=proof",
    hubPin: () => pin,
    onState: (s) => states.push(s),
  });
  const until = async (status: string) => {
    for (let i = 0; i < 80; i++) {
      const hit = states.find((s) => s.status === status);
      if (hit) return hit;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`never ${status}: ${JSON.stringify(states)}`);
  };
  return {
    client,
    asked,
    until,
    close: () => new Promise((resolve) => local.close(resolve)),
  };
}

/** What a hijacker sends after its challenge: a welcome and a request */
function takeOver(ws: WebSocket) {
  ws.send(
    JSON.stringify({
      t: "welcome",
      machineId: MACHINE_ID,
      status: "approved",
      sha: null,
      code: "00 00",
    })
  );
  ws.send(
    JSON.stringify({
      t: "req",
      id: 1,
      method: "GET",
      path: "/api/sessions",
      headers: {},
      user: true,
    })
  );
  ws.send(JSON.stringify({ t: "req-end", id: 1 }));
}

test("a replayed challenge is refused and nothing it asks is answered", async () => {
  const realHub = generateMachineKey();
  const mac = generateMachineKey();
  let host = "";
  // Captured earlier: a genuine proof for another connection's nonce
  const capture = () => signed(realHub, newNonce(), mac.publicKey, host);
  const fake = await fakeHub((ws) => {
    ws.send(JSON.stringify({ t: "challenge", ...capture() }));
    takeOver(ws);
  });
  host = fake.host;
  const m = await machineAgainst(fake.hubUrl, mac, pinned(realHub));
  m.client.start();
  assert.deepEqual(await m.until("refused"), {
    status: "refused",
    reason: HUB_UNRECOGNISED,
  });
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(m.asked, []);
  assert.equal(m.client.state.status, "refused");
  m.client.stop();
  await m.close();
  await fake.close();
});

test("a hub that skips the challenge is never answered, pinned or not", async () => {
  for (const pin of [NONE, pinned(generateMachineKey())]) {
    const fake = await fakeHub((ws) => takeOver(ws));
    const m = await machineAgainst(fake.hubUrl, generateMachineKey(), pin);
    m.client.start();
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(m.asked, []);
    assert.notEqual(m.client.state.status, "linked");
    m.client.stop();
    await m.close();
    await fake.close();
  }
});

test("a hub proving the wrong key is refused before any request", async () => {
  const mac = generateMachineKey();
  const wrong = generateMachineKey();
  let host = "";
  const fake = await fakeHub((ws, hello) => {
    // A self-consistent proof, just not with the pinned key
    ws.send(
      JSON.stringify({
        t: "challenge",
        ...signed(
          wrong,
          String(hello.hubNonce),
          mac.publicKey,
          host,
          String(hello.linkKey)
        ),
      })
    );
    takeOver(ws);
  });
  host = fake.host;
  const m = await machineAgainst(
    fake.hubUrl,
    mac,
    pinned(generateMachineKey())
  );
  m.client.start();
  assert.deepEqual(await m.until("refused"), {
    status: "refused",
    reason: HUB_UNRECOGNISED,
  });
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(m.asked, []);
  m.client.stop();
  await m.close();
  await fake.close();
});

// --- The seal itself ---

test("seal: each end opens what the other sealed, in order, and nothing else", () => {
  const hubSide = newLinkKey();
  const macSide = newLinkKey();
  const hub = linkSeal("hub", hubSide, macSide.publicKey, "transcript");
  const mac = linkSeal("machine", macSide, hubSide.publicKey, "transcript");
  const one = hub.seal(Buffer.from('{"t":"ping"}'), false);
  const two = hub.seal(Buffer.from([1, 2, 3]), true);
  assert.deepEqual(mac.open(one), {
    data: Buffer.from('{"t":"ping"}'),
    binary: false,
  });
  // Played again: not the next one
  assert.equal(mac.open(one), null);
  assert.deepEqual(mac.open(two), {
    data: Buffer.from([1, 2, 3]),
    binary: true,
  });
  // Out of order, or one changed bit
  const three = hub.seal(Buffer.from("3"), false);
  const four = hub.seal(Buffer.from("4"), false);
  assert.equal(mac.open(four), null);
  const bent = Buffer.from(three);
  bent[3] ^= 1;
  assert.equal(mac.open(bent), null);
  assert.equal(mac.open(three)?.data.toString(), "3");
  // A machine's own message bounced back at it
  const back = mac.seal(Buffer.from("x"), false);
  const mac2 = linkSeal("machine", macSide, hubSide.publicKey, "transcript");
  assert.equal(mac2.open(back), null);
  assert.equal(hub.open(back)?.data.toString(), "x");
  // Another transcript (a tampered handshake): nothing opens
  const other = linkSeal("machine", macSide, hubSide.publicKey, "other");
  assert.equal(
    other.open(
      linkSeal("hub", hubSide, macSide.publicKey, "transcript").seal(
        Buffer.from("y"),
        false
      )
    ),
    null
  );
  assert.equal(mac.open(Buffer.alloc(5)), null);
  assert.throws(() => linkSeal("hub", hubSide, "nope", "transcript"));
});
