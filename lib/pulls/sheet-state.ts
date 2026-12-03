/**
 * The confirm sheet's steps (Pull requests, second slice), as a pure
 * reducer. It opens only on "open" (a button press), reads GitHub fresh,
 * and sends only from "ready" with nothing stopping it. There is no step
 * from closed or reading to sending, so nothing a chat or a pull request
 * writes can open, fill in or confirm it.
 */

import type {
  GhProblem,
  PullSheet,
  PullSheetResponse,
  PullWriteResult,
  WriteAction,
} from "./types";

export interface SheetTarget {
  action: WriteAction;
  repo: string;
  number: number;
}

export type SheetState =
  | { phase: "closed" }
  | { phase: "reading"; target: SheetTarget; ask: number }
  | {
      phase: "unread";
      target: SheetTarget;
      ask: number;
      problem: GhProblem | null;
      line: string | null;
    }
  | { phase: "ready"; target: SheetTarget; ask: number; sheet: PullSheet }
  | { phase: "sending"; target: SheetTarget; ask: number; sheet: PullSheet }
  | {
      phase: "answered";
      target: SheetTarget;
      ask: number;
      sheet: PullSheet;
      line: string;
      /** GitHub didn't answer in time: no Read it again */
      unknown: boolean;
      /** It reached GitHub (GitHub's refusal), not refused before sending */
      sent?: boolean;
    };

export type SheetEvent =
  | { type: "open"; target: SheetTarget }
  | { type: "read"; ask: number; answer: PullSheetResponse }
  /** The read itself failed (the server or the network): its line */
  | { type: "readFailed"; ask: number; line: string }
  | { type: "again" }
  | { type: "send" }
  | { type: "result"; result: PullWriteResult }
  /** The request was refused before it reached the write (400, 403, …) */
  | { type: "sendFailed"; line: string }
  | { type: "close" };

export const CLOSED: SheetState = { phase: "closed" };

const sameTarget = (a: SheetTarget, b: SheetTarget) =>
  a.action === b.action &&
  a.repo.toLowerCase() === b.repo.toLowerCase() &&
  a.number === b.number;

export function sheetReducer(s: SheetState, e: SheetEvent): SheetState {
  switch (e.type) {
    case "open":
      if (s.phase !== "closed") return s;
      return { phase: "reading", target: e.target, ask: 1 };
    case "read": {
      if (s.phase !== "reading" || e.ask !== s.ask) return s;
      const a = e.answer;
      if (a.state !== "ok")
        return {
          phase: "unread",
          target: s.target,
          ask: s.ask,
          problem: a.state,
          line: null,
        };
      // A sheet for another pull request or action is never shown
      if (
        !sameTarget(s.target, {
          action: a.action,
          repo: a.repo,
          number: a.number,
        })
      )
        return {
          phase: "unread",
          target: s.target,
          ask: s.ask,
          problem: "failed",
          line: null,
        };
      return { phase: "ready", target: s.target, ask: s.ask, sheet: a };
    }
    case "readFailed":
      if (s.phase !== "reading" || e.ask !== s.ask) return s;
      return {
        phase: "unread",
        target: s.target,
        ask: s.ask,
        problem: null,
        line: e.line,
      };
    case "again":
      if (s.phase !== "unread" && s.phase !== "answered") return s;
      if (s.phase === "answered" && s.unknown) return s;
      return { phase: "reading", target: s.target, ask: s.ask + 1 };
    case "send":
      if (s.phase !== "ready" || s.sheet.stop) return s;
      return { ...s, phase: "sending" };
    case "result": {
      if (s.phase !== "sending") return s;
      const r = e.result;
      if (r.state === "done") return CLOSED;
      return {
        phase: "answered",
        target: s.target,
        ask: s.ask,
        sheet: s.sheet,
        line: r.line,
        unknown: r.state === "failed" && r.reason === "timeout",
        sent: r.state === "failed",
      };
    }
    case "sendFailed":
      if (s.phase !== "sending") return s;
      return {
        phase: "answered",
        target: s.target,
        ask: s.ask,
        sheet: s.sheet,
        line: e.line,
        unknown: false,
        sent: false,
      };
    case "close":
      // A write on its way can't be walked away from
      if (s.phase === "sending") return s;
      return CLOSED;
  }
}

export const isOpen = (s: SheetState) => s.phase !== "closed";
