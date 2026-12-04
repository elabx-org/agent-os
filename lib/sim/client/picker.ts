// The simulator picker's two lists: the simulators the owner uses, and the
// ones that came with Xcode and were never started (under Other devices,
// as Xcode's Device Hub leaves them out).

/** Never used only when the Mac says so: an older Mac's are all used */
export const isUsed = (d: { used?: boolean }): boolean => d.used !== false;

/**
 * Used ones (and the one shown now, used or not) in `main`; the rest in
 * `other`. When none is used, all are in `main` and there is no group.
 */
export function pickerGroups<D extends { udid: string; used?: boolean }>(
  devices: readonly D[],
  selected: string | null
): { main: D[]; other: D[] } {
  if (!devices.some(isUsed)) return { main: [...devices], other: [] };
  const main: D[] = [];
  const other: D[] = [];
  for (const d of devices)
    (isUsed(d) || d.udid === selected ? main : other).push(d);
  return { main, other };
}
