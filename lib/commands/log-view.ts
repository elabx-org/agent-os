/**
 * What the page holds of a command's log while it is open: one unbroken
 * stretch of its bytes, read into safe lines (log-text.ts), grown at its
 * end as output arrives and at its start when earlier output is asked for.
 * Only a window of the last lines is drawn, so 5 MB of output stays
 * smooth. Client-safe and pure: no fetching, no React.
 */

import { LogParser, lineText, type LogLine } from "./log-text";

/** The most lines drawn at once; earlier ones wait behind a button */
export const WINDOW_LINES = 5000;
/**
 * Lines drawn at most however far back the person reads: past it, the
 * latest ones leave the page (one button brings the end back)
 */
export const DRAWN_MAX = 2 * WINDOW_LINES;
/** A line longer than this shows its start and a button for the rest */
export const LINE_SHOW = 2000;
/** How much of the end a first look reads, and each earlier step */
export const LOG_STEP = 512 * 1024;
/** Lines "Copy the last lines" copies */
export const COPY_LINES = 100;

export interface LogMeta {
  /** How much the hub has */
  size: number;
  /** All of it is here: nothing more will come */
  final: boolean;
  dropped: number;
  cutAt: number | null;
}

/**
 * Where a first look starts: the last `step` bytes, but never inside the
 * cut line (it would read as plain text then)
 */
export function firstFrom(
  size: number,
  cutAt: number | null,
  step = LOG_STEP
): number {
  const from = Math.max(0, size - step);
  if (cutAt !== null && from > cutAt && from < cutAt + 200) return cutAt;
  return from;
}

/** The same for the step before `start` */
export function earlierFrom(
  start: number,
  cutAt: number | null,
  step = LOG_STEP
): number {
  return firstFrom(start, cutAt, step);
}

export class LogView {
  /** The first byte held */
  start: number;
  /** The byte after the last one held */
  end: number;
  private chunks: Uint8Array[] = [];
  private parser: LogParser;
  private done: LogLine[] = [];
  private ended = false;
  private cutAt: number | null;
  /** Lines drawn: the window grows when earlier lines are asked for */
  shown = WINDOW_LINES;
  /**
   * Where the drawn lines stop (a line index), when the person has read so
   * far back that the latest ones left the page; null: at the end
   */
  private stop: number | null = null;
  /** Changes on every change, for a page to redraw by */
  version = 0;

  constructor(start: number, cutAt: number | null = null) {
    this.start = start;
    this.end = start;
    this.cutAt = cutAt;
    this.parser = new LogParser(start, cutAt);
  }

  /** Bytes that follow what is held; false (nothing changed) when they don't */
  append(bytes: Uint8Array, at: number): boolean {
    if (at !== this.end || this.ended) return false;
    if (bytes.length === 0) return true;
    this.chunks.push(bytes);
    this.end += bytes.length;
    this.done.push(...this.parser.push(bytes));
    this.version++;
    return true;
  }

  /** Bytes just before what is held: everything is read again from there */
  prepend(bytes: Uint8Array, at: number): boolean {
    if (at + bytes.length !== this.start || bytes.length === 0) return false;
    const before = this.lines().length;
    this.chunks.unshift(bytes);
    this.start = at;
    const kept = this.shown;
    this.reread();
    // The lines already held keep their place counted from the end
    const added = this.lines().length - before;
    if (this.stop !== null) this.stop += added;
    this.widen(kept);
    return true;
  }

  /**
   * The window takes in the lines above it: what was drawn stays drawn,
   * unless that is more than DRAWN_MAX; then the latest ones leave
   */
  private widen(kept: number): void {
    const next = kept + WINDOW_LINES;
    if (next <= DRAWN_MAX) {
      this.shown = next;
    } else {
      const end = this.stop ?? this.lines().length;
      this.stop = Math.max(0, end - (next - DRAWN_MAX));
      this.shown = DRAWN_MAX;
    }
    this.version++;
  }

  /** Back to the end, with a window of its usual size */
  toEnd(): boolean {
    if (this.stop === null && this.shown === WINDOW_LINES) return false;
    this.stop = null;
    this.shown = WINDOW_LINES;
    this.version++;
    return true;
  }

  /** The cut line's place, once it is known (a run's cut is written at its end) */
  learnCut(at: number | null): void {
    if (at === null || at === this.cutAt) return;
    this.cutAt = at;
    if (at >= this.end) this.parser.expectCut(at);
    else if (at >= this.start) this.reread();
  }

  /** Nothing more will come: the last half line is a line */
  finish(): void {
    if (this.ended) return;
    this.ended = true;
    this.done.push(...this.parser.end());
    this.version++;
  }

  get finished(): boolean {
    return this.ended;
  }

  /** Earlier output exists that isn't held */
  get earlier(): boolean {
    return this.start > 0;
  }

  private reread(): void {
    const ended = this.ended;
    this.parser = new LogParser(this.start, this.cutAt);
    this.done = [];
    this.ended = false;
    for (const chunk of this.chunks) this.done.push(...this.parser.push(chunk));
    if (ended) this.finish();
    this.version++;
  }

  /**
   * Every line held, the one still being written last. When the stretch
   * starts after 0 its first line is most likely the end of one cut in
   * two: it is left out until the earlier output arrives
   */
  lines(): LogLine[] {
    const partial = this.ended ? null : this.parser.partial();
    const all = partial ? [...this.done, partial] : this.done;
    return this.start > 0 && all.length > 0 && all[0].kind === "text"
      ? all.slice(1)
      : all;
  }

  /**
   * The lines to draw, how many held lines are above them, and how many
   * below (latest ones that left the page while reading far back)
   */
  window(): { lines: LogLine[]; above: number; below: number } {
    const all = this.lines();
    const end = Math.min(this.stop ?? all.length, all.length);
    const above = Math.max(0, end - this.shown);
    return {
      lines: all.slice(above, end),
      above,
      below: all.length - end,
    };
  }

  /** More of what is held is drawn; false when all of it already is */
  showMore(): boolean {
    const { above } = this.window();
    if (above <= 0) return false;
    this.widen(this.shown);
    return true;
  }

  /** The last `n` lines as plain text, to copy */
  lastText(n = COPY_LINES): string {
    const all = this.lines();
    return all
      .slice(-n)
      .map((line) => lineText(line))
      .join("\n");
  }

  /** How many bytes are held */
  get held(): number {
    return this.end - this.start;
  }
}

/** "1.2 MB", "340 KB", "12 bytes" */
export function bytesText(n: number): string {
  if (n < 1024) return `${n} ${n === 1 ? "byte" : "bytes"}`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  const mb = n / (1024 * 1024);
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

/** The cut, in words: "1.4 MB of output was cut here. The start and the end are kept." */
export const cutText = (dropped: number) =>
  `${bytesText(dropped)} of output was cut here. The start and the end are kept.`;
