"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatItem } from "@/lib/claude-transcript";

const POLL_MS = 1500;

interface TranscriptResponse {
  sessionId?: string;
  items?: ChatItem[];
  offset?: number;
  start?: number;
  truncated?: boolean;
  reset?: boolean;
  notFound?: boolean;
  unsupported?: boolean;
}

export type PageResult = "loaded" | "busy" | "none" | "failed";

/** loadAll's progress: pages loaded so far, and whether it reached the start */
export interface LoadAllState {
  running: boolean;
  pages: number;
  /** Everything from the conversation's start is loaded */
  complete: boolean;
  /** Stopped at maxPages with more above */
  capped: boolean;
}

/** Pages loadAll reads at most (find in chat, export, a deep pin jump) */
export const LOAD_ALL_PAGES = 80;
const IDLE_ALL: LoadAllState = {
  running: false,
  pages: 0,
  complete: false,
  capped: false,
};

/** `base` is the session's API path, or one of its subagents' */
export function useTranscript(base: string, active: boolean) {
  const [items, setItems] = useState<ChatItem[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "missing">(
    "loading"
  );
  // The base the state was last read for (the state lags a switch)
  const [settledFor, setSettledFor] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const busy = useRef(false);
  const cursor = useRef<{ offset?: number; sid?: string; start?: number }>({});

  useEffect(() => {
    cursor.current = {};
    allRun.current++;
    setAll(IDLE_ALL);
    setItems([]);
    setState("loading");
    setSettledFor(null);
  }, [base]);

  // The page of history above what's shown: how it went, for loadAll
  const loadEarlier = useCallback(async (): Promise<PageResult> => {
    const { start, sid } = cursor.current;
    if (start === undefined || start <= 0) return "none";
    if (busy.current) return "busy";
    busy.current = true;
    setLoadingEarlier(true);
    try {
      const res = await fetch(
        `${base}/transcript?before=${start}&sid=${sid ?? ""}`
      );
      const data: TranscriptResponse = await res.json();
      // A different Claude session now: the poll will start over
      if (!data.items || data.reset || cursor.current.start !== start)
        return "failed";
      cursor.current.start = data.start;
      setItems((prev) => [...data.items!, ...prev]);
      setTruncated(!!data.truncated);
      return "loaded";
    } catch {
      // Try again on the next scroll up
      return "failed";
    } finally {
      busy.current = false;
      setLoadingEarlier(false);
    }
  }, [base]);

  // The whole conversation, page by page (find in chat, export, a pin far
  // up): only new look screens call it. Loaded pages stay in the chat, as
  // scrolling up would leave them
  const [all, setAll] = useState<LoadAllState>(IDLE_ALL);
  const allRun = useRef(0);
  const loadAll = useCallback(
    async ({
      maxPages = LOAD_ALL_PAGES,
    }: { maxPages?: number } = {}): Promise<LoadAllState> => {
      const run = ++allRun.current;
      let pages = 0;
      let failures = 0;
      const more = () =>
        cursor.current.start !== undefined && cursor.current.start > 0;
      setAll({ running: true, pages: 0, complete: !more(), capped: false });
      while (more() && pages < maxPages && failures < 3) {
        if (allRun.current !== run) break;
        const result = await loadEarlier();
        if (result === "loaded") {
          pages++;
          setAll({ running: true, pages, complete: false, capped: false });
        } else if (result === "busy") {
          await new Promise((r) => setTimeout(r, 100));
        } else if (result === "failed") failures++;
        else break;
      }
      const done: LoadAllState = {
        running: false,
        pages,
        complete: !more(),
        capped: more() && pages >= maxPages,
      };
      if (allRun.current === run) setAll(done);
      return done;
    },
    [loadEarlier]
  );

  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;

    const poll = async () => {
      const { offset, sid } = cursor.current;
      const qs =
        offset === undefined ? "" : `?since=${offset}&sid=${sid ?? ""}`;
      try {
        const res = await fetch(`${base}/transcript${qs}`);
        const data: TranscriptResponse = await res.json();
        if (stopped) return;
        if (data.notFound || data.unsupported || !data.items) {
          setState("missing");
          setSettledFor(base);
        } else {
          const fresh = offset === undefined || data.reset;
          cursor.current = {
            ...cursor.current,
            offset: data.offset,
            sid: data.sessionId,
          };
          if (fresh) {
            cursor.current.start = data.start;
            setItems(data.items);
            setTruncated(!!data.truncated);
          } else if (data.items.length) {
            setItems((prev) => [...prev, ...data.items!]);
          }
          setState("ready");
          setSettledFor(base);
        }
      } catch {
        // Keep what we have; try again next tick
      }
      if (!stopped) timer = setTimeout(poll, POLL_MS);
    };
    poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [base, active]);

  return {
    items,
    state,
    settledFor,
    truncated,
    loadEarlier,
    loadingEarlier,
    loadAll,
    all,
  };
}
