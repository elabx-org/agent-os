"use client";

import { ChevronDown, Laptop, ListFilter, Shapes } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SOURCE_PLURAL } from "@/lib/runs/format";
import {
  RUN_SOURCES,
  type RunCounts,
  type RunFilterState,
  type RunSource,
} from "@/lib/runs/types";
import { cn } from "@/lib/utils";

export interface RunFilter {
  state: RunFilterState;
  source: RunSource | null;
  machine: string | null;
}

export const NO_FILTER: RunFilter = {
  state: "all",
  source: null,
  machine: null,
};

const SEGMENTS: {
  id: RunFilterState;
  label: string;
  count?: keyof RunCounts;
}[] = [
  { id: "all", label: "All" },
  { id: "running", label: "Running", count: "running" },
  { id: "failed", label: "Failed", count: "failed" },
  { id: "waiting", label: "Waiting for you", count: "waiting" },
];

/** All, Running, Failed, Waiting for you: with each one's count */
export function RunSegments({
  value,
  counts,
  onChange,
  compact,
  short,
}: {
  value: RunFilterState;
  counts: RunCounts | null;
  onChange: (state: RunFilterState) => void;
  compact: boolean;
  /** "Waiting" for "Waiting for you", where room is short */
  short?: boolean;
}) {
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
      {SEGMENTS.map((s) => {
        const n = s.count && counts ? counts[s.count] : 0;
        const label = short && s.id === "waiting" ? "Waiting" : s.label;
        return (
          <button
            key={s.id}
            type="button"
            aria-label={n > 0 ? `${label}, ${n}` : label}
            aria-pressed={value === s.id}
            onClick={() => onChange(s.id)}
            className={cn(
              compact &&
                "text-nx-t2 aria-pressed:bg-nx-b4 aria-pressed:text-foreground h-6 rounded-[13px] px-3 text-[length:var(--nx-fs)] font-medium whitespace-nowrap"
            )}
          >
            {label}
            {n > 0 && (
              <span className="text-muted-foreground ml-1.5 tabular-nums">
                {n}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <>
      <DropdownMenuLabel>{label}</DropdownMenuLabel>
      <DropdownMenuRadioGroup
        value={value}
        onValueChange={(v) => onChange(v as T)}
      >
        {options.map((o) => (
          <DropdownMenuRadioItem key={o.value} value={o.value}>
            {o.label}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </>
  );
}

const ANY = "*";

/**
 * What kind and which machine. The desktop shows a button for each; touch
 * one Filter button (the menu opens as a sheet there)
 */
export function RunMenus({
  filter,
  machines,
  onChange,
  compact,
  touch,
  hidden = [],
}: {
  filter: RunFilter;
  /** Kinds not offered (commands while no machine allows them) */
  hidden?: RunSource[];
  /** Every machine the runs name; the menu shows with two or more */
  machines: { id: string; name: string }[];
  onChange: (filter: RunFilter) => void;
  compact: boolean;
  touch: boolean;
}) {
  const kinds = [
    { value: ANY, label: "All kinds" },
    ...RUN_SOURCES.filter(
      (s) => !hidden.includes(s) || filter.source === s
    ).map((s) => ({ value: s, label: SOURCE_PLURAL[s] })),
  ];
  const places = [
    { value: ANY, label: "Any machine" },
    ...machines.map((m) => ({ value: m.id, label: m.name })),
  ];
  const kind = filter.source ?? ANY;
  const machine = filter.machine ?? ANY;
  const setKind = (v: string) =>
    onChange({ ...filter, source: v === ANY ? null : (v as RunSource) });
  const setMachine = (v: string) =>
    onChange({ ...filter, machine: v === ANY ? null : v });
  const button = cn(
    "inline-flex flex-none items-center gap-1.5 whitespace-nowrap font-medium",
    compact
      ? "text-nx-t2 hover:bg-nx-b3 h-[26px] rounded-full px-2.5 text-[length:var(--nx-fs-sm)]"
      : "chip h-[38px] text-[14px]"
  );
  const many = machines.length > 1;

  if (touch) {
    const on = (filter.source ? 1 : 0) + (filter.machine ? 1 : 0);
    return (
      <DropdownMenu>
        <DropdownMenuTrigger className={button}>
          <ListFilter aria-hidden className="h-4 w-4" />
          Filter
          {on > 0 && (
            <span className="text-muted-foreground tabular-nums">{on}</span>
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <Choice
            label="Kind"
            value={kind}
            options={kinds}
            onChange={setKind}
          />
          {many && (
            <>
              <DropdownMenuSeparator />
              <Choice
                label="Machine"
                value={machine}
                options={places}
                onChange={setMachine}
              />
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }
  return (
    <>
      {many && (
        <DropdownMenu>
          <DropdownMenuTrigger className={button}>
            <Laptop aria-hidden className="h-3.5 w-3.5" />
            <span className="max-w-[140px] truncate">
              {places.find((p) => p.value === machine)?.label ?? "Any machine"}
            </span>
            <ChevronDown aria-hidden className="h-3.5 w-3.5" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <Choice
              label="Machine"
              value={machine}
              options={places}
              onChange={setMachine}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger className={button}>
          <Shapes aria-hidden className="h-3.5 w-3.5" />
          {kinds.find((k) => k.value === kind)?.label ?? "All kinds"}
          <ChevronDown aria-hidden className="h-3.5 w-3.5" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <Choice
            label="Kind"
            value={kind}
            options={kinds}
            onChange={setKind}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
