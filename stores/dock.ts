import { proxy } from "valtio";
import { DOCK_STORAGE_KEY, parseDock, type DockTabId } from "@/lib/dock";

/**
 * The right dock (New look): open or closed and which tab, per device.
 * `room` says whether the session page has room for it now (written by
 * SessionSpread), so the header toggle knows when to show. Nothing reads
 * storage until loadDock(), which useLookFlags calls once New look is on.
 */
export const dockStore = proxy({
  open: true,
  tab: null as DockTabId | null,
  /** Dragged width in px; null is the usual width */
  width: null as number | null,
  room: false,
  loaded: false,
});

export function loadDock() {
  if (dockStore.loaded) return;
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(DOCK_STORAGE_KEY);
  } catch {}
  const state = parseDock(raw);
  dockStore.open = state.open;
  dockStore.tab = state.tab;
  dockStore.width = state.width;
  dockStore.loaded = true;
}

function save() {
  try {
    localStorage.setItem(
      DOCK_STORAGE_KEY,
      JSON.stringify({
        open: dockStore.open,
        tab: dockStore.tab,
        width: dockStore.width,
      })
    );
  } catch {}
}

export function setDockOpen(open: boolean) {
  dockStore.open = open;
  save();
}

export function setDockTab(tab: DockTabId) {
  dockStore.tab = tab;
  save();
}

/** The width the person dragged the dock to; null goes back to the usual */
export function setDockWidth(width: number | null, keep = true) {
  dockStore.width = width;
  if (keep) save();
}
