/**
 * One copy of the code per pipeline run, on the server that holds it (the
 * hub for a run on itself, or a linked machine): the copy is made by the
 * run's first command step, every later step of the same run works in that
 * same folder, and it goes when the run ends (passed), or is kept a while
 * so the run can run again from the step it stopped at (failed or
 * stopped). The folder's path comes only from the run's pl_ id. A sweep
 * removes copies past their time, over the caps, or orphaned by a
 * restart. Every command step is still an ordinary command run
 * (lib/commands/runner.ts), with every guard it has. Server only.
 */

import fs from "fs";
import fsp from "fs/promises";
import path from "path";
import { folderBytes } from "../backup/store";
import { getDb } from "../db";
import {
  makeWorkFolder,
  removeJobFiles,
  workDir,
  type Kept,
} from "../jobs/runner";
import type { JobRow } from "../jobs/store";
import * as spaces from "./space-store";
import { endPipelineSims, sweepPipelineSims } from "./sim-exec";
import {
  orphanNames,
  SPACE_DIR_NAME,
  spaceCheck,
  spaceDirName,
  spaceKeyText,
  sweepPlan,
  type SpaceRecord,
  type SweepCaps,
  type SweepItem,
} from "./space-wire";
import {
  KEEP_FOR_AGAIN_MS,
  PIPELINE_REFUSALS as R,
  PL_ID,
  type SpaceAnswer,
  type SpaceWire,
} from "./types";

/** A step that can't have its copy: said to whoever asked */
export class SpaceRefused extends Error {
  constructor(
    message: string,
    readonly status = 409
  ) {
    super(message);
  }
}

/**
 * A run's copy's folder: <work folder>/<its pl_ id>. A command run's or a
 * job's folder there is <slug>-<hex>, and a slug is only [a-z0-9-], so no
 * other folder can have this name
 */
export function spaceDir(madeBy: string): string {
  if (!PL_ID.test(madeBy)) throw new Error("Not a pipeline run");
  return path.join(workDir(), spaceDirName(madeBy));
}

const GOING = new Set(["queued", "sending", "running"]);
const KEEP_WAIT_MS = 24 * 60 * 60 * 1000;

/** The run's end, from its wrapper, is recorded */
function finalOf(logMeta: string | null): boolean {
  if (!logMeta) return false;
  try {
    return (JSON.parse(logMeta) as { final?: unknown }).final === true;
  } catch {
    return false;
  }
}

function busyOf(
  r: SpaceRecord,
  now: number,
  except?: string
): { going: boolean; keeping: boolean; lastEnd: number | null } {
  const rows = spaces.boundRows(r.id, r.role).filter((x) => x.id !== except);
  let lastEnd: number | null = null;
  for (const x of rows)
    if (x.ended_at !== null) lastEnd = Math.max(lastEnd ?? 0, x.ended_at);
  return {
    // Going, or stopped with its process not yet ended (it may still write)
    going: rows.some(
      (x) =>
        GOING.has(x.state) ||
        (x.started_at !== null &&
          !finalOf(x.log_meta) &&
          (x.ended_at === null || x.ended_at > now - KEEP_WAIT_MS))
    ),
    keeping: rows.some(
      (x) =>
        !!x.keep &&
        !x.kept &&
        !GOING.has(x.state) &&
        (x.ended_at === null || x.ended_at > now - KEEP_WAIT_MS)
    ),
    lastEnd,
  };
}

/**
 * The holder's checks for one step, then its record: a copy to be made, an
 * earlier run's kept copy taken (atomically), or this run's live copy
 * checked. Throws SpaceRefused with the sentence to say
 */
export function prepareSpace(
  cmdId: string,
  wire: Pick<SpaceWire, "id" | "mode" | "from" | "key" | "home" | "idx">,
  role: SpaceRecord["role"],
  now = Date.now()
): void {
  const record = spaces.spaceRecord(wire.id);
  const from = wire.from ? spaces.spaceRecord(wire.from) : null;
  const check = spaceCheck(wire, {
    record,
    from,
    going: record ? busyOf(record, now).going : false,
    fromGoing: from ? busyOf(from, now).going : false,
    open: spaces.openCount(),
    now,
  });
  if (!check.ok) throw new SpaceRefused(check.error, check.status);
  const key = spaceKeyText(wire.key, wire.home === true);
  const db = getDb();
  db.transaction(() => {
    if (wire.mode === "make") {
      spaces.insertSpace({
        id: wire.id,
        made_by: wire.id,
        make_cmd: cmdId,
        role,
        key,
        created_at: now,
      });
    } else if (wire.mode === "adopt") {
      if (!wire.from || !spaces.takeSpace(wire.from, wire.id, key, now))
        throw new SpaceRefused(R.adopt_gone, 409);
    }
    spaces.bindStep({
      cmd_id: cmdId,
      space_id: wire.id,
      mode: wire.mode,
      idx: wire.idx,
      from_space: wire.from ?? null,
      home: wire.home ? 1 : 0,
    });
  })();
}

/** The folder is the run's own copy and the step's folder is inside it */
async function provenFolders(
  r: SpaceRecord
): Promise<{ dir: string; cwd: string }> {
  const dir = spaceDir(r.made_by);
  if (!r.cwd) throw new SpaceRefused(R.space_gone);
  const realWork = await fsp.realpath(workDir()).catch(() => null);
  const realDir = await fsp.realpath(dir).catch(() => null);
  const realCwd = await fsp.realpath(r.cwd).catch(() => null);
  if (
    !realWork ||
    !realDir ||
    !realCwd ||
    !realDir.startsWith(realWork + path.sep) ||
    (realCwd !== realDir && !realCwd.startsWith(realDir + path.sep))
  )
    throw new SpaceRefused(R.space_gone);
  return { dir, cwd: r.cwd };
}

/** The first step: the copy is made from its code, once, and is live */
export async function makeSpace(
  row: JobRow,
  kept: Kept,
  spaceId: string,
  now = Date.now()
): Promise<{ cwd: string; cache: string }> {
  const r = spaces.spaceRecord(spaceId);
  if (!r || r.state !== "making" || r.make_cmd !== row.id)
    throw new SpaceRefused(R.space_gone);
  try {
    const made = await makeWorkFolder(row, kept, {
      strip: false,
      at: spaceDir(r.made_by),
    });
    spaces.setSpace(
      spaceId,
      {
        state: "live",
        cwd: made.cwd,
        repo: row.repo,
        cache: made.cache,
        used_at: now,
      },
      ["making"]
    );
    await provenFolders({ ...r, cwd: made.cwd });
    return { cwd: made.cwd, cache: made.cache };
  } catch (error) {
    // What was made so far goes now
    await removeSpace({ ...r, repo: row.repo }, now).catch(() => {});
    throw error;
  }
}

/** A later step: this run's live copy, checked again, with no other step of it going */
export async function enterSpace(
  row: Pick<JobRow, "id">,
  spaceId: string,
  now = Date.now()
): Promise<{ cwd: string; cache: string }> {
  const r = spaces.spaceRecord(spaceId);
  // Set aside while its run waited for the owner: in use again
  const resting =
    r?.state === "kept" && r.keep_until !== null && r.keep_until > now;
  if (!r || (r.state !== "live" && !resting))
    throw new SpaceRefused(R.space_gone);
  if (busyOf(r, now, row.id).going) throw new SpaceRefused(R.space_busy);
  if (!r.cache) throw new SpaceRefused(R.space_gone);
  const { cwd } = await provenFolders(r);
  spaces.setSpace(
    spaceId,
    resting
      ? { state: "live", keep_until: null, used_at: now }
      : { used_at: now },
    resting ? ["kept"] : undefined
  );
  return { cwd, cache: r.cache };
}

/** What a copy's record says now, for the hub */
export function spaceState(id: string, now = Date.now()): SpaceAnswer {
  if (!PL_ID.test(id)) return { v: 1, state: "none", until: null };
  const r = spaces.spaceRecord(id);
  if (!r) return { v: 1, state: "none", until: null };
  if (r.state === "kept") {
    return r.keep_until !== null && r.keep_until > now
      ? { v: 1, state: "kept", until: r.keep_until }
      : { v: 1, state: "gone", until: null };
  }
  if (r.state === "gone") return { v: 1, state: "gone", until: null };
  return { v: 1, state: "live", until: null };
}

/**
 * The run ended: a passed run's copy goes; a failed or stopped run's is
 * kept a while to run again from its step (one still being made goes). A
 * copy whose steps are still going or setting aside files to keep stays
 * until the sweep finds them done
 */
export async function endSpace(
  id: string,
  keep: boolean,
  now = Date.now()
): Promise<SpaceAnswer> {
  // The run is over: its temporary simulator goes, whatever happens to its copy
  if (PL_ID.test(id))
    void endPipelineSims(id).catch((error) =>
      console.error("[pipelines] temporary simulator", id, error)
    );
  const r = PL_ID.test(id) ? spaces.spaceRecord(id) : null;
  if (!r || r.state === "gone") return { v: 1, state: "gone", until: null };
  if (r.state === "kept" && keep) return spaceState(id, now);
  if (keep && r.state === "live") {
    const until = now + KEEP_FOR_AGAIN_MS;
    spaces.setSpace(id, { state: "kept", keep_until: until, ended_at: now }, [
      "live",
    ]);
    void sweepSpaces(now).catch((error) =>
      console.error("[pipelines] sweep", error)
    );
    return spaceState(id, now);
  }
  const busy = busyOf(r, now);
  if (busy.going || busy.keeping) {
    // Gone as far as anyone can use it; its folder goes once its steps are done
    spaces.setSpace(id, { state: "kept", keep_until: now, ended_at: now });
    return { v: 1, state: "gone", until: null };
  }
  await removeSpace(r, now);
  return { v: 1, state: "gone", until: null };
}

/**
 * The copy's folder and worktree go, and its refs, the way a command run's
 * do (lib/jobs/runner.ts removeJobFiles: only inside the work folder)
 */
export async function removeSpace(
  r: SpaceRecord,
  now = Date.now()
): Promise<void> {
  const dir = spaceDir(r.made_by);
  await removeJobFiles({
    id: r.make_cmd ?? r.made_by,
    role: r.role,
    folder: dir,
    repo: r.repo,
    job_session: null,
  } as JobRow);
  spaces.setSpace(r.id, { state: "gone", ended_at: r.ended_at ?? now });
  if (r.role === "sent") {
    getDb()
      .prepare(`UPDATE pipeline_runs SET space_until = 0 WHERE id = ?`)
      .run(r.id);
  }
}

/**
 * At boot: a step that was setting up in a copy when AgentOS stopped can't
 * finish; the caller fails it, and a copy that was still being made is
 * left to the sweep
 */
export function isSpaceStep(cmdId: string): boolean {
  return spaces.spaceStepOf(cmdId) !== null;
}

/** The folders this server's command runs and jobs still name */
function foldersInUse(): string[] {
  try {
    return (
      getDb()
        .prepare(`SELECT folder FROM machine_jobs WHERE folder IS NOT NULL`)
        .all() as { folder: string }[]
    ).map((r) => r.folder);
  } catch {
    return [];
  }
}

async function workNames(): Promise<string[]> {
  return fsp.readdir(workDir()).catch(() => [] as string[]);
}

/**
 * Often, with the command runs' sweep: copies past their time, over the
 * caps, or orphaned. Nothing when no copy was ever made here
 */
export async function sweepSpaces(
  now = Date.now(),
  caps?: SweepCaps
): Promise<void> {
  await sweepSpaceFolders(now, caps);
  // Temporary simulators whose run is over here (after the copies' records
  // moved on, so a copy that just went counts as over)
  await sweepPipelineSims().catch((error) =>
    console.error("[pipelines] temporary simulators", error)
  );
}

async function sweepSpaceFolders(now: number, caps?: SweepCaps): Promise<void> {
  const any = spaces.anySpaces();
  if (!any && !fs.existsSync(workDir())) return;
  const names = await workNames();
  const plNames = names.filter((n) => SPACE_DIR_NAME.test(n));
  if (!any && plNames.length === 0) return;
  const records = spaces.allSpaces();
  const items: SweepItem[] = records.map((record) => ({
    record,
    ...busyOf(record, now),
  }));
  const byId = new Map(records.map((r) => [r.id, r]));
  for (const action of sweepPlan(items, now, caps)) {
    const r = byId.get(action.id);
    if (!r) continue;
    try {
      switch (action.do) {
        case "remove":
          await removeSpace(r, now);
          break;
        case "keep":
          spaces.setSpace(
            r.id,
            { state: "kept", keep_until: action.until, ended_at: now },
            ["live"]
          );
          break;
        case "measure":
          spaces.setSpace(r.id, {
            bytes: await folderBytes(spaceDir(r.made_by)),
          });
          break;
        case "forget":
          spaces.forgetSpace(r.id);
          break;
      }
    } catch (error) {
      console.error("[pipelines] sweep", r.id, error);
    }
  }
  // Folders no record holds any more (a restart, a lost database row)
  const busyNames = new Set(
    spaces
      .allSpaces()
      .filter((r) => r.state !== "gone")
      .map((r) => spaceDirName(r.made_by))
  );
  const runFolders = foldersInUse();
  for (const name of orphanNames(plNames, spaces.allSpaces(), busyNames)) {
    const dir = path.join(workDir(), name);
    // Never a folder a command run or a job here still names
    if (runFolders.some((f) => f === dir || f.startsWith(dir + path.sep)))
      continue;
    const real = await fsp.realpath(dir).catch(() => null);
    const realWork = await fsp.realpath(workDir()).catch(() => null);
    if (!real || !realWork || !real.startsWith(realWork + path.sep)) continue;
    await fsp
      .rm(dir, { recursive: true, force: true })
      .catch((error) => console.error("[pipelines] orphan", name, error));
  }
}
