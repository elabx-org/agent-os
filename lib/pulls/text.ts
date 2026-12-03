/**
 * Characters a person can't see but a program or a model still reads:
 * zero-width and joiner marks, direction marks, Unicode tag characters,
 * variation selectors, the soft hyphen, the byte order mark, line and
 * paragraph separators and the blank "filler" letters. Text from GitHub
 * loses them (stripHidden), except in a diff, where they are drawn as a
 * visible code instead (markHidden), because there they change how the code
 * reads. Pure and client-safe.
 */

// \p{Cf} is every format character: zero-width marks, direction marks,
// the soft hyphen, the byte order mark and the tag characters
const HIDDEN =
  /[\p{Cf}\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u2028\u2029\u3164\ufe00-\ufe0f\uffa0\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]/gu;

/** Someone else's text with every hidden character removed */
export const stripHidden = (text: string): string => text.replace(HIDDEN, "");

// In a diff: the hidden set, plus controls other than tab and new line.
// An emoji's own joiner and presentation marks are left as they are.
const DIFF_HIDDEN =
  // eslint-disable-next-line no-control-regex
  /(\p{Extended_Pictographic}\ufe0f?)\u200d(?=\p{Extended_Pictographic})|(\p{Extended_Pictographic})([\ufe0e\ufe0f])|[\u0000-\u0008\u000b-\u001f\u007f-\u009f\p{Cf}\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u2028\u2029\u3164\ufe00-\ufe0f\uffa0\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]/gu;

/** How a hidden character is drawn in a diff */
export const hiddenToken = (ch: string): string =>
  `[U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`;

/** Finds the visible codes markHidden leaves */
export const HIDDEN_TOKEN = /\[U\+[0-9A-F]{4,6}\]/;

/** A diff with each hidden character shown as its code, and how many there were */
export function markHidden(text: string): { text: string; count: number } {
  let count = 0;
  const out = text.replace(DIFF_HIDDEN, (m, joined, pict, pres) => {
    if (joined !== undefined) return `${joined}\u200d`;
    if (pict !== undefined) return `${pict}${pres}`;
    count++;
    return hiddenToken(m);
  });
  return { text: out, count };
}
