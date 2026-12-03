/**
 * Approve and merge, the only writes AgentOS makes to GitHub, for the
 * owner's page only (the routes' pullsWriteGuard). Before anything is sent
 * the pull request is read again, fresh, and must still be exactly what
 * the confirm sheet showed: the same head commit, base, state, draft,
 * conflicts, fork and failing checks. Then one fixed gh call, pinned to
 * that commit at GitHub too. One write at a time, at most 10 in 10
 * minutes. Each is logged in one line with no repository, number, branch
 * or gh's own words. Only the two POST routes import this file. Server
 * only, hub only.
 */

import {
  addWriteRecord,
  dropAfterWrite,
  memory,
  writeRecords,
  type PullsMemory,
} from "./cache";
import { buildArgs, GH_LIMITS, runGh, runGhWrite } from "./gh";
import { buildWriteArgs, WRITE_LIMITS } from "./gh-write";
import { parseRepoSettings, parseView, safeJson } from "./parse";
import { exactBase } from "./sheet";
import { viewer } from "./server";
import {
  slugKey,
  type ApproveBody,
  type MergeBody,
  type PullWriteResult,
  type WriteAction,
  type WriteRefusal,
  type WriteRecord,
} from "./types";
import { doneLine, writeLine } from "./words";
import {
  approvedFromHere,
  freshMismatch,
  mergeAllowed,
  WRITE_WINDOW_MS,
  writeGate,
} from "./write-rules";

export interface WriteAnswer {
  status: number;
  body: PullWriteResult | { error: string };
}

const sameLogin = (a: string | null, b: string | null) =>
  !!a && !!b && a.toLowerCase() === b.toLowerCase();

function refused(
  action: WriteAction,
  reason: WriteRefusal,
  base: string,
  status = 200
): WriteAnswer {
  console.error(`[pulls] gh ${action} refused before sending: ${reason}`);
  return {
    status,
    body: {
      state: "refused",
      action,
      reason,
      line: writeLine(action, { state: "refused", reason }, base),
      sent: false,
    },
  };
}

/** The repository as this server knows it, or null */
function knownSlug(
  repo: string,
  known: ReadonlyMap<string, string>
): string | null {
  return known.get(slugKey(repo)) ?? null;
}

async function write(
  action: WriteAction,
  body: ApproveBody | MergeBody,
  known: ReadonlyMap<string, string>
): Promise<WriteAnswer> {
  const slug = knownSlug(body.repo, known);
  if (!slug)
    return {
      status: 404,
      body: { error: "Not one of your projects' repositories" },
    };
  const mem = memory();
  const gate = writeGate(mem, Date.now());
  if (gate)
    return refused(action, gate, body.base, gate === "busy" ? 409 : 429);
  // Taken at once, before any await: the next caller sees it
  mem.writing = true;
  try {
    return await guardedWrite(mem, action, body, slug);
  } finally {
    mem.writing = false;
  }
}

async function guardedWrite(
  mem: PullsMemory,
  action: WriteAction,
  body: ApproveBody | MergeBody,
  slug: string
): Promise<WriteAnswer> {
  const n = body.number;
  // Fresh: never the cache
  const r = await runGh(buildArgs.view(slug, n), GH_LIMITS.view);
  const json = r.ok ? safeJson(r.out) : undefined;
  const fresh = r.ok ? parseView(json, slug) : null;
  if (!fresh) return refused(action, "read_failed", body.base);
  const mismatch = freshMismatch(fresh, body, action);
  if (mismatch) return refused(action, mismatch, body.base);
  const base = exactBase(json, fresh);
  if (!base) return refused(action, "odd_base", body.base);

  let args: string[];
  let method: MergeBody["method"] | null = null;
  let deleteBranch = false;
  if (action === "approve") {
    const me = await viewer(mem);
    if (sameLogin(me.login, fresh.pull.author))
      return refused(action, "own_pull", base);
    // A second tab, or a second press after done: one approval per commit
    if (approvedFromHere(writeRecords(slug, n), body.head))
      return refused(action, "already_approved", base);
    args = buildWriteArgs.approve(slug, n, body.head);
  } else {
    const m = body as MergeBody;
    const s = await runGh(buildArgs.repo(slug, base), GH_LIMITS.repo);
    const settings = s.ok ? parseRepoSettings(safeJson(s.out)) : null;
    if (!settings) return refused(action, "repo_unread", base);
    const allowed = mergeAllowed(
      settings,
      m.method,
      m.deleteBranch,
      fresh.pull.cross
    );
    if ("refusal" in allowed) return refused(action, allowed.refusal, base);
    method = m.method;
    deleteBranch = allowed.deleteBranch;
    // The commit pinned is the one the page showed, just proven to be the head
    args = buildWriteArgs.merge(slug, n, body.head, method, deleteBranch);
  }

  const now = Date.now();
  mem.writeTimes = [
    ...mem.writeTimes.filter((t) => now - t < WRITE_WINDOW_MS),
    now,
  ];
  const w = await runGhWrite(args, WRITE_LIMITS[action]);
  if (w.ok) {
    const record: WriteRecord = {
      action,
      at: Date.now(),
      sha: body.head,
      method,
      deletedBranch: deleteBranch,
    };
    addWriteRecord(slug, n, record);
    dropAfterWrite(slug, n);
    console.log(`[pulls] gh ${action}: ok`);
    return {
      status: 200,
      body: {
        state: "done",
        action,
        line: doneLine(action, n, base, method, deleteBranch),
        record,
      },
    };
  }
  // The outcome of a timeout is unknown: read it all again
  if (w.problem === "timeout") dropAfterWrite(slug, n);
  console.error(
    `[pulls] gh ${action}: ${w.problem}${w.http ? ` (HTTP ${w.http})` : ""}`
  );
  return {
    status: 200,
    body: {
      state: "failed",
      action,
      reason: w.problem,
      line: writeLine(action, { state: "failed", reason: w.problem }, base),
      sent: true,
    },
  };
}

/** The approve route, after the guard and the body check */
export function approvePull(
  body: ApproveBody,
  known: ReadonlyMap<string, string>
): Promise<WriteAnswer> {
  return write("approve", body, known);
}

/** The merge route, after the guard and the body check */
export function mergePull(
  body: MergeBody,
  known: ReadonlyMap<string, string>
): Promise<WriteAnswer> {
  return write("merge", body, known);
}
