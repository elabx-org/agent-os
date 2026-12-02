/**
 * The watchdog reverts a hub build that fails its health checks within a
 * few minutes, and a revert can land on a build with no hub identity. A
 * machine must not be told to insist on the hub's key while that can still
 * happen: not by a key made days ago by a build that was reverted, and not
 * in the first minutes of any start.
 */

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  PIN_SETTLE_MS,
  PIN_SOAK_MS,
  enforceFrom,
  loadHubIdentity,
  pinSettleMs,
  settleHubIdentity,
} from "../../lib/link/hub-identity";
import { enforceHubPin, readHubPin, writeHubPin } from "../../lib/link/hub-pin";
import { MACHINE_ID, rig } from "./link-rig";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "pinrollback-"));

afterEach(() => {
  delete process.env.AGENTOS_LINK_PIN_SOAK_MS;
  delete process.env.AGENTOS_LINK_PIN_SETTLE_MS;
});

test("a failed deploy, a revert, a redeploy days later, a second revert: the Mac still links", async () => {
  const dir = temp();
  const keyFile = path.join(dir, "link-hub-key.json");

  // Day 0: the new build starts and makes its key; health checks fail and
  // the watchdog reverts to a build with no hub identity within 3 minutes.
  const day0 = Date.now() - 4 * DAY;
  const first = loadHubIdentity(keyFile, day0);
  settleHubIdentity(first, keyFile, day0 + 3 * MINUTE);

  // Day 4: redeployed. The key is older than the soak, but this build
  // has not run long enough to count.
  const identity = loadHubIdentity(keyFile);
  settleHubIdentity(identity, keyFile);
  const r = await rig({ deps: { hubKey: () => identity } });
  const c0 = r.client(r.hub.createPairingCode().code);
  c0.start();
  await r.until("pending");
  c0.stop();
  while (r.hub.presence(MACHINE_ID) === "waiting") await sleep(10);
  r.hub.approve(MACHINE_ID);

  const hubUrl = `http://127.0.0.1:${r.hubPort}`;
  const pinFile = path.join(dir, "pin.json");
  const options = {
    hubUrl,
    hubPin: () => readHubPin(hubUrl, pinFile),
    onHubKey: (key: string) => writeHubPin(hubUrl, key, "first-use", pinFile),
    onHubEnforce: (key: string) => enforceHubPin(hubUrl, key, pinFile),
  };

  // The Mac reconnects within a minute of the redeploy
  r.states.length = 0;
  const mac = r.client(undefined, r.key, options);
  mac.start();
  await r.until("linked");
  assert.equal(mac.hubProven, true);
  assert.equal(mac.pinStage, "remembered", "only remembered, not insisted on");
  assert.equal(
    (readHubPin(hubUrl, pinFile) as { enforce: boolean }).enforce,
    false
  );
  // Insisting waits for the soak counted from this run, not from day 0
  assert.ok((mac.pinFrom ?? 0) >= Date.now() + PIN_SOAK_MS);
  mac.stop();

  // Minute 3: this redeploy fails its health checks too; back again
  r.deps.hubKey = undefined;
  r.states.length = 0;
  const back = r.client(undefined, r.key, options);
  back.start();
  await r.until("linked");
  assert.equal(back.hubProven, false);
  assert.equal(
    r.states.some((s) => s.status === "refused"),
    false
  );
  back.stop();
  await r.close();
});

test("settle: a start counts only once it has run past the settle window", () => {
  const file = path.join(temp(), "link-hub-key.json");
  const start = 1_000_000;
  const identity = loadHubIdentity(file, start);
  assert.equal(identity.startedAt, start);
  assert.equal(identity.settledAt, undefined);

  // Reverted inside the window: nothing recorded
  settleHubIdentity(identity, file, start + PIN_SETTLE_MS - 1);
  assert.equal(identity.settledAt, undefined);
  assert.equal(
    (JSON.parse(fs.readFileSync(file, "utf8")) as { settledAt?: number })
      .settledAt,
    undefined
  );
  // Until then, insisting is a whole soak after the window ends
  assert.equal(
    enforceFrom(identity, start + 5),
    start + PIN_SETTLE_MS + PIN_SOAK_MS
  );

  // Past the window: recorded once, kept by later starts
  const settled = start + PIN_SETTLE_MS + 10;
  settleHubIdentity(identity, file, settled);
  assert.equal(identity.settledAt, settled);
  settleHubIdentity(identity, file, settled + DAY);
  assert.equal(identity.settledAt, settled);
  const saved = JSON.parse(fs.readFileSync(file, "utf8")) as Record<
    string,
    unknown
  >;
  assert.equal(saved.settledAt, settled);
  assert.equal(saved.publicKey, identity.publicKey);
  assert.equal(saved.privateKey, identity.privateKey);
  assert.equal(saved.startedAt, undefined, "a start time is never stored");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["link-hub-key.json"]);

  // A start long after the soak: still the settle window first
  const later = settled + 10 * DAY;
  const again = loadHubIdentity(file, later);
  assert.equal(again.settledAt, settled);
  assert.equal(enforceFrom(again, later), later + PIN_SETTLE_MS);
  // A start within the soak: the soak
  const soon = settled + DAY;
  assert.equal(
    enforceFrom(loadHubIdentity(file, soon), soon),
    settled + PIN_SOAK_MS
  );
});

test("settle: a key file replaced by another key is not written over", () => {
  const file = path.join(temp(), "link-hub-key.json");
  const identity = loadHubIdentity(file, 1_000);
  const other = path.join(temp(), "other.json");
  loadHubIdentity(other, 1_000);
  fs.copyFileSync(other, file);
  const before = fs.readFileSync(file, "utf8");
  const quiet = console.error;
  console.error = () => {};
  try {
    settleHubIdentity(identity, file, 1_000 + PIN_SETTLE_MS);
  } finally {
    console.error = quiet;
  }
  assert.equal(fs.readFileSync(file, "utf8"), before);
});

test("settle: 30 minutes by default, the env var overrides it, 0 is at once", () => {
  assert.equal(pinSettleMs(), 30 * MINUTE);
  process.env.AGENTOS_LINK_PIN_SETTLE_MS = "0";
  assert.equal(pinSettleMs(), 0);
  process.env.AGENTOS_LINK_PIN_SOAK_MS = "0";
  assert.equal(enforceFrom({ startedAt: 1_000 }, 1_000), 1_000);
  process.env.AGENTOS_LINK_PIN_SETTLE_MS = "5000";
  assert.equal(pinSettleMs(), 5000);
  for (const bad of ["-1", "soon", "NaN"]) {
    process.env.AGENTOS_LINK_PIN_SETTLE_MS = bad;
    assert.equal(pinSettleMs(), PIN_SETTLE_MS);
  }
});
