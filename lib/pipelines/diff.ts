/**
 * The difference between two versions of a pipeline file, line by line, as
 * plain text the owner reads ("Changed since you approved it"). A longest
 * common subsequence over the lines between the common start and end; a
 * middle too large to compare is shown as all removed, then all added.
 * Bounded output. Pure and client-safe.
 */

import { DIFF_LINES_MAX, type DiffLine } from "./types";

/** Above this many cells the middle isn't compared line by line */
const CELLS_MAX = 4_000_000;

const linesOf = (text: string): string[] => {
  if (!text) return [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
};

function middle(a: string[], b: string[]): DiffLine[] {
  const n = a.length;
  const m = b.length;
  if (n === 0) return b.map((text) => ({ kind: "+", text }));
  if (m === 0) return a.map((text) => ({ kind: "-", text }));
  if (n * m > CELLS_MAX) {
    return [
      ...a.map((text): DiffLine => ({ kind: "-", text })),
      ...b.map((text): DiffLine => ({ kind: "+", text })),
    ];
  }
  // lcs[i][j]: the longest common run of a[i..] and b[j..]
  const width = m + 1;
  const lcs = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * width + j] =
        a[i] === b[j]
          ? lcs[(i + 1) * width + j + 1] + 1
          : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: " ", text: a[i] });
      i++;
      j++;
    } else if (lcs[(i + 1) * width + j] >= lcs[i * width + j + 1]) {
      out.push({ kind: "-", text: a[i++] });
    } else {
      out.push({ kind: "+", text: b[j++] });
    }
  }
  while (i < n) out.push({ kind: "-", text: a[i++] });
  while (j < m) out.push({ kind: "+", text: b[j++] });
  return out;
}

/** From `before` to `after`; at most DIFF_LINES_MAX lines, then one saying how many more */
export function lineDiff(
  before: string,
  after: string,
  max = DIFF_LINES_MAX
): DiffLine[] {
  const a = linesOf(before);
  const b = linesOf(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const all: DiffLine[] = [
    ...a.slice(0, start).map((text): DiffLine => ({ kind: " ", text })),
    ...middle(a.slice(start, endA), b.slice(start, endB)),
    ...a.slice(endA).map((text): DiffLine => ({ kind: " ", text })),
  ];
  if (all.length <= max) return all;
  const more = all.length - max;
  return [
    ...all.slice(0, max),
    {
      kind: " ",
      text: `… ${more} more ${more === 1 ? "line" : "lines"}`,
    },
  ];
}

/** Whether anything differs */
export const hasChanges = (diff: readonly DiffLine[]) =>
  diff.some((l) => l.kind !== " ");
