/**
 * Labs' Usage: hourly rows into what the page shows: totals, a series per
 * day (per hour for today), projects, and the 12-week grid of chats per
 * day. Days are calendar days in the given time zone. Pure.
 */

import { costOf } from "./prices";
import type { HourRow } from "./scan";
import {
  GRID_WEEKS,
  type Amount,
  type TokenCounts,
  type UsageDay,
  type UsageGridDay,
  type UsageHour,
  type UsageProject,
  type UsageRange,
  type UsageSummary,
} from "./types";

const DAY_MS = 24 * 3600_000;

/** Where a folder's chats belong: an AgentOS project, or the folder */
export interface ProjectRef {
  key: string;
  name: string;
  projectId: string | null;
}

export type ProjectOf = (cwd: string, chat: string) => ProjectRef;

/** A time zone Intl knows, else null */
export function validTimeZone(tz: unknown): string | null {
  if (typeof tz !== "string" || !tz || tz.length > 64) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}

const formats = new Map<string, Intl.DateTimeFormat>();
function format(tz: string): Intl.DateTimeFormat {
  let f = formats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    formats.set(tz, f);
  }
  return f;
}

/** The day ("YYYY-MM-DD") and hour (0-23) of a time in a time zone */
export function localDayHour(
  ms: number,
  tz: string
): { day: string; hour: number } {
  const parts: Record<string, string> = {};
  for (const p of format(tz).formatToParts(new Date(ms)))
    parts[p.type] = p.value;
  return {
    day: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour) % 24,
  };
}

/** How far a time zone is ahead of UTC at a moment (ms) */
function offsetAt(ms: number, tz: string): number {
  const parts: Record<string, string> = {};
  for (const p of format(tz).formatToParts(new Date(ms)))
    parts[p.type] = p.value;
  const local = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour) % 24,
    Number(parts.minute)
  );
  return local - Math.floor(ms / 60_000) * 60_000;
}

/**
 * localDayHour for many times at once: Intl is slow, so the zone's offset
 * is asked twice per UTC day, and hour by hour only on a day it changes
 */
export function dayHourReader(
  tz: string
): (ms: number) => { day: string; hour: number } {
  const byDay = new Map<number, number | null>();
  return (ms) => {
    const utcDay = Math.floor(ms / DAY_MS);
    let offset = byDay.get(utcDay);
    if (offset === undefined) {
      const a = offsetAt(utcDay * DAY_MS, tz);
      const b = offsetAt(utcDay * DAY_MS + DAY_MS - 60_000, tz);
      offset = a === b ? a : null;
      byDay.set(utcDay, offset);
    }
    const local = new Date(ms + (offset ?? offsetAt(ms, tz)));
    return {
      day: local.toISOString().slice(0, 10),
      hour: local.getUTCHours(),
    };
  };
}

/** A calendar day moved by n days */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** 0 Sunday .. 6 Saturday */
export function weekdayOf(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** Days a range covers, today included */
export const RANGE_DAYS: Record<UsageRange, number> = {
  today: 1,
  "7d": 7,
  "30d": 30,
};

/** The earliest hour (ms) the summary needs rows from: the grid's start */
export function rowsFrom(now: number): number {
  return now - (GRID_WEEKS * 7 + 8) * DAY_MS;
}

const blank = (): Amount => ({ tokens: 0, cost: 0, unpriced: 0 });

const tokensOf = (t: TokenCounts) =>
  t.input + t.output + t.cacheRead + t.cacheWrite;

/** A row's tokens and cost, worked out once and added to each amount */
interface Priced {
  tokens: number;
  cost: number | null;
}

function addTo(a: Amount, p: Priced): void {
  a.tokens += p.tokens;
  if (p.cost === null) a.unpriced += p.tokens;
  else a.cost += p.cost;
}

export function summarize(input: {
  rows: HourRow[];
  range: UsageRange;
  now: number;
  timeZone: string;
  projectOf: ProjectOf;
}): UsageSummary {
  const { rows, range, now, timeZone: tz, projectOf } = input;
  const today = localDayHour(now, tz).day;
  const from = addDays(today, 1 - RANGE_DAYS[range]);

  const days = new Map<string, UsageDay>();
  for (let d = from; d <= today; d = addDays(d, 1))
    days.set(d, { day: d, ...blank(), chats: 0 });
  const dayChats = new Map<string, Set<string>>();
  const hours: UsageHour[] =
    range === "today"
      ? Array.from({ length: localDayHour(now, tz).hour + 1 }, (_, hour) => ({
          hour,
          ...blank(),
        }))
      : [];

  // The grid: GRID_WEEKS whole weeks, Monday first, ending this week
  const sinceMonday = (weekdayOf(today) + 6) % 7;
  const gridFrom = addDays(today, -sinceMonday - (GRID_WEEKS - 1) * 7);
  const gridChats = new Map<string, Set<string>>();

  const totals = {
    ...blank(),
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    chats: 0,
    messages: 0,
  };
  const chats = new Set<string>();
  const projects = new Map<
    string,
    UsageProject & { chatSet: Set<string>; byModel: Map<string, number> }
  >();
  const refs = new Map<string, ProjectRef>();

  // Rows share hours: each hour's day is worked out once
  const dayHourOf = dayHourReader(tz);
  const dayHours = new Map<number, { day: string; hour: number }>();
  for (const row of rows) {
    let dh = dayHours.get(row.hour);
    if (!dh) dayHours.set(row.hour, (dh = dayHourOf(row.hour)));
    const { day, hour } = dh;
    if (day >= gridFrom && day <= today) {
      let set = gridChats.get(day);
      if (!set) gridChats.set(day, (set = new Set()));
      set.add(row.chat);
    }
    const inRange = days.get(day);
    if (!inRange) continue;

    const priced: Priced = {
      tokens: tokensOf(row),
      cost: costOf(row.model, row),
    };
    addTo(inRange, priced);
    let set = dayChats.get(day);
    if (!set) dayChats.set(day, (set = new Set()));
    set.add(row.chat);
    if (range === "today" && hours[hour]) addTo(hours[hour], priced);

    addTo(totals, priced);
    totals.input += row.input;
    totals.output += row.output;
    totals.cacheRead += row.cacheRead;
    totals.cacheWrite += row.cacheWrite;
    totals.cacheWrite1h += row.cacheWrite1h;
    totals.messages += row.messages;
    chats.add(row.chat);

    const refKey = `${row.cwd}\u0000${row.chat}`;
    let ref = refs.get(refKey);
    if (!ref) refs.set(refKey, (ref = projectOf(row.cwd, row.chat)));
    let p = projects.get(ref.key);
    if (!p) {
      p = {
        ...ref,
        ...blank(),
        chats: 0,
        messages: 0,
        model: null,
        chatSet: new Set(),
        byModel: new Map(),
      };
      projects.set(ref.key, p);
    }
    addTo(p, priced);
    p.messages += row.messages;
    p.chatSet.add(row.chat);
    p.byModel.set(row.model, (p.byModel.get(row.model) ?? 0) + priced.tokens);
  }

  totals.chats = chats.size;
  const dayList = [...days.values()].map((d) => ({
    ...d,
    chats: dayChats.get(d.day)?.size ?? 0,
  }));
  const busiest = dayList.reduce<UsageDay | null>((best, d) => {
    if (d.tokens === 0) return best;
    if (!best) return d;
    const score = (x: UsageDay) => (x.cost > 0 ? x.cost : 0);
    if (score(d) !== score(best)) return score(d) > score(best) ? d : best;
    return d.tokens > best.tokens ? d : best;
  }, null);

  const projectList: UsageProject[] = [...projects.values()]
    .map(({ chatSet, byModel, ...p }) => ({
      ...p,
      chats: chatSet.size,
      model: [...byModel.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null,
    }))
    .sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));

  const grid: UsageGridDay[] = [];
  const perWeekday = [0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < GRID_WEEKS * 7; i++) {
    const day = addDays(gridFrom, i);
    if (day > today) grid.push({ day, chats: 0, future: true });
    else {
      const n = gridChats.get(day)?.size ?? 0;
      perWeekday[weekdayOf(day)] += n;
      grid.push({ day, chats: n });
    }
  }
  const top = Math.max(...perWeekday);

  return {
    range,
    timeZone: tz,
    from,
    to: today,
    totals,
    days: dayList,
    hours,
    busiest,
    projects: projectList,
    activity: {
      days: grid,
      busiestWeekday: top > 0 ? perWeekday.indexOf(top) : null,
    },
  };
}
