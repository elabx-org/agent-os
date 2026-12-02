"use client";

import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { MessageSquare, SquareTerminal } from "lucide-react";
import {
  SPLIT_DEFAULT,
  chatWidth,
  edgeRatio,
  ratioFor,
  splitRange,
  stepRatio,
} from "@/lib/split";
import { setSplitRatio } from "@/stores/split";

/**
 * The line between chat and terminal side by side (New look, desktop). A
 * drag moves a ghost line only and commits on release, so the terminal
 * refits once; the arrow keys step it, Home and End go to the edges, and
 * Enter or a double-click puts it back.
 */
export function SplitDivider({
  width,
  rem = 16,
  ratio,
  style,
}: {
  /** The pane's content width, px */
  width: number;
  /** The root font size, px (the sides' minimums follow it) */
  rem?: number;
  ratio: number;
  style?: CSSProperties;
}) {
  const lineRef = useRef<HTMLDivElement>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<{ left: number; top: number; height: number } | null>(
    null
  );
  const lastRef = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const chat = chatWidth(width, ratio, rem);
  const percent = Math.round((chat / Math.max(width, 1)) * 100);
  const range = splitRange(width, rem);

  const ghostAt = (clientX: number) => {
    const box = boxRef.current;
    const ghost = ghostRef.current;
    if (!box || !ghost) return;
    const px = chatWidth(width, (clientX - box.left) / Math.max(width, 1), rem);
    lastRef.current = px;
    ghost.style.transform = `translateX(${box.left + px}px)`;
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const grid = lineRef.current?.parentElement;
    if (!grid) return;
    e.preventDefault();
    const rect = grid.getBoundingClientRect();
    boxRef.current = { left: rect.left, top: rect.top, height: rect.height };
    lastRef.current = null;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    requestAnimationFrame(() => ghostAt(e.clientX));
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (dragging) ghostAt(e.clientX);
  };
  const end = (commit: boolean) => {
    setDragging(false);
    const px = lastRef.current;
    lastRef.current = null;
    if (commit && px !== null && px !== chat)
      setSplitRatio(ratioFor(width, px, rem));
  };

  // Escape mid-drag puts it back where it was
  useEffect(() => {
    if (!dragging) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      lastRef.current = null;
      setDragging(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [dragging]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    let next: number | null = null;
    if (e.key === "ArrowLeft") next = stepRatio(ratio, width, -1, rem);
    else if (e.key === "ArrowRight") next = stepRatio(ratio, width, 1, rem);
    else if (e.key === "Home") next = edgeRatio(width, "min", rem);
    else if (e.key === "End") next = edgeRatio(width, "max", rem);
    else if (e.key === "Enter") next = SPLIT_DEFAULT;
    if (next === null) return;
    e.preventDefault();
    e.stopPropagation();
    setSplitRatio(next);
  };

  const box = boxRef.current;
  return (
    <div
      ref={lineRef}
      data-nx="split-divider"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize chat and terminal"
      aria-valuemin={range.min}
      aria-valuemax={range.max}
      aria-valuenow={percent}
      tabIndex={0}
      style={style}
      onKeyDown={onKeyDown}
      onDoubleClick={() => setSplitRatio(SPLIT_DEFAULT)}
    >
      <div
        data-nx="grip"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => end(true)}
        onPointerCancel={() => end(false)}
        onLostPointerCapture={() => dragging && end(false)}
      />
      {dragging &&
        // Over the whole window while dragging: the terminal neither selects
        // nor takes the moves, and nothing lays out until the release
        createPortal(
          <div
            data-nx="split-drag"
            aria-hidden
            style={{ position: "fixed", inset: 0, zIndex: 60 }}
          >
            <div
              ref={ghostRef}
              data-nx="split-ghost"
              style={{
                top: box?.top ?? 0,
                height: box?.height ?? 0,
                bottom: "auto",
                transform: `translateX(${(box?.left ?? 0) + chat}px)`,
              }}
            />
          </div>,
          document.body
        )}
    </div>
  );
}

/** The thin heading over each side of the split */
export function SplitCaption({
  kind,
  style,
}: {
  kind: "chat" | "terminal";
  style?: CSSProperties;
}) {
  const Icon = kind === "chat" ? MessageSquare : SquareTerminal;
  return (
    <div data-nx="split-caption" style={style}>
      <Icon aria-hidden className="h-3.5 w-3.5 shrink-0" />
      {kind === "chat" ? "Chat" : "Terminal"}
      <span data-nx="sub">
        {kind === "chat" ? "Read and reply" : "Claude Code as it runs"}
      </span>
    </div>
  );
}
