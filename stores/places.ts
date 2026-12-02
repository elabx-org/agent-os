import { proxy } from "valtio";

/**
 * Labs' New look and Runs, mirrored from the flags (hooks/useLookFlags.ts)
 * for what reads stores outside React: nav, the iOS app's column and More
 */
export const placesStore = proxy<{ newLook: boolean; runs: boolean }>({
  newLook: false,
  runs: false,
});
