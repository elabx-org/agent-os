/**
 * One copy of the code per pipeline run, the pure parts: the prepare
 * body's space part as a machine reads it (field by field, any extra key
 * refuses it), the holder's checks before a step may make, use or take a
 * copy, the checks a machine makes before it runs a step of its own
 * project's pipeline, the sweep's plan, and the hub's reading of a
 * holder's answer. Pure: every input is passed in, the clock too.
 */

import { createHash } from "crypto";
import { parsePipeline, stepMinutes } from "./format";
import {
  SIM_COMMAND,
  SIM_MINUTES,
  sameSimStep,
  simKeep,
  type SimWire,
} from "./sim-steps";
import {
  AGENT_COMMAND,
  POSES_COMMAND,
  POSES_MINUTES,
  poseKeep,
  samePoseStep,
  type AgentWire,
  type PoseWire,
} from "./extra-steps";
import {
  KEEP_FOR_AGAIN_MS,
  PIPELINE_REFUSALS as R,
  PL_ID,
  PROJECT_ID,
  SLUG,
  SPACE_IDLE_MS,
  SPACE_KEPT_ITEM_MAX,
  SPACE_MAKING_MS,
  SPACE_ROW_KEEP_MS,
  SPACES_KEPT_BYTES,
  SPACES_KEPT_MAX,
  SPACES_OPEN_MAX,
  STEPS_MAX,
  type SpaceAnswer,
  type SpaceKey,
  type SpaceStepMode,
  type SpaceWire,
} from "./types";

const HASH = /^[0-9a-f]{64}$/;
const MODES: readonly SpaceStepMode[] = ["make", "use", "adopt"];
const WIRE_KEYS = new Set(["v", "id", "mode", "from", "key", "idx", "home"]);
const KEY_KEYS = new Set(["project", "file", "hash"]);

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** The key a copy is held under: no other pipeline, version or project matches */
export const spaceKeyText = (key: SpaceKey, home: boolean) =>
  `${home ? 1 : 0}\n${key.project}\n${key.file}\n${key.hash}`;

export function cleanSpaceKey(v: unknown): SpaceKey | null {
  if (!isObject(v)) return null;
  for (const k of Object.keys(v)) if (!KEY_KEYS.has(k)) return null;
  const { project, file, hash } = v;
  if (typeof project !== "string" || !PROJECT_ID.test(project)) return null;
  if (typeof file !== "string" || !SLUG.test(file)) return null;
  if (typeof hash !== "string" || !HASH.test(hash)) return null;
  return { project, file, hash };
}

/** The prepare body's space part; null on any extra key or wrong field */
export function cleanSpaceWire(v: unknown): SpaceWire | null {
  if (!isObject(v)) return null;
  for (const k of Object.keys(v)) if (!WIRE_KEYS.has(k)) return null;
  if (v.v !== 1) return null;
  if (typeof v.id !== "string" || !PL_ID.test(v.id)) return null;
  if (!MODES.includes(v.mode as SpaceStepMode)) return null;
  const mode = v.mode as SpaceStepMode;
  if (
    typeof v.idx !== "number" ||
    !Number.isInteger(v.idx) ||
    v.idx < 0 ||
    v.idx >= STEPS_MAX
  )
    return null;
  const key = cleanSpaceKey(v.key);
  if (!key) return null;
  let from: string | undefined;
  if (mode === "adopt") {
    if (typeof v.from !== "string" || !PL_ID.test(v.from) || v.from === v.id)
      return null;
    from = v.from;
  } else if (v.from !== undefined) {
    return null;
  }
  if (v.home !== undefined && v.home !== true) return null;
  return {
    v: 1,
    id: v.id,
    mode,
    ...(from ? { from } : {}),
    key,
    idx: v.idx,
    ...(v.home === true ? { home: true as const } : {}),
  };
}

/** A copy as its holder records it (pipeline_spaces) */
export interface SpaceRecord {
  id: string;
  made_by: string;
  make_cmd: string | null;
  role: "sent" | "run";
  state: "making" | "live" | "kept" | "gone";
  key: string;
  cwd: string | null;
  repo: string | null;
  cache: string | null;
  created_at: number;
  used_at: number | null;
  ended_at: number | null;
  keep_until: number | null;
  bytes: number | null;
}

export type Check = { ok: true } | { ok: false; status: number; error: string };

const no = (status: number, error: string): Check => ({
  ok: false,
  status,
  error,
});

/**
 * Whether a step may make, use or take a copy here, in this order: make
 * (none there yet, room for one more), use (this run's own live copy, the
 * same key, no other step of it going), adopt (the earlier run's kept
 * copy, unexpired, the same key, and nothing made for this run yet)
 */
export function spaceCheck(
  wire: Pick<SpaceWire, "id" | "mode" | "from" | "key" | "home">,
  {
    record,
    from,
    going,
    fromGoing = false,
    open,
    now,
  }: {
    /** The record under wire.id */
    record: SpaceRecord | null;
    /** The record under wire.from (adopt) */
    from: SpaceRecord | null;
    /** A step bound to wire.id's record is sending or running */
    going: boolean;
    /** A step bound to wire.from's record (adopt) is still ending */
    fromGoing?: boolean;
    /** Records being made or live */
    open: number;
    now: number;
  }
): Check {
  const key = spaceKeyText(wire.key, wire.home === true);
  switch (wire.mode) {
    case "make":
      if (record) return no(409, R.space_there);
      if (open >= SPACES_OPEN_MAX) return no(429, R.space_full);
      return { ok: true };
    case "use":
      // A copy set aside while its run waited a long time (an approve
      // step nobody answered for a while) is still its run's to go on in
      if (
        !record ||
        record.id !== wire.id ||
        !(
          record.state === "live" ||
          (record.state === "kept" &&
            record.keep_until !== null &&
            record.keep_until > now)
        ) ||
        record.key !== key
      )
        return no(409, R.space_gone);
      if (going) return no(409, R.space_busy);
      return { ok: true };
    case "adopt":
      if (
        record ||
        !from ||
        !wire.from ||
        from.id !== wire.from ||
        from.state !== "kept" ||
        from.keep_until === null ||
        from.keep_until <= now ||
        from.key !== key
      )
        return no(409, R.adopt_gone);
      // The stopped run's step still writes in it until its process ends
      if (fromGoing) return no(409, R.step_ending);
      if (open >= SPACES_OPEN_MAX) return no(429, R.space_full);
      return { ok: true };
  }
}

const sha256 = (text: string) =>
  createHash("sha256").update(text, "utf8").digest("hex");

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * A machine runs a step of its own project's pipeline only when its own
 * Labs say so, the project is here, the exact version is approved in its
 * own records, and the step asked for is that version's step, word for
 * word (the command, the time limit, the files to keep)
 */
export function homeCheck({
  flagsOn,
  project,
  approvedText,
  hash,
  idx,
  run,
}: {
  flagsOn: boolean;
  project: { uncategorized: boolean; folder: string | null } | null;
  /** The approved text of this exact version here; null: not approved */
  approvedText: string | null;
  hash: string;
  idx: number;
  run: {
    command: string;
    limitMs: number;
    keep: readonly string[];
    /** A simulator step: it must be that version's step, field for field */
    sim?: SimWire | null;
    /** An agent step: that version's task, word for word */
    agent?: AgentWire | null;
    /** Screenshots in each pose: that version's step, field for field */
    poses?: PoseWire | null;
  };
}): Check {
  if (!flagsOn) return no(403, R.home_off);
  if (!project || project.uncategorized || !project.folder)
    return no(404, R.home_project);
  if (approvedText === null || sha256(approvedText) !== hash)
    return no(403, R.home_unapproved);
  const parsed = parsePipeline(approvedText);
  if (!parsed.ok) return no(403, R.home_unapproved);
  const step = parsed.def.steps[idx];
  if (run.agent) {
    const w = run.agent;
    if (
      !step ||
      step.agent === undefined ||
      step.agent !== w.task ||
      w.idx !== idx ||
      run.command !== AGENT_COMMAND ||
      stepMinutes(step) * 60_000 !== run.limitMs ||
      !sameList(step.keep ?? [], run.keep)
    )
      return no(403, R.home_mismatch);
    return { ok: true };
  }
  if (run.poses) {
    const w = run.poses;
    if (
      !samePoseStep(w, step) ||
      w.idx !== idx ||
      run.command !== POSES_COMMAND ||
      run.limitMs !== POSES_MINUTES * 60_000 ||
      !sameList(poseKeep(w), run.keep)
    )
      return no(403, R.home_mismatch);
    return { ok: true };
  }
  if (run.sim) {
    const w = run.sim;
    if (
      !sameSimStep(w, step) ||
      w.idx !== idx ||
      run.command !== SIM_COMMAND[w.kind] ||
      run.limitMs !== SIM_MINUTES[w.kind] * 60_000 ||
      !sameList(simKeep(w), run.keep)
    )
      return no(403, R.home_mismatch);
    return { ok: true };
  }
  if (
    !step ||
    step.run === undefined ||
    step.run !== run.command ||
    stepMinutes(step) * 60_000 !== run.limitMs ||
    !sameList(step.keep ?? [], run.keep)
  )
    return no(403, R.home_mismatch);
  return { ok: true };
}

/** What the sweep knows of one record */
export interface SweepItem {
  record: SpaceRecord;
  /** A step bound to it is sending or running */
  going: boolean;
  /** A bound step's files to keep are still being set aside */
  keeping: boolean;
  /** The newest bound step's end */
  lastEnd: number | null;
}

export interface SweepCaps {
  makingMs: number;
  idleMs: number;
  keepMs: number;
  keptMax: number;
  itemMax: number;
  totalMax: number;
  rowKeepMs: number;
}

export const SWEEP_CAPS: SweepCaps = {
  makingMs: SPACE_MAKING_MS,
  idleMs: SPACE_IDLE_MS,
  keepMs: KEEP_FOR_AGAIN_MS,
  keptMax: SPACES_KEPT_MAX,
  itemMax: SPACE_KEPT_ITEM_MAX,
  totalMax: SPACES_KEPT_BYTES,
  rowKeepMs: SPACE_ROW_KEEP_MS,
};

export type SweepAction =
  | { id: string; do: "remove" }
  | { id: string; do: "keep"; until: number }
  | { id: string; do: "measure" }
  | { id: string; do: "forget" };

/**
 * The sweep's plan, rules in order: a copy being made too long with
 * nothing going goes; one in use and idle too long (its run's end never
 * told) is kept from its newest step's end; an expired kept copy goes; a
 * kept copy not measured yet is measured, and one too big goes; past the
 * count or the bytes in all, the oldest kept copies go; a gone record is
 * forgotten after a week. Nothing goes while a step of it is going or its
 * files to keep are being set aside
 */
export function sweepPlan(
  items: readonly SweepItem[],
  now: number,
  caps: SweepCaps = SWEEP_CAPS
): SweepAction[] {
  const out: SweepAction[] = [];
  const kept: SpaceRecord[] = [];
  for (const { record: r, going, keeping, lastEnd } of items) {
    const busy = going || keeping;
    switch (r.state) {
      case "making":
        if (!busy && now - r.created_at > caps.makingMs)
          out.push({ id: r.id, do: "remove" });
        break;
      case "live": {
        const idleSince = lastEnd ?? r.used_at ?? r.created_at;
        if (!busy && now - idleSince > caps.idleMs) {
          const until = idleSince + caps.keepMs;
          if (until <= now) out.push({ id: r.id, do: "remove" });
          else {
            out.push({ id: r.id, do: "keep", until });
            kept.push({ ...r, state: "kept", keep_until: until });
          }
        }
        break;
      }
      case "kept":
        if (busy) {
          kept.push(r);
          break;
        }
        if (r.keep_until === null || r.keep_until <= now) {
          out.push({ id: r.id, do: "remove" });
        } else if (r.bytes === null) {
          out.push({ id: r.id, do: "measure" });
          kept.push(r);
        } else if (r.bytes > caps.itemMax) {
          out.push({ id: r.id, do: "remove" });
        } else {
          kept.push(r);
        }
        break;
      case "gone":
        if (r.ended_at !== null && now - r.ended_at > caps.rowKeepMs)
          out.push({ id: r.id, do: "forget" });
        break;
    }
  }
  // Over the count or the bytes in all: the oldest ended go first
  const busyIds = new Set(
    items.filter((i) => i.going || i.keeping).map((i) => i.record.id)
  );
  const left = kept
    .filter((r) => !busyIds.has(r.id))
    .sort((a, b) => (b.ended_at ?? 0) - (a.ended_at ?? 0));
  let total = 0;
  left.forEach((r, i) => {
    total += r.bytes ?? 0;
    if (i >= caps.keptMax || total > caps.totalMax) {
      out.push({ id: r.id, do: "remove" });
      total -= r.bytes ?? 0;
    }
  });
  return out;
}

/**
 * A copy's folder name: the pl_ id of the run that made it. The underscore
 * keeps it apart from every command run's and job's <slug>-<hex> folder
 */
export const SPACE_DIR_NAME = /^pl_[0-9a-f]{12}$/;
export const spaceDirName = (madeBy: string) => madeBy;

/**
 * Folders in the work folder that look like copies and have no record that
 * still holds them, and nothing running inside: they go
 */
export function orphanNames(
  names: readonly string[],
  records: readonly Pick<SpaceRecord, "made_by" | "state">[],
  busyNames: ReadonlySet<string> = new Set()
): string[] {
  const held = new Set(
    records
      .filter((r) => r.state !== "gone")
      .map((r) => spaceDirName(r.made_by))
  );
  return names.filter(
    (n) => SPACE_DIR_NAME.test(n) && !held.has(n) && !busyNames.has(n)
  );
}

/**
 * A holder's answer about a copy, as the hub reads it: only these shapes,
 * and its time clamped to what the hub would allow
 */
export function cleanSpaceAnswer(v: unknown, now: number): SpaceAnswer | null {
  if (!isObject(v) || v.v !== 1) return null;
  const state = v.state;
  if (
    state !== "live" &&
    state !== "kept" &&
    state !== "gone" &&
    state !== "none"
  )
    return null;
  if (state !== "kept") return { v: 1, state, until: null };
  const until = v.until;
  if (typeof until !== "number" || !Number.isFinite(until)) return null;
  const clamped = Math.min(
    Math.max(until, now),
    now + KEEP_FOR_AGAIN_MS + 60_000
  );
  return { v: 1, state, until: clamped <= now ? 0 : clamped };
}

const NETWORK =
  /^(?:read |write |connect )?(?:ECONNRESET|ECONNREFUSED|ECONNABORTED|EPIPE|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH)\b|^socket hang up$|^fetch failed$/;

/**
 * A pipeline step's "couldn't start" reason as this server's page says it:
 * a machine's own refusals, which say "this machine", name it; a dropped
 * connection reads as plain words. Anything else stays as it was
 */
export function holderWords(message: string, machine: string): string {
  switch (message) {
    case R.home_off:
      return R.home_off_at(machine);
    case R.home_project:
      return R.home_project_at(machine);
    case R.home_unapproved:
      return R.home_unapproved_at(machine);
    case R.home_mismatch:
      return R.home_mismatch_at(machine);
  }
  if (NETWORK.test(message)) return R.unreachable(machine);
  return message;
}
