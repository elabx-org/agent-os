"use client";

import { ChevronDown, Laptop, RefreshCw } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { PullCounts } from "@/lib/pulls/types";
import { ANY_MACHINE, filterLabel } from "@/lib/pulls/words";
import { cn } from "@/lib/utils";
import { FILTERS, type PullFilter } from "./filters";

/** All, Mine, Needs review, Failing: with their counts */
export function PullSegments({
  value,
  counts,
  onChange,
  compact,
  short,
}: {
  value: PullFilter;
  counts: PullCounts | null;
  onChange: (filter: PullFilter) => void;
  /** The new look's compact desktop bar */
  compact: boolean;
  /** A phone or the closed Duo: "Review", and only its number */
  short: boolean;
}) {
  const zero: PullCounts = {
    all: 0,
    mine: 0,
    review: 0,
    failing: 0,
    needYou: 0,
  };
  return (
    <div
      role="group"
      aria-label="Show"
      className={cn(
        "flex flex-none gap-0.5",
        compact
          ? "bg-nx-b2 rounded-[16px] p-[3px]"
          : "seg bg-foreground/[0.06] [&>button]:h-[38px] [&>button]:whitespace-nowrap"
      )}
    >
      {FILTERS.map((f) => {
        const label = filterLabel(f, counts ?? zero, short);
        const n = counts?.[f] ?? 0;
        const [word, num] = /^(.*?)(?: (\d+))?$/.exec(label)!.slice(1);
        return (
          <button
            key={f}
            type="button"
            aria-label={n > 0 ? `${filterLabel(f, zero, false)}, ${n}` : word}
            aria-pressed={value === f}
            onClick={() => onChange(f)}
            className={cn(
              compact &&
                "text-nx-t2 aria-pressed:bg-nx-b4 aria-pressed:text-foreground h-6 rounded-[13px] px-3 text-[length:var(--nx-fs)] font-medium whitespace-nowrap"
            )}
          >
            {word}
            {num && (
              <span className="text-muted-foreground ml-1.5 tabular-nums">
                {num}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

const ANY = "*";

/** "Any machine" and the machines a chat behind a pull request is on */
export function MachineMenu({
  value,
  choices,
  onChange,
  compact,
}: {
  value: string | null;
  choices: { id: string; name: string }[];
  onChange: (id: string | null) => void;
  compact: boolean;
}) {
  const current = choices.find((c) => c.id === value)?.name ?? ANY_MACHINE;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Machine: ${current}`}
        className={cn(
          "inline-flex flex-none items-center gap-1.5 font-medium whitespace-nowrap",
          compact
            ? "text-nx-t2 hover:bg-nx-b3 h-[26px] rounded-full px-2.5 text-[length:var(--nx-fs-sm)]"
            : "chip h-[38px] text-[14px]"
        )}
      >
        <Laptop aria-hidden className="h-3.5 w-3.5" />
        <span className="max-w-[140px] truncate">{current}</span>
        <ChevronDown aria-hidden className="h-3.5 w-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Chat on</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={value ?? ANY}
          onValueChange={(v) => onChange(v === ANY ? null : v)}
        >
          <DropdownMenuRadioItem value={ANY}>
            {ANY_MACHINE}
          </DropdownMenuRadioItem>
          {choices.map((c) => (
            <DropdownMenuRadioItem key={c.id} value={c.id}>
              {c.name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Refresh, and "Updated 2 minutes ago" beside it */
export function RefreshButton({
  busy,
  onClick,
  compact,
  iconOnly,
}: {
  busy: boolean;
  onClick: () => void;
  compact: boolean;
  /** Where room is short: the icon, with its name for a screen reader */
  iconOnly?: boolean;
}) {
  const label = busy ? "Refreshing…" : "Refresh";
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      aria-label={label}
      title={label}
      className={cn(
        "pill pill-secondary inline-flex flex-none items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-60",
        compact
          ? "h-[var(--nx-btn-sm)] min-w-[96px] px-2.5 text-[length:var(--nx-fs-sm)]"
          : iconOnly
            ? "h-[38px] w-[38px] px-0"
            : "h-[38px] min-w-[122px] px-3.5 text-[14px]"
      )}
    >
      <RefreshCw
        aria-hidden
        className={cn(
          "h-3.5 w-3.5 flex-none",
          busy && "motion-safe:animate-spin"
        )}
      />
      {!iconOnly && <span>{label}</span>}
    </button>
  );
}
