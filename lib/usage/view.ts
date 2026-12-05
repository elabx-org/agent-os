/**
 * Labs' Usage on the page: this server's answer and each linked machine's
 * put together (only their totals ever travel), and the words and numbers
 * the page shows. Pure, no server imports.
 */

import type {
  Amount,
  UsageAnswer,
  UsageDay,
  UsageGridDay,
  UsageHour,
  UsageProject,
  UsageRange,
  UsageSummary,
} from "./types";

export interface MachineUsage {
  /** "hub" for this server, else the linked machine's id */
  id: string;
  name: string;
  summary: UsageSummary;
}

export interface UsageRow extends UsageProject {
  machineId: string;
  machine: string;
}

export interface UsageView {
  totals: Amount & { chats: number; messages: number };
  days: UsageDay[];
  hours: UsageHour[];
  busiest: UsageDay | null;
  grid: UsageGridDay[];
  busiestWeekday: number | null;
  rows: UsageRow[];
  /** The machines whose totals are in, this server first */
  machines: string[];
}

const plus = <T extends Amount>(a: T, b: Amount): T => ({
  ...a,
  tokens: a.tokens + b.tokens,
  cost: a.cost + b.cost,
  unpriced: a.unpriced + b.unpriced,
});

/** Chats are each machine's own, so summing them counts none twice */
export function mergeUsage(parts: MachineUsage[]): UsageView | null {
  if (parts.length === 0) return null;
  const [first, ...rest] = parts;
  const days = new Map(first.summary.days.map((d) => [d.day, { ...d }]));
  const hours = new Map(first.summary.hours.map((h) => [h.hour, { ...h }]));
  const grid = new Map(
    first.summary.activity.days.map((d) => [d.day, { ...d }])
  );
  const totals = {
    tokens: first.summary.totals.tokens,
    cost: first.summary.totals.cost,
    unpriced: first.summary.totals.unpriced,
    chats: first.summary.totals.chats,
    messages: first.summary.totals.messages,
  };
  for (const part of rest) {
    const s = part.summary;
    Object.assign(totals, plus(totals, s.totals));
    totals.chats += s.totals.chats;
    totals.messages += s.totals.messages;
    for (const d of s.days) {
      const have = days.get(d.day);
      if (have)
        days.set(d.day, { ...plus(have, d), chats: have.chats + d.chats });
    }
    for (const h of s.hours) {
      const have = hours.get(h.hour);
      if (have) hours.set(h.hour, plus(have, h));
    }
    for (const g of s.activity.days) {
      const have = grid.get(g.day);
      if (have && !have.future) have.chats += g.chats;
    }
  }
  const dayList = [...days.values()];
  const busiest = dayList.reduce<UsageDay | null>((best, d) => {
    if (d.tokens === 0) return best;
    if (!best) return d;
    if (d.cost !== best.cost) return d.cost > best.cost ? d : best;
    return d.tokens > best.tokens ? d : best;
  }, null);
  const gridList = [...grid.values()];
  const perWeekday = [0, 0, 0, 0, 0, 0, 0];
  for (const g of gridList) {
    if (g.future || g.chats === 0) continue;
    const [y, m, d] = g.day.split("-").map(Number);
    perWeekday[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] += g.chats;
  }
  const top = Math.max(...perWeekday);
  const rows: UsageRow[] = parts
    .flatMap((p) =>
      p.summary.projects.map((r) => ({
        ...r,
        machineId: p.id,
        machine: p.name,
      }))
    )
    .sort((a, b) => b.cost - a.cost || b.tokens - a.tokens);
  return {
    totals,
    days: dayList,
    hours: [...hours.values()],
    busiest,
    grid: gridList,
    busiestWeekday: top > 0 ? perWeekday.indexOf(top) : null,
    rows,
    machines: parts.map((p) => p.name),
  };
}

/** 950, 12.4K, 29.0M, 1.2B */
export function formatTokens(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}K`;
  if (n < 1_000_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  return `${(n / 1_000_000_000).toFixed(1)}B`;
}

/** US dollars: $120.40, $0.42, under a cent "<$0.01" */
export function formatCost(usd: number): string {
  if (usd <= 0) return "$0.00";
  if (usd < 0.01) return "<$0.01";
  return `$${usd.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export const RANGE_LABEL: Record<UsageRange, string> = {
  today: "Today",
  "7d": "7 days",
  "30d": "30 days",
};

export const RANGE_TITLE: Record<UsageRange, string> = {
  today: "Today",
  "7d": "Last 7 days",
  "30d": "Last 30 days",
};

const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAYS = [
  "Sundays",
  "Mondays",
  "Tuesdays",
  "Wednesdays",
  "Thursdays",
  "Fridays",
  "Saturdays",
];
const MONTH = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function parts(day: string) {
  const [y, m, d] = day.split("-").map(Number);
  return { y, m, d, weekday: new Date(Date.UTC(y, m - 1, d)).getUTCDay() };
}

/** "Wed 25 Nov" */
export function dayLabel(day: string): string {
  const p = parts(day);
  return `${WEEKDAY[p.weekday]} ${p.d} ${MONTH[p.m - 1]}`;
}

/** "25 Nov" */
export function shortDay(day: string): string {
  const p = parts(day);
  return `${p.d} ${MONTH[p.m - 1]}`;
}

/** "Thu" */
export const weekdayShort = (day: string) => WEEKDAY[parts(day).weekday];

/** "Tuesdays" */
export const weekdayPlural = (weekday: number) => WEEKDAYS[weekday] ?? "";

/** A grid column's month: the first column's, and each column a month starts in */
export function monthLabels(grid: UsageGridDay[]): (string | null)[] {
  const labels: (string | null)[] = [];
  for (let i = 0; i < grid.length; i += 7) {
    const week = grid.slice(i, i + 7).map((g) => parts(g.day));
    const first = i === 0 ? week[0] : week.find((p) => p.d === 1);
    labels.push(first ? MONTH[first.m - 1] : null);
  }
  // A month starting in the second column: no room for the first's name
  if (labels[1]) labels[0] = null;
  return labels;
}

/** 0 for none, else 1-4 by its share of the busiest day */
export function gridLevel(chats: number, max: number): number {
  if (chats <= 0 || max <= 0) return 0;
  return Math.min(4, Math.max(1, Math.ceil((chats / max) * 4)));
}

/** "claude-opus-5-5[1m]" as "Opus 5.5"; an unknown id as it is */
export function modelName(id: string | null): string {
  if (!id) return "";
  const plain = id
    .toLowerCase()
    .replace(/\[[^\]]*\]$/, "")
    .replace(/-\d{8}$/, "");
  const m = /^claude-(?:(\d)-(\d)-)?([a-z]+)(?:-(\d+))?(?:-(\d+))?$/.exec(
    plain
  );
  if (!m) return id;
  const family = m[3][0].toUpperCase() + m[3].slice(1);
  const version = m[1]
    ? `${m[1]}.${m[2]}`
    : [m[4], m[5]].filter(Boolean).join(".");
  return version ? `${family} ${version}` : family;
}

/** How the 5-hour window and the week stand */
export type LimitState = "plenty" | "low" | "limit";

export function limitState(
  fiveHour: number | null,
  week: number | null
): LimitState {
  const top = Math.max(fiveHour ?? 0, week ?? 0);
  if (top >= 100) return "limit";
  if (top >= 80) return "low";
  return "plenty";
}

export const LIMIT_WORDS: Record<LimitState, string> = {
  plenty: "Plenty left",
  low: "Running low",
  limit: "At its limit",
};

/** "16:40" within a day, else "Mon 09:00" (the viewer's clock) */
export function resetText(iso: string | null, now = Date.now()): string {
  if (!iso) return "";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const time = at.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  if (at.getTime() - now < 24 * 3600_000) return time;
  return `${WEEKDAY[at.getDay()]} ${time}`;
}
