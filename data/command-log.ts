"use client";

/**
 * A command run's log on its page (components/Runs/RunLog.tsx): its end
 * first, then whatever follows, read by byte offset every 1.5s while it
 * is open, not paused and the page is in view, until all of it is here.
 * Earlier output comes on asking. Nothing is asked while it is closed.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  LOG_STEP,
  LogView,
  earlierFrom,
  firstFrom,
} from "@/lib/commands/log-view";
import { readCommandLog, type LogPiece } from "./commands";

export type LogStatus = "idle" | "loading" | "ready" | "gone" | "error";

const POLL_MS = 1500;

export interface CommandLog {
  view: LogView | null;
  status: LogStatus;
  /** Bytes the hub has */
  size: number;
  /** All of it is here and read */
  done: boolean;
  /** Changes whenever the view does */
  version: number;
  /** Reading earlier output */
  loadingEarlier: boolean;
  earlier: () => Promise<void>;
  retry: () => void;
  /** The view changed in place (back to its end): draw it again */
  redraw: () => void;
}

export function useCommandLog(
  id: string,
  { open, paused }: { open: boolean; paused: boolean }
): CommandLog {
  const viewRef = useRef<LogView | null>(null);
  const [view, setView] = useState<LogView | null>(null);
  /** Where the cut line is, from the last read */
  const cutRef = useRef<number | null>(null);
  const [status, setStatus] = useState<LogStatus>("idle");
  const [size, setSize] = useState(0);
  const [done, setDone] = useState(false);
  const [version, setVersion] = useState(0);
  const [kick, setKick] = useState(0);
  const [loadingEarlier, setLoadingEarlier] = useState(false);

  useEffect(() => {
    if (!open || paused || done) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = (ms: number) => {
      if (!stopped) timer = setTimeout(() => void step(), ms);
    };
    const settle = (piece: LogPiece, view: LogView) => {
      cutRef.current = piece.cutAt;
      setSize(piece.size);
      if (piece.final && view.end >= piece.size) {
        view.finish();
        setDone(true);
      }
      setStatus("ready");
      setVersion(view.version);
    };
    const step = async (): Promise<void> => {
      if (stopped) return;
      if (document.visibilityState === "hidden") return later(POLL_MS);
      try {
        let view = viewRef.current;
        if (!view) {
          setStatus((s) => (s === "ready" ? s : "loading"));
          let piece = await readCommandLog(id, { tail: LOG_STEP });
          if (stopped) return;
          if (!piece) return setStatus("gone");
          // Never start inside the cut line: from its start instead
          const from = firstFrom(piece.size, piece.cutAt);
          if (from !== piece.from) {
            piece = await readCommandLog(id, { from, max: LOG_STEP });
            if (stopped) return;
            if (!piece) return setStatus("gone");
          }
          view = new LogView(piece.from, piece.cutAt);
          view.append(piece.bytes, piece.from);
          viewRef.current = view;
          setView(view);
          settle(piece, view);
          if (!view.finished) later(POLL_MS);
          return;
        }
        const piece = await readCommandLog(id, {
          from: view.end,
          max: LOG_STEP,
        });
        if (stopped) return;
        if (!piece) return setStatus("gone");
        view.learnCut(piece.cutAt);
        view.append(piece.bytes, piece.from);
        settle(piece, view);
        // A long log catches up at once, then follows at its pace
        if (!view.finished) later(piece.bytes.length >= LOG_STEP ? 0 : POLL_MS);
      } catch {
        if (!stopped) setStatus("error");
      }
    };
    const onShow = () => {
      if (document.visibilityState === "visible" && timer === undefined)
        void step();
    };
    void step();
    document.addEventListener("visibilitychange", onShow);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [id, open, paused, done, kick]);

  const earlier = useCallback(async () => {
    const view = viewRef.current;
    if (!view) return;
    if (view.showMore()) {
      setVersion(view.version);
      return;
    }
    if (!view.earlier) return;
    setLoadingEarlier(true);
    try {
      const start = view.start;
      // The cut's place is in the lines read so far, when known
      const from = earlierFrom(start, cutRef.current);
      const piece = await readCommandLog(id, { from, max: start - from });
      if (!piece) setStatus("gone");
      else if (viewRef.current === view) {
        view.learnCut(piece.cutAt);
        view.prepend(piece.bytes.subarray(0, start - piece.from), piece.from);
        setVersion(view.version);
      }
    } catch {
      setStatus("error");
    } finally {
      setLoadingEarlier(false);
    }
  }, [id]);

  const redraw = useCallback(() => {
    const view = viewRef.current;
    if (view) setVersion(view.version);
  }, []);

  const retry = useCallback(() => {
    setStatus((s) => (s === "error" ? "loading" : s));
    setKick((k) => k + 1);
  }, []);

  return {
    view,
    status,
    size,
    done,
    version,
    loadingEarlier,
    earlier,
    retry,
    redraw,
  };
}
