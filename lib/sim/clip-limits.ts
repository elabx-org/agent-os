/**
 * A simulator clip's limits, the same on the page that records it and the
 * server that keeps it (lib/sim/clips.ts checks them again). Pure.
 */

/** The longest clip, ms */
export const CLIP_MS_MAX = 60_000;
/** The largest clip, bytes */
export const CLIP_BYTES_MAX = 24 * 1024 * 1024;
