// The helper's C constants (scripts/sim-helper/wire.h) and key map
// (keymap.h) must equal their TypeScript mirrors.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as wire from "../../lib/sim/wire";
import { KEYMAP } from "../../lib/sim/keymap";

const dir = path.join(__dirname, "..", "..", "scripts", "sim-helper");

function defines(file: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of fs
    .readFileSync(path.join(dir, file), "utf8")
    .split("\n")) {
    const m = line.match(/^#define\s+([A-Z0-9_]+)\s+(.+?)\s*$/);
    if (m && !m[1].endsWith("_H")) out.set(m[1], m[2]);
  }
  return out;
}

test("every #define in wire.h has the same value in lib/sim/wire.ts", () => {
  const defs = defines("wire.h");
  assert.ok(defs.size > 100, "wire.h was read");
  const mirror = wire as unknown as Record<string, unknown>;
  for (const [name, raw] of defs) {
    assert.ok(name in mirror, `${name} is missing from lib/sim/wire.ts`);
    const want = raw.startsWith('"') ? JSON.parse(raw) : Number(raw);
    assert.ok(
      typeof want === "string" || Number.isFinite(want),
      `${name} = ${raw} is readable`
    );
    assert.equal(mirror[name], want, name);
  }
});

test("every SIM_* constant in lib/sim/wire.ts is defined in wire.h", () => {
  const defs = defines("wire.h");
  for (const name of Object.keys(wire)) {
    if (/^SIM_[A-Z0-9_]+$/.test(name) || name === "SIMHELPER_VERSION") {
      assert.ok(defs.has(name), `${name} is missing from wire.h`);
    }
  }
});

test("keymap.h has exactly the rows of lib/sim/keymap.ts", () => {
  const text = fs.readFileSync(path.join(dir, "keymap.h"), "utf8");
  const rows = [...text.matchAll(/SIM_KEY\((\d+), (\d+), ([01])\)/g)].map(
    (m) => ({
      ch: String.fromCodePoint(Number(m[1])),
      usage: Number(m[2]),
      shift: m[3] === "1",
    })
  );
  assert.equal(rows.length, KEYMAP.size);
  assert.equal(
    Number(defines("keymap.h").get("SIM_KEYMAP_COUNT")),
    KEYMAP.size
  );
  for (const r of rows) {
    assert.deepEqual(
      KEYMAP.get(r.ch),
      { usage: r.usage, shift: r.shift },
      JSON.stringify(r.ch)
    );
  }
});
