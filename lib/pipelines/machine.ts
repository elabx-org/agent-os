/**
 * Pipelines of a project that lives only on this linked machine. The
 * machine reads its own pipeline files and keeps its own approvals (in its
 * own database, written only by its owner's page here, through the hub's
 * relay: app/api/runs/pipelines). The hub runs the steps as ordinary
 * command runs sent here; before each step this machine checks, at
 * prepare and again at start, that its own Labs allow it, the project is
 * here, the exact version is approved here, and the step asked for is that
 * version's step word for word. The hub's word that something is approved
 * counts for nothing. Server only.
 */

import { createHash } from "crypto";
import fs from "fs";
import { here } from "../backup/peer";
import { getDb, queries, type Project } from "../db";
import { getFlag } from "../flags";
import { dropRefs, packCode } from "../jobs/hub";
import { cacheFor, cleanCode, mainOf, type Kept } from "../jobs/runner";
import { updateJob, type JobRow } from "../jobs/store";
import { slugify } from "../git";
import { expandHome } from "../transcript-locate";
import { lineDiff } from "./diff";
import { listFiles, readOne, type FileRead } from "./files";
import { hasCommandSteps, parsePipeline } from "./format";
import { PipelineRefused } from "./on";
import { approvalState } from "./rules";
import { save, type SaveInput } from "./hub";
import * as spaces from "./space-store";
import { homeCheck, type Check } from "./space-wire";
import { simOfTask, type SimWire } from "./sim-steps";
import {
  agentOfTask,
  posesOfTask,
  type AgentWire,
  type PoseWire,
} from "./extra-steps";
import * as store from "./store";
import {
  FILE_MAX,
  MACHINE_PROJECTS_MAX,
  PIPELINE_REFUSALS as R,
  PIPELINES_V,
  PROJECT_ID,
  PROJECT_NAME_MAX,
  SLUG,
  type PipelineFull,
  type PipelineList,
  type PipelineListItem,
  type SpaceKey,
} from "./types";

const HASH = /^[0-9a-f]{64}$/;

/** Runs and Pipelines on in this machine's own Labs */
export const pipelinesHere = () => getFlag("runs") && getFlag("pipelines");

const getProject = (id: string) =>
  (queries.getProject(getDb()).get(id) as Project | undefined) ?? null;

const folderOf = (p: Project | null) =>
  p && !p.is_uncategorized && p.working_directory
    ? expandHome(p.working_directory)
    : null;

/** A copy's key as its record holds it */
function keyOfRecord(text: string): { home: boolean; key: SpaceKey } | null {
  const [home, project, file, hash] = text.split("\n");
  if (!project || !file || !hash) return null;
  return { home: home === "1", key: { project, file, hash } };
}

/** The machine's own checks for a step of its own project's pipeline */
export function homeStepCheck(
  key: SpaceKey,
  idx: number,
  run: {
    command: string;
    limitMs: number;
    keep: readonly string[];
    sim?: SimWire | null;
    agent?: AgentWire | null;
    poses?: PoseWire | null;
  }
): Check {
  const project = PROJECT_ID.test(key.project) ? getProject(key.project) : null;
  return homeCheck({
    flagsOn: pipelinesHere(),
    project: project
      ? {
          uncategorized: !!project.is_uncategorized,
          folder: folderOf(project),
        }
      : null,
    approvedText:
      SLUG.test(key.file) && HASH.test(key.hash)
        ? store.approvedText(key.project, key.file, key.hash)
        : null,
    hash: key.hash,
    idx,
    run,
  });
}

const keepOf = (row: Pick<JobRow, "keep">): string[] => {
  try {
    const v = row.keep ? (JSON.parse(row.keep) as unknown) : [];
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
};

/**
 * At start, for a home step: the same checks again (the owner may have
 * turned Pipelines off since), and for the step that makes the copy, its
 * code taken from this machine's own project folder (its commit and its
 * unsaved files, never the folder itself). undefined: not a home step
 */
export function homeStartOptions(row: JobRow):
  | {
      kept?: () => Promise<Kept>;
      cleanup?: () => Promise<void>;
    }
  | undefined {
  const bound = spaces.spaceStepOf(row.id);
  if (!bound || bound.home !== 1) return undefined;
  const record = spaces.spaceRecord(bound.space_id);
  const held = record ? keyOfRecord(record.key) : null;
  if (!held || !held.home) throw new PipelineRefused(R.home_unapproved, 403);
  const check = homeStepCheck(held.key, bound.idx, {
    command: row.command ?? "",
    limitMs: row.limit_ms ?? 0,
    keep: keepOf(row),
    sim: simOfTask(row.task),
    agent: agentOfTask(row.task),
    poses: posesOfTask(row.task),
  });
  if (!check.ok) throw new PipelineRefused(check.error, check.status);
  if (bound.mode !== "make") return {};
  const cwd = folderOf(getProject(held.key.project));
  let top: string | null = null;
  return {
    kept: async () => {
      if (!cwd || !fs.existsSync(cwd)) throw new Error(R.home_project);
      const packed = await packCode(cwd, row.id);
      top = packed.top;
      const code = cleanCode(packed.wire);
      if (!code) throw new Error("Its code couldn't be read.");
      const slug = slugify(code.repo?.name ?? "run") || "run";
      updateJob(row.id, row.role, {
        repo: top ? await mainOf(top) : null,
        cache: cacheFor(slug),
      });
      return {
        subdir: code.repo?.subdir ?? "",
        head: code.head,
        snapshot: code.snapshot,
        from: here().name,
        slug,
      };
    },
    cleanup: async () => {
      if (top) await dropRefs(top, row.id);
    },
  };
}

// ---- the owner's page, through the hub's relay ----

const CONTROL =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g;

const cleanName = (s: string) =>
  s.replace(CONTROL, "").trim().slice(0, PROJECT_NAME_MAX);

function ownProject(id: unknown): Project {
  const p =
    typeof id === "string" && PROJECT_ID.test(id) ? getProject(id) : null;
  if (!p || p.is_uncategorized || !p.working_directory)
    throw new PipelineRefused(R.home_project, 404);
  return p;
}

const slugOf = (file: unknown): string => {
  if (typeof file !== "string" || !SLUG.test(file))
    throw new PipelineRefused(R.bad_file, 400);
  return file;
};

function itemOf(projectId: string, read: FileRead): PipelineListItem {
  const parsed =
    read.error === null && read.text !== null ? parsePipeline(read.text) : null;
  const def = parsed?.ok ? parsed.def : null;
  const approved = read.hash
    ? store.isApproved(projectId, read.slug, read.hash)
    : false;
  const newest = store.newestApproval(projectId, read.slug);
  return {
    file: read.slug,
    name: def?.name ?? null,
    machine: { name: here().name, id: null, why: null },
    named: def?.machine ?? null,
    steps: def?.steps ?? null,
    version: read.hash.slice(0, 8),
    hash: read.hash,
    approval: approvalState({
      approved,
      earlierApproved: !!newest && newest.hash !== read.hash,
      chatWrote: false,
    }),
    savedBy: null,
    error:
      read.error ??
      (parsed && !parsed.ok ? parsed.error : null) ??
      (def && !hasCommandSteps(def) ? R.no_commands : null),
    size: read.size,
    last: null,
  };
}

/** This machine's projects that can hold pipelines */
export function machineProjects(): { id: string; name: string }[] {
  const all = queries.getAllProjects(getDb()).all() as Project[];
  return all
    .filter((p) => !p.is_uncategorized && !!p.working_directory)
    .slice(0, MACHINE_PROJECTS_MAX)
    .map((p) => ({ id: p.id, name: cleanName(p.name) || "Project" }));
}

export function machineList(projectId: unknown): PipelineList {
  const p = ownProject(projectId);
  const list = listFiles(folderOf(p));
  return {
    project: { id: p.id, name: cleanName(p.name) || "Project" },
    folder: list.folder,
    pipelines: list.files.map((f) => itemOf(p.id, f)),
    more: list.more,
  };
}

export function machineOne(projectId: unknown, file: unknown): PipelineFull {
  const p = ownProject(projectId);
  const slug = slugOf(file);
  const read = readOne(folderOf(p), slug);
  if (read.folder !== "ok")
    throw new PipelineRefused(
      read.folder === "missing" ? R.folder_missing : R.folder_refused,
      409
    );
  if (!read.file) throw new PipelineRefused(R.no_pipeline, 404);
  const item = itemOf(p.id, read.file);
  const text = read.file.text ?? "";
  const newest = store.newestApproval(p.id, slug);
  return {
    item,
    text,
    approvedText: newest?.text ?? null,
    diff:
      item.approval === "changed" && newest
        ? lineDiff(newest.text, text)
        : null,
    earlier: [],
  };
}

const sha256 = (text: string) =>
  createHash("sha256").update(text, "utf8").digest("hex");

/**
 * The owner approves a version here: the file's bytes as they are now when
 * they hash to `hash`; else the text the owner was shown, when it hashes
 * to `hash` and parses (an earlier version, approved again)
 */
export function machineApprove(
  body: { project: unknown; file: unknown; hash: unknown; text?: unknown },
  now = Date.now()
): PipelineListItem {
  const p = ownProject(body.project);
  const slug = slugOf(body.file);
  if (typeof body.hash !== "string" || !HASH.test(body.hash))
    throw new PipelineRefused(R.changed, 409, { conflict: "changed" });
  const read = readOne(folderOf(p), slug).file;
  if (!read) throw new PipelineRefused(R.no_pipeline, 404);
  let text: string | null = null;
  if (read.hash === body.hash && read.text !== null && !read.error) {
    text = read.text;
  } else if (
    typeof body.text === "string" &&
    Buffer.byteLength(body.text, "utf8") <= FILE_MAX &&
    sha256(body.text) === body.hash
  ) {
    text = body.text;
  }
  if (text === null)
    throw new PipelineRefused(R.changed, 409, { conflict: "changed" });
  const parsed = parsePipeline(text);
  if (!parsed.ok) throw new PipelineRefused(parsed.error, 409);
  store.insertApproval(p.id, slug, body.hash, text, now);
  return itemOf(p.id, read);
}

/** The owner's save here: written to the project's folder, and that version approved here */
export function machineSave(
  body: {
    project: unknown;
    def: unknown;
    file?: unknown;
    baseHash?: unknown;
  },
  now = Date.now()
): PipelineListItem {
  const p = ownProject(body.project);
  const edit = body.file !== undefined;
  const input: SaveInput = edit
    ? { def: body.def, file: body.file, baseHash: body.baseHash }
    : { def: body.def };
  const saved = save(folderOf(p), input, edit);
  store.insertApproval(
    p.id,
    saved.slug,
    saved.hash,
    saved.read.text ?? "",
    now
  );
  return itemOf(p.id, saved.read);
}

/** One relay request's answer; throws PipelineRefused */
export function machineOp(body: Record<string, unknown>): unknown {
  switch (body.op) {
    case "projects":
      return { v: PIPELINES_V, projects: machineProjects() };
    case "list":
      return { v: PIPELINES_V, list: machineList(body.project) };
    case "one":
      return { v: PIPELINES_V, full: machineOne(body.project, body.file) };
    case "approve":
      return {
        v: PIPELINES_V,
        item: machineApprove({
          project: body.project,
          file: body.file,
          hash: body.hash,
          text: body.text,
        }),
      };
    case "save":
      return {
        v: PIPELINES_V,
        item: machineSave({
          project: body.project,
          def: body.def,
          file: body.file,
          baseHash: body.baseHash,
        }),
      };
    default:
      throw new PipelineRefused("Unknown op", 400);
  }
}
