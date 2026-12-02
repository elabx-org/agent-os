import { proxy } from "valtio";
import {
  keepRatio,
  parseSplit,
  SPLIT_DEFAULT,
  SPLIT_STORAGE_KEY,
} from "@/lib/split";
import { dockStore, setDockOpen } from "@/stores/dock";

/**
 * Chat and terminal side by side (New look): the choice and the divider
 * position, kept per device. Nothing reads storage until loadSplit(), which
 * useLookFlags calls only once New look is on.
 */
export const splitStore = proxy({
  on: false,
  ratio: SPLIT_DEFAULT,
  loaded: false,
  /**
   * Just turned on or off: the open Duo's pages change without their slide,
   * so the terminal sizes itself once, not at every step of it
   */
  still: false,
});

let stillTimer: ReturnType<typeof setTimeout> | null = null;

export function loadSplit() {
  if (splitStore.loaded) return;
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(SPLIT_STORAGE_KEY);
  } catch {}
  const pref = parseSplit(raw);
  splitStore.on = pref.on;
  splitStore.ratio = pref.ratio;
  splitStore.loaded = true;
}

function save() {
  try {
    localStorage.setItem(
      SPLIT_STORAGE_KEY,
      JSON.stringify({ on: splitStore.on, ratio: splitStore.ratio })
    );
  } catch {}
}

/**
 * The dock was open when side by side folded it away. Kept with the device
 * like the choice itself, so turning side by side off after a reload still
 * brings the dock back
 */
const FOLDED_KEY = "agentos:split-folded-dock";

function dockFolded(): boolean {
  try {
    return localStorage.getItem(FOLDED_KEY) === "1";
  } catch {
    return false;
  }
}

function setDockFolded(folded: boolean) {
  try {
    if (folded) localStorage.setItem(FOLDED_KEY, "1");
    else localStorage.removeItem(FOLDED_KEY);
  } catch {}
}

/**
 * Turning side by side on folds the side panel away, as the approved mock
 * does, so both sides get room; turning it off brings the panel back if it
 * was open before
 */
export function setSplitOn(on: boolean) {
  splitStore.still = true;
  if (stillTimer) clearTimeout(stillTimer);
  stillTimer = setTimeout(() => {
    splitStore.still = false;
    stillTimer = null;
  }, 400);
  splitStore.on = on;
  save();
  if (on && dockStore.open && dockStore.room) {
    setDockFolded(true);
    setDockOpen(false);
  } else if (!on && dockFolded()) {
    setDockFolded(false);
    if (!dockStore.open) setDockOpen(true);
  }
}

export function setSplitRatio(ratio: number) {
  if (!Number.isFinite(ratio)) return;
  // Kept inside what loadSplit reads back, so the edges are remembered too
  splitStore.ratio = keepRatio(ratio);
  save();
}
