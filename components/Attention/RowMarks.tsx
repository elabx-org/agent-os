"use client";

import { useCallback, useMemo, type ReactNode } from "react";
import { useSnapshot } from "valtio";
import { Moon, Pin } from "lucide-react";
import {
  attentionKey,
  useAttention,
  useAttentionActions,
} from "@/data/attention";
import {
  otherTargets,
  useMachineSources,
  useMachines,
  useTabMachineId,
} from "@/data/machines";
import {
  PASSED_SHOWN,
  PASSED_SPOKEN,
  snoozeChip,
  snoozeLong,
  snoozeShort,
  type SnoozeState,
} from "@/lib/attention/rules";
import type { Session } from "@/lib/db";
import type { MachineTag, StatusLike } from "@/lib/machine-now";
import { cn } from "@/lib/utils";
import { attentionStore } from "@/stores/attention";

/**
 * Whether the tab's own session is pinned: this server keeps its pins on
 * the session (pinned_order); a machine's, seen from the hub, are the
 * owner's marks there
 */
export function usePinnedHere(): (
  session: Pick<Session, "id" | "pinned_order">
) => boolean {
  const attention = useAttention();
  const tab = useTabMachineId();
  return useCallback(
    (session) =>
      tab
        ? attention.pinned(attentionKey(session.id))
        : session.pinned_order != null,
    [tab, attention]
  );
}

/** The device's time zone, for snooze ends */
export function deviceZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** What a session row shows of the owner's marks (the new look only) */
export interface RowMark {
  key: string;
  unread: boolean;
  /** "Finished a turn"; null when not unread */
  why: string | null;
  snooze: SnoozeState;
  /** "Until 3:00 pm" */
  short: string | null;
  /** "3 pm", "Thu 8 am", "" until the owner ends it: for narrow rows */
  chip: string | null;
  /** "Snoozed until 3:00 pm" */
  long: string | null;
  /** Added to the row's spoken name: ", unread: finished a turn" */
  spoken: string;
}

/**
 * A reader of row marks: null for every row while the marks aren't
 * available (the new look off, or the server's flag off), so callers draw
 * exactly what they drew before
 */
export function useRowMarks() {
  const attention = useAttention();
  const { available } = attention;
  // The sessions on screen now (hooks/useSeenSessions.ts): never unread
  const { openedWith } = useSnapshot(attentionStore);
  return useCallback(
    (
      key: string,
      opts: { status?: string | null; onScreen?: boolean } = {}
    ): RowMark | null => {
      if (!available) return null;
      const mark = attention.mark(key);
      const unread = attention.unread(
        key,
        !!opts.onScreen || key in openedWith
      );
      const why = unread ? attention.unreadWhy(key) : null;
      const snooze = attention.snooze(key, opts.status);
      const now = Date.now();
      const tz = deviceZone();
      const short =
        mark && snooze !== "none" ? snoozeShort(mark, now, tz) : null;
      const long = mark && snooze !== "none" ? snoozeLong(mark, now, tz) : null;
      const chip = mark && snooze !== "none" ? snoozeChip(mark, now, tz) : null;
      let spoken = "";
      if (unread && why) spoken += `, unread: ${why.toLowerCase()}`;
      if (snooze === "snoozed" && long) spoken += `, ${long.toLowerCase()}`;
      if (snooze === "passed") spoken += `, ${PASSED_SPOKEN}`;
      return { key, unread, why, snooze, short, long, chip, spoken };
    },
    [attention, available, openedWith]
  );
}

/**
 * A row's title with its marks: unread is a dot and a stronger weight,
 * snoozed is quieter. Just the title when there is no mark
 */
export function MarkedTitle({
  title,
  mark,
  className,
}: {
  title: ReactNode;
  mark: RowMark | null;
  className?: string;
}) {
  if (!mark || !mark.spoken) return <>{title}</>;
  return (
    <span
      className={cn(
        "inline-flex max-w-full min-w-0 items-center gap-1.5",
        className
      )}
    >
      {mark.unread && <UnreadDot />}
      <span
        className={cn(
          "min-w-0 truncate",
          mark.unread && "text-foreground font-semibold",
          mark.snooze === "snoozed" && "text-nx-t2"
        )}
      >
        {title}
      </span>
      {/* Read with the title: "unread: finished a turn" */}
      <span className="sr-only">{mark.spoken}</span>
    </span>
  );
}

/**
 * Unread: a dot in the text colour, never the accent or a status colour
 * (with a green accent it read as "working"); the words are in the row's
 * spoken name
 */
export function UnreadDot({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      data-nx="unread-dot"
      className={cn(
        "bg-foreground inline-block h-2 w-2 flex-none rounded-full",
        className
      )}
    />
  );
}

/** Snoozed: a moon where the state mark was */
export function SnoozeGlyph({ className }: { className?: string }) {
  return (
    <Moon
      aria-hidden
      data-nx="snooze-glyph"
      className={cn("text-nx-t3 h-3.5 w-3.5 flex-none", className)}
    />
  );
}

/** A pinned message or session */
export function PinGlyph({
  className,
  label,
}: {
  className?: string;
  /** Spoken, when the glyph stands alone */
  label?: string;
}) {
  return (
    <Pin
      aria-hidden={label ? undefined : true}
      aria-label={label}
      role={label ? "img" : undefined}
      className={cn("text-nx-t3 h-3 w-3 flex-none", className)}
    />
  );
}

/** One tap ends a snooze; 38px on touch */
export function EndSnoozeButton({
  title,
  markKey,
  className,
}: {
  title: string;
  markKey: string;
  className?: string;
}) {
  const { unsnooze } = useAttentionActions();
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        unsnooze(markKey);
      }}
      aria-label={`End snooze for ${title}`}
      data-nx="end-snooze"
      className={cn(
        "text-nx-t2 hover:text-foreground border-nx-ln hover:bg-nx-b3 inline-flex flex-none items-center justify-center rounded-full border px-2.5 text-[length:var(--nx-fs-xs)] font-medium",
        "nx-desk:h-[22px] nx-touch:min-h-[38px] nx-touch:min-w-[38px] nx-touch:px-3 nx-touch:text-[13px]",
        className
      )}
    >
      End
    </button>
  );
}

/**
 * The subtitle words for a touch row: "Snoozed until 3:00 pm" or "Needs
 * you. Snooze passed over"; null when neither
 */
export function snoozeSubtitle(mark: RowMark | null): string | null {
  if (!mark) return null;
  if (mark.snooze === "snoozed") return mark.long;
  if (mark.snooze === "passed") return PASSED_SHOWN;
  return null;
}

/** A machine's session as the hub's page lists it */
export interface MachineSessionRow {
  key: string;
  tag: MachineTag;
  session: Session;
  status: string | null;
}

/**
 * Every session the other machines list, by mark key (the Pinned group and
 * the Snoozed lists): the same shared queries Now reads, so nothing new is
 * asked of a machine
 */
export function useMachineSessions(): Map<string, MachineSessionRow> {
  const { data } = useMachines();
  const mine = useTabMachineId();
  const tags = useMemo(() => otherTargets(data, mine), [data, mine]);
  const sources = useMachineSources(tags);
  return useMemo(() => {
    const out = new Map<string, MachineSessionRow>();
    for (const source of sources)
      for (const session of source.sessions) {
        const key = attentionKey(session.id, source.tag.target);
        const status = (source.statuses[session.id] as StatusLike | undefined)
          ?.status;
        out.set(key, {
          key,
          tag: source.tag,
          session,
          status: status ?? null,
        });
      }
    return out;
  }, [sources]);
}
