import test from "node:test";
import assert from "node:assert/strict";
import { KEYMAP, firstUnmappable } from "../../lib/sim/keymap";

test("letters, digits and shifted characters map to US keyboard usages", () => {
  assert.deepEqual(KEYMAP.get("a"), { usage: 4, shift: false });
  assert.deepEqual(KEYMAP.get("Z"), { usage: 29, shift: true });
  assert.deepEqual(KEYMAP.get("1"), { usage: 30, shift: false });
  assert.deepEqual(KEYMAP.get("0"), { usage: 39, shift: false });
  assert.deepEqual(KEYMAP.get("!"), { usage: 30, shift: true });
  assert.deepEqual(KEYMAP.get(")"), { usage: 39, shift: true });
  assert.deepEqual(KEYMAP.get("\n"), { usage: 40, shift: false });
  assert.deepEqual(KEYMAP.get("\t"), { usage: 43, shift: false });
  assert.deepEqual(KEYMAP.get(" "), { usage: 44, shift: false });
  assert.deepEqual(KEYMAP.get("?"), { usage: 56, shift: true });
  assert.deepEqual(KEYMAP.get("~"), { usage: 53, shift: true });
  assert.equal(KEYMAP.size, 97);
});

test("firstUnmappable finds the first character the helper can't type", () => {
  assert.equal(firstUnmappable("Hello 42"), -1);
  assert.equal(firstUnmappable(""), -1);
  assert.equal(firstUnmappable("café"), 3);
  assert.equal(firstUnmappable("é"), 0);
  assert.equal(firstUnmappable("line\r\n"), 4);
  // An emoji is one character (two UTF-16 units) and counts as one.
  assert.equal(firstUnmappable("ok 👍 then é"), 3);
  assert.equal(firstUnmappable("👍é"), 0);
  assert.equal(firstUnmappable("a\u0000"), 1);
});
