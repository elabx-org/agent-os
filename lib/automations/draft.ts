/**
 * Labs' Automations, a draft from one sentence: "every weekday at 8 check
 * the open pull requests and summarise" becomes a name, a schedule, a
 * project (when the sentence names one of the owner's) and what it sends.
 * Read here, by fixed rules, never by a model: what isn't understood stays
 * in what it sends, and the notes say in plain words what was understood.
 * Nothing is saved: the form shows the draft for the owner to change and
 * save. Pure and client-safe.
 */

import { DAY_NAMES, everyText, scheduleText } from "./rules";
import {
  INTERVAL_MAX,
  INTERVAL_MIN,
  NAME_MAX,
  PROMPT_MAX,
  type Schedule,
} from "./types";

export interface Draft {
  name: string;
  prompt: string;
  /** null: no "when" in the sentence; the form keeps its own */
  schedule: Schedule | null;
  /** One of the projects passed in, when the sentence names it */
  projectId: string | null;
  /** What was understood and what was assumed, each a plain sentence */
  notes: string[];
}

/** The longest sentence read */
export const SENTENCE_MAX = 1000;

const DAY_WORDS: [RegExp, number][] = [
  [/^sun(day)?$/, 0],
  [/^mon(day)?$/, 1],
  [/^tue(s|sday)?$/, 2],
  [/^wed(nesday)?$/, 3],
  [/^thu(r|rs|rsday)?$/, 4],
  [/^fri(day)?$/, 5],
  [/^sat(urday)?$/, 6],
];
const DAY =
  "(sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:rsday|rs|r)?|fri(?:day)?|sat(?:urday)?)";

function dayOf(word: string): number | null {
  const w = word.toLowerCase().replace(/s$/, "");
  for (const [re, n] of DAY_WORDS) if (re.test(w)) return n;
  return null;
}

const two = (n: number) => String(n).padStart(2, "0");

/** Text with one matched span taken out */
function cut(text: string, m: RegExpExecArray): string {
  return `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`;
}

interface Clock {
  hour: number;
  minute: number;
}

/** "at 8", "at 08:30", "at 8.30pm", "at noon", "9am"; null when none */
function takeTime(
  text: string
): { clock: Clock; rest: string; bad?: undefined } | { bad: string } | null {
  const named = /\bat\s+(noon|midday|midnight)\b/i.exec(text);
  if (named) {
    const word = named[1].toLowerCase();
    return {
      clock: { hour: word === "midnight" ? 0 : 12, minute: 0 },
      rest: cut(text, named),
    };
  }
  const at =
    /\bat\s+(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?(?:\s*o'?clock)?(?![\w:])/i.exec(
      text
    ) ?? /\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)\b/i.exec(text);
  if (!at) return null;
  let hour = Number(at[1]);
  const minute = at[2] === undefined ? 0 : Number(at[2]);
  const half = at[3]?.toLowerCase().replace(/\./g, "");
  if (half) {
    if (hour < 1 || hour > 12) return { bad: at[0].trim() };
    if (half === "pm" && hour < 12) hour += 12;
    if (half === "am" && hour === 12) hour = 0;
  }
  if (hour > 23 || minute > 59) return { bad: at[0].trim() };
  return { clock: { hour, minute }, rest: cut(text, at) };
}

type Frequency =
  | { kind: "interval"; every: number; note: string | null }
  | { kind: "hourly" }
  | { kind: "weekdays" }
  | { kind: "daily"; usual: Clock | null }
  | { kind: "weekly"; day: number; assumed: boolean }
  | { kind: "monthly"; day: number; note: string | null };

/** How often, and the text without it; null when the sentence doesn't say */
function takeFrequency(text: string): { f: Frequency; rest: string } | null {
  let m: RegExpExecArray | null;

  m = /\bevery\s+(\d{1,4})\s*(minutes?|mins?|hours?|hrs?)\b/i.exec(text);
  if (m) {
    const n = Number(m[1]);
    const asked = /^h/i.test(m[2]) ? n * 60 : n;
    let every = Math.round(asked / 5) * 5;
    let note: string | null = null;
    if (every < INTERVAL_MIN) {
      every = INTERVAL_MIN;
      note = `Every ${INTERVAL_MIN} minutes is the most often an automation runs.`;
    } else if (every > INTERVAL_MAX) {
      every = INTERVAL_MAX;
      note = "Every 12 hours is the longest gap; for longer pick days.";
    } else if (every !== asked) note = `Rounded to every ${everyText(every)}.`;
    if (every === 60) return { f: { kind: "hourly" }, rest: cut(text, m) };
    return { f: { kind: "interval", every, note }, rest: cut(text, m) };
  }

  m = /\b(?:every|each)\s+hour\b|\bhourly\b/i.exec(text);
  if (m) return { f: { kind: "hourly" }, rest: cut(text, m) };

  m =
    /\b(?:(?:every|each|on)\s+)?week\s*-?\s*days?\b|\b(?:every|each)\s+working\s+day\b|\b(?:from\s+)?monday\s+to\s+friday\b/i.exec(
      text
    );
  if (m) return { f: { kind: "weekdays" }, rest: cut(text, m) };

  m = new RegExp(
    `\\b(?:(?:every|each)\\s+week\\s+on|weekly\\s+on|(?:every|each|on))\\s+${DAY}s?\\b`,
    "i"
  ).exec(text);
  if (m) {
    const day = dayOf(m[1]);
    if (day !== null)
      return {
        f: { kind: "weekly", day, assumed: false },
        rest: cut(text, m),
      };
  }
  // "Mondays" alone, plural only: "monday" alone may be part of the task
  m = new RegExp(`\\b${DAY}s\\b`, "i").exec(text);
  if (m) {
    const day = dayOf(m[1]);
    if (day !== null)
      return {
        f: { kind: "weekly", day, assumed: false },
        rest: cut(text, m),
      };
  }

  m =
    /\b(?:every|each)\s+month(?:\s+on\s+the\s+(\d{1,2})(?:st|nd|rd|th)?)?\b|\bmonthly(?:\s+on\s+the\s+(\d{1,2})(?:st|nd|rd|th)?)?\b|\bon\s+the\s+(\d{1,2})(?:st|nd|rd|th)?\s+of\s+(?:each|every|the)\s+month\b/i.exec(
      text
    );
  if (m) {
    const raw = m[1] ?? m[2] ?? m[3];
    let day = raw ? Number(raw) : 1;
    let note: string | null = raw
      ? null
      : "No day of the month given, so the 1st.";
    if (day < 1) day = 1;
    if (day > 28) {
      day = 28;
      note = "The 28th is the latest day, so every month has it.";
    }
    return { f: { kind: "monthly", day, note }, rest: cut(text, m) };
  }

  m = /\b(?:every|each)\s+week\b|\bweekly\b/i.exec(text);
  if (m)
    return {
      f: { kind: "weekly", day: 1, assumed: true },
      rest: cut(text, m),
    };

  m =
    /\b(?:every|each)\s+(day|morning|evening|night)\b|\b(daily|nightly|everyday)\b/i.exec(
      text
    );
  if (m) {
    const word = (m[1] ?? m[2]).toLowerCase();
    const usual: Clock | null =
      word === "morning"
        ? { hour: 8, minute: 0 }
        : word === "evening"
          ? { hour: 18, minute: 0 }
          : word === "night" || word === "nightly"
            ? { hour: 22, minute: 0 }
            : null;
    return { f: { kind: "daily", usual }, rest: cut(text, m) };
  }
  return null;
}

/** The longest project name the sentence names, as a whole word */
function takeProject(
  text: string,
  projects: readonly { id: string; name: string }[]
): { id: string; name: string; rest: string } | null {
  const sorted = [...projects]
    .filter((p) => p.name.trim().length >= 2)
    .sort((a, b) => b.name.length - a.name.length);
  for (const p of sorted) {
    const name = p.name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // "in agent-os" says where: taken out. Named in the task: picked, kept
    const where = new RegExp(
      `\\b(?:in|for|on)\\s+(?:the\\s+)?(?<![\\w-])${name}(?![\\w-])(?:\\s+(?:project|repo))?`,
      "i"
    ).exec(text);
    if (where) return { id: p.id, name: p.name, rest: cut(text, where) };
    if (new RegExp(`(?<![\\w-])${name}(?![\\w-])`, "i").test(text))
      return { id: p.id, name: p.name, rest: text };
  }
  return null;
}

const tidy = (text: string) =>
  text
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/^[\s,;:.-]+|[\s,;:-]+$/g, "")
    .replace(/^(?:(?:and|then|to|please|,)\s+)+/i, "")
    .replace(/^,\s*/, "")
    .trim();

const capital = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** The name: the task's first clause, its first few words */
export function nameFrom(prompt: string): string {
  const clause = prompt
    .split(/[.;:\n]|,\s|\s+and\s+|\s+then\s+/i)[0]
    .replace(/[.!?]+$/, "")
    .trim();
  const words = clause.split(/\s+/).filter(Boolean).slice(0, 7).join(" ");
  const name = capital(words).slice(0, Math.min(60, NAME_MAX)).trim();
  return name || "New automation";
}

/**
 * The draft for a sentence. `projects`: the owner's projects where it would
 * run, so "in agent-os" picks that one
 */
export function draftFromSentence(
  sentence: string,
  projects: readonly { id: string; name: string }[] = []
): Draft {
  let text = sentence.slice(0, SENTENCE_MAX).replace(/\s+/g, " ").trim();
  const notes: string[] = [];

  const freq = takeFrequency(text);
  if (freq) text = freq.rest;
  let clock: Clock | null = null;
  // "at 15 past" for every hour, before "at 15" reads as a time
  if (freq?.f.kind === "hourly") {
    const past =
      /\bat\s+(\d{1,2})\s+(?:minutes\s+)?past(?:\s+the\s+hour)?\b/i.exec(text);
    if (past && Number(past[1]) < 60) {
      clock = { hour: 0, minute: Number(past[1]) };
      text = cut(text, past);
    }
  }
  const time = clock ? null : takeTime(text);
  if (time && "bad" in time && time.bad) {
    notes.push(
      `"${time.bad}" isn't a time I can read, so it stays in the text.`
    );
  } else if (time && "clock" in time) {
    clock = time.clock;
    text = time.rest;
  }

  let schedule: Schedule | null = null;
  const at = (c: Clock) => `${two(c.hour)}:${two(c.minute)}`;
  const timeOr = (usual: Clock | null): string => {
    if (clock) return at(clock);
    const c = usual ?? { hour: 9, minute: 0 };
    notes.push(`No time given, so ${at(c)}.`);
    return at(c);
  };
  if (freq) {
    const f = freq.f;
    switch (f.kind) {
      case "interval":
        schedule = { kind: "interval", time: "00:00", every: f.every };
        if (f.note) notes.push(f.note);
        if (clock)
          notes.push(
            "A time doesn't apply to every few minutes, so it was left out."
          );
        break;
      case "hourly":
        schedule = { kind: "hourly", time: `00:${two(clock?.minute ?? 0)}` };
        break;
      case "weekdays":
        schedule = { kind: "weekdays", time: timeOr(null) };
        break;
      case "daily":
        schedule = { kind: "daily", time: timeOr(f.usual) };
        break;
      case "weekly":
        schedule = { kind: "weekly", time: timeOr(null), day: f.day };
        if (f.assumed) notes.push(`No day given, so ${DAY_NAMES[f.day]}s.`);
        break;
      case "monthly":
        schedule = { kind: "monthly", time: timeOr(null), day: f.day };
        if (f.note) notes.push(f.note);
        break;
    }
  } else if (clock) {
    schedule = { kind: "daily", time: at(clock) };
    notes.push("No days given, so every day.");
  }

  const project = takeProject(text, projects);
  if (project) text = project.rest;

  let prompt = capital(tidy(text));
  if (prompt && !/[.!?]$/.test(prompt)) prompt += ".";
  if (prompt.length > PROMPT_MAX) prompt = prompt.slice(0, PROMPT_MAX);

  const understood: string[] = [];
  if (schedule) understood.push(scheduleText(schedule));
  if (project) understood.push(`in ${project.name}`);
  const lead = understood.length
    ? `Understood: ${understood.join(", ")}.`
    : "I didn't find when it runs. Pick it under When.";
  return {
    name: prompt ? nameFrom(prompt) : "",
    prompt,
    schedule,
    projectId: project?.id ?? null,
    notes: [
      lead,
      ...(understood.length && !schedule
        ? ["I didn't find when it runs. Pick it under When."]
        : []),
      ...notes,
      ...(prompt ? ["The rest is what it sends."] : ["Write what it sends."]),
    ],
  };
}
