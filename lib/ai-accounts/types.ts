/**
 * Labs' "Several AI accounts": what the API answers and the rules for an
 * account's id. Pure and client-safe; the server side is in ./store.ts,
 * ./links.ts and ./server.ts.
 *
 * An account is a Claude config folder. "default" is Claude's own config
 * (CLAUDE_CONFIG_DIR left as the server has it); every other one is a
 * folder of its own under <home>/.claude-accounts/<id>, sharing the
 * default's settings, skills and conversations (projects/) through links
 * while its sign-in stays its own.
 */

/** The default account's id: sessions.ai_account NULL means this one */
export const DEFAULT_ACCOUNT_ID = "default";

/** An id: lowercase letters, digits and dashes, made by the server */
export const ACCOUNT_ID = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

/** The longest label the owner may give an account */
export const LABEL_MAX = 40;

/**
 * The preference holding the account new chats start on when they name
 * none (an id; unset: the default). Set only through PATCH
 * /api/ai-accounts/<id> {forNewChats: true}, never PUT /api/preferences
 */
export const NEW_CHATS_ACCOUNT_KEY = "aiAccountForNewChats";

export type AccountProvider = "claude";

/**
 * Whether the account is signed in, by an existence check of its login
 * file: "unknown" on macOS (the login is in the Keychain) and for the
 * default account when nothing can be told
 */
export type SignedIn = "yes" | "no" | "unknown";

/** An account as the owner's page sees it */
export interface AiAccount {
  id: string;
  label: string;
  provider: AccountProvider;
  /** Claude's own config: the one that can't be removed */
  isDefault: boolean;
  /** New chats start on it unless they name another (the page's "Default") */
  forNewChats: boolean;
  /** Its config folder; null for the default (Claude's own) */
  dir: string | null;
  signedIn: SignedIn;
  /** ms */
  createdAt: number;
  /** Chats on it now (not settled) */
  chats: number;
  /** Links into the default's config that are missing or blocked */
  linkProblems?: string[];
}

/** An account as a chat (an agent's request) may see it: no folder */
export interface AiAccountLabel {
  id: string;
  label: string;
  isDefault: boolean;
}

/** What a session carries in the API when the flag is on */
export interface SessionAccount {
  id: string;
  label: string;
}

/** Another account a limited chat could carry on under */
export interface OtherAccount {
  id: string;
  label: string;
  /** A chat on it shows a usage limit, or its figures say one is full */
  limited: boolean;
}

/** An id from a label: "Work laptop" -> "work-laptop"; "" when none fits */
export function slugFor(label: string): string {
  const slug = label
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/g, "");
  return slug && slug !== DEFAULT_ACCOUNT_ID && ACCOUNT_ID.test(slug)
    ? slug
    : "";
}

/** A label from a request: one trimmed line, visible characters, bounded */
export function cleanLabel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value
    .replace(
      /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g,
      ""
    )
    .replace(/\s+/g, " ")
    .trim();
  if (!text || text.length > LABEL_MAX) return null;
  return text;
}

/** The account id a session runs under: "default" for NULL */
export function accountOf(session: { ai_account?: string | null }): string {
  return session.ai_account || DEFAULT_ACCOUNT_ID;
}

/**
 * A project's account as projects.ai_account holds it: 'default' names the
 * default outright, NULL names none (new chats there follow the default
 * for new chats)
 */
export const PROJECT_DEFAULT_ACCOUNT = DEFAULT_ACCOUNT_ID;

/**
 * Why a chat or job the hub started on a linked machine ran as the account
 * it did, when the hub named one by its label: "match", that machine's
 * account of the same name; "no_match", it has none by that name;
 * "signed_out", it has one but it is signed out; "off", its Labs' AI
 * accounts are off
 */
export const RAN_AS_WHY = ["match", "no_match", "signed_out", "off"] as const;
export type RanAsWhy = (typeof RAN_AS_WHY)[number];

/** Which account a chat or job ran as on the machine that ran it */
export interface RanAs {
  /** The label of the account it ran as, on that machine */
  label: string;
  /** The label the hub asked for */
  wanted: string;
  why: RanAsWhy;
}

/** A machine's word about what it ran as, field by field (it is untrusted) */
export function cleanRanAs(value: unknown): RanAs | null {
  let v = value;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return null;
    }
  }
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const label = cleanLabel(o.label);
  const wanted = cleanLabel(o.wanted);
  const why = RAN_AS_WHY.includes(o.why as RanAsWhy)
    ? (o.why as RanAsWhy)
    : null;
  return label && wanted && why ? { label, wanted, why } : null;
}

/**
 * "Ran as Work", or "Ran as Default: this Mac has no account named Work".
 * `machine`: what to call the machine ("this Mac", "Mac Studio")
 */
export function ranAsText(ranAs: RanAs, machine = "this machine"): string {
  const head = `Ran as ${ranAs.label}`;
  switch (ranAs.why) {
    case "match":
      return head;
    case "no_match":
      return `${head}: ${machine} has no account named ${ranAs.wanted}`;
    case "signed_out":
      return `${head}: ${ranAs.wanted} is signed out on ${machine}`;
    case "off":
      return `${head}: AI accounts are off on ${machine}`;
  }
}
