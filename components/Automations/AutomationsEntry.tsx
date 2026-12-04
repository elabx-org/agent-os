"use client";

import { CalendarClock } from "lucide-react";
import { useAutomations } from "@/data/automations";
import { runNav } from "@/lib/nav-actions";
import { cn } from "@/lib/utils";

/**
 * The phone's way to Automations from Now, with how many paused themselves
 * after failing. Beside the other ways there it is its icon alone, so the
 * row still fits
 */
export function AutomationsEntry({
  after,
  iconOnly,
}: {
  after: boolean;
  iconOnly: boolean;
}) {
  const { data } = useAutomations();
  const needs =
    data?.automations.filter((a) => !a.enabled && a.pausedWhy).length ?? 0;
  const label =
    needs > 0
      ? `Automations, ${needs} need${needs === 1 ? "s" : ""} you`
      : "Automations";
  return (
    <button
      type="button"
      onClick={() => runNav("automations")}
      aria-label={iconOnly || needs > 0 ? label : undefined}
      className={cn(
        "text-muted-foreground active:bg-accent -mr-2 flex h-11 shrink-0 items-center gap-1.5 rounded-full text-[15px] font-medium",
        iconOnly ? "min-w-11 justify-center px-2" : "px-3",
        after ? "ml-2" : "ml-auto"
      )}
    >
      <CalendarClock aria-hidden className="h-[18px] w-[18px]" />
      {!iconOnly && "Automations"}
      {needs > 0 && (
        <span className="bg-nx-b3 text-foreground rounded-full px-1.5 text-[13px] leading-5 tabular-nums">
          {needs}
        </span>
      )}
    </button>
  );
}
