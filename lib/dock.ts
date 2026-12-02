/**
 * The right dock (New look, desktop and the Mac app): one registry of the
 * tabs it can show, in the spirit of lib/places.ts. Pure, so tests and the
 * store share it.
 *
 * Adding a tab (Run, Simulator, Browser, Files): add its id to DockTabId,
 * one entry to DOCK_TABS, and its body to components/Dock/tabs.tsx
 * DOCK_BODIES (the typecheck asks for it). Nothing else.
 */

export type DockTabId = "activity" | "changes";

export interface DockTab {
  id: DockTabId;
  /** Sentence case */
  label: string;
  /** A lucide icon name */
  icon: string;
  /** Shown only when the session has a folder */
  needs?: "folder";
}

export const DOCK_TABS: readonly DockTab[] = [
  { id: "activity", label: "Activity", icon: "Activity" },
  { id: "changes", label: "Changes", icon: "GitBranch", needs: "folder" },
];

export interface DockContext {
  folder: boolean;
}

/** The tabs this session offers, in registry order */
export function dockTabs(ctx: DockContext): DockTab[] {
  return DOCK_TABS.filter((t) => t.needs !== "folder" || ctx.folder);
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
}

export const DOCK_DEFAULT: DockState = { open: true, tab: null };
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
    return { open: typeof v.open === "boolean" ? v.open : true, tab };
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

/** How many files the Changes tab lists, from a git status */
export function changedCount(
  status:
    | {
        staged?: { path: string }[];
        unstaged?: { path: string }[];
        untracked?: { path: string }[];
      }
    | null
    | undefined
): number {
  if (!status) return 0;
  const paths = new Set<string>();
  for (const list of [status.staged, status.unstaged, status.untracked])
    for (const f of list ?? []) paths.add(f.path);
  return paths.size;
}
