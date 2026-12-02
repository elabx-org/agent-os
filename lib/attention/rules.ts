/**
 * What counts as unread, when a snooze quiets a session and when a request
 * for permission passes over it, the snooze choices in the owner's time
 * zone, and which sessions are on screen. Pure: the server (notifications)
 * and the page (counts, rows) use the same rules, and they are unit tested
 * (tests/unit/attention-rules.test.ts, attention-snooze-times.test.ts).
 */

import {
  DEFAULT_SNOOZE_TIMES,
  SEEN_MAX,
  SNOOZE_MAX_MS,
  hhmmMinutes,
  isMarkId,
  type AttentionMark,
  type SnoozeTimes,
} from "./types";

type MarkLike = Pick<
  AttentionMark,
  | "seenAt"
  | "unreadAt"
  | "eventAt"
  | "eventKind"
  | "asking"
  | "snoozedAt"
  | "snoozeUntil"
>;

/** Something worth knowing happened since the owner last looked */
export function isUnread(
  mark: Pick<MarkLike, "seenAt" | "unreadAt" | "eventAt"> | null | undefined,
  onScreen: boolean
): boolean {
  if (!mark || onScreen) return false;
  const seen = mark.seenAt ?? 0;
  if (mark.unreadAt != null && seen < mark.unreadAt) return true;
  return mark.eventAt != null && mark.eventAt > seen;
}

/** Why it is unread, in words for its spoken name; null when it isn't */
export function unreadReason(
  mark:
    | Pick<MarkLike, "seenAt" | "unreadAt" | "eventAt" | "eventKind">
    | null
    | undefined
): string | null {
  if (!isUnread(mark, false) || !mark) return null;
  const seen = mark.seenAt ?? 0;
  const eventNew = mark.eventAt != null && mark.eventAt > seen;
  if (eventNew) {
    if (mark.eventKind === "needsYou") return "Needs you";
    if (mark.eventKind === "limited") return "Hit a usage limit";
    if (mark.eventKind === "finished") return "Finished a turn";
  }
  return "Marked unread";
}

/** The snooze is on: set and not yet past its end */
export function isSnoozed(
  mark: Pick<MarkLike, "snoozedAt" | "snoozeUntil"> | null | undefined,
  now: number
): boolean {
  if (!mark || mark.snoozedAt == null) return false;
  return mark.snoozeUntil == null || mark.snoozeUntil > now;
}

export type SnoozeState = "none" | "snoozed" | "passed";

/**
 * "passed": snoozed, but a prompt is up and the session waits on it, so
 * it counts and notifies as if there were no snooze. A snooze past its end
 * is "none": it ended by itself, worked out when read
 */
export function snoozeState(
  mark: MarkLike | null | undefined,
  now: number,
  status?: string | null
): SnoozeState {
  if (!mark || !isSnoozed(mark, now)) return "none";
  if (mark.asking && status === "waiting") return "passed";
  return "snoozed";
}

/** Kinds a snooze quiets; a prompt, another machine's agent and safety notices always tell */
const QUIETABLE = new Set(["finished", "limited", "resumed", "settled"]);

export function quietKind(kind: string, alwaysTell?: boolean): boolean {
  return !alwaysTell && QUIETABLE.has(kind);
}

/** Whether the server holds back a notification for this session */
export function snoozeHoldVerdict(input: {
  flagOn: boolean;
  mark: Pick<MarkLike, "snoozedAt" | "snoozeUntil"> | null | undefined;
  kind: string;
  alwaysTell?: boolean;
  now: number;
}): boolean {
  if (!input.flagOn) return false;
  if (!quietKind(input.kind, input.alwaysTell)) return false;
  return isSnoozed(input.mark, input.now);
}

/** The most snoozed sessions a hub's list may name */
export const HUB_SNOOZES_MAX = 1000;

/**
 * A hub's list of this machine's snoozed sessions (lib/link/client.ts), as
 * data: null when it isn't a list or is too long (the frame is ignored and
 * what was there is kept); otherwise the good entries, a bad one dropped on
 * its own, the last of a repeated session kept
 */
export function checkHubSnoozes(
  value: unknown
): { sessionId: string; ms: number | null }[] | null {
  if (!Array.isArray(value) || value.length > HUB_SNOOZES_MAX) return null;
  const out = new Map<string, number | null>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const { sessionId, ms } = entry as { sessionId?: unknown; ms?: unknown };
    if (!isMarkId(sessionId)) continue;
    const good =
      ms === null ||
      (typeof ms === "number" &&
        Number.isInteger(ms) &&
        ms >= 1 &&
        ms <= SNOOZE_MAX_MS);
    if (!good) continue;
    out.delete(sessionId);
    out.set(sessionId, ms as number | null);
  }
  return [...out].map(([sessionId, ms]) => ({ sessionId, ms }));
}

/**
 * The line for snoozed sessions on machines that don't take snoozes from
 * here: null when every one does (both sides named marks1)
 */
export function olderMachines(
  snoozedOn: readonly string[],
  machines: readonly { id: string; name: string; snoozeSync?: boolean }[]
): string | null {
  const names: string[] = [];
  for (const id of new Set(snoozedOn)) {
    const machine = machines.find((m) => m.id === id);
    if (machine?.snoozeSync === true) continue;
    const name = machine?.name.trim() || "another machine";
    if (!names.includes(name)) names.push(name);
  }
  if (names.length === 0) return null;
  if (names[0] === "another machine") names[0] = "Another machine";
  const who =
    names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return names.length === 1
    ? `${who} may still show its own alerts for sessions snoozed here until its AgentOS is updated.`
    : `${who} may still show their own alerts for sessions snoozed here until their AgentOS is updated.`;
}

// ── Time zones ─────────────────────────────────────────────────────────

interface Wall {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
  weekday: string;
}

const partsCache = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = partsCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      weekday: "short",
      hourCycle: "h23",
    });
    partsCache.set(tz, f);
  }
  return f;
}

/** A time zone the device can use, else UTC */
export function safeZone(tz: string | null | undefined): string {
  if (!tz) return "UTC";
  try {
    formatter(tz);
    return tz;
  } catch {
    return "UTC";
  }
}

/** The wall clock in `tz` at `ms` */
export function wallClock(ms: number, tz: string): Wall {
  const parts = formatter(safeZone(tz)).formatToParts(new Date(ms));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    y: Number(get("year")),
    mo: Number(get("month")),
    d: Number(get("day")),
    h: Number(get("hour")) % 24,
    mi: Number(get("minute")),
    weekday: get("weekday"),
  };
}

/** How far `tz` is ahead of UTC at `ms`, in ms */
function offsetAt(ms: number, tz: string): number {
  const w = wallClock(ms, tz);
  const asUtc = Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi);
  return asUtc - Math.floor(ms / 60_000) * 60_000;
}

/**
 * The instant a wall-clock time in `tz` happens. Two passes, so a day
 * that changes to or from summer time lands on the right side
 */
export function zonedTime(
  y: number,
  mo: number,
  d: number,
  minutes: number,
  tz: string
): number {
  const zone = safeZone(tz);
  const naive = Date.UTC(y, mo - 1, d, 0, minutes);
  const first = naive - offsetAt(naive, zone);
  return naive - offsetAt(first, zone);
}

/** The calendar day `days` after (y, mo, d) */
function addDays(y: number, mo: number, d: number, days: number) {
  const t = new Date(Date.UTC(y, mo - 1, d + days));
  return { y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

/** "6:00 pm" for minutes after midnight */
export function clockText(minutes: number): string {
  const h = Math.floor(minutes / 60) % 24;
  const m = minutes % 60;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}

export interface SnoozeChoice {
  id: "hour" | "evening" | "morning" | "forever";
  label: string;
  /** ms; null: until the owner ends it */
  until: number | null;
}

const HOUR = 3_600_000;

/**
 * What Snooze offers now: an hour, this evening (only while it is at least
 * an hour away), the next morning ("this morning" before it in the small
 * hours), and until the owner ends it
 */
export function snoozeChoices(
  now: number,
  tz: string,
  times: SnoozeTimes = DEFAULT_SNOOZE_TIMES
): SnoozeChoice[] {
  const zone = safeZone(tz);
  const evening = hhmmMinutes(times.evening) ?? 18 * 60;
  const morning = hhmmMinutes(times.morning) ?? 8 * 60;
  const w = wallClock(now, zone);
  const nowMin = w.h * 60 + w.mi;
  const choices: SnoozeChoice[] = [
    { id: "hour", label: "For 1 hour", until: now + HOUR },
  ];
  if (nowMin <= evening - 60) {
    choices.push({
      id: "evening",
      label: `Until this evening (${clockText(evening)})`,
      until: zonedTime(w.y, w.mo, w.d, evening, zone),
    });
  }
  const sameDay = nowMin < morning;
  const day = sameDay
    ? { y: w.y, mo: w.mo, d: w.d }
    : addDays(w.y, w.mo, w.d, 1);
  choices.push({
    id: "morning",
    label: `Until ${sameDay ? "this" : "tomorrow"} morning (${clockText(morning)})`,
    until: zonedTime(day.y, day.mo, day.d, morning, zone),
  });
  choices.push({ id: "forever", label: "Until I end it", until: null });
  return choices;
}

const MONTHS = [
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

/** When a snooze ends: "3:00 pm", "tomorrow, 8:00 am", "Fri 4 Dec, 8:00 am" */
export function snoozeEndText(until: number, now: number, tz: string): string {
  const zone = safeZone(tz);
  const end = wallClock(until, zone);
  const today = wallClock(now, zone);
  const time = clockText(end.h * 60 + end.mi);
  if (end.y === today.y && end.mo === today.mo && end.d === today.d)
    return time;
  const next = addDays(today.y, today.mo, today.d, 1);
  if (end.y === next.y && end.mo === next.mo && end.d === next.d)
    return `tomorrow, ${time}`;
  return `${end.weekday} ${end.d} ${MONTHS[end.mo - 1]}, ${time}`;
}

/**
 * The fewest words for a narrow row, beside the moon: "3 pm", "3:20 pm",
 * "Thu 8 am" on another day, nothing when it lasts until the owner ends it
 * (the full words go in the row's spoken name and its tooltip)
 */
export function snoozeChip(
  mark: Pick<MarkLike, "snoozeUntil">,
  now: number,
  tz: string
): string {
  if (mark.snoozeUntil == null) return "";
  const zone = safeZone(tz);
  const end = wallClock(mark.snoozeUntil, zone);
  const today = wallClock(now, zone);
  const time = clockText(end.h * 60 + end.mi).replace(":00 ", " ");
  if (end.y === today.y && end.mo === today.mo && end.d === today.d)
    return time;
  return `${end.weekday} ${time}`;
}

/** "Until 3:00 pm" for a row's trailing text; "Until you end it" */
export function snoozeShort(
  mark: Pick<MarkLike, "snoozeUntil">,
  now: number,
  tz: string
): string {
  return mark.snoozeUntil == null
    ? "Until you end it"
    : `Until ${snoozeEndText(mark.snoozeUntil, now, tz)}`;
}

/** "Snoozed until 3:00 pm" for a subtitle and a spoken name */
export function snoozeLong(
  mark: Pick<MarkLike, "snoozeUntil">,
  now: number,
  tz: string
): string {
  return mark.snoozeUntil == null
    ? "Snoozed until you end it"
    : `Snoozed until ${snoozeEndText(mark.snoozeUntil, now, tz)}`;
}

/**
 * When a message was written, in the snooze times' words: "2:24 pm" today,
 * "yesterday, 2:24 pm", "30 Nov, 2:24 pm", with the year when not this one
 */
export function dayTimeText(ms: number, now: number, tz: string): string {
  const zone = safeZone(tz);
  const at = wallClock(ms, zone);
  const today = wallClock(now, zone);
  const time = clockText(at.h * 60 + at.mi);
  if (at.y === today.y && at.mo === today.mo && at.d === today.d) return time;
  const before = addDays(today.y, today.mo, today.d, -1);
  if (at.y === before.y && at.mo === before.mo && at.d === before.d)
    return `yesterday, ${time}`;
  const year = at.y === today.y ? "" : ` ${at.y}`;
  return `${at.d} ${MONTHS[at.mo - 1]}${year}, ${time}`;
}

/** Words for a passed-over snooze, shown and spoken */
export const PASSED_SHOWN = "Needs you. Snooze passed over";
export const PASSED_SPOKEN =
  "snooze passed over because it needs your permission or answer";

// ── On screen ──────────────────────────────────────────────────────────

export interface OnScreenInput {
  /** document.visibilityState === "visible" */
  visible: boolean;
  /** Settings, a workspace page, Home, the inbox or a new-session surface covers the panes */
  covered: boolean;
  /** The focused pane's view: only chat and terminal count */
  viewMode: string;
  /** The focused pane's session key (markKey), when it shows one */
  focused: string | null;
  /** Other drawn panes' session keys (desktop only), when their tab shows a session */
  others?: readonly (string | null)[];
}

/**
 * The sessions whose Chat or Terminal is on screen right now: the focused
 * pane's first, then the other drawn panes', at most SEEN_MAX. A session in
 * a list or in a background tab never counts
 */
export function onScreenSessions(input: OnScreenInput): string[] {
  if (!input.visible || input.covered) return [];
  const out: string[] = [];
  const add = (key: string | null) => {
    if (key && !out.includes(key) && out.length < SEEN_MAX) out.push(key);
  };
  if (input.viewMode === "chat" || input.viewMode === "terminal")
    add(input.focused);
  for (const key of input.others ?? []) add(key);
  return out;
}

/** Where the part since `seenAt` starts: the first row newer than it */
export function newPartStart(
  rows: readonly {
    kind: string;
    ts?: string;
    tools?: readonly { ts: string }[];
  }[],
  seenAt: number | null
): number {
  if (seenAt == null) return -1;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const ts = row.kind === "tools" ? row.tools?.[0]?.ts : row.ts;
    const ms = ts ? Date.parse(ts) : NaN;
    if (Number.isFinite(ms) && ms > seenAt) return i;
  }
  return rows.length;
}
