/**
 * A command's output made safe to show. Its bytes are the command's own,
 * so nothing in them is ever interpreted: colour codes become one of a
 * few fixed tones, every other control sequence (cursor moves, titles,
 * links, bells) and every other control character goes, direction
 * overrides go, and a carriage return overwrites its line as a terminal
 * would. What comes out is plain text in spans, for text nodes only.
 * Client-safe and pure.
 */

import { CUT_LINE } from "./types";

export type Tone =
  | "red"
  | "green"
  | "yellow"
  | "blue"
  | "magenta"
  | "cyan"
  | "dim";

export interface LogSpan {
  text: string;
  tone: Tone | null;
  bold: boolean;
}

export type LogLine =
  | { kind: "text"; spans: LogSpan[] }
  /** Where the middle of the output was left out */
  | { kind: "cut"; dropped: number };

const FG: Record<number, Tone | null> = {
  30: "dim",
  31: "red",
  32: "green",
  33: "yellow",
  34: "blue",
  35: "magenta",
  36: "cyan",
  37: null,
  90: "dim",
  91: "red",
  92: "green",
  93: "yellow",
  94: "blue",
  95: "magenta",
  96: "cyan",
  97: null,
};

/** Any character the parser has to look at; everything else is plain text */
// eslint-disable-next-line no-control-regex
const SPECIAL = /[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/g;
/** An unfinished escape sequence is carried over, but never without bound */
const CARRY_MAX = 4096;

interface Style {
  tone: Tone | null;
  bold: boolean;
  dim: boolean;
}

/**
 * Reads a log as it arrives, chunk by chunk, from any byte offset. Chunks
 * must follow each other; a multibyte character or an escape sequence
 * split between two chunks is read once.
 */
export class LogParser {
  private decoder = new TextDecoder("utf-8");
  private spans: LogSpan[] = [];
  private style: Style = { tone: null, bold: false, dim: false };
  private carry = "";
  /** A carriage return was seen: the next text overwrites the line */
  private cr = false;
  /** Bytes from the cut on, until its whole line is here */
  private held: Uint8Array | null = null;
  /** The absolute offset of the next byte expected */
  offset: number;

  constructor(
    /** Where the first chunk starts in the log */
    start = 0,
    /** Where the cut line starts (the log's cutAt); null: none */
    private cutAt: number | null = null
  ) {
    this.offset = start;
  }

  /** Reads the next chunk; answers the lines it completed */
  push(bytes: Uint8Array): LogLine[] {
    const out: LogLine[] = [];
    let chunk = bytes;
    if (this.held) {
      const joined = new Uint8Array(this.held.length + chunk.length);
      joined.set(this.held);
      joined.set(chunk, this.held.length);
      chunk = joined;
      this.held = null;
      this.offset -= joined.length - bytes.length;
    }
    const cut = this.cutAt;
    if (
      cut !== null &&
      cut >= this.offset &&
      cut < this.offset + chunk.length
    ) {
      const before = chunk.subarray(0, cut - this.offset);
      this.text(this.decoder.decode(before, { stream: true }), out);
      this.offset += before.length;
      const rest = chunk.subarray(before.length);
      // The cut line is ASCII: read as latin1 its offsets are its bytes
      const head = latin1(rest.subarray(0, 200));
      const m = CUT_LINE.exec(head);
      if (!m) {
        // Not all of it here yet: held until it is
        if (rest.length < 128 && maybeCut(head)) {
          this.held = rest.slice();
          this.offset += rest.length;
          return out;
        }
        // Not the cut after all: plain output
        this.cutAt = null;
        this.text(this.decoder.decode(rest, { stream: true }), out);
        this.offset += rest.length;
        return out;
      }
      // What was half read before the cut ends there
      this.text(this.decoder.decode(), out);
      this.flushLine(out);
      this.decoder = new TextDecoder("utf-8");
      this.carry = "";
      this.cr = false;
      out.push({ kind: "cut", dropped: Number(m[1]) });
      this.cutAt = null;
      this.offset += m[0].length;
      const after = rest.subarray(m[0].length);
      this.text(this.decoder.decode(after, { stream: true }), out);
      this.offset += after.length;
      return out;
    }
    this.text(this.decoder.decode(chunk, { stream: true }), out);
    this.offset += chunk.length;
    return out;
  }

  /**
   * Where the cut line starts, learnt after the log began to be read (a
   * run's cut is only written when it ends). Ignored when already passed
   */
  expectCut(at: number | null): void {
    if (at !== null && at >= this.offset && !this.held) this.cutAt = at;
  }

  /** The line still being written, as it stands; null when there is none */
  partial(): LogLine | null {
    return this.spans.length > 0
      ? { kind: "text", spans: this.spans.map((s) => ({ ...s })) }
      : null;
  }

  /** The end of the log: whatever is left becomes the last line */
  end(): LogLine[] {
    const out: LogLine[] = [];
    if (this.held) {
      this.text(this.decoder.decode(this.held, { stream: true }), out);
      this.held = null;
    }
    this.text(this.decoder.decode(), out);
    this.carry = "";
    this.flushLine(out);
    return out;
  }

  /** The line being written ends here, if it has anything */
  private flushLine(out: LogLine[]): void {
    if (this.spans.length > 0) out.push({ kind: "text", spans: this.spans });
    this.spans = [];
    this.cr = false;
  }

  private add(text: string): void {
    if (!text) return;
    if (this.cr) {
      // A terminal would write over the line from its start
      this.spans = [];
      this.cr = false;
    }
    const tone: Tone | null =
      this.style.tone ?? (this.style.dim ? "dim" : null);
    const bold = this.style.bold;
    const last = this.spans[this.spans.length - 1];
    if (last && last.tone === tone && last.bold === bold) {
      last.text += text;
    } else {
      this.spans.push({ text, tone, bold });
    }
  }

  private text(input: string, out: LogLine[]): void {
    let s = this.carry + input;
    this.carry = "";
    let i = 0;
    while (i < s.length) {
      SPECIAL.lastIndex = i;
      const m = SPECIAL.exec(s);
      if (!m) {
        this.add(s.slice(i));
        break;
      }
      if (m.index > i) this.add(s.slice(i, m.index));
      const c = s[m.index];
      i = m.index + 1;
      if (c === "\n") {
        out.push({ kind: "text", spans: this.spans });
        this.spans = [];
        this.cr = false;
      } else if (c === "\r") {
        this.cr = true;
      } else if (c === "\t") {
        this.add("\t");
      } else if (c === "\u001b" || c === "\u009b") {
        const end = this.escape(s, m.index, c === "\u009b");
        if (end < 0) {
          // Unfinished: kept for the next chunk, never without bound
          const rest = s.slice(m.index);
          this.carry = rest.length <= CARRY_MAX ? rest : "";
          s = "";
          break;
        }
        i = end;
      }
      // Any other control or direction override: dropped
    }
  }

  /**
   * Reads the escape sequence at `at`; answers the index after it, or -1
   * when it isn't all here yet. Only colour (SGR) has an effect
   */
  private escape(s: string, at: number, c1: boolean): number {
    let i = at + 1;
    let kind: string;
    if (c1) {
      kind = "[";
    } else {
      if (i >= s.length) return -1;
      kind = s[i];
      i++;
    }
    if (kind === "[") {
      // CSI: parameters, intermediates, one final byte
      let j = i;
      while (j < s.length) {
        const code = s.charCodeAt(j);
        if (code >= 0x40 && code <= 0x7e) {
          if (s[j] === "m") this.sgr(s.slice(i, j));
          return j + 1;
        }
        // Parameters and intermediates go on; anything else isn't one
        if (code < 0x20 || code > 0x3f) return j;
        j++;
      }
      return -1;
    }
    if (
      kind === "]" ||
      kind === "P" ||
      kind === "X" ||
      kind === "^" ||
      kind === "_"
    ) {
      // A string (a title, a link): to BEL or ESC \
      for (let j = i; j < s.length; j++) {
        if (s[j] === "\u0007" || s[j] === "\u009c") return j + 1;
        if (s[j] === "\u001b") {
          if (j + 1 >= s.length) return -1;
          if (s[j + 1] === "\\") return j + 2;
        }
      }
      return -1;
    }
    if ("()*+-./#%".includes(kind)) {
      // Charset and the like: one more character
      return i < s.length ? i + 1 : -1;
    }
    // Any other two-character sequence
    return i;
  }

  private sgr(params: string): void {
    const parts =
      params === "" ? [0] : params.split(/[;:]/).map((p) => Number(p) || 0);
    for (let k = 0; k < parts.length; k++) {
      const p = parts[k];
      if (p === 0) this.style = { tone: null, bold: false, dim: false };
      else if (p === 1) this.style.bold = true;
      else if (p === 2) this.style.dim = true;
      else if (p === 22) {
        this.style.bold = false;
        this.style.dim = false;
      } else if (p === 39) this.style.tone = null;
      else if (p in FG) this.style.tone = FG[p];
      else if (p === 38 || p === 48 || p === 58) {
        // 256 colours (5;n) or true colour (2;r;g;b): read past, not shown
        k += parts[k + 1] === 5 ? 2 : parts[k + 1] === 2 ? 4 : 0;
      }
      // Backgrounds, underline, blink, reverse and the rest: no effect
    }
  }
}

const CUT_START = "\n[AgentOS] ";

/** Could be the start of the cut line, not all of it here yet */
const maybeCut = (head: string) =>
  head.length < CUT_START.length
    ? CUT_START.startsWith(head)
    : head.startsWith(CUT_START) && !head.slice(1).includes("\n");

function latin1(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

/** A whole log (or a stretch of one) read at once */
export function parseLog(
  bytes: Uint8Array,
  options: { start?: number; cutAt?: number | null; final?: boolean } = {}
): LogLine[] {
  const parser = new LogParser(options.start ?? 0, options.cutAt ?? null);
  const lines = parser.push(bytes);
  if (options.final !== false) lines.push(...parser.end());
  else {
    const partial = parser.partial();
    if (partial) lines.push(partial);
  }
  return lines;
}

/** A line's text without its tones */
export const lineText = (line: LogLine): string =>
  line.kind === "cut"
    ? `[AgentOS] ${line.dropped} bytes of output were cut here.`
    : line.spans.map((s) => s.text).join("");

/** A long line's first `max` characters, and how many more there are */
export function clipLine(
  line: Extract<LogLine, { kind: "text" }>,
  max: number
): { spans: LogSpan[]; more: number } {
  let left = max;
  const spans: LogSpan[] = [];
  let total = 0;
  for (const span of line.spans) {
    total += span.text.length;
    if (left <= 0) continue;
    if (span.text.length <= left) {
      spans.push(span);
      left -= span.text.length;
    } else {
      spans.push({ ...span, text: span.text.slice(0, left) });
      left = 0;
    }
  }
  return { spans, more: Math.max(0, total - max) };
}

/**
 * The last lines of a stretch of log as plain text, for a chat: at most
 * `n` lines and `maxChars` characters, each line at most `lineMax`. `start`
 * is where the stretch begins; past 0, its first (likely partial) line is
 * left out
 */
export function tailLines(
  bytes: Uint8Array,
  options: {
    n: number;
    maxChars: number;
    start?: number;
    cutAt?: number | null;
    lineMax?: number;
  }
): { lines: string[]; clipped: boolean } {
  const start = options.start ?? 0;
  const lineMax = options.lineMax ?? 2000;
  let parsed = parseLog(bytes, { start, cutAt: options.cutAt ?? null });
  let clipped = false;
  if (start > 0 && parsed.length > 0) {
    parsed = parsed.slice(1);
    clipped = true;
  }
  const texts = parsed.map((line) => {
    const t = lineText(line);
    if (t.length > lineMax) {
      clipped = true;
      return `${t.slice(0, lineMax)}… (${t.length - lineMax} more characters)`;
    }
    return t;
  });
  // A final newline leaves no empty last line
  while (texts.length > 0 && texts[texts.length - 1] === "") texts.pop();
  let lines = texts.slice(-Math.max(1, options.n));
  if (lines.length < texts.length) clipped = true;
  let total = lines.reduce((sum, l) => sum + l.length + 1, 0);
  while (lines.length > 1 && total > options.maxChars) {
    total -= lines[0].length + 1;
    lines = lines.slice(1);
    clipped = true;
  }
  if (lines.length === 1 && lines[0].length > options.maxChars) {
    lines = [lines[0].slice(-options.maxChars)];
    clipped = true;
  }
  return { lines, clipped };
}
