"use client";

import { Avatar, type AvatarTone } from "@/components/a/Avatar";
import { isFull } from "@/components/UsagePill";
import { LIMIT_FILL_CLASS, LIMIT_TEXT_CLASS } from "@/lib/agent-state";
import { formatReset } from "@/lib/usage-reset";
import { usageFigures } from "@/data/ai-accounts";
import type { UsageData } from "@/components/UsageMonitor";
import { cn } from "@/lib/utils";

/** Each account's tile colour, by its place in the list (default first) */
const TONES: AvatarTone[] = [
  "orange",
  "blue",
  "teal",
  "purple",
  "pink",
  "green",
];

export function accountTone(
  id: string,
  accounts: readonly { id: string }[] | null | undefined
): AvatarTone {
  const i = accounts?.findIndex((a) => a.id === id) ?? -1;
  return TONES[Math.max(0, i) % TONES.length];
}

const TILE_SIZE = {
  // In a chip or a pill: the model chip's 18px agent tile
  xs: "h-[18px] w-[18px] rounded-[5px] text-[10px]",
  sm: "",
  // A Settings card's 40px tile
  md: "",
} as const;

/** The account's initial on its colour */
export function AccountTile({
  label,
  tone,
  size = "sm",
  className,
}: {
  label: string;
  tone: AvatarTone;
  size?: keyof typeof TILE_SIZE;
  className?: string;
}) {
  return (
    <Avatar
      label={label}
      tone={tone}
      size={size === "md" ? "md" : "sm"}
      className={cn(TILE_SIZE[size], className)}
    />
  );
}

/** Past 80% the number warns; full, it takes the limited colour */
function level(pct: number): string {
  if (isFull(pct)) return LIMIT_TEXT_CLASS;
  return pct >= 80 ? "text-red-600 dark:text-red-400" : "text-foreground/90";
}

function Meter({
  label,
  pct,
  resetsAt,
}: {
  label: string;
  pct: number;
  resetsAt: string | null;
}) {
  const reset = formatReset(resetsAt, { style: "long" });
  return (
    <span className="flex min-w-0 flex-col gap-1.5">
      <span className="text-muted-foreground flex items-center gap-1.5 text-[13px] tabular-nums">
        <span className="text-foreground/90 min-w-0 flex-1 truncate">
          {label}
        </span>
        <span className={cn("font-semibold", level(pct))}>{pct}%</span>
        {reset && <span className="shrink-0">· resets {reset}</span>}
      </span>
      <span className="bg-foreground/10 block h-1.5 overflow-hidden rounded-[3px]">
        <span
          className={cn(
            "block h-full min-w-1.5 rounded-[3px]",
            isFull(pct) ? LIMIT_FILL_CLASS : "bg-primary dark:bg-meter"
          )}
          style={{ width: `${pct}%` }}
        />
      </span>
    </span>
  );
}

/**
 * "5-hour 62% · resets 6:00 pm" and "This week 40% · resets Mon" as two
 * bars; side by side when `row`. Nothing without figures
 */
export function AccountMeters({
  usage,
  row,
  className,
}: {
  usage: UsageData | null | undefined;
  row?: boolean;
  className?: string;
}) {
  const f = usageFigures(usage);
  if (!f) return null;
  return (
    <div
      className={cn(
        "grid gap-2.5",
        row ? "grid-cols-1 sm:grid-cols-2 sm:gap-6" : "grid-cols-1",
        className
      )}
    >
      <Meter label="5-hour" pct={f.session} resetsAt={f.sessionResets} />
      <Meter label="This week" pct={f.week} resetsAt={f.weekResets} />
    </div>
  );
}

/** "5-hour 62% used", "5-hour 62%, week 40%": a picker's or card's words */
export function usageWords(
  usage: UsageData | null | undefined,
  style: "picker" | "room"
): string {
  const f = usageFigures(usage);
  if (!f) return "";
  return style === "picker"
    ? `5-hour ${f.session}% used`
    : `5-hour ${f.session}%, week ${f.week}%`;
}

/** "Default" beside the account new chats start on */
export function DefaultBadge() {
  return (
    <span className="bg-primary/15 text-primary shrink-0 rounded-full px-2 py-px text-[12px] font-medium">
      Default
    </span>
  );
}
