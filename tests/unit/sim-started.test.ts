// The simulators AgentOS started (lib/sim/started.ts): the only ones it stops.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BOOT_SLACK_MS,
  forgetStarted,
  markStarted,
  ownStarted,
  readStarted,
  wasStarted,
} from "../../lib/sim/started";

const U1 = "A27E077A-EB5C-4588-99A7-0567DA63FCEB";
const U2 = "B27E077A-EB5C-4588-99A7-0567DA63FCEB";

test("marks, forgets and reads back, 0600", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sim-started-"));
  assert.deepEqual(readStarted(dir), {});
  markStarted(dir, U1, 5);
  markStarted(dir, U2, 6);
  markStarted(dir, "not-a-udid", 7);
  assert.deepEqual(readStarted(dir), { [U1]: { at: 5 }, [U2]: { at: 6 } });
  assert.equal(fs.statSync(path.join(dir, "started.json")).mode & 0o777, 0o600);
  forgetStarted(dir, U1);
  assert.equal(wasStarted(dir, U1), false);
  assert.equal(wasStarted(dir, U2), true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("an unreadable file counts as nothing started", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sim-started-"));
  for (const text of [
    "{",
    "[]",
    "null",
    JSON.stringify({ x: { at: 1 }, [U1]: { at: "x" } }),
  ]) {
    fs.writeFileSync(path.join(dir, "started.json"), text);
    assert.deepEqual(readStarted(dir), {}, text);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test("an entry stops counting once the device was seen shut down or booted again by someone else", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sim-started-"));
  const t0 = 1_000_000;
  markStarted(dir, U1, t0);
  markStarted(dir, U2, t0);
  const dev = (
    udid: string,
    state: "booted" | "shutdown",
    bootedAt?: number
  ) => ({
    udid,
    name: "iPhone Air",
    runtime: "iOS 27.1",
    state,
    ...(bootedAt !== undefined ? { bootedAt } : {}),
  });
  // just started: still shut down in the listing for a moment, still ours
  assert.deepEqual(
    Object.keys(
      ownStarted(dir, [dev(U1, "shutdown"), dev(U2, "booted")], t0 + 2000)
    ),
    [U1, U2]
  );
  // an empty listing (simctl failed) changes nothing
  assert.deepEqual(Object.keys(ownStarted(dir, [], t0 + 60_000)), [U1, U2]);
  // U1 seen shut down later: no longer ours, and it stays forgotten
  assert.deepEqual(
    Object.keys(
      ownStarted(
        dir,
        [dev(U1, "shutdown"), dev(U2, "booted", t0 + 3000)],
        t0 + 60_000
      )
    ),
    [U2]
  );
  assert.equal(wasStarted(dir, U1), false);
  // U2 booted again long after AgentOS started it: someone else's boot
  assert.deepEqual(
    Object.keys(
      ownStarted(
        dir,
        [dev(U1, "booted"), dev(U2, "booted", t0 + 600_000)],
        t0 + 700_000
      )
    ),
    []
  );
  assert.deepEqual(readStarted(dir), {});
  fs.rmSync(dir, { recursive: true, force: true });
});

test("on the owner's Mac: a device they shut down and started again themselves is never taken for ours", () => {
  // The times a real Mac gave (Xcode 27.2): the start file is written while
  // `simctl boot` runs, so before AgentOS's mark, and again at the next start
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sim-started-"));
  const asked = 1_796_269_895_210;
  const fileTime = 1_796_269_895_415;
  const marked = 1_796_269_895_560;
  markStarted(dir, U1, marked);
  const booted = (bootedAt: number) => [
    { udid: U1, state: "booted", bootedAt },
  ];
  assert.ok(asked < fileTime && fileTime < marked);
  // the boot AgentOS asked for: ours, however long ago, across a restart
  assert.deepEqual(
    Object.keys(
      ownStarted(dir, booted(fileTime), marked + 3_600_000, marked + 60_000)
    ),
    [U1]
  );
  // shut down and started again outside AgentOS 14 seconds later, with no
  // listing in between: not ours, and it stays forgotten
  assert.deepEqual(
    Object.keys(ownStarted(dir, booted(1_796_269_909_052), marked + 20_000)),
    []
  );
  assert.equal(wasStarted(dir, U1), false);
  assert.ok(BOOT_SLACK_MS <= 5_000);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("where simctl doesn't say when it booted, an entry from before this server started is dropped", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sim-started-"));
  markStarted(dir, U1, 1000);
  markStarted(dir, U2, 9000);
  const booted = (udid: string) => ({ udid, state: "booted" });
  // this server started at 5000: U1 was marked by an earlier run
  assert.deepEqual(
    Object.keys(ownStarted(dir, [booted(U1), booted(U2)], 10_000, 5000)),
    [U2]
  );
  // with lastBootedAt it is checked instead: the same boot stays ours
  markStarted(dir, U1, 1000);
  assert.deepEqual(
    Object.keys(
      ownStarted(
        dir,
        [{ ...booted(U1), bootedAt: 900 }, booted(U2)],
        10_000,
        5000
      )
    ).sort(),
    [U1, U2]
  );
  fs.rmSync(dir, { recursive: true, force: true });
});
