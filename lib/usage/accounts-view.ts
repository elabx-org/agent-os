/**
 * Labs' Usage with Labs' AI accounts: the usage page's "AI accounts" card,
 * one block per machine (this server first), each account with its limits
 * and the range's activity. Pure and client-safe: the page fetches, this
 * shapes. Nothing here holds more than labels and numbers.
 */

import type { AccountLimits, Amount, UsageAccountTotal } from "./types";

/** How a machine's accounts could be read just now */
export type AccountsReadState =
  /** Read */
  | "ok"
  /** Still being read */
  | "loading"
  /** It answered that AI accounts (or Usage) are off, or it is older */
  | "off"
  /** It couldn't be read */
  | "error";

export interface MachineAccountsInput {
  /** HUB_TARGET for this server, else the machine's id */
  id: string;
  name: string;
  /** This server itself */
  here: boolean;
  /** Approved and connected (always true for this server) */
  online: boolean;
  /** ms; null when never seen */
  lastSeen: number | null;
  read: AccountsReadState;
  limits: AccountLimits[] | null;
  /** The range's totals per account from its GET /api/usage, if any */
  totals: UsageAccountTotal[] | null;
}

export interface AccountActivity extends Amount {
  chats: number;
  messages: number;
}

export interface AccountRowView extends AccountLimits {
  /** The range's activity on it; null when none was read */
  activity: AccountActivity | null;
}

export type MachineAccountsStatus =
  | "ok"
  | "loading"
  | "offline"
  | "off"
  | "error";

export interface MachineAccountsView {
  id: string;
  name: string;
  here: boolean;
  status: MachineAccountsStatus;
  /** What to say instead of (or under) its accounts; null when nothing */
  line: string | null;
  accounts: AccountRowView[];
  /** Conversations AgentOS didn't start there ("other"), when any */
  other: AccountActivity | null;
}

/** "just now", "12 min ago", "3 h ago", "2 days ago" */
export function seenAgo(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

const activityOf = (t: UsageAccountTotal): AccountActivity => ({
  tokens: t.tokens,
  cost: t.cost,
  unpriced: t.unpriced,
  chats: t.chats,
  messages: t.messages,
});

/** One machine's block of the card */
export function machineAccountsView(
  input: MachineAccountsInput,
  now = Date.now()
): MachineAccountsView {
  const base = { id: input.id, name: input.name, here: input.here };
  if (!input.here && !input.online)
    return {
      ...base,
      status: "offline",
      line: input.lastSeen
        ? `Offline, last seen ${seenAgo(input.lastSeen, now)}`
        : "Offline, never seen",
      accounts: [],
      other: null,
    };
  if (input.read === "loading" && !input.limits)
    return {
      ...base,
      status: "loading",
      line: null,
      accounts: [],
      other: null,
    };
  if (input.read === "off")
    return {
      ...base,
      status: "off",
      line: input.here
        ? "AI accounts are off. Turn them on in Settings, Labs."
        : "Its AgentOS doesn't share its AI accounts: turn on AI accounts and Usage in Labs there, or let it update.",
      accounts: [],
      other: null,
    };
  if (input.read === "error" && !input.limits)
    return {
      ...base,
      status: "error",
      line: "Couldn't be read just now.",
      accounts: [],
      other: null,
    };
  const totals = new Map((input.totals ?? []).map((t) => [t.id, t]));
  const accounts = (input.limits ?? []).map((a) => {
    const t = totals.get(a.id);
    return { ...a, activity: t ? activityOf(t) : null };
  });
  const other = totals.get("other");
  return {
    ...base,
    status: "ok",
    line: accounts.length ? null : "No accounts there.",
    accounts,
    other: other ? activityOf(other) : null,
  };
}

/** The card: this server first, then the machines as given */
export function accountsAcross(
  inputs: readonly MachineAccountsInput[],
  now = Date.now()
): MachineAccountsView[] {
  const views = inputs.map((i) => machineAccountsView(i, now));
  return [...views.filter((v) => v.here), ...views.filter((v) => !v.here)];
}
