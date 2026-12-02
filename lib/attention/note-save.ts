/**
 * How a session's note saves by itself: 800 ms after the last keystroke,
 * on blur and on leaving the page; never two saves at once, the latest
 * text wins; a failed save is tried again at 2, 5 and 15 seconds, then
 * waits for Retry. Pure (tests/unit/attention-note-save.test.ts); the
 * panel's hook runs the timers and the requests.
 */

import { NOTE_MAX } from "./types";

export const NOTE_DEBOUNCE_MS = 800;
export const NOTE_RETRY_MS = [2_000, 5_000, 15_000] as const;

export interface NoteSave {
  /** What the box holds */
  text: string;
  /** What the server last confirmed */
  saved: string;
  /** Being sent now */
  inFlight: string | null;
  /** A save was asked for (the pause after typing, blur, leaving) */
  want: boolean;
  /** Failed tries in a row */
  failures: number;
  savedAt: number | null;
}

export type NoteEvent =
  | { type: "load"; text: string; at: number | null }
  | { type: "edit"; text: string }
  | { type: "flush" }
  | { type: "sent"; text: string }
  | { type: "done"; text: string; at: number }
  | { type: "fail" }
  | { type: "retry" };

export function noteStart(text = "", at: number | null = null): NoteSave {
  return {
    text,
    saved: text,
    inFlight: null,
    want: false,
    failures: 0,
    savedAt: at,
  };
}

export function noteReduce(s: NoteSave, e: NoteEvent): NoteSave {
  switch (e.type) {
    case "load":
      // The server's copy, unless the owner has typed since
      if (s.text !== s.saved || s.inFlight !== null) return s;
      return noteStart(e.text, e.at);
    case "edit":
      return { ...s, text: e.text };
    case "flush":
      return { ...s, want: s.text !== s.saved };
    case "sent":
      return { ...s, inFlight: e.text, want: false };
    case "done":
      return {
        ...s,
        saved: e.text,
        inFlight: null,
        failures: 0,
        savedAt: e.at,
        // Typed on while it was saving: that text goes next
        want: s.text !== e.text,
      };
    case "fail":
      return { ...s, inFlight: null, want: false, failures: s.failures + 1 };
    case "retry":
      return {
        ...s,
        want: s.text !== s.saved,
        failures: Math.min(s.failures, NOTE_RETRY_MS.length),
      };
  }
}

/** The text to send now, or null: one save at a time, never too long */
export function nextSave(s: NoteSave): string | null {
  if (s.inFlight !== null || !s.want) return null;
  if (s.text === s.saved || s.text.length > NOTE_MAX) return null;
  return s.text;
}

/** When to try a failed save again; null once the tries are used up */
export function retryDelay(s: NoteSave): number | null {
  if (s.failures === 0 || s.inFlight !== null) return null;
  return NOTE_RETRY_MS[s.failures - 1] ?? null;
}

export type NoteStatus =
  | "empty"
  | "editing"
  | "saving"
  | "saved"
  | "retrying"
  | "failed"
  | "tooLong";

export function noteStatus(s: NoteSave): NoteStatus {
  if (s.text.length > NOTE_MAX) return "tooLong";
  if (s.inFlight !== null) return "saving";
  if (s.failures > NOTE_RETRY_MS.length) return "failed";
  if (s.failures > 0) return "retrying";
  if (s.text !== s.saved) return "editing";
  return s.savedAt === null && !s.text ? "empty" : "saved";
}

/** The words beside the note, for a role="status" line */
export function noteStatusText(s: NoteSave, now: number): string {
  switch (noteStatus(s)) {
    case "tooLong":
      return `Too long: ${NOTE_MAX.toLocaleString("en")} characters at most`;
    case "saving":
      return "Saving…";
    case "failed":
      return "Couldn't save. Check the connection";
    case "retrying":
      return "Couldn't save. Trying again";
    case "editing":
    case "empty":
      return "";
    case "saved":
      return s.savedAt === null ? "Saved" : `Saved ${agoText(s.savedAt, now)}`;
  }
}

/** "just now", "2 minutes ago", "3 hours ago", "on 2 Dec" */
export function agoText(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = new Date(at);
  return `on ${d.getDate()} ${d.toLocaleString("en-GB", { month: "short" })}`;
}

/** The counter shows past this many characters */
export const NOTE_COUNT_FROM = 9_000;
