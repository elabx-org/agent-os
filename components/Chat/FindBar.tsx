"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { ChevronDown, ChevronUp, Loader2, X } from "lucide-react";
import { isMacLike } from "@/hooks/useViewShortcuts";
import { cn } from "@/lib/utils";
import {
  FIND_DEBOUNCE_MS,
  findMatches,
  findStatus,
  keepCurrent,
  matchRanges,
  step,
  updateIndex,
  type FindIndex,
  type FindMatch,
} from "./find-model";
import type { ResultItem, Row } from "./rows";
import type { LoadAllState } from "./useTranscript";

/** Rows each side of the current match whose matches are marked */
const MARK_NEAR = 40;
/** Marks drawn at most */
const MARK_MAX = 400;
const ALL = "agentos-find";
const CURRENT = "agentos-find-current";
/**
 * The marks' look, with the bar (the CSS build doesn't read ::highlight).
 * Fixed colours, the same in dark and light and on the owner's coloured
 * bubbles: every match a light yellow wash with a yellow underline (seen
 * on any background, not by colour alone), the current one solid yellow
 * with near-black text
 */
const HIGHLIGHT_CSS = `
html[data-look="next"] ::highlight(${ALL}) {
  background-color: rgba(250, 204, 21, 0.3);
  text-decoration: underline 2px #facc15;
  text-underline-offset: 3px;
  color: inherit;
}
html[data-look="next"] ::highlight(${CURRENT}) {
  background-color: #fde047;
  text-decoration: none;
  color: #111114;
}
@media (forced-colors: active) {
  html[data-look="next"] ::highlight(${ALL}) { background-color: Mark; color: MarkText; }
  html[data-look="next"] ::highlight(${CURRENT}) { background-color: Highlight; color: HighlightText; }
}`;

interface HighlightRegistry {
  set: (name: string, value: unknown) => void;
  delete: (name: string) => void;
}

/** The CSS Custom Highlight API, where the web view has it */
function highlights(): {
  registry: HighlightRegistry;
  make: (ranges: Range[]) => unknown;
} | null {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS;
  const Ctor = (globalThis as { Highlight?: new (...r: Range[]) => unknown })
    .Highlight;
  if (!css?.highlights || !Ctor) return null;
  return { registry: css.highlights, make: (ranges) => new Ctor(...ranges) };
}

/** What the search doesn't read, so it isn't marked: diffs and raw output */
const UNSEARCHED = ".mini-diff, [data-nx='raw']";

/** Each place the query falls in an element's searched text nodes */
function rangesIn(el: Element, query: string, limit: number): Range[] {
  const out: Range[] = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement?.closest(UNSEARCHED)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent ?? "";
    if (!text.trim()) continue;
    for (const [start, end] of matchRanges(text, query)) {
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      out.push(range);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

/**
 * Find in chat (the new look): a small bar over the chat that searches the
 * whole conversation the chat can show (the owner's words, Claude's, and
 * the plain result lines), steps through the matches and marks them. The
 * browser's own find works everywhere else
 */
export function FindBar({
  rows,
  results,
  findItem,
  rowElement,
  truncated,
  loadAll,
  all,
  loadedCount,
  touch,
  onClose,
  fallbackFocus,
}: {
  rows: readonly Row[];
  results: ReadonlyMap<string, ResultItem>;
  /** The row's element, in whichever list (or page of the book) holds it;
      scrolling to it stops the chat following new output */
  findItem: (rowId: string) => HTMLElement | null;
  /** The same lookup without that, for marking */
  rowElement: (rowId: string) => HTMLElement | null;
  truncated: boolean;
  loadAll: (o?: { maxPages?: number }) => Promise<LoadAllState>;
  all: LoadAllState;
  /** Messages loaded so far, for the progress line */
  loadedCount: number;
  touch: boolean;
  onClose: () => void;
  /** Where the keyboard goes on close when where it was has gone (the composer) */
  fallbackFocus?: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [current, setCurrent] = useState<FindMatch | null>(null);

  // Where the keyboard was, to give it back on close
  const returnTo = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const prev = document.activeElement;
    // A menu item or a sheet's button is gone by the time the bar closes
    returnTo.current =
      prev instanceof HTMLElement &&
      prev !== document.body &&
      !prev.closest("[role=menu], [role=menuitem], [role=dialog]")
        ? prev
        : null;
    inputRef.current?.focus({ preventScroll: true });
    // Opened from a sheet: the sheet hands focus back to its trigger as it
    // closes, after this. Take it once more unless the owner moved on
    const again = setTimeout(() => {
      const now = document.activeElement;
      const typing =
        now instanceof HTMLElement &&
        (now.isContentEditable ||
          /^(INPUT|TEXTAREA|SELECT)$/.test(now.tagName));
      if (!typing) inputRef.current?.focus({ preventScroll: true });
    }, 450);
    return () => clearTimeout(again);
  }, []);
  const close = useCallback(() => {
    onClose();
    const back = returnTo.current;
    if (back && back.isConnected) back.focus({ preventScroll: true });
    else fallbackFocus?.();
  }, [onClose, fallbackFocus]);

  // The whole conversation, not only what's loaded
  const asked = useRef(false);
  useEffect(() => {
    if (!truncated || asked.current) return;
    asked.current = true;
    void loadAll();
  }, [truncated, loadAll]);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(text), FIND_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [text]);

  // Only new or changed rows are read again as output arrives
  const indexRef = useRef<FindIndex | null>(null);
  const index = useMemo(() => {
    indexRef.current = updateIndex(indexRef.current, rows, results);
    return indexRef.current;
  }, [rows, results]);
  const result = useMemo(
    () => findMatches(index, rows, query),
    [index, rows, query]
  );
  const at = keepCurrent(result.matches, current);
  const status = findStatus(result, at, query);

  // A new query starts at the latest match, nearest where the reader is
  const reduced = useRef(false);
  useEffect(() => {
    reduced.current = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;
  }, []);
  const show = useCallback(
    (match: FindMatch | undefined, instant = false) => {
      if (!match) return;
      setCurrent(match);
      const el = findItem(match.rowId);
      if (!el) return;
      // A match in the summarised part: open it
      if (el instanceof HTMLDetailsElement) el.open = true;
      el.querySelectorAll("details:not([open])").forEach((d) => {
        (d as HTMLDetailsElement).open = true;
      });
      el.scrollIntoView({
        block: "center",
        behavior: reduced.current || instant ? "auto" : "smooth",
      });
    },
    [findItem]
  );
  // (or the first matches, when earlier pages bring them in later; never
  // when new output brings one: the view doesn't move on its own)
  const shownFor = useRef("");
  const hasCurrent = current != null;
  useEffect(() => {
    const fresh = query !== shownFor.current;
    if (!fresh && (hasCurrent || !result.matches.length || !all.running))
      return;
    shownFor.current = query;
    const last = result.matches[result.matches.length - 1];
    if (last) show(last, all.running);
    else setCurrent(null);
  }, [query, result, show, hasCurrent, all.running]);

  // Earlier pages arriving keep the chat's place at the bottom: until the
  // owner steps, bring the latest match back into view as they land. Only
  // while pages land (and as the last one does): new output at the end
  // never moves the view
  const stepped = useRef(false);
  useEffect(() => {
    stepped.current = false;
  }, [query]);
  const count = result.matches.length;
  const loading = all.running;
  const landing = useRef(false);
  if (loading) landing.current = true;
  const latest = useRef({ matches: result.matches, show });
  latest.current = { matches: result.matches, show };
  useEffect(() => {
    if (!landing.current) return;
    if (!loading) landing.current = false;
    if (stepped.current || !count) return;
    const timer = setTimeout(() => {
      const { matches, show: showMatch } = latest.current;
      // At once: a smooth scroll is cut short by the next page landing
      showMatch(matches[matches.length - 1], true);
    }, 120);
    return () => clearTimeout(timer);
  }, [count, loading]);

  const go = (dir: 1 | -1) => {
    const next = step(result.matches.length, at, dir);
    stepped.current = true;
    if (next >= 0) show(result.matches[next]);
  };

  // Marks: every match near the current one, and the current one strongly
  useEffect(() => {
    const hl = highlights();
    const match = at >= 0 ? result.matches[at] : null;
    let marked: Element | null = null;
    const frame = requestAnimationFrame(() => {
      if (!match) return;
      const rowAt = rows.findIndex((r) => r.id === match.rowId);
      if (!hl) {
        // No highlights here: the current row gets an outline instead
        marked = rowElement(match.rowId);
        marked?.setAttribute("data-find-current", "");
        return;
      }
      const near = new Set(
        rows
          .slice(Math.max(0, rowAt - MARK_NEAR), rowAt + MARK_NEAR + 1)
          .map((r) => r.id)
      );
      const others: Range[] = [];
      let currentRange: Range | null = null;
      for (const m of result.matches) {
        if (!near.has(m.rowId) || others.length >= MARK_MAX) continue;
        if (m.n > 0) continue;
        const el = rowElement(m.rowId);
        if (!el) continue;
        const ranges = rangesIn(el, query, MARK_MAX - others.length);
        if (m.rowId === match.rowId)
          currentRange = ranges[match.n] ?? ranges[0] ?? null;
        others.push(...ranges);
      }
      hl.registry.set(ALL, hl.make(others));
      if (currentRange) hl.registry.set(CURRENT, hl.make([currentRange]));
      else hl.registry.delete(CURRENT);
    });
    return () => {
      cancelAnimationFrame(frame);
      marked?.removeAttribute("data-find-current");
      hl?.registry.delete(ALL);
      hl?.registry.delete(CURRENT);
    };
  }, [at, result, rows, query, rowElement]);

  const mac = useMemo(() => isMacLike(), []);
  // Escape closes from anywhere in the bar (the field or a button)
  const onBarKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // The pane's and composer's keys stay theirs; Escape here is the bar's
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const mod = mac ? e.metaKey : e.ctrlKey;
    if (e.key === "Escape") return;
    if (e.key === "Enter" || (mod && e.key.toLowerCase() === "g")) {
      e.preventDefault();
      go(e.shiftKey ? -1 : 1);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      go(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      go(-1);
    } else if (mod && e.key.toLowerCase() === "f") {
      e.preventDefault();
      inputRef.current?.select();
    }
  };

  const searching = all.running;
  const progress = searching
    ? `Searching earlier messages… ${loadedCount.toLocaleString("en")}`
    : all.capped
      ? `Searched the latest ${loadedCount.toLocaleString("en")} messages`
      : null;
  const button = cn(
    "text-nx-t3 hover:text-foreground hover:bg-nx-b3 grid flex-none place-items-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-[var(--nx-ac2)] disabled:opacity-40",
    touch ? "h-[38px] w-[38px]" : "h-7 w-7"
  );
  return (
    <div
      role="search"
      aria-label="Find in chat"
      data-nx="find-bar"
      onKeyDown={onBarKeyDown}
      className={cn(
        "bg-nx-b2 border-nx-ln flex min-w-0 shrink-0 flex-col gap-1 border shadow-sm focus-within:border-[var(--nx-ac2)]",
        touch
          ? "mx-3 mt-2 rounded-[var(--nx-card-radius)] px-2 py-1.5"
          : "mt-2 mr-4 ml-auto w-[320px] max-w-[calc(100%-2rem)] rounded-[var(--nx-card-radius)] px-1.5 py-1"
      )}
    >
      <style>{HIGHLIGHT_CSS}</style>
      <div className="flex min-w-0 items-center gap-1">
        <input
          ref={inputRef}
          type="search"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          aria-label="Find in chat"
          aria-describedby="find-in-chat-status"
          placeholder="Find in chat"
          enterKeyHint="search"
          autoComplete="off"
          spellCheck={false}
          className={cn(
            "text-foreground placeholder:text-nx-t3 min-w-0 flex-1 bg-transparent px-1.5 outline-none [&::-webkit-search-cancel-button]:hidden",
            touch ? "h-[38px] text-[16px]" : "h-7 text-[13px]"
          )}
        />
        <span
          id="find-in-chat-status"
          role="status"
          aria-live="polite"
          className="text-nx-t3 flex-none text-[12px] tabular-nums"
        >
          {status}
        </span>
        <button
          type="button"
          onClick={() => go(-1)}
          disabled={!result.matches.length}
          aria-label="Previous match"
          title="Previous match"
          className={button}
        >
          <ChevronUp aria-hidden className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => go(1)}
          disabled={!result.matches.length}
          aria-label="Next match"
          title="Next match"
          className={button}
        >
          <ChevronDown aria-hidden className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={close}
          aria-label="Close find"
          title="Close find"
          className={button}
        >
          <X aria-hidden className="h-4 w-4" />
        </button>
      </div>
      {progress && (
        <p className="text-nx-t3 flex items-center gap-1.5 px-1.5 pb-0.5 text-[11.5px]">
          {searching && (
            <Loader2 aria-hidden className="h-3 w-3 motion-safe:animate-spin" />
          )}
          {progress}
        </p>
      )}
    </div>
  );
}
