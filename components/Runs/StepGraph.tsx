"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { Check, Minus, Slash, X } from "lucide-react";
import { stepLabel, stepMeta } from "@/lib/runs/screen";
import {
  flatSteps,
  type RunColumn,
  type RunGraph,
  type RunStep,
  type StepState,
} from "@/lib/runs/steps";
import { cn } from "@/lib/utils";

/**
 * A step's state as a mark: a shape and a colour, never the colour alone
 * (the word sits beside it). Passed a tick, failed a cross, going a turning
 * ring (still with reduced motion), waiting a dashed ring, cancelled a
 * slash, skipped a dash
 */
export function StepIcon({
  state,
  className,
}: {
  state: StepState;
  className?: string;
}) {
  const base = cn(
    "relative grid h-[18px] w-[18px] flex-none place-items-center rounded-full nx-desk:h-4 nx-desk:w-4",
    className
  );
  const icon = "h-[11px] w-[11px] nx-desk:h-[10px] nx-desk:w-[10px]";
  switch (state) {
    case "passed":
      return (
        <span aria-hidden className={cn(base, "bg-nx-ok-bg text-nx-ok")}>
          <Check className={icon} strokeWidth={3} />
        </span>
      );
    case "failed":
      return (
        <span aria-hidden className={cn(base, "bg-nx-bad-bg text-nx-bad")}>
          <X className={icon} strokeWidth={3} />
        </span>
      );
    case "going":
      return (
        <span aria-hidden className={base}>
          <span className="border-nx-run-bg border-t-nx-run border-r-nx-run absolute inset-0 rounded-full border-2 motion-safe:animate-spin" />
        </span>
      );
    case "waiting":
      return (
        <span aria-hidden className={base}>
          <span className="border-nx-q absolute inset-0 rounded-full border-[1.5px] border-dashed" />
        </span>
      );
    case "cancelled":
      return (
        <span
          aria-hidden
          className={cn(base, "bg-foreground/10 text-muted-foreground")}
        >
          <Slash className={icon} strokeWidth={3} />
        </span>
      );
    case "skipped":
      return (
        <span
          aria-hidden
          className={cn(base, "bg-foreground/[0.06] text-muted-foreground")}
        >
          <Minus className={icon} strokeWidth={3} />
        </span>
      );
  }
}

const dim = (s: StepState) => s === "waiting" || s === "skipped";

/** A column's steps shown on the narrow list before "Show more" */
const LIST_SHOW = 6;
const LIST_FOLD = 8;

/**
 * The run's steps. "row": columns left to right in their own sideways
 * scroller (desktop, the open Duo). "list": the same steps top to bottom,
 * grouped by column (the phone, the closed Duo). One step is picked; the
 * keyboard moves through them with the arrow keys (roving focus)
 */
export function StepGraph({
  graph,
  picked,
  onPick,
  now,
  layout,
  closedDuo,
}: {
  graph: RunGraph;
  picked: string | null;
  onPick: (id: string) => void;
  now: number;
  layout: "row" | "list";
  /** The closed Duo: its smaller rows */
  closedDuo?: boolean;
}) {
  const steps = flatSteps(graph);
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const scroller = useRef<HTMLDivElement>(null);
  /** Focus follows a pick made from the keyboard */
  const fromKeys = useRef(false);
  const [opened, setOpened] = useState<Set<string>>(() => new Set());

  // Which sides have columns scrolled out of view: faded, so they show
  const [edges, setEdges] = useState({ left: false, right: false });
  const edgesNow = () => {
    const el = scroller.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setEdges((e) =>
      e.left === left && e.right === right ? e : { left, right }
    );
  };
  const edgesRef = useRef(edgesNow);
  edgesRef.current = edgesNow;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => edgesRef.current());
    ro.observe(el);
    edgesRef.current();
    return () => ro.disconnect();
  }, [layout, steps.length]);

  const tabStop =
    steps.find((s) => s.id === picked)?.id ?? steps[0]?.id ?? null;

  // The picked node in view inside the graph's own scrollers, never the page's
  useLayoutEffect(() => {
    if (!picked) return;
    const node = refs.current.get(picked);
    if (!node) return;
    if (fromKeys.current) {
      fromKeys.current = false;
      node.focus({ preventScroll: true });
    }
    const keepIn = (box: HTMLElement | null) => {
      if (!box) return;
      const b = box.getBoundingClientRect();
      const n = node.getBoundingClientRect();
      if (n.left < b.left) box.scrollLeft -= b.left - n.left + 16;
      else if (n.right > b.right) box.scrollLeft += n.right - b.right + 16;
      if (n.top < b.top) box.scrollTop -= b.top - n.top + 6;
      else if (n.bottom > b.bottom) box.scrollTop += n.bottom - b.bottom + 6;
    };
    if (layout === "row") {
      keepIn(node.closest<HTMLElement>(".run-col-steps"));
      keepIn(scroller.current);
      edgesRef.current();
    }
  }, [picked, layout]);

  const move = (id: string | undefined) => {
    if (!id) return;
    fromKeys.current = true;
    onPick(id);
    // Already picked: just bring the focus there
    if (id === picked) refs.current.get(id)?.focus();
  };

  const onKey = (e: React.KeyboardEvent, step: RunStep) => {
    const flat = steps;
    const at = flat.findIndex((s) => s.id === step.id);
    let next: string | undefined;
    if (e.key === "Home") next = flat[0]?.id;
    else if (e.key === "End") next = flat[flat.length - 1]?.id;
    else if (layout === "list") {
      if (e.key === "ArrowDown") next = flat[at + 1]?.id;
      else if (e.key === "ArrowUp") next = flat[at - 1]?.id;
    } else {
      const cols = graph.columns.filter((c) => c.steps.length > 0);
      const ci = cols.findIndex((c) => c.steps.some((s) => s.id === step.id));
      const ri = cols[ci]?.steps.findIndex((s) => s.id === step.id) ?? 0;
      if (e.key === "ArrowDown") next = cols[ci]?.steps[ri + 1]?.id;
      else if (e.key === "ArrowUp") next = cols[ci]?.steps[ri - 1]?.id;
      else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        const col = cols[ci + (e.key === "ArrowRight" ? 1 : -1)];
        if (col)
          next = col.steps[Math.min(ri, col.steps.length - 1)]?.id ?? undefined;
      }
    }
    if (
      next !== undefined ||
      [
        "ArrowDown",
        "ArrowUp",
        "ArrowLeft",
        "ArrowRight",
        "Home",
        "End",
      ].includes(e.key)
    ) {
      e.preventDefault();
      move(next);
    }
  };

  const node = (step: RunStep) => {
    const on = step.id === picked;
    const meta = stepMeta(step, now);
    return (
      <button
        key={step.id}
        ref={(el) => {
          if (el) refs.current.set(step.id, el);
          else refs.current.delete(step.id);
        }}
        type="button"
        tabIndex={step.id === tabStop ? 0 : -1}
        aria-current={on ? "step" : undefined}
        aria-label={stepLabel(step, now)}
        title={step.name}
        onClick={() => onPick(step.id)}
        onKeyDown={(e) => onKey(e, step)}
        className={cn(
          "run-node nx-desk:text-[length:var(--nx-fs)] focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-none",
          layout === "row" && "nx-touch:min-h-[52px] nx-touch:text-[15px]"
        )}
      >
        <StepIcon state={step.state} className="row-span-2" />
        {/* Two lines for a long name; the meta wraps rather than clips */}
        <span
          className={cn(
            "line-clamp-2 min-w-0 font-medium [overflow-wrap:anywhere]",
            dim(step.state) && "text-muted-foreground"
          )}
        >
          {step.name}
        </span>
        <span
          className={cn(
            "nx-desk:text-[length:var(--nx-fs-xs)] col-start-2 min-w-0 text-[12px]",
            step.state === "failed" ? "text-nx-bad" : "text-muted-foreground"
          )}
        >
          {meta}
        </span>
      </button>
    );
  };

  const summary = (
    <p className="sr-only">
      {`${steps.length} ${steps.length === 1 ? "step" : "steps"}. ${graph.where}.`}
    </p>
  );

  if (layout === "row") {
    const named = graph.columns.some((c) => c.name !== null);
    return (
      <div className="min-w-0">
        {summary}
        <div
          ref={scroller}
          role="group"
          aria-label={`Steps, ${graph.where}`}
          onScroll={edgesNow}
          data-more-left={edges.left ? "" : undefined}
          data-more-right={edges.right ? "" : undefined}
          className="run-graph px-4 py-4"
        >
          {graph.columns.map((col) => (
            <div key={col.id} className="run-col">
              {named && <ColumnName col={col} />}
              {col.steps.length > 0 ? (
                <div
                  className="run-col-steps"
                  data-multi={col.steps.length > 1 ? "" : undefined}
                >
                  {col.steps.map(node)}
                </div>
              ) : (
                <div className="run-col-empty nx-desk:text-[length:var(--nx-fs-sm)] text-[13px]">
                  {col.note ?? "Nothing here"}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  }

  // The narrow list: grouped by column, a header for each named one
  return (
    <div className="min-w-0">
      {summary}
      <div
        role="group"
        aria-label={`Steps, ${graph.where}`}
        className="flex flex-col gap-3"
      >
        {graph.columns.map((col) => {
          const folded =
            col.steps.length > LIST_FOLD &&
            !opened.has(col.id) &&
            !col.steps.slice(LIST_SHOW).some((s) => s.id === picked);
          const shown = folded ? col.steps.slice(0, LIST_SHOW) : col.steps;
          return (
            <section
              key={col.id}
              aria-label={col.name ?? undefined}
              className="flex min-w-0 flex-col gap-1"
            >
              {col.name !== null && (
                <h3 className="text-muted-foreground flex min-w-0 gap-1 px-1 text-[13px] font-medium">
                  <span className="min-w-0 truncate" title={col.name}>
                    {col.name}
                  </span>
                  <span className="flex-none">
                    {`· ${col.steps.length} ${col.steps.length === 1 ? "agent" : "agents"}`}
                  </span>
                </h3>
              )}
              {col.steps.length === 0 ? (
                <p className="text-muted-foreground border-border rounded-xl border border-dashed px-3 py-2.5 text-[14px]">
                  {col.note ?? "Nothing here"}
                </p>
              ) : (
                <ol className="run-steps flex flex-col gap-1">
                  {shown.map((step) => {
                    const on = step.id === picked;
                    return (
                      <li key={step.id} className="min-w-0">
                        <button
                          ref={(el) => {
                            if (el) refs.current.set(step.id, el);
                            else refs.current.delete(step.id);
                          }}
                          type="button"
                          tabIndex={step.id === tabStop ? 0 : -1}
                          aria-current={on ? "step" : undefined}
                          aria-label={stepLabel(step, now)}
                          onClick={() => onPick(step.id)}
                          onKeyDown={(e) => onKey(e, step)}
                          className={cn(
                            "focus-visible:ring-ring flex w-full min-w-0 items-center gap-3 rounded-xl px-2.5 text-left text-[15px] focus-visible:ring-2 focus-visible:outline-none",
                            closedDuo
                              ? "min-h-[40px] py-1.5"
                              : "min-h-[44px] py-2",
                            on
                              ? "bg-nx-b2 ring-nx-ac2 ring-1"
                              : "active:bg-accent"
                          )}
                        >
                          <span className="run-step-rail relative grid place-items-center">
                            <StepIcon state={step.state} />
                          </span>
                          {/* The meta sits beside the name while both fit,
                              and goes under it in full when they don't */}
                          <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3">
                            <span
                              className={cn(
                                "min-w-0 flex-[1_1_9rem] truncate",
                                on && "font-medium",
                                dim(step.state) && "text-muted-foreground"
                              )}
                            >
                              {step.name}
                            </span>
                            <span
                              className={cn(
                                "max-w-full flex-none truncate text-[13px]",
                                step.state === "failed"
                                  ? "text-nx-bad"
                                  : "text-muted-foreground"
                              )}
                            >
                              {stepMeta(step, now)}
                            </span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ol>
              )}
              {folded && (
                <button
                  type="button"
                  onClick={() => setOpened((s) => new Set(s).add(col.id))}
                  className="text-nx-ac2 min-h-[38px] self-start px-2.5 text-[14px] font-medium"
                >
                  {`Show ${col.steps.length - LIST_SHOW} more`}
                </button>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function ColumnName({ col }: { col: RunColumn }) {
  return (
    <div
      className="nx-desk:text-[length:var(--nx-fs-xs)] h-[18px] min-w-0 truncate text-[12px] font-semibold"
      title={col.name ?? undefined}
    >
      {col.name ?? ""}
    </div>
  );
}

/** Keeps a value from the last render: the picked step across refetches */
export function useStickyPick(
  graph: RunGraph | null,
  initial: string | null
): [string | null, (id: string) => void] {
  const [chosen, setChosen] = useState<string | null>(null);
  const steps = graph ? flatSteps(graph) : [];
  const valid = chosen && steps.some((s) => s.id === chosen) ? chosen : null;
  // The graph's own first pick moves with the run until the person picks
  return [valid ?? graph?.current ?? initial, setChosen];
}
