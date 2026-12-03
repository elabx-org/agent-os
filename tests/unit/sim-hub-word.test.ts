// The hub tells its machines about the simulator (lib/sim/hub-word.ts
// watchSimFlag) only when that really changed: Labs sends every flag on each
// switch, and a save of Runs or New look must send nothing over the link.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-simword-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home");

let flags: typeof import("../../lib/flags");
let told = 0;

before(async () => {
  flags = await import("../../lib/flags");
  const db = await import("../../lib/db");
  const log = console.log;
  console.log = () => {};
  try {
    db.getDb();
  } finally {
    console.log = log;
  }
  flags.setFlags({ machines: true, simulator: false, runs: false });
  (
    globalThis as { __agentosLinkHub?: { tellAgentsAll?: () => void } }
  ).__agentosLinkHub = { tellAgentsAll: () => told++ };
  (await import("../../lib/sim/hub-word")).watchSimFlag();
});

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** What Labs sends: every flag, one of them changed */
const labs = (patch: Record<string, boolean>) =>
  flags.setFlags({ ...flags.getFlags(), ...patch });

test("a Labs save that doesn't change the simulator tells no machine", () => {
  labs({ runs: true });
  labs({ runs: false });
  labs({ newLook: true });
  assert.equal(told, 0);
});

test("turning it on or off tells every machine once; so does Linked machines", () => {
  labs({ simulator: true });
  assert.equal(told, 1);
  labs({ runs: true });
  labs({ simulator: true });
  assert.equal(told, 1, "the same again is no change");
  labs({ machines: false });
  assert.equal(told, 2);
  labs({ machines: true });
  assert.equal(told, 3);
  labs({ simulator: false });
  assert.equal(told, 4);
});
