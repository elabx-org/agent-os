/**
 * Find anything (New look): the projects, Settings sections and actions the
 * ⌘K palette lists beside what the search finds, from one pure list. No
 * React, no stores, so the tests run it; lib/palette-run.ts carries an
 * item out.
 */

import type { AttentionNav, NavAction } from "./nav-actions";
import type { SettingsSection } from "@/stores/settingsPage";

export type PaletteRun =
  | { kind: "nav"; action: Extract<NavAction, "new" | "settings" | "focus"> }
  | { kind: "settings"; section: SettingsSection }
  | { kind: "project"; projectId: string }
  /** null: back to this server */
  | { kind: "machine"; machine: string | null }
  | { kind: "appearance"; mode: AppearanceMode }
  | { kind: "dock" }
  | { kind: "split" }
  /** The owner's marks on the focused session (the new look) */
  | { kind: "session"; action: AttentionNav };

export type AppearanceMode = "light" | "dark" | "system";

export interface PaletteItem {
  id: string;
  group: "projects" | "goto" | "actions";
  label: string;
  /** Says what it is, at the row's right (Project, Settings) */
  detail?: string;
  /** A lucide icon name (components/ControlColumn/icons columnIcon) */
  icon: string;
  keywords: string[];
  run: PaletteRun;
}

export interface PaletteInput {
  /** The projects, "Uncategorized" left out */
  projects: { id: string; name: string }[];
  /** The other linked machines (from the cache), not the tab's own */
  machines: { id: string; name: string }[];
  /** The tab looks at a linked machine: offer the way back to this server */
  onMachine: boolean;
  /** This server's name, for that way back */
  hubName: string | null;
  settings: SettingsSection[];
  mode: AppearanceMode;
  /** Whether the dock is open; null where there is no room for it */
  dock: boolean | null;
  /** Whether side by side is on; null where the layout can't split */
  split: boolean | null;
  focus: boolean;
  /**
   * The focused session's marks (the new look): read or unread, snooze,
   * pin, notes, find in chat, export. Absent or null while off
   */
  session?: {
    unread: boolean;
    snoozed: boolean;
    pinned: boolean;
    /** A Claude conversation: Find in chat and Export chat */
    chat: boolean;
  } | null;
}

export const SETTINGS_LABEL: Record<SettingsSection, string> = {
  notifications: "Notifications",
  display: "Display",
  keys: "Keys",
  column: "Control column",
  duo: "iPhone Duo",
  usage: "Usage",
  claude: "Claude Code",
  accounts: "AI accounts",
  sessions: "Sessions",
  uploads: "Uploads",
  server: "Server",
  devices: "Devices",
  machines: "Machines",
  approvals: "Phone approval (preview)",
  browser: "Browser",
  labs: "Labs",
};

/** Each section's icon (SettingsPage's tiles) */
const SETTINGS_ICON: Record<SettingsSection, string> = {
  notifications: "Bell",
  display: "Contrast",
  keys: "Keyboard",
  column: "PanelRight",
  duo: "Columns2",
  usage: "Zap",
  claude: "Asterisk",
  accounts: "KeyRound",
  sessions: "Terminal",
  uploads: "Video",
  server: "Globe",
  devices: "Smartphone",
  machines: "Laptop",
  approvals: "ShieldCheck",
  browser: "Globe",
  labs: "FlaskConical",
};

/** More words a section answers to */
const SETTINGS_WORDS: Record<SettingsSection, string[]> = {
  notifications: ["alerts", "push"],
  display: ["appearance", "theme", "dark", "light", "text size", "accent"],
  keys: ["keyboard"],
  column: ["toolbar", "buttons"],
  duo: ["fold"],
  usage: ["limit", "tokens"],
  claude: ["model", "permissions"],
  accounts: ["sign in", "login", "plan", "claude"],
  sessions: ["tmux"],
  uploads: ["video", "pictures"],
  server: ["address"],
  devices: ["sign in", "phone"],
  machines: ["mac", "linked"],
  approvals: ["phone", "approve", "security"],
  browser: ["chrome", "sites", "allowed", "preview"],
  labs: ["flags", "experiments"],
};

/**
 * The Settings sections Find offers, in Settings' order. iPhone Duo and
 * Server belong to the iOS app, so they are left out here
 */
export function settingsSections(i: {
  machines: boolean;
  labs: boolean;
  keys: boolean;
}): SettingsSection[] {
  return [
    "notifications",
    "display",
    ...(i.keys ? (["keys"] as const) : []),
    "column",
    "claude",
    "uploads",
    "sessions",
    "devices",
    ...(i.machines ? (["machines"] as const) : []),
    ...(i.labs ? (["labs"] as const) : []),
    "usage",
  ];
}

const MODE_LABEL: Record<AppearanceMode, string> = {
  dark: "Use dark appearance",
  light: "Use light appearance",
  system: "Match the system appearance",
};

/** Every item, in display order within each group */
export function paletteItems(i: PaletteInput): PaletteItem[] {
  const items: PaletteItem[] = [];
  for (const p of i.projects) {
    if (p.name === "Uncategorized") continue;
    items.push({
      id: `project:${p.id}`,
      group: "projects",
      label: p.name,
      detail: "Project",
      icon: "Folder",
      keywords: ["project"],
      run: { kind: "project", projectId: p.id },
    });
  }
  for (const section of i.settings) {
    items.push({
      id: `settings:${section}`,
      group: "goto",
      label: SETTINGS_LABEL[section],
      detail: "Settings",
      icon: SETTINGS_ICON[section],
      keywords: ["settings", ...SETTINGS_WORDS[section]],
      run: { kind: "settings", section },
    });
  }
  const action = (
    id: string,
    label: string,
    icon: string,
    keywords: string[],
    run: PaletteRun
  ) => items.push({ id, group: "actions", label, icon, keywords, run });
  action("new", "New session", "Plus", ["new", "start", "chat"], {
    kind: "nav",
    action: "new",
  });
  if (i.split !== null)
    action(
      "split",
      i.split
        ? "Show one view at a time"
        : "Show chat and terminal side by side",
      "SquareSplitHorizontal",
      ["split", "side by side", "terminal", "chat", "view"],
      { kind: "split" }
    );
  if (i.dock !== null)
    action(
      "dock",
      i.dock ? "Hide side panel" : "Show side panel",
      "PanelRight",
      ["dock", "panel", "activity", "changes", "inspector"],
      { kind: "dock" }
    );
  action(
    "focus",
    i.focus ? "Leave Focus" : "Focus",
    i.focus ? "Minimize2" : "Maximize2",
    ["focus", "zen", "full"],
    { kind: "nav", action: "focus" }
  );
  for (const mode of ["dark", "light", "system"] as const) {
    if (mode === i.mode) continue;
    action(
      `appearance:${mode}`,
      MODE_LABEL[mode],
      mode === "dark" ? "Moon" : mode === "light" ? "Sun" : "Monitor",
      ["appearance", "theme", "mode", mode],
      { kind: "appearance", mode }
    );
  }
  for (const m of i.machines)
    action(
      `machine:${m.id}`,
      `Switch to ${m.name}`,
      "Laptop",
      ["machine", "switch", "mac"],
      { kind: "machine", machine: m.id }
    );
  if (i.onMachine && i.hubName)
    action(
      "machine:hub",
      `Switch to ${i.hubName}`,
      "Server",
      ["machine", "switch", "server", "hub"],
      { kind: "machine", machine: null }
    );
  const s = i.session;
  if (s) {
    const mark = (
      id: AttentionNav,
      label: string,
      icon: string,
      keywords: string[]
    ) =>
      action(`session:${id}`, label, icon, keywords, {
        kind: "session",
        action: id,
      });
    if (s.chat) {
      mark("findInChat", "Find in chat", "TextSearch", [
        "find",
        "search",
        "chat",
        "conversation",
      ]);
      mark("exportChat", "Export chat", "FileDown", [
        "export",
        "save",
        "markdown",
        "download",
        "copy",
      ]);
    }
    mark("notes", "Notes and pins", "NotebookPen", [
      "note",
      "notes",
      "pins",
      "pinned",
    ]);
    if (s.unread)
      mark("markRead", "Mark as read", "MailOpen", ["read", "seen"]);
    else mark("markUnread", "Mark as unread", "Mail", ["unread", "later"]);
    mark(
      "snooze",
      s.snoozed ? "End snooze" : "Snooze this session",
      s.snoozed ? "Bell" : "BellOff",
      ["snooze", "quiet", "mute", "later"]
    );
    mark(
      "pin",
      s.pinned ? "Unpin this session" : "Pin this session",
      s.pinned ? "PinOff" : "Pin",
      ["pin", "pinned"]
    );
  }
  action("settings", "Open Settings", "Settings", ["settings", "preferences"], {
    kind: "nav",
    action: "settings",
  });
  return items;
}

/** A keyword names an item when one of its words starts with the query;
 *  a group's own word ("settings", "project") needs three letters, so a
 *  short query doesn't list every one of them */
function keywordHit(query: string, keyword: string): boolean {
  const k = keyword.toLowerCase();
  if (k === query) return true;
  if (query.length < 3 && (k === "settings" || k === "project")) return false;
  return k.split(/\s+/).some((w) => w.startsWith(query));
}

/** How well a query names an item: 0 best, null not at all (see matchItems) */
export function matchRank(query: string, item: PaletteItem): number | null {
  return rank(query.trim().toLowerCase(), item);
}

function rank(query: string, item: PaletteItem): number | null {
  const label = item.label.toLowerCase();
  if (
    label.split(/\s+/).some((w) => w.startsWith(query)) ||
    label.startsWith(query)
  )
    return 0;
  if (label.includes(query)) return 1;
  if (
    item.keywords.some((k) => keywordHit(query, k)) ||
    (!!item.detail && keywordHit(query, item.detail))
  )
    return 2;
  return null;
}

/**
 * The items a query names, best first: a word of the label starting with
 * it, then the label containing it, then a keyword or the detail. Stable
 * within a rank; nothing for an empty query
 */
export function matchItems(
  query: string,
  items: readonly PaletteItem[],
  limit = 6
): PaletteItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return items
    .map((item, at) => ({ item, at, r: rank(q, item) }))
    .filter(
      (x): x is { item: PaletteItem; at: number; r: number } => x.r !== null
    )
    .sort((a, b) => a.r - b.r || a.at - b.at)
    .slice(0, limit)
    .map((x) => x.item);
}

/** With nothing typed: the few actions worth a key press */
export function quickItems(items: readonly PaletteItem[]): PaletteItem[] {
  return ["new", "split", "dock", "settings"]
    .map((id) => items.find((i) => i.id === id))
    .filter((i): i is PaletteItem => !!i);
}
