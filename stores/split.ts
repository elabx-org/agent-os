import { proxy } from "valtio";
import { parseSplit, SPLIT_DEFAULT, SPLIT_STORAGE_KEY } from "@/lib/split";

/**
 * Chat and terminal side by side (New look): the choice and the divider
 * position, kept per device. Nothing reads storage until loadSplit(), which
 * useLookFlags calls only once New look is on.
 */
export const splitStore = proxy({
  on: false,
  ratio: SPLIT_DEFAULT,
  loaded: false,
});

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

export function setSplitOn(on: boolean) {
  splitStore.on = on;
  save();
}

export function setSplitRatio(ratio: number) {
  if (!Number.isFinite(ratio)) return;
  splitStore.ratio = ratio;
  save();
}
