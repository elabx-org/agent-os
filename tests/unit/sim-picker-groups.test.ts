// The simulator picker: used simulators listed, never-used ones under
// Other devices (lib/sim/client/picker.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { isUsed, pickerGroups } from "../../lib/sim/client/picker";

const dev = (udid: string, used?: boolean) => ({
  udid,
  ...(used === undefined ? {} : { used }),
});
const ids = (l: { udid: string }[]) => l.map((d) => d.udid);

test("used ones in the list, never-used ones under Other devices, in order", () => {
  const g = pickerGroups(
    [
      dev("duo1", true),
      dev("ipad1", false),
      dev("duo2", true),
      dev("ipad2", false),
    ],
    "duo1"
  );
  assert.deepEqual(ids(g.main), ["duo1", "duo2"]);
  assert.deepEqual(ids(g.other), ["ipad1", "ipad2"]);
});

test("the one shown now stays in the list even if never used", () => {
  const g = pickerGroups(
    [dev("duo1", true), dev("ipad1", false), dev("ipad2", false)],
    "ipad2"
  );
  assert.deepEqual(ids(g.main), ["duo1", "ipad2"]);
  assert.deepEqual(ids(g.other), ["ipad1"]);
});

test("none used: everything as before, no group", () => {
  const g = pickerGroups([dev("a", false), dev("b", false)], "a");
  assert.deepEqual(ids(g.main), ["a", "b"]);
  assert.deepEqual(g.other, []);
  assert.deepEqual(pickerGroups([], null), { main: [], other: [] });
});

test("an older Mac doesn't say: all used, nothing hidden", () => {
  assert.equal(isUsed(dev("a")), true);
  assert.equal(isUsed(dev("a", false)), false);
  const g = pickerGroups([dev("a"), dev("b"), dev("c", false)], null);
  assert.deepEqual(ids(g.main), ["a", "b"]);
  assert.deepEqual(ids(g.other), ["c"]);
  const old = pickerGroups([dev("a"), dev("b")], null);
  assert.deepEqual(ids(old.main), ["a", "b"]);
  assert.deepEqual(old.other, []);
});
