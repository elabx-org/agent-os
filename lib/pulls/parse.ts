/**
 * Turns what gh printed into the few fields the page needs. Everything is
 * someone else's text: each field is type-checked, cleaned of controls and
 * bidi marks, and capped; a bad entry is dropped, never thrown. Emails and
 * names in commits are never kept. Pure.
 */

import { cleanLine } from "../runs/draft";
import {
  CAPS,
  COUNTS,
  LOGIN,
  PR_NUMBER_MAX,
  SHA,
  slugKey,
  type CheckState,
  type MergeFacts,
  type MergeMethod,
  type PullCheck,
  type PullChecks,
  type PullItem,
  type PullThread,
} from "./types";
import { markHidden, stripHidden } from "./text";

// Controls and bidi marks, as lib/runs/draft.ts strips them, but keeping
// tabs and new lines (stripHidden takes the other invisible characters)
const BLOCK_CONTROLS =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** One line of someone else's text: controls and hidden characters gone, capped */
export const clean1 = (value: unknown, max: number): string =>
  typeof value === "string"
    ? cleanLine(stripHidden(value.slice(0, max * 4)), max).trim()
    : "";

/** A block of someone else's text: lines kept, controls and HTML comments gone, capped */
export function cleanBlock(
  value: unknown,
  max: number,
  opts: { dropComments?: boolean } = {}
): { text: string; cut: boolean } {
  if (typeof value !== "string") return { text: "", cut: false };
  // Work on a bounded piece: nothing past this can be shown anyway
  let s = value.length > max * 4 ? value.slice(0, max * 4) : value;
  s = s.replace(/\r\n?/g, "\n");
  if (opts.dropComments) s = s.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  s = stripHidden(s.replace(BLOCK_CONTROLS, "")).trim();
  if (s.length > max) return { text: `${s.slice(0, max - 1)}…`, cut: true };
  return { text: s, cut: value.length > max * 4 };
}

/** ms from an ISO time; null when missing or GitHub's "0001-01-01" */
export function parseTime(value: unknown): number | null {
  if (typeof value !== "string" || value.length > 40) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) && t > 0 ? t : null;
}

export function cleanLogin(value: unknown): string {
  return typeof value === "string" && LOGIN.test(value) ? value : "someone";
}

const loginOf = (value: unknown): string =>
  cleanLogin(isObject(value) ? value.login : undefined);

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

const asArray = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

const count = (value: unknown): number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0
    ? Math.min(value, 1e9)
    : 0;

/** A GitHub link for this repository, or null: no other host, scheme or path */
export function cleanUrl(value: unknown, slug: string): string | null {
  if (typeof value !== "string" || value.length > 500) return null;
  const prefix = "https://github.com/";
  if (!value.startsWith(prefix)) return null;
  const rest = value.slice(prefix.length);
  const parts = rest.split("/");
  if (parts.length < 3 || slugKey(`${parts[0]}/${parts[1]}`) !== slugKey(slug))
    return null;
  const tail = parts.slice(2).join("/");
  return /^(?:pull\/\d{1,9}|actions\/runs\/\d{1,20}(?:\/job\/\d{1,20})?|runs\/\d{1,20})(?:\?[^\s"<>'`\\]*)?$/.test(
    tail
  )
    ? value
    : null;
}

/** Parse JSON text without throwing */
export function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// Check states, as lib/pr.ts reads a statusCheckRollup (copied, not imported)
const FAILED = new Set([
  "FAILURE",
  "ERROR",
  "CANCELLED",
  "TIMED_OUT",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
]);
const RUNNING = new Set([
  "QUEUED",
  "IN_PROGRESS",
  "PENDING",
  "WAITING",
  "REQUESTED",
  "EXPECTED",
]);

const upper = (value: unknown) =>
  typeof value === "string" ? value.toUpperCase() : "";

/** One check's state, from a rollup entry or a REST check run */
export function checkState(entry: unknown): CheckState {
  if (!isObject(entry)) return "neutral";
  if (entry.__typename === "StatusContext" || "context" in entry) {
    const state = upper(entry.state);
    if (state === "FAILURE" || state === "ERROR") return "failed";
    if (state === "PENDING" || state === "EXPECTED") return "running";
    if (state === "SUCCESS") return "passed";
    return "neutral";
  }
  const conclusion = upper(entry.conclusion);
  const status = upper(entry.status);
  if (FAILED.has(conclusion)) return "failed";
  if (status !== "COMPLETED" || RUNNING.has(status)) return "running";
  if (conclusion === "SUCCESS") return "passed";
  if (conclusion === "SKIPPED") return "skipped";
  return "neutral";
}

export function summarize(states: CheckState[]): PullChecks {
  const out: PullChecks = { total: 0, failed: 0, running: 0, passed: 0 };
  for (const s of states) {
    out.total++;
    if (s === "failed") out.failed++;
    else if (s === "running") out.running++;
    else if (s === "passed") out.passed++;
  }
  return out;
}

/** GitHub's checks on a pull request's head, from its statusCheckRollup */
export function rollupChecks(rollup: unknown, slug: string): PullCheck[] {
  const out: PullCheck[] = [];
  for (const e of asArray(rollup)) {
    if (!isObject(e) || out.length >= COUNTS.checks) continue;
    const status = e.__typename === "StatusContext" || "context" in e;
    const name = clean1(status ? e.context : e.name, CAPS.checkName);
    if (!name) continue;
    out.push({
      name,
      workflow: status ? null : clean1(e.workflowName, CAPS.workflow) || null,
      kind: status ? "status" : "run",
      state: checkState(e),
      startedAt: parseTime(e.startedAt),
      completedAt: status ? null : parseTime(e.completedAt),
      description: status
        ? clean1(e.description, CAPS.description) || null
        : null,
      url: cleanUrl(status ? e.targetUrl : e.detailsUrl, slug),
    });
  }
  return out;
}

const REVIEW = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes_requested",
  REVIEW_REQUIRED: "review_required",
} as const;

/** A pull request as the list gives it, before AgentOS matches it */
export type ParsedPull = Omit<
  PullItem,
  "reviewRequested" | "mine" | "mineWhy" | "chat"
> & {
  /** Logins whose review is requested (teams left out) */
  requestedUsers: string[];
};

function validNumber(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= PR_NUMBER_MAX
  );
}

export function parsePull(e: unknown, slug: string): ParsedPull | null {
  if (!isObject(e) || !validNumber(e.number)) return null;
  const head =
    typeof e.headRefOid === "string" ? e.headRefOid.toLowerCase() : "";
  const branch = clean1(e.headRefName, CAPS.branch);
  if (!SHA.test(head) || !branch) return null;
  const requested: string[] = [];
  for (const r of asArray(e.reviewRequests)) {
    if (
      isObject(r) &&
      (r.__typename === "User" || (r.__typename === undefined && r.login)) &&
      typeof r.login === "string" &&
      LOGIN.test(r.login)
    )
      requested.push(r.login);
  }
  const checks = rollupChecks(e.statusCheckRollup, slug);
  const decision = upper(e.reviewDecision);
  const url = cleanUrl(e.url, slug);
  return {
    repo: slug,
    number: e.number,
    title: clean1(e.title, CAPS.title) || "(no title)",
    url: url && /\/pull\/\d+$/.test(url) ? url : null,
    author: loginOf(e.author),
    isDraft: e.isDraft === true,
    branch,
    base: clean1(e.baseRefName, CAPS.branch) || "main",
    headSha: head,
    cross: e.isCrossRepository !== false,
    createdAt: parseTime(e.createdAt) ?? 0,
    updatedAt: parseTime(e.updatedAt) ?? parseTime(e.createdAt) ?? 0,
    review: decision in REVIEW ? REVIEW[decision as keyof typeof REVIEW] : null,
    checks: summarize(checks.map((c) => c.state)),
    requestedUsers: requested,
  };
}

/** `gh pr list --json` → pull requests, at most 50, bad ones dropped */
export function parseList(json: unknown, slug: string): ParsedPull[] {
  const out: ParsedPull[] = [];
  for (const e of asArray(json)) {
    if (out.length >= COUNTS.perRepo) break;
    const p = parsePull(e, slug);
    if (p && !out.some((o) => o.number === p.number)) out.push(p);
  }
  return out;
}

export function parseViewer(json: unknown): string | null {
  return isObject(json) &&
    typeof json.login === "string" &&
    LOGIN.test(json.login)
    ? json.login
    : null;
}

export interface ParsedView {
  pull: ParsedPull;
  state: string;
  body: string;
  bodyCut: boolean;
  additions: number;
  deletions: number;
  changedFiles: number;
  files: { path: string; additions: number; deletions: number }[];
  filesLeftOut: number;
  commits: { sha: string; headline: string; author: string; at: number }[];
  commitsLeftOut: number;
  checks: PullCheck[];
  mergeable: string;
  mergeStateStatus: string;
}

/** `gh pr view --json` → one pull request in full */
export function parseView(json: unknown, slug: string): ParsedView | null {
  const pull = parsePull(json, slug);
  if (!pull || !isObject(json)) return null;
  const body = cleanBlock(json.body, CAPS.body, { dropComments: true });
  const rawFiles = asArray(json.files);
  const files: ParsedView["files"] = [];
  for (const f of rawFiles) {
    if (files.length >= COUNTS.files) break;
    if (!isObject(f)) continue;
    const p = clean1(f.path, CAPS.path);
    if (!p) continue;
    files.push({
      path: p,
      additions: count(f.additions),
      deletions: count(f.deletions),
    });
  }
  const rawCommits = asArray(json.commits);
  const commits: ParsedView["commits"] = [];
  // gh lists commits oldest first; the newest 100 are kept, newest first
  for (let k = rawCommits.length - 1; k >= 0; k--) {
    if (commits.length >= COUNTS.commits) break;
    const c = rawCommits[k];
    if (!isObject(c)) continue;
    const oid = typeof c.oid === "string" ? c.oid.toLowerCase() : "";
    if (!SHA.test(oid)) continue;
    const authors = asArray(c.authors);
    // Only a GitHub login: commit names and emails are never kept
    const login = authors
      .map((a) => (isObject(a) ? a.login : null))
      .find((l): l is string => typeof l === "string" && LOGIN.test(l));
    commits.push({
      sha: oid,
      headline: clean1(c.messageHeadline, CAPS.commit) || "(no message)",
      author: login ?? "someone",
      at: parseTime(c.committedDate) ?? parseTime(c.authoredDate) ?? 0,
    });
  }
  const changedFiles = Math.max(count(json.changedFiles), files.length);
  return {
    pull,
    state: upper(json.state),
    body: body.text,
    bodyCut: body.cut,
    additions: count(json.additions),
    deletions: count(json.deletions),
    changedFiles,
    files,
    filesLeftOut: Math.max(0, changedFiles - files.length),
    commits,
    commitsLeftOut: Math.max(0, rawCommits.length - commits.length),
    checks: rollupChecks(json.statusCheckRollup, slug),
    mergeable: upper(json.mergeable),
    mergeStateStatus: upper(json.mergeStateStatus),
  };
}

/** The GraphQL reviewThreads answer → threads, at most 100 */
export function parseThreads(
  json: unknown
): { threads: PullThread[]; total: number; open: number } | null {
  const rt =
    isObject(json) &&
    isObject(json.data) &&
    isObject(json.data.repository) &&
    isObject(json.data.repository.pullRequest) &&
    isObject(json.data.repository.pullRequest.reviewThreads)
      ? json.data.repository.pullRequest.reviewThreads
      : null;
  if (!rt) return null;
  const threads: PullThread[] = [];
  for (const t of asArray(rt.nodes)) {
    if (threads.length >= COUNTS.threads) break;
    if (!isObject(t)) continue;
    const id = typeof t.id === "string" ? clean1(t.id, 100) : "";
    const p = clean1(t.path, CAPS.path);
    if (!id || !p) continue;
    const line = (v: unknown) => (validNumber(v) ? v : null);
    const cs = isObject(t.comments) ? t.comments : {};
    const comments: PullThread["comments"] = [];
    let hunk: string[] = [];
    for (const c of asArray(cs.nodes)) {
      if (comments.length >= COUNTS.commentsPerThread) break;
      if (!isObject(c)) continue;
      if (!hunk.length && typeof c.diffHunk === "string") {
        hunk = cleanBlock(c.diffHunk, 4000)
          .text.split("\n")
          .slice(-CAPS.hunkLines)
          .map((l) => clean1(l, CAPS.logLine));
      }
      comments.push({
        author: loginOf(c.author),
        body: cleanBlock(c.body, CAPS.comment, { dropComments: true }).text,
        at: parseTime(c.createdAt) ?? 0,
      });
    }
    const totalComments = Math.max(count(cs.totalCount), comments.length);
    threads.push({
      id,
      path: p,
      line: line(t.line) ?? line(t.originalLine),
      startLine: line(t.startLine),
      side: t.diffSide === "LEFT" ? "old" : "new",
      resolved: t.isResolved === true,
      outdated: t.isOutdated === true,
      hunk,
      comments,
      moreComments: totalComments - comments.length,
    });
  }
  const total = Math.max(count(rt.totalCount), threads.length);
  return { threads, total, open: threads.filter((t) => !t.resolved).length };
}

/**
 * A diff cut to whole files: at most 1,000,000 characters, 20,000 lines and
 * 200 files (a first file bigger than that on its own shows its first lines). Hidden characters (direction marks and the like) are shown as
 * their codes, because there they change how the code reads; hidden counts
 * them.
 */
export function trimDiff(
  text: string,
  cut: boolean
): {
  text: string;
  cut: boolean;
  files: number;
  shownFiles: number;
  hidden: number;
} {
  const marked = markHidden(text.replace(/\r\n/g, "\n"));
  const clean = marked.text;
  const starts: number[] = [];
  const re = /^diff --git /gm;
  for (let m = re.exec(clean); m; m = re.exec(clean)) starts.push(m.index);
  if (!starts.length)
    return { text: "", cut, files: 0, shownFiles: 0, hidden: 0 };
  // A file cut off by the byte cap isn't shown half
  const ends = [...starts.slice(1), clean.length];
  let blocks = starts.map((s, i) => [s, ends[i]] as const);
  if (cut) blocks = blocks.slice(0, -1);
  let shown = 0;
  let lines = 0;
  let end = starts[0];
  let partial = false;
  for (const [s, e] of blocks) {
    if (shown >= COUNTS.diffFiles || e - starts[0] > COUNTS.diffChars) break;
    let n = 0;
    for (let k = clean.indexOf("\n", s); k !== -1 && k < e; )
      (n++, (k = clean.indexOf("\n", k + 1)));
    if (lines + n > COUNTS.diffLines) break;
    lines += n;
    shown++;
    end = e;
  }
  if (shown === 0) {
    // One file too big on its own, or the only one and cut off by the
    // byte cap: its first lines, cut at a line
    let k = starts[0];
    for (let n = 0; n < COUNTS.diffLines; n++) {
      const next = clean.indexOf("\n", k);
      if (next === -1 || next + 1 - starts[0] > COUNTS.diffChars) break;
      k = next + 1;
    }
    if (k > starts[0]) {
      shown = 1;
      end = k;
      partial = true;
    }
  }
  const out = clean.slice(starts[0], end);
  return {
    text: out,
    cut: cut || partial || shown < starts.length,
    files: starts.length,
    shownFiles: shown,
    hidden: marked.count && (out.match(/\[U\+[0-9A-F]{4,6}\]/g) ?? []).length,
  };
}

export interface ParsedCheckRun {
  id: string;
  name: string;
  state: CheckState;
  actions: boolean;
  url: string | null;
  title: string | null;
  summary: string | null;
  startedAt: number | null;
  completedAt: number | null;
}

/** The REST check-runs answer for one commit */
export function parseCheckRuns(json: unknown, slug: string): ParsedCheckRun[] {
  const runs = isObject(json) ? asArray(json.check_runs) : [];
  const out: ParsedCheckRun[] = [];
  for (const r of runs) {
    if (out.length >= COUNTS.checks) break;
    if (!isObject(r)) continue;
    const id =
      typeof r.id === "number" && Number.isInteger(r.id) && r.id > 0
        ? String(r.id)
        : "";
    const name = clean1(r.name, CAPS.checkName);
    if (!/^[0-9]{1,20}$/.test(id) || !name) continue;
    const output = isObject(r.output) ? r.output : {};
    out.push({
      id,
      name,
      state: checkState(r),
      actions: isObject(r.app) && r.app.slug === "github-actions",
      url: cleanUrl(r.html_url, slug),
      title: clean1(output.title, CAPS.title) || null,
      summary: cleanBlock(output.summary, CAPS.summary).text || null,
      startedAt: parseTime(r.started_at),
      completedAt: parseTime(r.completed_at),
    });
  }
  return out;
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b[@-_]/g;
const STAMP = /^\uFEFF?\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z ?/;

/** An Actions log's last 60 lines: colours, times and group markers gone */
export function logTail(text: string): string[] {
  const out: string[] = [];
  const lines = text.split(/\r?\n/);
  for (let k = lines.length - 1; k >= 0 && out.length < COUNTS.logLines; k--) {
    let l = lines[k].replace(ANSI, "").replace(STAMP, "");
    l = l.replace(/^##\[(?:group|endgroup)\]/, "");
    const c = cleanLine(
      stripHidden(l.slice(0, CAPS.logLine * 4)),
      CAPS.logLine
    );
    if (c.trim()) out.unshift(c);
  }
  return out;
}

export type RepoSettings = Omit<MergeFacts, "canDelete">;

/**
 * The repository read before a merge: the allowed methods (in squash,
 * merge, rebase order, only those GitHub says true), whether it deletes
 * branches itself, a merge queue on the base, and what the signed-in user
 * may do. Null when the shape is wrong.
 */
export function parseRepoSettings(json: unknown): RepoSettings | null {
  const repo =
    isObject(json) && isObject(json.data) && isObject(json.data.repository)
      ? json.data.repository
      : null;
  if (!repo) return null;
  const flags: [MergeMethod, unknown][] = [
    ["squash", repo.squashMergeAllowed],
    ["merge", repo.mergeCommitAllowed],
    ["rebase", repo.rebaseMergeAllowed],
  ];
  if (flags.some(([, v]) => typeof v !== "boolean")) return null;
  if (typeof repo.deleteBranchOnMerge !== "boolean") return null;
  if (repo.mergeQueue !== null && !isObject(repo.mergeQueue)) return null;
  const perm = upper(repo.viewerPermission);
  return {
    methods: flags.filter(([, v]) => v === true).map(([m]) => m),
    deleteOnMerge: repo.deleteBranchOnMerge,
    queue: repo.mergeQueue !== null,
    permission: ["ADMIN", "MAINTAIN", "WRITE"].includes(perm)
      ? "write"
      : ["READ", "TRIAGE"].includes(perm)
        ? "read"
        : "unknown",
  };
}

/** One GitHub Actions job: what "Why local and GitHub checks differ" compares */
export interface ParsedJob {
  name: string;
  /** The commit it ran, 40 lowercase hex, or null */
  headSha: string | null;
  /** The runner labels it asked for ("ubuntu-latest", "self-hosted", "ARM64") */
  labels: string[];
  state: CheckState;
  steps: { name: string; state: CheckState }[];
}

/** `gh api repos/<slug>/actions/jobs/<id>` → the job, or null */
export function parseJob(json: unknown): ParsedJob | null {
  if (!isObject(json)) return null;
  const name = clean1(json.name, CAPS.checkName);
  if (!name) return null;
  const sha = typeof json.head_sha === "string" ? json.head_sha : "";
  const labels: string[] = [];
  for (const l of asArray(json.labels)) {
    const label = clean1(l, 100);
    if (label && labels.length < 20) labels.push(label);
  }
  const steps: ParsedJob["steps"] = [];
  for (const s of asArray(json.steps)) {
    if (steps.length >= 100) break;
    if (!isObject(s)) continue;
    const stepName = clean1(s.name, CAPS.checkName);
    if (stepName) steps.push({ name: stepName, state: checkState(s) });
  }
  return {
    name,
    headSha: SHA.test(sha) ? sha : null,
    labels,
    state: checkState(json),
    steps,
  };
}
