/**
 * The right dock (New look, desktop and the Mac app): one registry of the
 * tabs it can show, in the spirit of lib/places.ts. Pure, so tests and the
 * store share it.
 *
 * Adding a tab (Run, Simulator, Browser, Files): add its id to DockTabId,
 * one entry to DOCK_TABS, and its body to components/Dock/tabs.tsx
 * DOCK_BODIES (the typecheck asks for it). Nothing else.
 */

export type DockTabId = "activity" | "changes" | "notes" | "simulator";

export interface DockTab {
  id: DockTabId;
  /** Sentence case */
  label: string;
  /** A lucide icon name */
  icon: string;
  /**
   * Shown only when the session has a folder, the owner's marks are on, or
   * Labs' iOS Simulator is on with a Mac to show
   */
  needs?: "folder" | "attention" | "simulator";
}

export const DOCK_TABS: readonly DockTab[] = [
  { id: "activity", label: "Activity", icon: "Activity" },
  { id: "changes", label: "Changes", icon: "GitBranch", needs: "folder" },
  // The owner's note and pinned messages (the new look's marks, 1E)
  { id: "notes", label: "Notes", icon: "NotebookPen", needs: "attention" },
  // The live iOS Simulator of a linked Mac (Labs' iOS Simulator)
  {
    id: "simulator",
    label: "Simulator",
    icon: "Smartphone",
    needs: "simulator",
  },
];

export interface DockContext {
  folder: boolean;
  /** The owner's marks are available (data/attention.ts) */
  attention?: boolean;
  /** Labs' iOS Simulator is on and a Mac can show one (data/simulator.ts) */
  simulator?: boolean;
}

/** The tabs this session offers, in registry order */
export function dockTabs(ctx: DockContext): DockTab[] {
  return DOCK_TABS.filter(
    (t) =>
      (t.needs !== "folder" || ctx.folder) &&
      (t.needs !== "attention" || !!ctx.attention) &&
      (t.needs !== "simulator" || !!ctx.simulator)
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
