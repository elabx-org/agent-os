/**
 * The right dock (New look, desktop and the Mac app): one registry of the
 * tabs it can show, in the spirit of lib/places.ts. Pure, so tests and the
 * store share it.
 *
 * Adding a tab: add its id to DockTabId,
 * one entry to DOCK_TABS, and its body to components/Dock/tabs.tsx
 * DOCK_BODIES (the typecheck asks for it). Nothing else.
 */

export type DockTabId =
  | "activity"
  | "changes"
  | "notes"
  | "run"
  | "simulator"
  | "browser"
  | "files"
  | "work";

export interface DockTab {
  id: DockTabId;
  /** Sentence case */
  label: string;
  /** A lucide icon name */
  icon: string;
  /**
   * Shown only when the session has a folder, the owner's marks are on,
   * Labs' Runs is on (for a chat on this server), Labs' iOS Simulator is
   * on, Labs' Browser for chats is on, or the session is a coordinator
   * (Labs' Coordinator chats)
   */
  needs?:
    | "folder"
    | "attention"
    | "runs"
    | "simulator"
    | "browser"
    | "coordinator";
}

export const DOCK_TABS: readonly DockTab[] = [
  { id: "activity", label: "Activity", icon: "Activity" },
  { id: "changes", label: "Changes", icon: "GitBranch", needs: "folder" },
  // The owner's note and pinned messages (the new look's marks, 1E)
  { id: "notes", label: "Notes", icon: "NotebookPen", needs: "attention" },
  // The runs this chat started, and its project's latest (Labs' Runs)
  { id: "run", label: "Run", icon: "Play", needs: "runs" },
  // The live iOS Simulator of a linked Mac (Labs' iOS Simulator)
  {
    id: "simulator",
    label: "Simulator",
    icon: "Smartphone",
    needs: "simulator",
  },
  // The chat's own browser on this server (Labs' Browser for chats)
  { id: "browser", label: "Browser", icon: "Globe", needs: "browser" },
  // The chat's working folder as a tree, read-only, with a preview
  { id: "files", label: "Files", icon: "Folder", needs: "folder" },
  // A coordinator's plan and its workers (Labs' Coordinator chats)
  { id: "work", label: "Work", icon: "Layers", needs: "coordinator" },
];

export interface DockContext {
  folder: boolean;
  /** The owner's marks are available (data/attention.ts) */
  attention?: boolean;
  /** Labs' Runs is on and the chat is on this server (it starts runs here) */
  runs?: boolean;
  /** Labs' iOS Simulator is on */
  simulator?: boolean;
  /** Labs' Browser for chats is on (and the chat runs on this server) */
  browser?: boolean;
  /** The chat has a plan (Labs' Coordinator chats) */
  coordinator?: boolean;
}

/** The tabs this session offers, in registry order */
export function dockTabs(ctx: DockContext): DockTab[] {
  return DOCK_TABS.filter(
    (t) =>
      (t.needs !== "folder" || ctx.folder) &&
      (t.needs !== "attention" || !!ctx.attention) &&
      (t.needs !== "runs" || !!ctx.runs) &&
      (t.needs !== "simulator" || !!ctx.simulator) &&
      (t.needs !== "browser" || !!ctx.browser) &&
      (t.needs !== "coordinator" || !!ctx.coordinator)
  );
}

/** The saved tab when it is offered, else the first one */
export function pickDockTab(
  saved: string | null | undefined,
  tabs: readonly DockTab[]
): DockTabId {
  const hit = tabs.find((t) => t.id === saved);
  return (hit ?? tabs[0] ?? DOCK_TABS[0]).id;
}

export interface DockState {
  open: boolean;
  tab: DockTabId | null;
  /** The width the person dragged it to, in px; null is the usual width */
  width: number | null;
}

export const DOCK_DEFAULT: DockState = { open: true, tab: null, width: null };

/** The narrowest the dock is dragged to, and what the session always keeps */
export const DOCK_WIDTH_MIN = 260;
export const DOCK_SESSION_MIN = 380;
/** One press of an arrow key on the dock's edge */
export const DOCK_WIDTH_STEP = 24;

/**
 * A dragged width kept inside what the row can give: never narrower than
 * the dock reads at, never so wide the session beside it has no room.
 * `row` is the width the session and the dock share.
 */
export function clampDockWidth(width: number, row: number): number {
  const most = Math.max(DOCK_WIDTH_MIN, Math.floor(row) - DOCK_SESSION_MIN);
  return Math.round(Math.min(most, Math.max(DOCK_WIDTH_MIN, width)));
}
export const DOCK_STORAGE_KEY = "agentos:dock";

/** Reads what localStorage kept; bad JSON or an unknown tab gives defaults */
export function parseDock(raw: string | null | undefined): DockState {
  if (!raw) return { ...DOCK_DEFAULT };
  try {
    const v = JSON.parse(raw) as Partial<DockState> | null;
    if (!v || typeof v !== "object") return { ...DOCK_DEFAULT };
    const tab = DOCK_TABS.some((t) => t.id === v.tab)
      ? (v.tab as DockTabId)
      : null;
    const width =
      typeof v.width === "number" &&
      Number.isFinite(v.width) &&
      v.width >= DOCK_WIDTH_MIN &&
      v.width <= 4000
        ? Math.round(v.width)
        : null;
    return { open: typeof v.open === "boolean" ? v.open : true, tab, width };
  } catch {
    return { ...DOCK_DEFAULT };
  }
}

/**
 * Whether the dock is drawn: there must be room for it, and then the Mac
 * app's inspector button decides alone, or on the web the person's choice.
 */
export function dockShown(i: {
  room: boolean;
  mac: boolean;
  inspector: boolean;
  open: boolean;
}): boolean {
  return i.room && (i.mac ? i.inspector : i.open);
}

/** The files the Changes tab lists: a path staged and unstaged counts once */
export function changedFiles<F extends { path: string }>(
  status: { staged?: F[]; unstaged?: F[]; untracked?: F[] } | null | undefined
): F[] {
  if (!status) return [];
  const byPath = new Map<string, F>();
  for (const list of [status.staged, status.unstaged, status.untracked])
    for (const f of list ?? []) if (!byPath.has(f.path)) byPath.set(f.path, f);
  return [...byPath.values()];
}

/** The pictures the Files tab shows as pictures (app/api/files/image's types) */
const PREVIEW_IMAGES = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp"]);

/** How the Files tab previews a file: a picture, or text in the viewer */
export function filePreviewKind(path: string): "image" | "text" {
  const name = path.split("/").pop() ?? "";
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  return PREVIEW_IMAGES.has(ext) ? "image" : "text";
}
