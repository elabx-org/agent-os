/**
 * The US keyboard layout the simulator helper types with
 * (scripts/sim-helper/keymap.h): a character, its HID keyboard usage, and
 * whether Shift is held. Pure, so the viewer can use it too.
 */

export interface KeyStroke {
  usage: number;
  shift: boolean;
}

function build(): Map<string, KeyStroke> {
  const m = new Map<string, KeyStroke>();
  const add = (ch: string, usage: number, shift: boolean) =>
    m.set(ch, { usage, shift });
  const letters = "abcdefghijklmnopqrstuvwxyz";
  for (let i = 0; i < letters.length; i++) {
    add(letters[i], 4 + i, false);
    add(letters[i].toUpperCase(), 4 + i, true);
  }
  const digits = "1234567890";
  const shifted = "!@#$%^&*()";
  for (let i = 0; i < digits.length; i++) {
    add(digits[i], 30 + i, false);
    add(shifted[i], 30 + i, true);
  }
  add("\n", 40, false);
  add("\t", 43, false);
  add(" ", 44, false);
  const pairs: [string, string, number][] = [
    ["-", "_", 45],
    ["=", "+", 46],
    ["[", "{", 47],
    ["]", "}", 48],
    ["\\", "|", 49],
    [";", ":", 51],
    ["'", '"', 52],
    ["`", "~", 53],
    [",", "<", 54],
    [".", ">", 55],
    ["/", "?", 56],
  ];
  for (const [plain, shift, usage] of pairs) {
    add(plain, usage, false);
    add(shift, usage, true);
  }
  return m;
}

export const KEYMAP: ReadonlyMap<string, KeyStroke> = build();

/** The index (in characters, not UTF-16 units) of the first character the
 * helper can't type, or -1 when every one maps. */
export function firstUnmappable(text: string): number {
  let i = 0;
  for (const ch of text) {
    if (!KEYMAP.has(ch)) return i;
    i++;
  }
  return -1;
}
