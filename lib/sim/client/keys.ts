/**
 * The keyboard into the simulator: a key's code as the US HID usage the
 * helper presses, the modifiers, the Home and Lock shortcuts, and typed
 * text cut into pieces the machine takes. Pure, so the tests drive it.
 */
import { firstUnmappable, KEYMAP } from "../keymap";
import { KEY_MODS, TEXT_PIECE_MAX, type SimButton } from "../protocol";

/** KeyboardEvent.code to the HID keyboard usage */
export const CODE_USAGE: Readonly<Record<string, number>> = (() => {
  const m: Record<string, number> = {};
  for (let i = 0; i < 26; i++) m[`Key${String.fromCharCode(65 + i)}`] = 4 + i;
  for (let d = 1; d <= 9; d++) m[`Digit${d}`] = 29 + d;
  m.Digit0 = 39;
  Object.assign(m, {
    Enter: 40,
    NumpadEnter: 40,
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
    Home: 74,
    PageUp: 75,
    Delete: 76,
    End: 77,
    PageDown: 78,
    ArrowRight: 79,
    ArrowLeft: 80,
    ArrowDown: 81,
    ArrowUp: 82,
  });
  return m;
})();

/** The command-key letters sent through as Command plus the letter */
const COMMAND_LETTERS = ["KeyA", "KeyC", "KeyX", "KeyZ"];

export interface KeyIn {
  code: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

export type KeyOut =
  | { t: "key"; usage: number; action: "press"; mods: number }
  | { t: "button"; name: SimButton };

/**
 * What a key press sends, or null when it isn't the simulator's (the page
 * keeps it). mac: the person's Command key is ⌘ (on Windows and Linux it
 * is Ctrl). ⌘V isn't sent: the paste that follows types the text instead.
 */
export function mapKey(
  e: KeyIn,
  opts: { mac: boolean; buttons: readonly SimButton[] }
): KeyOut | null {
  const primary = opts.mac ? e.metaKey : e.ctrlKey;
  const other = opts.mac ? e.ctrlKey : e.metaKey;
  if (primary && e.shiftKey && !other && !e.altKey) {
    if (e.code === "KeyH" && opts.buttons.includes("home"))
      return { t: "button", name: "home" };
    if (e.code === "KeyL" && opts.buttons.includes("lock"))
      return { t: "button", name: "lock" };
  }
  if (primary || other) {
    if (!primary || other || e.altKey) return null;
    if (!COMMAND_LETTERS.includes(e.code)) return null;
    return {
      t: "key",
      usage: CODE_USAGE[e.code],
      action: "press",
      mods: KEY_MODS.command | (e.shiftKey ? KEY_MODS.shift : 0),
    };
  }
  const usage = CODE_USAGE[e.code];
  if (usage === undefined) return null;
  return {
    t: "key",
    usage,
    action: "press",
    mods: (e.shiftKey ? KEY_MODS.shift : 0) | (e.altKey ? KEY_MODS.option : 0),
  };
}

/** Held keys repeat at most this often a second */
export const REPEAT_PER_SECOND = 30;

/** Lets a held key's repeats through at most 30 a second */
export class RepeatGate {
  private last = -Infinity;
  allow(now: number, repeat: boolean): boolean {
    if (repeat && now - this.last < 1000 / REPEAT_PER_SECOND) return false;
    this.last = now;
    return true;
  }
}

/**
 * Typed text as pieces the machine takes (100 characters each), with any
 * character the simulator's US keyboard can't type dropped (dropped: true
 * then, so the page can say so once). "\r\n" and "\r" become "\n".
 */
export function splitText(text: string): {
  pieces: string[];
  dropped: boolean;
} {
  const clean = text
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(/ /g, " ");
  const kept: string[] = [];
  let dropped = false;
  for (const ch of clean) {
    if (ch !== "\u0000" && KEYMAP.has(ch)) kept.push(ch);
    else dropped = true;
  }
  const pieces: string[] = [];
  for (let i = 0; i < kept.length; i += TEXT_PIECE_MAX)
    pieces.push(kept.slice(i, i + TEXT_PIECE_MAX).join(""));
  return { pieces, dropped };
}

/** Whether every character of a piece can be typed (the machine's check) */
export const typable = (text: string) => firstUnmappable(text) === -1;

/** The person is on a Mac: ⌘ shortcuts, else Ctrl */
export function isMacPlatform(nav: {
  platform?: string;
  userAgent?: string;
}): boolean {
  return /Mac|iPhone|iPad|iPod/.test(nav.platform || nav.userAgent || "");
}

/** " · ⌘⇧H for Home", " · Ctrl+Shift+H for Home" */
export function homeHint(mac: boolean): string {
  return mac ? " · ⌘⇧H for Home" : " · Ctrl+Shift+H for Home";
}
