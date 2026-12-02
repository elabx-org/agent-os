"use client";

import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { useCommandLog } from "@/data/command-log";
import { useCommandLive } from "@/data/commands";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import {
  clipLine,
  parseLog,
  type LogLine,
  type Tone,
} from "@/lib/commands/log-text";
import {
  COPY_LINES,
  LINE_SHOW,
  bytesText,
  cutText,
} from "@/lib/commands/log-view";
import { cn } from "@/lib/utils";

/** The few colours a command's output may use, fixed: nothing else gets through */
const TONE: Record<Tone, string> = {
  red: "text-[color:var(--log-red)]",
  green: "text-[color:var(--log-green)]",
  yellow: "text-[color:var(--log-yellow)]",
  blue: "text-[color:var(--log-blue)]",
  magenta: "text-[color:var(--log-magenta)]",
  cyan: "text-[color:var(--log-cyan)]",
  dim: "text-muted-foreground",
};

const TOOL =
  "nx-desk:h-[var(--nx-btn-sm)] nx-desk:text-[length:var(--nx-fs-sm)] h-[38px] rounded-full px-3 text-[14px] font-medium focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50";

/** One line of output, as text nodes only */
const Line = memo(function Line({
  line,
  open,
  lineKey,
  onOpen,
}: {
  line: LogLine;
  open: boolean;
  lineKey: string;
  onOpen: (key: string) => void;
}) {
  if (line.kind === "cut")
    return (
      <div
        role="separator"
        className="text-muted-foreground my-2 flex items-center gap-3 font-sans text-[13px]"
      >
        <span aria-hidden className="bg-border h-px flex-1" />
        <span className="min-w-0 text-center">{cutText(line.dropped)}</span>
        <span aria-hidden className="bg-border h-px flex-1" />
      </div>
    );
  const { spans, more } = open
    ? { spans: line.spans, more: 0 }
    : clipLine(line, LINE_SHOW);
  return (
    <div className="min-h-[1.45em]">
      {spans.map((s, i) => (
        <span
          key={i}
          className={cn(s.tone && TONE[s.tone], s.bold && "font-semibold")}
        >
          {s.text}
        </span>
      ))}
      {more > 0 && (
        <button
          type="button"
          onClick={() => onOpen(lineKey)}
          className="hover:text-foreground focus-visible:ring-ring mx-1 rounded px-1 font-sans text-[12px] text-[color:var(--log-blue)] underline underline-offset-2 focus-visible:ring-2 focus-visible:outline-none"
        >
          Show the rest of this line ({more.toLocaleString("en-GB")} more
          characters)
        </button>
      )}
    </div>
  );
});

/**
 * The block the output sits in: the grey code surface in both themes, never
 * terminal black (styles/next.css .run-log)
 */
function Raw({
  children,
  className,
  ...rest
}: {
  children: ReactNode;
  className?: string;
  ref?: React.Ref<HTMLDivElement>;
} & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...rest}
      className={cn(
        "run-log nx-desk:text-[12.5px] rounded-[10px] px-3 py-2.5 font-mono text-[13px] leading-[1.45] [overflow-wrap:anywhere] whitespace-pre-wrap",
        className
      )}
    >
      {children}
    </div>
  );
}

/**
 * A command run's output, opened by the person: its end first, following
 * live while it runs (paused by scrolling up), earlier output on asking,
 * the cut where its middle was left out, and the newest output while that
 * middle is held back. Text only: colours map to a few fixed tones,
 * everything else in it is dropped (lib/commands/log-text.ts)
 */
export function RunLog({
  id,
  live,
  size,
  dropped,
  held,
  gone,
  touch,
  short,
}: {
  /** The cmd_ id */
  id: string;
  /**
   * Output can come now (it is being set up or runs, and its machine is
   * there): open at first, and it follows
   */
  live: boolean;
  /** Bytes the hub has, from the run's facts */
  size: number;
  /** Bytes cut from its middle */
  dropped: number;
  /** Its newest output is held back past the kept start (shown apart) */
  held: boolean;
  gone: boolean;
  touch: boolean;
  /** A short screen (the closed Duo): a shorter block */
  short: boolean;
}) {
  // Open while output can come, until the person says otherwise
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? live;
  const [paused, setPaused] = useState(false);
  const log = useCommandLog(id, {
    open: open && !gone,
    // An ended run's last output still comes in
    paused: paused && live,
  });
  const latest = useCommandLive(id, open && live && held);
  const { copy } = useCopyToClipboard();
  const box = useRef<HTMLDivElement>(null);
  /** Kept from the bottom while earlier lines go in above */
  const keep = useRef<number | null>(null);
  const [opened, setOpened] = useState<Set<string>>(() => new Set());
  const openLine = useCallback(
    (key: string) => setOpened((s) => new Set(s).add(key)),
    []
  );

  const view = log.view;
  const win = useMemo(
    () => (view ? view.window() : { lines: [], above: 0, below: 0 }),
    // The view changes in place; its version says when
    [view, log.version]
  );
  const following = live && !paused && !log.done;
  /** The box has been shown at its end once since the log opened */
  const landed = useRef(false);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) {
      landed.current = false;
      return;
    }
    if (keep.current !== null) {
      el.scrollTop = el.scrollHeight - keep.current;
      keep.current = null;
    } else if (following || (!landed.current && win.lines.length > 0)) {
      // The log is read from its end: that is where it opens, ended or not
      el.scrollTop = el.scrollHeight;
    }
    if (win.lines.length > 0) landed.current = true;
  }, [win, following]);

  const toEnd = () => {
    // The latest lines back on the page, when reading far back took them off
    if (view?.toEnd()) log.redraw();
    requestAnimationFrame(() => {
      const el = box.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
    if (live) setPaused(false);
  };
  const onScroll = () => {
    const el = box.current;
    if (!el || !following) return;
    // Scrolled up to read: it stops following until asked
    if (el.scrollHeight - el.scrollTop - el.clientHeight > 48) setPaused(true);
  };
  const earlier = async () => {
    const el = box.current;
    if (el) keep.current = el.scrollHeight - el.scrollTop;
    await log.earlier();
  };
  const copyLast = async () => {
    const text = view?.lastText(COPY_LINES) ?? "";
    if (!text) return;
    const ok = await copy(text);
    if (ok) toast.success(`Copied the last ${COPY_LINES} lines`);
    else toast.error("Couldn't copy. Select the text instead.");
  };

  const latestLines = useMemo(() => {
    const text = latest.data?.live;
    if (!text) return null;
    return parseLog(new TextEncoder().encode(text), { final: true }).slice(
      -200
    );
  }, [latest.data?.live]);

  // The newest lines stay in view as they change
  const latestBox = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = latestBox.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [latestLines]);

  const shownSize = Math.max(size, log.size);
  const hasLines = win.lines.length > 0;
  const sizeText = gone
    ? "removed"
    : shownSize > 0
      ? dropped > 0
        ? `${bytesText(shownSize)}, ${bytesText(dropped)} cut from the middle`
        : bytesText(shownSize)
      : "empty";
  const more = !!view && (win.above > 0 || view.earlier);

  let body: ReactNode;
  if (gone || log.status === "gone")
    body = (
      <p className="text-muted-foreground text-[14px]">
        The log was removed to save space.
      </p>
    );
  else if (!view && log.status === "error")
    body = <LogError retry={log.retry} />;
  else if (!view)
    body = (
      <p className="text-muted-foreground text-[14px]" aria-busy>
        Loading the log…
      </p>
    );
  else
    body = (
      <>
        <Raw
          ref={box}
          role="log"
          aria-live="off"
          aria-label="Output"
          tabIndex={0}
          onScroll={onScroll}
          className={cn(
            "focus-visible:ring-ring overflow-x-hidden overflow-y-auto overscroll-contain focus-visible:ring-2 focus-visible:outline-none",
            short ? "max-h-[50vh]" : "max-h-[60vh]"
          )}
        >
          {more && (
            <div className="mb-2 font-sans">
              <button
                type="button"
                disabled={log.loadingEarlier}
                onClick={() => void earlier()}
                className={cn(
                  TOOL,
                  "bg-foreground/[0.07] text-foreground hover:bg-foreground/[0.12]"
                )}
              >
                {log.loadingEarlier ? "Loading…" : "Show earlier output"}
              </button>
            </div>
          )}
          {hasLines ? (
            win.lines.map((line, i) => {
              const key = `${view.start}:${win.above + i}`;
              return (
                <Line
                  key={key}
                  line={line}
                  open={opened.has(key)}
                  lineKey={key}
                  onOpen={openLine}
                />
              );
            })
          ) : (
            <p className="text-muted-foreground font-sans text-[14px]">
              {log.done ? "It printed nothing." : "No output yet."}
            </p>
          )}
          {win.below > 0 && (
            <div className="mt-2 font-sans">
              <button
                type="button"
                onClick={toEnd}
                className={cn(
                  TOOL,
                  "bg-foreground/[0.07] text-foreground hover:bg-foreground/[0.12]"
                )}
              >
                {`Show later output (${win.below.toLocaleString("en-GB")} more lines)`}
              </button>
            </div>
          )}
        </Raw>
        {log.status === "error" && <LogError retry={log.retry} />}
        {live && held && latestLines && (
          <section className="flex flex-col gap-1.5">
            <h4 className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] text-[13px] font-semibold">
              Latest output
            </h4>
            <p className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] text-[13px]">
              The log keeps the start and the end of a long output. While it
              runs, the newest lines show here.
            </p>
            <Raw
              ref={latestBox}
              className="max-h-[30vh] overflow-x-hidden overflow-y-auto"
            >
              {latestLines.map((line, i) => (
                <Line
                  key={i}
                  line={line}
                  open={opened.has(`latest:${i}`)}
                  lineKey={`latest:${i}`}
                  onOpen={openLine}
                />
              ))}
            </Raw>
          </section>
        )}
      </>
    );

  return (
    <section aria-label="Log" className="flex min-w-0 flex-col gap-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setChosen(!open)}
        className={cn(
          "focus-visible:ring-ring -mx-1 flex items-center gap-1.5 self-start rounded-md px-1 text-left focus-visible:ring-2 focus-visible:outline-none",
          touch ? "min-h-[44px]" : "min-h-[30px]"
        )}
      >
        {open ? (
          <ChevronDown aria-hidden className="h-4 w-4 flex-none" />
        ) : (
          <ChevronRight aria-hidden className="h-4 w-4 flex-none" />
        )}
        <span className="nx-desk:text-[length:var(--nx-fs)] text-[16px] font-semibold">
          Log
        </span>
        <span className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] text-[14px]">
          {sizeText}
        </span>
        {live && (
          <span className="text-nx-run bg-nx-run-bg rounded-full px-2 text-[12px] font-semibold">
            Live
          </span>
        )}
      </button>
      {open && (
        <>
          {view && !gone && log.status !== "gone" && (
            <div
              role="toolbar"
              aria-label="Log"
              className="flex flex-wrap items-center gap-2"
            >
              {live && !log.done && (
                <button
                  type="button"
                  aria-pressed={!paused}
                  onClick={() => (paused ? toEnd() : setPaused(true))}
                  className={cn(TOOL, "pill-secondary pill")}
                >
                  {paused ? "Follow" : "Pause"}
                </button>
              )}
              <button
                type="button"
                onClick={toEnd}
                disabled={!hasLines}
                className={cn(TOOL, "pill-secondary pill")}
              >
                Jump to end
              </button>
              <button
                type="button"
                onClick={() => void copyLast()}
                disabled={!hasLines}
                className={cn(TOOL, "pill-secondary pill")}
              >
                {`Copy last ${COPY_LINES} lines`}
              </button>
              {paused && live && !log.done && (
                <span className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] text-[13px]">
                  Paused. New output waits.
                </span>
              )}
            </div>
          )}
          {body}
        </>
      )}
    </section>
  );
}

function LogError({ retry }: { retry: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <p className="text-muted-foreground text-[14px]">
        Could not load the log.
      </p>
      <button
        type="button"
        onClick={retry}
        className={cn(TOOL, "pill pill-secondary")}
      >
        Try again
      </button>
    </div>
  );
}
