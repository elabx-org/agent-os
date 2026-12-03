// "Let chats use the simulator" (lib/sim/chat-switch.ts): off unless the file says on.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chatsOn, setChatsOn } from "../../lib/sim/chat-switch";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "sim-chats-"));

test("missing, garbage, a string and a link all read as off", () => {
  const dir = tmp();
  assert.equal(chatsOn(dir), false);
  fs.writeFileSync(path.join(dir, "chats.json"), "{not json");
  assert.equal(chatsOn(dir), false);
  fs.writeFileSync(path.join(dir, "chats.json"), JSON.stringify({ on: "yes" }));
  assert.equal(chatsOn(dir), false);
  fs.writeFileSync(path.join(dir, "chats.json"), JSON.stringify([true]));
  assert.equal(chatsOn(dir), false);
  fs.rmSync(path.join(dir, "chats.json"));
  const other = path.join(dir, "other.json");
  fs.writeFileSync(other, JSON.stringify({ on: true }));
  fs.symlinkSync(other, path.join(dir, "chats.json"));
  assert.equal(chatsOn(dir), false, "a link is never followed");
});

test("on is written 0600, then reads on; off reads off", () => {
  const dir = path.join(tmp(), "sim");
  setChatsOn(dir, true, 5);
  assert.equal(chatsOn(dir), true);
  const st = fs.statSync(path.join(dir, "chats.json"));
  assert.equal(st.mode & 0o777, 0o600);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(dir, "chats.json"), "utf8")),
    { on: true, at: 5 }
  );
  setChatsOn(dir, false);
  assert.equal(chatsOn(dir), false);
});
