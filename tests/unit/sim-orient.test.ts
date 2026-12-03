import assert from "node:assert/strict";
import { test } from "node:test";
import { rotateArgs, rotateDevice } from "../../lib/sim/orient";

const U = "B27E077A-EB5C-4588-99A7-0567DA63FCEB";

test("rotateArgs are fixed words around a checked udid and direction", () => {
  assert.deepEqual(rotateArgs(U, "left"), [
    "devicectl",
    "device",
    "orientation",
    "rotate",
    "--device",
    U,
    "left",
    "--quiet",
  ]);
  assert.throws(() => rotateArgs("x; rm -rf /", "left"));
  assert.throws(() => rotateArgs(U, "--help" as never));
});

test("a bad udid or direction never runs anything", async () => {
  assert.equal(await rotateDevice("nope", "left"), false);
  assert.equal(await rotateDevice(U, "sideways" as never), false);
});
