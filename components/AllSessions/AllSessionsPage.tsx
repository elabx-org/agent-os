"use client";

import { useEffect, useMemo, useState } from "react";
import { ChevronLeft } from "lucide-react";
import { StateDot } from "@/components/a/StateDot";
import { NeedsYouCard } from "@/components/Chat/NeedsYouCard";
import { BringInLink } from "@/components/BringIn/BringInSheet";
import { PAGE_BARS } from "@/components/ControlColumn/columnState";
import { openOnMachine } from "@/components/Machines/useOtherMachinesNow";
import type { PageProps } from "@/components/WorkspacePage/pages";
import {
  otherTargets,
  useHereName,
  useMachineSources,
  useMachines,
  useTabMachineId,
} from "@/data/machines";
import { useIsNative } from "@/hooks/useIsNative";
import { useLayoutMode } from "@/hooks/useLayoutMode";
import { useMacApp, useMacHereName } from "@/hooks/useMacHost";
import { displayTitle, useListTitles } from "@/hooks/useSessionTitles";
import { timeAgo } from "@/lib/agent-state";
import {
  allSummary,
  allTiles,
  filterTiles,
  tileCounts,
  type Tile,
  type TileFilter,
  type TileSource,
} from "@/lib/all-sessions";
import { nativeCaps } from "@/lib/native-bridge";
import { runNav } from "@/lib/nav-actions";
import { cn } from "@/lib/utils";
import { setMacPageDetail } from "@/stores/macHost";
import {
  EndSnoozeButton,
  MarkedTitle,
  PinGlyph,
  useRowMarks,
  type RowMark,
  usePinnedHere,
} from "@/components/Attention/RowMarks";
import { attentionKey, useAttention } from "@/data/attention";
import { PASSED_SHOWN } from "@/lib/attention/rules";

const DOT = { needs: "needs", working: "work", idle: "idle" } as const;
const WORD = { needs: "Needs you", working: "Working", idle: "Idle" } as const;

/**
 * All sessions: every session on this machine and the linked ones as live
 * tiles, the ones that need you first. A question is answered on its tile;
 * a tile from another machine opens there.
 */
export function AllSessionsPage({ view, onOpenSession }: PageProps<"all">) {
  const mac = useMacApp();
  const macName = useMacHereName();
  const plainName = useHereName();
  const hereName = (mac ? macName : plainName) ?? "This machine";
  const mode = useLayoutMode();
  const native = useIsNative();
  // Where no column holds back, the title does (a phone, tabletop)
  const back = PAGE_BARS.includes(mode) || (native && !nativeCaps().column);

  const { data: machines } = useMachines();
  const mine = useTabMachineId();
  const tags = useMemo(() => otherTargets(machines, mine), [machines, mine]);
  const others = useMachineSources(tags);
  const titles = useListTitles(view.sessions);

  const tiles = useMemo(() => {
    const here: TileSource = {
      tag: null,
      sessions: view.sessions,
      statuses: view.sessionStatuses,
      projects: view.projects,
    };
    return allTiles([here, ...others]);
  }, [view.sessions, view.sessionStatuses, view.projects, others]);
  // The owner's marks (the new look): Unread and Snoozed, and the Pinned group
  const marksFor = useRowMarks();
  const pinnedHere = usePinnedHere();
  const attention = useAttention();
  const marksOn = attention.available;
  const tileMark = (tile: Tile) =>
    marksFor(attentionKey(tile.session.id, tile.tag?.target), {
      status: tile.state === "needs" ? "waiting" : null,
    });
  const marks = marksOn
    ? (tile: Tile) => {
        const m = tileMark(tile);
        return {
          unread: !!m?.unread,
          snoozed: m?.snooze === "snoozed",
          passed: m?.snooze === "passed",
        };
      }
    : undefined;
  const counts = tileCounts(tiles, marks);
  const isPinned = (tile: Tile) =>
    tile.tag
      ? attention.pinned(attentionKey(tile.session.id, tile.tag.target))
      : pinnedHere(tile.session);

  const [filter, setFilter] = useState<TileFilter>("all");
  // A machine that went offline takes its choice with it
  const [picked, setPicked] = useState<string | null>(null);
  const machine =
    picked !== null && tiles.some((t) => (t.tag?.target ?? "") === picked)
      ? picked
      : null;
  const shown = filterTiles(tiles, filter, machine, marks);
  const pinned = marksOn ? shown.filter(isPinned) : [];
  const unpinned = pinned.length ? shown.filter((t) => !isPinned(t)) : shown;
  const summary = allSummary(counts.all, counts.machines);

  // The Mac window's toolbar says the same under its title
  useEffect(() => {
    setMacPageDetail(summary);
    return () => setMacPageDetail(null);
  }, [summary]);

  const open = (tile: Tile) =>
    tile.tag
      ? openOnMachine(tile.tag, { session: tile.session.id })
      : onOpenSession(tile.session);

  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain",
        mode === "desktop"
          ? "px-6 pt-5 pb-6"
          : "pb-[calc(1.5rem+env(safe-area-inset-bottom))]",
        // The closed Duo's column stands on the right
        mode === "duo-closed" && "pt-[18px] pr-2 pl-5",
        mode !== "desktop" && mode !== "duo-closed" && "px-5 pt-5"
      )}
    >
      {back && (
        <button
          type="button"
          onClick={() => runNav("back")}
          aria-label="Back"
          className="text-muted-foreground active:bg-accent -mb-2 -ml-2 flex h-[44px] w-[44px] flex-none items-center justify-center rounded-full"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>
      )}
      <header className="flex flex-none flex-wrap items-end gap-x-4 gap-y-3">
        <div className="mr-auto flex min-w-0 flex-col">
          <h1 className="t-large">All sessions</h1>
          <p className="text-muted-foreground text-[14px]">{summary}</p>
          <BringInLink className="mt-1" />
        </div>
        {counts.machines > 1 && (
          <label className="chip h-9 cursor-pointer gap-2 pr-2">
            <span className="sr-only">Machine</span>
            <select
              value={machine ?? "*"}
              onChange={(e) =>
                setPicked(e.target.value === "*" ? null : e.target.value)
              }
              className="cursor-pointer bg-transparent text-[14px] outline-0"
            >
              <option value="*">Every machine</option>
              <option value="">{hereName}</option>
              {others.map((source) => (
                <option key={source.tag.target} value={source.tag.target}>
                  {source.tag.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <div
          role="group"
          aria-label="Show"
          className="seg bg-foreground/[0.06] flex-none"
        >
          {(
            [
              ["all", "Everything", 0],
              ["needs", "Needs you", counts.needs],
              ["working", "Working", counts.working],
              ...(marksOn
                ? ([
                    ["unread", "Unread", counts.unread],
                    // Shown while something is snoozed, or picked
                    ...(counts.snoozed > 0 || filter === "snoozed"
                      ? ([["snoozed", "Snoozed", counts.snoozed]] as const)
                      : []),
                  ] as const)
                : []),
            ] as const
          ).map(([id, label, count]) => (
            <button
              key={id}
              type="button"
              aria-pressed={filter === id}
              onClick={() => setFilter(id)}
            >
              {label}
              {count > 0 && (
                <span className="text-muted-foreground nx:font-sans ml-1.5 font-mono text-[12px] tabular-nums">
                  {count}
                </span>
              )}
            </button>
          ))}
        </div>
      </header>

      {shown.length === 0 ? (
        <p className="text-muted-foreground flex flex-1 items-center justify-center text-[14px]">
          {counts.all === 0
            ? "No sessions yet. Start a chat and it shows here."
            : filter === "needs"
              ? "Nothing needs you."
              : filter === "working"
                ? "Nothing is working right now."
                : filter === "unread"
                  ? "Nothing new since you last looked."
                  : filter === "snoozed"
                    ? "Nothing is snoozed."
                    : "No sessions on this machine."}
        </p>
      ) : (
        <>
          {pinned.length > 0 && (
            <h2 className="text-muted-foreground -mb-2 flex flex-none items-center gap-1.5 text-[13px] font-semibold">
              <PinGlyph />
              Pinned
            </h2>
          )}
          {[pinned, unpinned].map((list, i) =>
            list.length === 0 ? null : (
              <ul
                key={i}
                aria-label={
                  pinned.length ? (i ? "Sessions" : "Pinned") : undefined
                }
                className="grid flex-none grid-cols-[repeat(auto-fill,minmax(270px,1fr))] items-start gap-3"
              >
                {list.map((tile) => (
                  <SessionTile
                    key={tile.key}
                    tile={tile}
                    title={
                      tile.tag
                        ? tile.session.name
                        : displayTitle(tile.session, titles).title
                    }
                    machine={
                      counts.machines > 1 ? (tile.tag?.name ?? hereName) : null
                    }
                    mark={tileMark(tile)}
                    onOpen={() => open(tile)}
                  />
                ))}
              </ul>
            )
          )}
        </>
      )}
    </div>
  );
}

function SessionTile({
  tile,
  title,
  machine,
  mark = null,
  onOpen,
}: {
  tile: Tile;
  title: string;
  /** Named only when there is more than one machine */
  machine: string | null;
  /** The owner's marks (the new look) */
  mark?: RowMark | null;
  onOpen: () => void;
}) {
  const { session, lines, tag } = tile;
  // Snoozed: quiet, not "needs you"; a permission request passes over it
  const snoozed = mark?.snooze === "snoozed";
  const state = snoozed && tile.state === "needs" ? "idle" : tile.state;
  const where = [timeAgo(session.updated_at), tile.project]
    .filter(Boolean)
    .join(" · ");
  return (
    <li
      data-state={state}
      className={cn(
        "bg-card flex min-h-[132px] min-w-0 flex-col gap-2.5 rounded-[20px] p-3.5",
        state === "needs" && "ring-1 ring-[var(--needs-edge)]"
      )}
    >
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 items-center gap-2 text-left hover:underline"
      >
        <StateDot state={DOT[state]} />
        <span className="sr-only">{WORD[state]}:</span>
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-[15px]",
            // With the marks, only an unread tile's name is strong
            mark && !mark.unread ? "font-medium" : "font-semibold"
          )}
        >
          <MarkedTitle title={title} mark={mark} />
        </span>
        {mark?.unread && (
          // The word as well as the dot: never by colour alone
          <span
            aria-hidden
            data-nx="unread-word"
            className="flex-none text-[12px] font-medium text-[var(--nx-ac2)]"
          >
            Unread
          </span>
        )}
        {machine && (
          <span className="text-muted-foreground flex-none text-[12px]">
            {machine}
          </span>
        )}
      </button>

      {mark?.snooze === "passed" && (
        <div className="flex min-w-0 items-center gap-2">
          <span className="dark:text-needs min-w-0 flex-1 text-[13px] text-amber-600">
            {PASSED_SHOWN}
          </span>
          <EndSnoozeButton title={title} markKey={mark.key} />
        </div>
      )}
      {snoozed && mark ? (
        <div className="flex min-h-0 flex-1 items-end gap-2">
          <span className="text-muted-foreground min-w-0 flex-1 text-[13px]">
            {mark.long}
          </span>
          <EndSnoozeButton title={title} markKey={mark.key} />
        </div>
      ) : state === "needs" && !tag ? (
        // Answered here: the card is the same one the chat shows
        <NeedsYouCard
          session={session}
          variant="sheet"
          noHead
          onOpenTerminal={onOpen}
        />
      ) : (
        <div className="text-muted-foreground flex min-h-0 flex-1 flex-col justify-end gap-0.5 font-mono text-[12px] leading-[1.5]">
          {lines.length > 0 ? (
            lines.map((line, i) => (
              <span
                key={i}
                className={cn(
                  "truncate",
                  i === lines.length - 1 &&
                    state !== "idle" &&
                    "text-foreground"
                )}
              >
                {line}
              </span>
            ))
          ) : (
            <span className="font-sans text-[13px]">
              {state === "working" ? "Working…" : WORD[state]}
            </span>
          )}
        </div>
      )}

      <div className="flex min-w-0 flex-none items-center gap-2">
        <span className="text-muted-foreground min-w-0 flex-1 truncate text-[12px]">
          {where}
        </span>
        {state === "needs" && tag && (
          <button
            type="button"
            onClick={onOpen}
            className="pill pill-secondary pill-sm flex-none active:opacity-80"
          >
            Answer on {tag.name}
          </button>
        )}
      </div>
    </li>
  );
}
