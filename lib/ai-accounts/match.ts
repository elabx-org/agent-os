/**
 * Labs' "Several AI accounts" across machines and projects, the pure part:
 * which account a new chat starts on (the order of precedence), and how a
 * linked machine turns the label its hub sent into one of its own
 * accounts. Each machine keeps its own accounts and sign-ins; only a label
 * ever crosses the link, and it is looked up, never used as a path or an
 * id. No imports beyond the types.
 */

import {
  DEFAULT_ACCOUNT_ID,
  LABEL_MAX,
  cleanLabel,
  type RanAs,
  type SignedIn,
} from "./types";

/** The link word: a machine that names it takes an account's label */
export const CAP_ACCOUNTS = "acct1";

/**
 * The header a hub puts the label on when it forwards a chat's start to a
 * machine that named CAP_ACCOUNTS (URI-encoded: a label may be any text).
 * The machine takes it only from a call that came down its link from the
 * hub; anyone else's is ignored
 */
export const ACCOUNT_LABEL_HEADER = "x-agentos-account-label";

/** The most of a label taken off the link before it is cleaned */
const RAW_MAX = 200;

/** A label from the link: one clean line of at most LABEL_MAX, else null */
export function labelFromLink(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > RAW_MAX) return null;
  return cleanLabel(raw);
}

/** Two labels name the same account: case and spacing aside */
export function sameLabel(a: string, b: string): boolean {
  const fold = (s: string) =>
    s.normalize("NFKC").replace(/\s+/g, " ").trim().toLocaleLowerCase("en");
  return fold(a) === fold(b);
}

export interface MatchRow {
  id: string;
  label: string;
  isDefault: boolean;
  signedIn: SignedIn;
}

export type LabelMatch =
  /** This machine's own account of that name: its id (null: the default) */
  | { id: string | null; label: string; matched: true }
  | { matched: false; why: "no_match" | "signed_out" | "off" };

/**
 * The account of this machine a label names: the first whose label is the
 * same (case aside) and that is signed in or can't be told ("unknown",
 * macOS). Nothing about the label reaches a path, a query or an id
 */
export function matchLabel(
  wanted: string,
  rows: readonly MatchRow[],
  on: boolean
): LabelMatch {
  if (!on) return { matched: false, why: "off" };
  if (wanted.length > LABEL_MAX) return { matched: false, why: "no_match" };
  const same = rows.filter((r) => sameLabel(r.label, wanted));
  if (!same.length) return { matched: false, why: "no_match" };
  const usable = same.find((r) => r.signedIn !== "no");
  if (!usable) return { matched: false, why: "signed_out" };
  return {
    id: usable.isDefault ? null : usable.id,
    label: usable.label,
    matched: true,
  };
}

/** The RanAs a match (or the fallback it led to) is reported as */
export function ranAsOf(
  wanted: string,
  match: LabelMatch,
  fallbackLabel: string
): RanAs {
  return match.matched
    ? { label: match.label, wanted, why: "match" }
    : { label: fallbackLabel, wanted, why: match.why };
}

/** Where a new chat's account came from (the precedence, first wins) */
export type AccountSource =
  | "owner"
  | "server"
  | "label"
  | "parent"
  | "project"
  | "default";

export interface AccountInputs {
  /** The owner named one in the request (New's chip) */
  owner?: { id: string | null };
  /** AgentOS's own call named one (a job's chat, lib/jobs/runner.ts) */
  server?: { id: string | null };
  /** The hub's label matched an account here */
  label?: { id: string | null };
  /** A chat's own request: the account of the chat that asked */
  parent?: { id: string | null };
  /** The project's account, when it names one */
  project?: { id: string | null };
  /** The account new chats start on (the owner's "Default") */
  forNewChats: string | null;
}

/**
 * A new chat's account: the owner's pick > AgentOS's own pick > the hub's
 * label matched here > the parent chat's > the project's > the default for
 * new chats. Null is the default account (sessions.ai_account NULL)
 */
export function chooseAccount(c: AccountInputs): {
  id: string | null;
  from: AccountSource;
} {
  if (c.owner) return { id: c.owner.id, from: "owner" };
  if (c.server) return { id: c.server.id, from: "server" };
  if (c.label) return { id: c.label.id, from: "label" };
  if (c.parent) return { id: c.parent.id, from: "parent" };
  if (c.project) return { id: c.project.id, from: "project" };
  return { id: c.forNewChats, from: "default" };
}

/** A projects.ai_account value as an account id; 'default' is null */
export const projectAccountId = (value: string): string | null =>
  value === DEFAULT_ACCOUNT_ID ? null : value;
