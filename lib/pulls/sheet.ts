/**
 * The confirm sheet for approve and merge, built only from a fresh read of
 * GitHub (never the list, the cache or anything a chat wrote): the pull
 * request, its review threads, the signed-in user and, for a merge, what
 * the repository allows. Text from GitHub is clipped, and hidden
 * characters arrive as codes ("[U+202E]"). Server only, hub only.
 */

import { cleanLine } from "../runs/draft";
import { memory, writeRecords } from "./cache";
import { writeSignIn } from "./guard";
import { buildArgs, GH_LIMITS, runGh } from "./gh";
import {
  parseList,
  parseRepoSettings,
  parseThreads,
  parseView,
  safeJson,
  type ParsedView,
  type RepoSettings,
} from "./parse";
import { viewer } from "./server";
import { isBranchName } from "./slug";
import { mergeWait, type MergeWait } from "./stacks";
import { markHidden } from "./text";
import {
  CAPS,
  slugKey,
  type MergeFacts,
  type PullSheet,
  type PullSheetResponse,
  type WriteAction,
} from "./types";
import { stopLine } from "./words";
import { approvedFromHere, hasConflicts, sheetStop } from "./write-rules";

/** Someone else's one line, with hidden characters shown as codes */
export function sheetText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return cleanLine(markHidden(value.slice(0, max * 4)).text, max).trim();
}

/**
 * The base branch exactly as GitHub spelled it, when it is a name AgentOS
 * passes on and nothing was cleaned out of it; else null
 */
export function exactBase(json: unknown, view: ParsedView): string | null {
  const raw =
    json && typeof json === "object" && !Array.isArray(json)
      ? (json as Record<string, unknown>).baseRefName
      : undefined;
  return isBranchName(raw) && raw === view.pull.base ? raw : null;
}

/**
 * The open pull request this one goes into, from a fresh read of the
 * repository's open list (never the list's cache). Null when there is none,
 * and when the list can't be read: GitHub itself allows the merge, so an
 * unread list doesn't stop it
 */
export async function freshWait(
  slug: string,
  pull: ParsedView["pull"]
): Promise<MergeWait | null> {
  const r = await runGh(buildArgs.list(slug), GH_LIMITS.list);
  if (!r.ok) return null;
  return mergeWait(parseList(safeJson(r.out), slug), pull);
}

const NO_FACTS: MergeFacts = {
  methods: [],
  deleteOnMerge: false,
  canDelete: false,
  queue: false,
  permission: "unknown",
};

/** GET /api/pulls/sheet: what the owner is about to approve or merge, now */
export function prepareSheet(
  slug: string,
  n: number,
  action: WriteAction,
  source: PullSheet["source"]
): Promise<PullSheetResponse> {
  const mem = memory();
  return mem.inflight.run(
    `sheet:${action}:${slugKey(slug)}#${n}`,
    async (): Promise<PullSheetResponse> => {
      const [r, t, me] = await Promise.all([
        runGh(buildArgs.view(slug, n), GH_LIMITS.view),
        runGh(buildArgs.threads(slug, n), GH_LIMITS.threads),
        viewer(mem),
      ]);
      if (!r.ok) return { state: r.problem };
      const json = safeJson(r.out);
      const v = parseView(json, slug);
      if (!v || !json || typeof json !== "object") return { state: "failed" };
      const raw = json as Record<string, unknown>;
      const threads = t.ok ? parseThreads(safeJson(t.out)) : null;
      const base = exactBase(json, v);
      let settings: RepoSettings | null = null;
      let waits: MergeWait | null = null;
      if (action === "merge") {
        const [s, w] = await Promise.all([
          base ? runGh(buildArgs.repo(slug, base), GH_LIMITS.repo) : null,
          freshWait(slug, v.pull),
        ]);
        settings = s?.ok ? parseRepoSettings(safeJson(s.out)) : null;
        waits = w;
      }
      const shownBase = sheetText(raw.baseRefName, CAPS.branch) || v.pull.base;
      const open = v.state === "OPEN";
      const reason =
        sheetStop({
          action,
          open,
          isDraft: v.pull.isDraft,
          author: v.pull.author,
          viewer: me.login,
          conflicts: hasConflicts(v),
          base: base ?? "",
          settings,
          signIn: writeSignIn(),
          approvedHere: approvedFromHere(writeRecords(slug, n), v.pull.headSha),
          waits,
        }) ?? (base ? null : "odd_base");
      const commits = v.commits.length + v.commitsLeftOut;
      return {
        state: "ok",
        action,
        repo: slug,
        number: n,
        title: sheetText(raw.title, CAPS.title) || "(no title)",
        url: v.pull.url,
        branch: sheetText(raw.headRefName, CAPS.branch) || v.pull.branch,
        base: shownBase,
        headSha: v.pull.headSha,
        commits,
        commitsMore: commits >= 100,
        changedFiles: v.changedFiles,
        additions: v.additions,
        deletions: v.deletions,
        author: v.pull.author,
        viewer: me.login,
        cross: v.pull.cross,
        isDraft: v.pull.isDraft,
        open,
        checks: v.pull.checks,
        failing: v.checks
          .filter((c) => c.state === "failed")
          .map((c) => c.name)
          .slice(0, 5),
        threadsOpen: threads ? threads.open : null,
        mergeable: hasConflicts(v)
          ? "conflicts"
          : v.mergeable === "MERGEABLE"
            ? "yes"
            : "unknown",
        review: v.pull.review,
        rule: v.mergeStateStatus === "BLOCKED",
        behind: v.mergeStateStatus === "BEHIND",
        source,
        merge:
          action === "merge"
            ? settings
              ? {
                  ...settings,
                  canDelete: !v.pull.cross && !settings.deleteOnMerge,
                }
              : NO_FACTS
            : null,
        ...(action === "merge" ? { waits } : {}),
        stop: reason
          ? { reason, line: stopLine(action, reason, shownBase, waits) }
          : null,
        readAt: Date.now(),
      };
    }
  );
}
