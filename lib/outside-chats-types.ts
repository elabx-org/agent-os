/**
 * Labs' "Bring in chats from the terminal": the shapes GET and POST
 * /api/sessions/outside answer with, and the title cleaning both sides
 * use. Pure, no server imports.
 */

/** A Claude Code conversation on this server that no AgentOS session owns */
export interface OutsideChat {
  claudeSessionId: string;
  /** The folder it ran in, as Claude recorded it */
  cwd: string;
  /** Its first message, on one line, cleaned and cut short */
  title: string;
  /** Its last message's time (else the file's), ms */
  lastActivity: number;
  /** Messages (yours and Claude's) counted */
  messages: number;
  /** false: only the start and end were read, so there are at least this many */
  messagesExact: boolean;
  /** The transcript's size in bytes */
  size: number;
  /** The AgentOS project that holds the folder, if any */
  projectId: string | null;
  projectName: string | null;
  /** The folder is still there */
  folderExists: boolean;
  /** A claude process in a terminal has it open right now */
  openInTerminal: boolean;
}

export interface OutsideList {
  chats: OutsideChat[];
  /** More conversations than the scan reads: only the newest are listed */
  capped: boolean;
  /** How many the scan read at most */
  cap: number;
}

/** A message of the preview, its text cut short */
export interface OutsidePreviewItem {
  id: string;
  kind: "user" | "assistant";
  text: string;
}

export interface OutsidePreview {
  claudeSessionId: string;
  first: OutsidePreviewItem[];
  last: OutsidePreviewItem[];
}

export type BringInRefusal =
  | "bad_request"
  | "gone"
  | "no_folder"
  | "owned"
  | "open"
  | "bad_project"
  | "busy";

export const BRING_IN_WORDS: Record<BringInRefusal, string> = {
  bad_request: "That isn't a chat AgentOS can bring in.",
  gone: "That chat's transcript is gone.",
  no_folder: "The folder it ran in no longer exists.",
  owned: "Already in AgentOS",
  open: "It's still open in a terminal. Quit it there first, then bring it in.",
  bad_project: "That project isn't there any more.",
  busy: "Already bringing that chat in.",
};

export const CLAUDE_SESSION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const TITLE_MAX = 120;

/**
 * A title from what someone typed: control and invisible formatting
 * characters (bidi overrides, zero-width) dropped, every run of
 * whitespace one space, cut to `max` characters with an ellipsis
 */
export function cleanTitle(raw: string, max: number = TITLE_MAX): string {
  const flat = raw
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\p{Cf}/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  const chars = Array.from(flat);
  if (chars.length <= max) return flat;
  return `${chars
    .slice(0, max - 1)
    .join("")
    .trimEnd()}…`;
}

/** "12 KB", "3.4 MB" */
export function sizeWords(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

/** "12 messages", "200+ messages" */
export function messageWords(
  chat: Pick<OutsideChat, "messages" | "messagesExact">
): string {
  const n = chat.messages;
  const more = chat.messagesExact ? "" : "+";
  return `${n}${more} message${n === 1 && !more ? "" : "s"}`;
}
