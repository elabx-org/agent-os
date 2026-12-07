/**
 * Labs' Automations, coming up: the next few scheduled runs across every
 * automation that is on, soonest first, with their times in plain words.
 * Paused ones, ones that paused themselves and run-only-by-hand ones never
 * show. Pure and client-safe: the Automations page and Now share it.
 */

import { nextRuns, whenText } from "./rules";
import type { Automation } from "./types";

export interface ComingRun {
  automationId: string;
  name: string;
  at: number;
  /** "Today 14:00", "Tomorrow 08:00", "Thu 08:00" */
  when: string;
}

/** How many Now and the page show */
export const COMING_SHOWN = 5;

export function comingUp(
  list: readonly Pick<
    Automation,
    "id" | "name" | "enabled" | "nextRunAt" | "schedule"
  >[],
  now: number,
  tz: string,
  count = COMING_SHOWN
): ComingRun[] {
  const all: ComingRun[] = [];
  for (const a of list) {
    if (!a.enabled || a.schedule.kind === "manual" || a.nextRunAt === null)
      continue;
    // Its kept next slot first (it may be due now), then those after it
    const times = [
      a.nextRunAt,
      ...nextRuns(a.schedule, a.nextRunAt, tz, count - 1),
    ];
    for (const at of times)
      all.push({
        automationId: a.id,
        name: a.name,
        at,
        when: at <= now ? "Due now" : whenText(at, now, tz),
      });
  }
  return all
    .sort((x, y) => x.at - y.at || x.name.localeCompare(y.name))
    .slice(0, count);
}
