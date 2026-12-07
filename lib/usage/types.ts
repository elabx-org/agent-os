/**
 * Labs' Usage: the shapes GET /api/usage answers with, shared by the
 * server (lib/usage/*) and the page (components/Usage). No server imports.
 */

import type { UsageResponse as ClaudeLimits } from "../claude-usage";

export const USAGE_RANGES = ["today", "7d", "30d"] as const;
export type UsageRange = (typeof USAGE_RANGES)[number];

export const isUsageRange = (value: unknown): value is UsageRange =>
  (USAGE_RANGES as readonly unknown[]).includes(value);

/** Days the activity grid covers: 12 whole weeks, Monday first */
export const GRID_WEEKS = 12;

/** Token counts as Claude Code writes them in a message's usage */
export interface TokenCounts {
  input: number;
  output: number;
  cacheRead: number;
  /** Every cache write, the 1-hour ones included */
  cacheWrite: number;
  /** The part of cacheWrite written for an hour (priced higher) */
  cacheWrite1h: number;
}

/** Tokens and their estimated cost; cost leaves out models with no price */
export interface Amount {
  tokens: number;
  /** USD, from lib/usage/prices.ts; only the tokens that have a price */
  cost: number;
  /** Tokens on models the price list doesn't know: counted, not costed */
  unpriced: number;
}

export interface UsageDay extends Amount {
  /** YYYY-MM-DD in the answer's time zone */
  day: string;
  chats: number;
}

export interface UsageHour extends Amount {
  /** 0-23 in the answer's time zone */
  hour: number;
}

export interface UsageProject extends Amount {
  /** A project id, or "cwd:<folder name>" for a folder AgentOS doesn't know */
  key: string;
  name: string;
  /** The AgentOS project it maps to; null for a folder outside them */
  projectId: string | null;
  chats: number;
  messages: number;
  /** The model with the most tokens there */
  model: string | null;
}

export interface UsageGridDay {
  day: string;
  chats: number;
  /** After today: drawn empty */
  future?: true;
}

export interface UsageSummary {
  range: UsageRange;
  timeZone: string;
  /** First and last day of the range, YYYY-MM-DD */
  from: string;
  to: string;
  totals: Amount & TokenCounts & { chats: number; messages: number };
  /** One per day of the range, oldest first */
  days: UsageDay[];
  /** Range "today": one per hour so far */
  hours: UsageHour[];
  /** The day with the highest cost (tokens when none has a price) */
  busiest: UsageDay | null;
  /** Most tokens first */
  projects: UsageProject[];
  activity: {
    /** GRID_WEEKS * 7 days, Monday first, oldest first */
    days: UsageGridDay[];
    /** 0 Sunday .. 6 Saturday; null without any chat */
    busiestWeekday: number | null;
  };
}

/** GET /api/usage */
export interface UsageAnswer extends UsageSummary {
  /**
   * The 5-hour window and the week as AgentOS last read them for
   * /api/claude-usage (its cache: this route never asks for them itself);
   * null when there are none yet
   */
  limits: ClaudeLimits | null;
  scan: UsageScanState;
  /** Prices as of this date (lib/usage/prices.ts) */
  pricesAsOf: string;
  /**
   * Labs' AI accounts on: the range's totals per account, by the account
   * each AgentOS chat is on now ("other": conversations AgentOS didn't
   * start). A conversation carried on under another account counts whole
   * under the one it is on now
   */
  accounts?: UsageAccountTotal[];
}

export interface UsageAccountTotal extends Amount {
  /** An account id, or "other" */
  id: string;
  label: string;
  chats: number;
  messages: number;
}

export interface UsageScanState {
  /** ms of the last pass that finished; null before the first */
  lastPassAt: number | null;
  /** Transcript files seen by that pass */
  files: number;
  /** Earlier chats are still being read (a pass stopped at its budget) */
  behind: boolean;
}

/** POST /api/usage/rescan */
export interface RescanAnswer {
  ok: true;
  pass: PassResult;
}

export interface PassResult {
  files: number;
  read: number;
  bytes: number;
  messages: number;
  /** Stopped at the budget: more to read */
  more: boolean;
}

/** One window of an account's limits, as GET /api/usage/accounts gives it */
export interface AccountLimitBlock {
  /** Percent used, 0 to 100 */
  pct: number;
  /** ISO time; null when not reported */
  resetsAt: string | null;
}

/**
 * Labs' AI accounts on the usage page: one account of one machine, its
 * label and figures only (never its folder or anything of its sign-in)
 */
export interface AccountLimits {
  id: string;
  label: string;
  isDefault: boolean;
  forNewChats: boolean;
  signedIn: "yes" | "no" | "unknown";
  plan: string | null;
  fiveHour: AccountLimitBlock | null;
  week: AccountLimitBlock | null;
  /** The last figures AgentOS had, not fresh ones */
  stale: boolean;
  /**
   * Why there are no figures: "signed_out"; "waiting" for Claude Code to
   * renew its sign-in; "none" reported (on a Mac the sign-in is in the
   * Keychain, where AgentOS doesn't read it)
   */
  missing: "signed_out" | "waiting" | "none" | null;
}

/** GET /api/usage/accounts */
export interface UsageAccountsAnswer {
  accounts: AccountLimits[];
}
