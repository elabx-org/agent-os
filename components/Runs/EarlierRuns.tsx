"use client";

import { durationText, runStateWord, whenText } from "@/lib/runs/format";
import {
  usualShort,
  type EarlierRun,
  type UsualTime,
} from "@/lib/runs/history";
import { cn } from "@/lib/utils";
import { openPage } from "@/stores/workspacePage";
import { RunMark } from "./RunMark";

/**
 * The last few runs of the same thing, newest first, each opening its own
 * page; "Usually 2m 10s" beside the label while this one runs and enough
 * earlier ones passed. Hidden when there are none
 */
export function EarlierRuns({
  earlier,
  usual,
  now,
  touch,
  title = "Earlier runs",
  onOpened,
}: {
  earlier: EarlierRun[];
  usual: UsualTime | null;
  now: number;
  touch: boolean;
  /** Its heading ("Earlier runs of this pipeline") */
  title?: string;
  /** After a run's page opened (a sheet closes) */
  onOpened?: () => void;
}) {
  if (earlier.length === 0) return null;
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-1">
      <h3 className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] flex items-baseline gap-2 px-1 text-[13px] font-semibold">
        <span>{title}</span>
        {usual && <span className="font-normal">{usualShort(usual)}</span>}
      </h3>
      <ul className="flex flex-col">
        {earlier.map((r) => {
          const meta = [
            r.label ?? null,
            whenText(r.startedAt, now),
            r.durationMs === null ? null : durationText(r.durationMs),
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <li key={r.runId}>
              <button
                type="button"
                onClick={() => {
                  openPage({ kind: "runs", runId: r.runId });
                  onOpened?.();
                }}
                aria-label={`${runStateWord(r.state)}, ${r.where}, ${meta}`}
                className={cn(
                  "hover:bg-accent active:bg-accent focus-visible:ring-ring flex w-full min-w-0 items-center gap-2.5 rounded-[8px] px-1.5 text-left focus-visible:ring-2 focus-visible:outline-none",
                  touch ? "min-h-[44px] py-1.5" : "min-h-[38px] py-1"
                )}
              >
                <RunMark state={r.state} />
                <span className="flex min-w-0 flex-col">
                  <span className="nx-desk:text-[length:var(--nx-fs)] truncate text-[14px]">
                    {r.where}
                  </span>
                  <span className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] truncate text-[12px]">
                    {meta}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
