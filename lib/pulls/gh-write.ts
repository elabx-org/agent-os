/**
 * The only things AgentOS ever writes to GitHub: an approving review
 * pinned to one commit, a merge that GitHub refuses if the head moved, and
 * on a review thread a reply, resolve or reopen. Each is one fixed gh
 * argument list built here and matched byte for byte by
 * assertWriteAllowed, an allowlist kept apart from the read one in gh.ts:
 * a read shape can never pass here, and a write shape never passes there.
 * Pure apart from types.
 *
 * Approve: the REST reviews call with commit_id and event APPROVE (gh pr
 * review can't name a commit). Merge: gh pr merge with --match-head-commit;
 * never --auto, never --admin, --delete-branch only when the owner ticked it.
 * Threads: one of three fixed GraphQL mutations, every value a -f field
 * (a plain string to gh: never "@file", never a number), the reply's text
 * as one argument, never through a shell.
 */

import { replyProblem } from "./thread-rules";
import {
  isRepoSlug,
  MERGE_METHODS,
  PR_NUMBER_MAX,
  SHA,
  THREAD_ID,
  type MergeMethod,
  type WriteProblem,
} from "./types";

/** Reply in a review thread, as the signed-in user */
export const REPLY_MUTATION =
  "mutation($threadId:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$threadId,body:$body}){comment{id}}}";

/** Resolve a review thread */
export const RESOLVE_MUTATION =
  "mutation($threadId:ID!){resolveReviewThread(input:{threadId:$threadId}){thread{id isResolved}}}";

/** Reopen (unresolve) a review thread */
export const UNRESOLVE_MUTATION =
  "mutation($threadId:ID!){unresolveReviewThread(input:{threadId:$threadId}){thread{id isResolved}}}";

function checkThread(id: string): string {
  if (typeof id !== "string" || !THREAD_ID.test(id))
    throw new Error("pulls: not a review thread");
  return id;
}

const validNumber = (n: number) =>
  Number.isInteger(n) && n >= 1 && n <= PR_NUMBER_MAX;

function check(slug: string, n: number, sha: string): void {
  if (!isRepoSlug(slug)) throw new Error("pulls: not a repository");
  if (!validNumber(n)) throw new Error("pulls: not a pull request number");
  if (typeof sha !== "string" || !SHA.test(sha))
    throw new Error("pulls: not a commit");
}

/** The two write argument lists; nothing else builds one */
export const buildWriteArgs = {
  approve: (slug: string, n: number, sha: string): string[] => {
    check(slug, n, sha);
    return [
      "api",
      "--method",
      "POST",
      `repos/${slug}/pulls/${n}/reviews`,
      "-f",
      `commit_id=${sha}`,
      "-f",
      "event=APPROVE",
    ];
  },
  merge: (
    slug: string,
    n: number,
    sha: string,
    method: MergeMethod,
    deleteBranch: boolean
  ): string[] => {
    check(slug, n, sha);
    if (!MERGE_METHODS.includes(method))
      throw new Error("pulls: not a merge method");
    return [
      "pr",
      "merge",
      String(n),
      "-R",
      slug,
      `--${method}`,
      "--match-head-commit",
      sha,
      ...(deleteBranch === true ? ["--delete-branch"] : []),
    ];
  },
  reply: (thread: string, text: string): string[] => {
    if (replyProblem(text)) throw new Error("pulls: not a reply");
    return [
      "api",
      "graphql",
      "-f",
      `query=${REPLY_MUTATION}`,
      "-f",
      `threadId=${checkThread(thread)}`,
      "-f",
      `body=${text}`,
    ];
  },
  resolve: (thread: string): string[] => [
    "api",
    "graphql",
    "-f",
    `query=${RESOLVE_MUTATION}`,
    "-f",
    `threadId=${checkThread(thread)}`,
  ],
  unresolve: (thread: string): string[] => [
    "api",
    "graphql",
    "-f",
    `query=${UNRESOLVE_MUTATION}`,
    "-f",
    `threadId=${checkThread(thread)}`,
  ],
};

// Refused anywhere in a write list (belt and braces: the shapes leave no
// room for them)
const REFUSED = new Set([
  "--admin",
  "--auto",
  "--disable-auto",
  "-b",
  "--body",
  "-F",
  "--body-file",
  "-t",
  "--subject",
  "-A",
  "--author-email",
  "--input",
  "-H",
  "--header",
  "--hostname",
  "-X",
  "--jq",
  "-q",
  "--template",
  "--paginate",
  "-p",
  "--preview",
  "-i",
  "--include",
  "--web",
  "-w",
  "--verbose",
]);

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

const NUMBER_ARG = /^[1-9][0-9]{0,8}$/;
const REVIEWS_PATH = /^repos\/(.+)\/pulls\/([1-9]\d{0,8})\/reviews$/;

/**
 * Throws unless `args` is exactly one of the two write shapes, rebuilt from
 * its own fields. Runs inside the write runner (gh.ts) before anything starts, real or
 * recorded.
 */
export function assertWriteAllowed(args: readonly unknown[]): void {
  const refuse = (why: string): never => {
    throw new Error(`pulls: gh write refused (${why})`);
  };
  if (
    !Array.isArray(args) ||
    (args.length !== 6 && args.length !== 8 && args.length !== 9)
  )
    refuse("shape");
  // The reply's text, alone, may hold new lines (checked by replyProblem)
  const replyAt =
    args[0] === "api" &&
    args[1] === "graphql" &&
    args[3] === `query=${REPLY_MUTATION}`
      ? 7
      : -1;
  args.forEach((a, i) => {
    if (typeof a !== "string") refuse("type");
    const s = a as string;
    if (s.includes("\0")) refuse("control");
    if (i === replyAt) {
      if (!s.startsWith("body=") || replyProblem(s.slice(5))) refuse("control");
      return;
    }
    if (/[\r\n]/.test(s)) refuse("control");
    if (
      REFUSED.has(s) ||
      s.startsWith("--admin") ||
      s.startsWith("--auto") ||
      s.startsWith("--body") ||
      s.startsWith("--input") ||
      s.startsWith("--header") ||
      s.startsWith("--hostname") ||
      s.startsWith("--jq") ||
      s.startsWith("--template") ||
      s.startsWith("-X")
    )
      refuse("flag");
    if (s.startsWith("--method") && !(i === 1 && s === "--method"))
      refuse("method");
  });
  const a = args as string[];
  if (a[1] === "--method" && a[2] !== "POST") refuse("method");
  const ok = (() => {
    try {
      if (a[0] === "api" && a[1] === "--method") {
        if (a.length !== 8) return false;
        const m = REVIEWS_PATH.exec(a[3] ?? "");
        if (!m || !isRepoSlug(m[1])) return false;
        const sha = a[5]?.startsWith("commit_id=") ? a[5].slice(10) : "";
        return same(a, buildWriteArgs.approve(m[1], Number(m[2]), sha));
      }
      if (a[0] === "api" && a[1] === "graphql") {
        const id = a[5]?.startsWith("threadId=") ? a[5].slice(9) : "";
        if (a[3] === `query=${REPLY_MUTATION}`)
          return (
            a.length === 8 &&
            a[7]?.startsWith("body=") &&
            same(a, buildWriteArgs.reply(id, a[7].slice(5)))
          );
        if (a[3] === `query=${RESOLVE_MUTATION}`)
          return a.length === 6 && same(a, buildWriteArgs.resolve(id));
        if (a[3] === `query=${UNRESOLVE_MUTATION}`)
          return a.length === 6 && same(a, buildWriteArgs.unresolve(id));
        return false;
      }
      if (a[0] === "pr" && a[1] === "merge") {
        if (!NUMBER_ARG.test(a[2] ?? "")) return false;
        const method = (a[5] ?? "").replace(/^--/, "") as MergeMethod;
        if (!MERGE_METHODS.includes(method)) return false;
        return same(
          a,
          buildWriteArgs.merge(a[4], Number(a[2]), a[7], method, a.length === 9)
        );
      }
      return false;
    } catch {
      return false;
    }
  })();
  if (!ok) refuse("not a write shape");
}

/** Each write's limits: the output is cut at the cap, never failed on it */
export const WRITE_LIMITS = {
  approve: {
    timeoutMs: 30_000,
    capBytes: 64 * 1024,
    keep: "head",
    failOnOverflow: false,
  },
  merge: {
    timeoutMs: 60_000,
    capBytes: 64 * 1024,
    keep: "head",
    failOnOverflow: false,
  },
  thread: {
    timeoutMs: 30_000,
    capBytes: 64 * 1024,
    keep: "head",
    failOnOverflow: false,
  },
} as const;

export interface WriteFailure {
  spawnError?: { code?: string } | null;
  code?: number | null;
  stderr?: string;
  stdout?: string;
  timedOut?: boolean;
}

/**
 * Why GitHub didn't take a write, from how gh ended. gh's own words stay on
 * the server: only the kind comes back. Pure
 */
export function classifyWrite(f: WriteFailure): WriteProblem {
  if (f.spawnError?.code === "ENOENT") return "gh_missing";
  if (f.timedOut) return "timeout";
  const text = `${f.stderr ?? ""}\n${(f.stdout ?? "").slice(0, 4096)}`;
  if (
    f.code === 4 ||
    /gh auth login|not logged in|HTTP 401|bad credentials/i.test(text)
  )
    return "signed_out";
  if (/rate limit/i.test(text)) return "rate_limited";
  if (/approve your own pull request/i.test(text)) return "own_pull";
  if (
    /head branch was modified|expected head|does not match the expected|match-head-commit|not part of the pull request/i.test(
      text
    )
  )
    return "head_moved";
  if (/merge queue/i.test(text)) return "merge_queue";
  if (/still a draft|is a draft|draft pull request/i.test(text)) return "draft";
  if (/already merged|is closed|pull request is closed/i.test(text))
    return "not_open";
  if (
    /base branch policy|required status check|status checks? (?:is|are) expected|approving review is required|protected branch/i.test(
      text
    )
  )
    return "rules";
  if (/not mergeable|merge conflict/i.test(text)) return "not_mergeable";
  if (
    /does not have the correct permissions|must have (?:write|push|admin) access|Resource not accessible|HTTP 403|HTTP 404|Not Found/i.test(
      text
    )
  )
    return "no_permission";
  return "failed";
}
