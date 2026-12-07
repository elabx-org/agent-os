"use client";

import { CalendarClock } from "lucide-react";
import { GroupCard, GroupRow } from "@/components/a/GroupCard";
import { SectionTitle } from "@/components/a/SectionTitle";
import { useAutomations } from "@/data/automations";
import { comingUp } from "@/lib/automations/coming";
import type { Automation } from "@/lib/automations/types";
import { runNav } from "@/lib/nav-actions";
import { cn } from "@/lib/utils";
import { openPage } from "@/stores/workspacePage";

/**
 * The next few scheduled runs across every automation that is on, soonest
 * first: on the Automations page. Paused ones never show
 */
export function ComingUpList({
  automations,
  timeZone,
  now,
  onPick,
}: {
  automations: Automation[];
  timeZone: string;
  now: number;
  onPick: (automationId: string) => void;
}) {
  const rows = comingUp(automations, now, timeZone);
  if (!rows.length) return null;
  return (
    <section
      data-automations-coming
      aria-label="Coming up"
      className="flex min-w-0 flex-col gap-2"
    >
      <h2 className="text-nx-t3 px-1 text-[13px] font-medium">Coming up</h2>
      <div className="bg-nx-b2 border-nx-ln flex min-w-0 flex-col rounded-[12px] border">
        {rows.map((r) => (
          <button
            key={`${r.automationId}:${r.at}`}
            type="button"
            data-coming-run={r.automationId}
            onClick={() => onPick(r.automationId)}
            className="border-nx-ln active:bg-accent flex min-h-[44px] min-w-0 items-center gap-3 border-b px-3 py-1.5 text-left last:border-b-0"
          >
            <span className="text-nx-t2 w-[118px] flex-none text-[13px] tabular-nums">
              {r.when}
            </span>
            <span className="nx-desk:text-[length:var(--nx-fs)] min-w-0 flex-1 truncate text-[15px]">
              {r.name}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

/** Now's Coming up (Labs' Automations only; the caller checks the flag) */
export function NowComingUp({ wide }: { wide: boolean }) {
  const { data } = useAutomations();
  const now = Date.now();
  const rows = data ? comingUp(data.automations, now, data.timeZone) : [];
  if (!rows.length) return null;
  return (
    <section
      data-now-automations
      className={cn("flex flex-col", wide ? "gap-3.5" : "gap-2")}
    >
      <SectionTitle
        action={{
          label: "All automations",
          onClick: () => runNav("automations"),
        }}
      >
        Coming up
      </SectionTitle>
      <GroupCard aria-label="Coming up">
        {rows.map((r) => (
          <GroupRow
            key={`${r.automationId}:${r.at}`}
            leading={
              <CalendarClock
                aria-hidden
                className="text-muted-foreground h-[18px] w-[18px] flex-none"
              />
            }
            title={r.name}
            subtitle={<span data-now-coming-when>{r.when}</span>}
            chevron={!wide}
            onClick={() =>
              openPage({ kind: "automations", automationId: r.automationId })
            }
          />
        ))}
      </GroupCard>
    </section>
  );
}
