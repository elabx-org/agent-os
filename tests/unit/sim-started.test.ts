// The simulators AgentOS started (lib/sim/started.ts): the only ones it stops.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  forgetStarted,
  markStarted,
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
