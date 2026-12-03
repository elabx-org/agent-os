import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CODE_USAGE,
  RepeatGate,
  homeHint,
  isMacPlatform,
  mapKey,
  splitText,
  typable,
} from "../../lib/sim/client/keys";
import { KEY_MODS, parseViewerMsg } from "../../lib/sim/protocol";

const k = (code: string, mods: Partial<Record<string, boolean>> = {}) => ({
  code,
  shiftKey: false,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  ...mods,
});
const both = { buttons: ["home", "lock"] as ("home" | "lock")[] };

test("CODE_USAGE: the table from the plan", () => {
  assert.equal(CODE_USAGE.KeyA, 4);
  assert.equal(CODE_USAGE.KeyZ, 29);
  assert.equal(CODE_USAGE.Digit1, 30);
  assert.equal(CODE_USAGE.Digit9, 38);
  assert.equal(CODE_USAGE.Digit0, 39);
  const want: Record<string, number> = {
    Enter: 40,
    Escape: 41,
    Backspace: 42,
    Tab: 43,
    Space: 44,
    Minus: 45,
    Equal: 46,
    BracketLeft: 47,
    BracketRight: 48,
    Backslash: 49,
    Semicolon: 51,
    Quote: 52,
    Backquote: 53,
    Comma: 54,
    Period: 55,
    Slash: 56,
    ArrowRight: 79,
    ArrowLeft: 80,
    ArrowDown: 81,
    ArrowUp: 82,
    Delete: 76,
    Home: 74,
    End: 77,
    PageUp: 75,
    PageDown: 78,
  };
  for (const [code, usage] of Object.entries(want))
    assert.equal(CODE_USAGE[code], usage, code);
});

test("mapKey: plain keys with Shift and Option; every one the machine takes", () => {
  const a = mapKey(k("KeyA"), { mac: true, ...both })!;
  assert.deepEqual(a, { t: "key", usage: 4, action: "press", mods: 0 });
  const shiftA = mapKey(k("KeyA", { shiftKey: true }), {
    mac: false,
    ...both,
  })!;
  assert.deepEqual(shiftA, {
    t: "key",
    usage: 4,
    action: "press",
    mods: KEY_MODS.shift,
  });
  const optE = mapKey(k("KeyE", { altKey: true }), { mac: true, ...both })!;
  assert.equal(optE.t === "key" && optE.mods, KEY_MODS.option);
  for (const code of Object.keys(CODE_USAGE)) {
    const out = mapKey(k(code, { shiftKey: true }), { mac: true, ...both })!;
    assert.ok(
      parseViewerMsg(JSON.stringify(out), { buttons: ["home"] }),
      `${code} parses on the machine`
    );
  }
  assert.equal(mapKey(k("F5"), { mac: true, ...both }), null);
  assert.equal(mapKey(k("ShiftLeft"), { mac: true, ...both }), null);
});

test("mapKey: ⌘⇧H is Home and ⌘⇧L is Lock on a Mac; Ctrl+Shift on Windows", () => {
  const H = k("KeyH", { metaKey: true, shiftKey: true });
  assert.deepEqual(mapKey(H, { mac: true, ...both }), {
    t: "button",
    name: "home",
  });
  assert.deepEqual(
    mapKey(k("KeyL", { ctrlKey: true, shiftKey: true }), {
      mac: false,
      ...both,
    }),
    { t: "button", name: "lock" }
  );
  // Lock only when the device has it
  assert.equal(
    mapKey(k("KeyL", { metaKey: true, shiftKey: true }), {
      mac: true,
      buttons: ["home"],
    }),
    null
  );
  // ⌘⇧H on Windows is the Windows key: not ours
  assert.equal(mapKey(H, { mac: false, ...both }), null);
});

test("mapKey: only ⌘A, C, X and Z go through as Command; ⌘V is left to paste", () => {
  for (const code of ["KeyA", "KeyC", "KeyX", "KeyZ"]) {
    assert.deepEqual(
      mapKey(k(code, { metaKey: true }), { mac: true, ...both }),
      {
        t: "key",
        usage: CODE_USAGE[code],
        action: "press",
        mods: KEY_MODS.command,
      }
    );
    // Windows Ctrl is the Mac's Command
    assert.deepEqual(
      mapKey(k(code, { ctrlKey: true }), { mac: false, ...both }),
      {
        t: "key",
        usage: CODE_USAGE[code],
        action: "press",
        mods: KEY_MODS.command,
      }
    );
  }
  const redo = mapKey(k("KeyZ", { metaKey: true, shiftKey: true }), {
    mac: true,
    ...both,
  });
  assert.equal(
    redo?.t === "key" && redo.mods,
    KEY_MODS.command | KEY_MODS.shift
  );
  for (const code of ["KeyV", "KeyW", "KeyT", "KeyR", "KeyQ", "Digit1"])
    assert.equal(
      mapKey(k(code, { metaKey: true }), { mac: true, ...both }),
      null
    );
  // Control on a Mac, and Ctrl+Alt (AltGr) on Windows, aren't sent
  assert.equal(
    mapKey(k("KeyA", { ctrlKey: true }), { mac: true, ...both }),
    null
  );
  assert.equal(
    mapKey(k("KeyA", { ctrlKey: true, altKey: true }), { mac: false, ...both }),
    null
  );
});

test("RepeatGate: a held key repeats at most 30 a second; a new press always goes", () => {
  const g = new RepeatGate();
  assert.equal(g.allow(0, false), true);
  assert.equal(g.allow(10, true), false);
  assert.equal(g.allow(40, true), true);
  assert.equal(g.allow(41, false), true);
  let sent = 0;
  for (let t = 1000; t < 2000; t += 5) if (g.allow(t, true)) sent++;
  assert.ok(sent <= 30, `${sent} in a second`);
});

test("splitText: pieces of 100, unmappable characters dropped and said once", () => {
  const long = "a".repeat(250);
  const s = splitText(long);
  assert.deepEqual(
    s.pieces.map((p) => p.length),
    [100, 100, 50]
  );
  assert.equal(s.dropped, false);
  const e = splitText("café ☕ ok\r\nnext");
  assert.equal(e.dropped, true);
  assert.deepEqual(e.pieces, ["caf  ok\nnext"]);
  for (const p of [...s.pieces, ...e.pieces]) {
    assert.ok(typable(p));
    assert.ok(parseViewerMsg(JSON.stringify({ t: "text", text: p })));
  }
  assert.deepEqual(splitText("😀").pieces, []);
  assert.deepEqual(splitText("a b").pieces, ["a b"]);
});

test("isMacPlatform and the Home hint", () => {
  assert.equal(isMacPlatform({ platform: "MacIntel" }), true);
  assert.equal(isMacPlatform({ platform: "Win32" }), false);
  assert.equal(isMacPlatform({ platform: "", userAgent: "iPhone" }), true);
  assert.equal(homeHint(true), " · ⌘⇧H for Home");
  assert.equal(homeHint(false), " · Ctrl+Shift+H for Home");
});
