/** The hub's identity key (lib/link/hub-identity.ts) and a bad disk */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hubIdentity, loadHubIdentity } from "../../lib/link/hub-identity";

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hubkey-"));

test("hub key: a write that fails half way leaves nothing behind; the next try makes one", () => {
  const file = path.join(temp(), "link-hub-key.json");
  const real = fs.writeFileSync;
  let failed = false;
  fs.writeFileSync = ((
    target: fs.PathOrFileDescriptor,
    data: string,
    options?: fs.WriteFileOptions
  ) => {
    if (!failed) {
      failed = true;
      // Half the key reaches the disk, then the disk is full
      real(target, String(data).slice(0, 20), options);
      const error = new Error(
        "ENOSPC: no space left on device"
      ) as NodeJS.ErrnoException;
      error.code = "ENOSPC";
      throw error;
    }
    return real(target, data, options);
  }) as typeof fs.writeFileSync;
  try {
    assert.throws(() => loadHubIdentity(file), /ENOSPC/);
  } finally {
    fs.writeFileSync = real;
  }
  assert.equal(fs.existsSync(file), false, "a partial key file was left");
  const key = loadHubIdentity(file, 1_000);
  assert.deepEqual(loadHubIdentity(file, 1_000), key);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["link-hub-key.json"]);
});

test("hub key: a read that fails for a moment is tried again, not given up on", () => {
  const dir = temp();
  const before = process.env.AGENT_OS_HOME;
  process.env.AGENT_OS_HOME = dir;
  const shared = globalThis as { __agentosHubIdentity?: unknown };
  delete shared.__agentosHubIdentity;
  const made = loadHubIdentity(path.join(dir, "link-hub-key.json"));
  const real = fs.readFileSync;
  let failed = false;
  fs.readFileSync = ((...args: Parameters<typeof fs.readFileSync>) => {
    if (!failed && String(args[0]).endsWith("link-hub-key.json")) {
      failed = true;
      const error = new Error(
        "EMFILE: too many open files"
      ) as NodeJS.ErrnoException;
      error.code = "EMFILE";
      throw error;
    }
    return real(...args);
  }) as typeof fs.readFileSync;
  try {
    assert.equal(hubIdentity(), null);
  } finally {
    fs.readFileSync = real;
  }
  try {
    const again = hubIdentity();
    assert.equal(again?.publicKey, made.publicKey);
    assert.equal(again?.privateKey, made.privateKey);
    assert.equal(again?.createdAt, made.createdAt);
  } finally {
    delete shared.__agentosHubIdentity;
    if (before === undefined) delete process.env.AGENT_OS_HOME;
    else process.env.AGENT_OS_HOME = before;
  }
});
