/**
 * Command runs on this server itself (machine_id "hub"): the same runner as
 * on a linked machine (lib/commands/runner.ts), with the code taken straight
 * from the chat's or the project's folder (its commit and its unsaved
 * files, never the folder itself) and the output written straight into the
 * hub's own log (lib/commands/log-store.ts). Only while the user's switch
 * for this server is on (lib/commands/switch.ts). Server only.
 */

import fs from "fs";
import { getDb, queries, type Project, type Session } from "../db";
import { here } from "../backup/peer";
import { dropRefs, packCode } from "../jobs/hub";
import { cacheFor, cleanCode, mainOf, type Kept } from "../jobs/runner";
import { parseJson, updateJob, type JobRow } from "../jobs/store";
import { slugify } from "../git";
import { expandHome, sessionCwd } from "../transcript-locate";
import { ensureLogsRoot, logPath } from "./log-store";
import { startRun } from "./runner";
import { commandsHere } from "./switch";
import type { CodeFrom } from "./types";

/** The folder whose code a run gets, from who it says */
export function codeFolder(from: CodeFrom | null): string | null {
  if (!from) return null;
  const db = getDb();
  if (from.kind === "session") {
    const session = queries.getSession(db).get(from.id) as Session | undefined;
    return session ? sessionCwd(session) : null;
  }
  const project = queries.getProject(db).get(from.id) as Project | undefined;
  return project && !project.is_uncategorized && project.working_directory
    ? expandHome(project.working_directory)
    : null;
}

/** A project's run at a fixed commit (a pipeline trigger's): that commit */
export const commitOf = (from: CodeFrom | null): string | null =>
  from?.kind === "project" &&
  typeof from.commit === "string" &&
  /^[0-9a-f]{40}$/.test(from.commit)
    ? from.commit
    : null;

/** Starts one waiting run here; false when the switch is off */
export function startHere(row: JobRow): boolean {
  if (!commandsHere()) return false;
  const began = updateJob(
    row.id,
    "sent",
    { state: "sending", step: "Getting the code ready", sent_at: Date.now() },
    ["queued"]
  );
  if (!began) return true;
  let top: string | null = null;
  startRun(
    { ...row, state: "sending" },
    {
      logPath: logPath(row.id),
      kept: async () => {
        await ensureLogsRoot();
        const from = parseJson<CodeFrom>(row.code_from);
        const cwd = codeFolder(from);
        if (!cwd || !fs.existsSync(cwd)) {
          throw new Error("That chat or project's folder is gone.");
        }
        const packed = await packCode(cwd, row.id, {
          commit: commitOf(from),
        });
        top = packed.top;
        const code = cleanCode(packed.wire);
        if (!code) throw new Error("Its code couldn't be read.");
        const name = code.repo?.name ?? "run";
        const slug = slugify(name) || "run";
        updateJob(row.id, "sent", {
          code: packed.code ? JSON.stringify(packed.code) : null,
          repo: top ? await mainOf(top) : null,
          cache: cacheFor(slug),
        });
        return {
          subdir: code.repo?.subdir ?? "",
          head: code.head,
          snapshot: code.snapshot,
          from: here().name,
          slug,
        } satisfies Kept;
      },
      // The refs it was packed from: the worktree has what it needs
      cleanup: async () => {
        if (top) await dropRefs(top, row.id);
      },
    }
  );
  return true;
}
