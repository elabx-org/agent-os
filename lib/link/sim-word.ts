/**
 * The hub's word to a Mac about its simulator (lib/sim): whether it is on,
 * and the owner's two settings for that Mac. Sent in the welcome and the
 * agents frames only to a machine that named CAP_SIM, and taken by the
 * machine only from a hub that proved its identity on a sealed link and
 * named CAP_SIM too (lib/link/client.ts setSim). Pure.
 */

export const CAP_SIM = "sim1";

/**
 * The Mac understands a chat's calls to its simulator
 * (/api/link/inbox/sim/<op>, step 4): the hub only calls a Mac that named it
 */
export const CAP_SIM_CHATS = "simchat1";

/**
 * The Mac takes a chat's pose and rotate calls (lib/sim/chat-mac.ts): the
 * hub sends them only to a Mac that named it
 */
export const CAP_SIM_POSE = "simpose1";

/**
 * The Mac runs a pipeline's simulator steps itself (lib/pipelines/sim-run.ts):
 * the hub sends one only to a Mac that named it, and never runs its command
 * in a shell anywhere
 */
export const CAP_PIPE_SIM = "pipesim1";

/**
 * The Mac makes and deletes a chat's temporary simulator when the hub asks
 * (/api/link/inbox/sim/temp/<op>, lib/sim/chat-temp.ts): the hub offers
 * "A temporary simulator" only for a Mac that named it
 */
export const CAP_SIM_TEMP = "simtemp1";

/**
 * The Mac takes a screenshots step's "orientation" (lib/pipelines/sim-run.ts):
 * the hub sends a step that turns the simulator only to a Mac that named it
 */
export const CAP_PIPE_TURN = "pipeturn1";

/**
 * The Mac takes a screenshots step in each fold pose (lib/pipelines/sim-run.ts
 * runPoseStep): the hub sends one only to a Mac that named it
 */
export const CAP_PIPE_POSE = "pipepose1";

export interface SimWord {
  on: boolean;
  keepMinutes: 0 | 2 | 10 | 30;
  most: 1 | 2 | 3;
}

export const SIM_WORD_DEFAULT: SimWord = {
  on: false,
  keepMinutes: 10,
  most: 2,
};

const KEEP = [0, 2, 10, 30];
const MOST = [1, 2, 3];

/** Field by field: no boolean "on" is no word at all; a bad setting is the default */
export function parseSimWord(v: unknown): SimWord | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.on !== "boolean") return null;
  return {
    on: o.on,
    keepMinutes: KEEP.includes(o.keepMinutes as number)
      ? (o.keepMinutes as SimWord["keepMinutes"])
      : SIM_WORD_DEFAULT.keepMinutes,
    most: MOST.includes(o.most as number)
      ? (o.most as SimWord["most"])
      : SIM_WORD_DEFAULT.most,
  };
}

export function sameSimWord(a: SimWord | null, b: SimWord | null): boolean {
  if (!a || !b) return a === b;
  return a.on === b.on && a.keepMinutes === b.keepMinutes && a.most === b.most;
}
