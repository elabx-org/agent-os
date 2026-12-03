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

/** Unchanged lines kept on each side of a change */
const CONTEXT = 3;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const note = (text: string): DiffLine => ({ kind: "~", text });
const isChange = (l: DiffLine) => l.kind === "+" || l.kind === "-";

/** Changes with a few lines around each; the long same runs between become one note */
function hunks(all: DiffLine[], context: number): DiffLine[] {
  if (!all.some(isChange)) return all;
  const keep = new Uint8Array(all.length);
  all.forEach((line, i) => {
    if (!isChange(line)) return;
    const end = Math.min(all.length - 1, i + context);
    for (let k = Math.max(0, i - context); k <= end; k++) keep[k] = 1;
  });
  const out: DiffLine[] = [];
  let gap = 0;
  const flush = () => {
    if (gap) out.push(note(`… ${plural(gap, "unchanged line")}`));
    gap = 0;
  };
  all.forEach((line, i) => {
    if (!keep[i]) return void gap++;
    flush();
    out.push(line);
  });
  flush();
  return out;
}

/**
 * From `before` to `after`: the changed lines with three lines around each
 * (the rest said in one note per run), so the changes come first however
 * long the file is; at most DIFF_LINES_MAX lines, then one saying how many
 * more lines and changes are left out
 */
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
  const shown = hunks(
    [
      ...a.slice(0, start).map((text): DiffLine => ({ kind: " ", text })),
      ...middle(a.slice(start, endA), b.slice(start, endB)),
      ...a.slice(endA).map((text): DiffLine => ({ kind: " ", text })),
    ],
    CONTEXT
  );
  if (shown.length <= max) return shown;
  const rest = shown.slice(max).filter((l) => l.kind !== "~");
  const changed = rest.filter(isChange).length;
  return [
    ...shown.slice(0, max),
    note(
      changed === 0
        ? `… ${plural(rest.length, "more line")}`
        : changed === rest.length
          ? `… ${plural(changed, "more changed line")}`
          : `… ${plural(rest.length, "more line")}, ${changed} of them changed`
    ),
  ];
}

/** Whether anything differs */
export const hasChanges = (diff: readonly DiffLine[]) => diff.some(isChange);
