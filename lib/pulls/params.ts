/**
 * What a pull request route was asked, checked: a repository that is one
 * of this server's projects', a pull request number, a check's name.
 * Unknown keys are ignored. Pure.
 */

import { isBranchName } from "./slug";
import {
  isRepoSlug,
  MERGE_METHODS,
  PR_NUMBER_MAX,
  SHA,
  slugKey,
  THREAD_ACTIONS,
  THREAD_ID,
  type ApproveBody,
  type MergeBody,
  type MergeMethod,
  type RunChecksBody,
  type ThreadAction,
  type ThreadBody,
} from "./types";

export type ParamError = { status: 400 | 404; error: string };

const bad = (error: string): ParamError => ({ status: 400, error });

/** repo and number; `known` maps a lowercase slug to its spelling */
export function readRepoNumber(
  params: URLSearchParams,
  known: ReadonlyMap<string, string>
): { slug: string; n: number } | ParamError {
  const repo = params.get("repo");
  const number = params.get("number");
  if (!repo || repo.length > 200 || !isRepoSlug(repo))
    return bad("Not a repository");
  if (!number || !/^[1-9][0-9]{0,8}$/.test(number))
    return bad("Not a pull request number");
  const n = Number(number);
  if (n > PR_NUMBER_MAX) return bad("Not a pull request number");
  const slug = known.get(slugKey(repo));
  if (!slug)
    return { status: 404, error: "Not one of your projects' repositories" };
  return { slug, n };
}

/** A check's name: 1 to 200 characters */
export function readCheckName(params: URLSearchParams): string | ParamError {
  const name = params.get("name");
  if (!name || name.length > 200) return bad("Not a check");
  return name;
}

export function isParamError(value: unknown): value is ParamError {
  return (
    !!value &&
    typeof value === "object" &&
    "status" in value &&
    "error" in value
  );
}

// The bodies of the approve and merge routes: exactly these keys

const APPROVE_KEYS = ["repo", "number", "head", "base"] as const;
const MERGE_KEYS = [
  ...APPROVE_KEYS,
  "method",
  "deleteBranch",
  "fork",
  "failing",
] as const;

function readCommon(
  v: unknown,
  keys: readonly string[]
): Record<string, unknown> | ParamError {
  if (!v || typeof v !== "object" || Array.isArray(v)) return bad("Not JSON");
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(o))
    if (!keys.includes(k)) return bad("Unexpected field");
  for (const k of keys) if (!(k in o)) return bad("Missing field");
  if (!isRepoSlug(o.repo)) return bad("Not a repository");
  if (
    typeof o.number !== "number" ||
    !Number.isInteger(o.number) ||
    o.number < 1 ||
    o.number > PR_NUMBER_MAX
  )
    return bad("Not a pull request number");
  if (typeof o.head !== "string" || !SHA.test(o.head))
    return bad("Not a commit");
  if (!isBranchName(o.base)) return bad("Not a branch");
  return o;
}

/** An approve body, strictly; anything else is a 400 */
export function readApproveBody(v: unknown): ApproveBody | ParamError {
  const o = readCommon(v, APPROVE_KEYS);
  if (isParamError(o)) return o;
  return {
    repo: o.repo as string,
    number: o.number as number,
    head: o.head as string,
    base: o.base as string,
  };
}

const AUTOFIX_KEYS = ["repo", "number", "on"] as const;

/** POST /api/pulls/autofix: exactly repo, number and on */
export function readAutofixBody(
  v: unknown
): { repo: string; number: number; on: boolean } | ParamError {
  if (!v || typeof v !== "object" || Array.isArray(v)) return bad("Not JSON");
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(o))
    if (!(AUTOFIX_KEYS as readonly string[]).includes(k))
      return bad("Unexpected field");
  for (const k of AUTOFIX_KEYS) if (!(k in o)) return bad("Missing field");
  if (!isRepoSlug(o.repo)) return bad("Not a repository");
  if (
    typeof o.number !== "number" ||
    !Number.isInteger(o.number) ||
    o.number < 1 ||
    o.number > PR_NUMBER_MAX
  )
    return bad("Not a pull request number");
  if (typeof o.on !== "boolean") return bad("Not a choice");
  return { repo: o.repo, number: o.number, on: o.on };
}

/** A merge body, strictly; anything else is a 400 */
export function readMergeBody(v: unknown): MergeBody | ParamError {
  const o = readCommon(v, MERGE_KEYS);
  if (isParamError(o)) return o;
  if (!MERGE_METHODS.includes(o.method as MergeMethod))
    return bad("Not a merge method");
  if (typeof o.deleteBranch !== "boolean" || typeof o.fork !== "boolean")
    return bad("Not a choice");
  if (
    typeof o.failing !== "number" ||
    !Number.isInteger(o.failing) ||
    o.failing < 0 ||
    o.failing > 1000
  )
    return bad("Not a count");
  if (o.deleteBranch && o.fork)
    return bad("A fork's branch can't be deleted from here");
  return {
    repo: o.repo as string,
    number: o.number as number,
    head: o.head as string,
    base: o.base as string,
    method: o.method as MergeMethod,
    deleteBranch: o.deleteBranch,
    fork: o.fork,
    failing: o.failing,
  };
}

const validNumber = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= PR_NUMBER_MAX;

function strict(
  v: unknown,
  keys: readonly string[]
): Record<string, unknown> | ParamError {
  if (!v || typeof v !== "object" || Array.isArray(v)) return bad("Not JSON");
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(o))
    if (!keys.includes(k)) return bad("Unexpected field");
  for (const k of keys) if (!(k in o)) return bad("Missing field");
  if (!isRepoSlug(o.repo)) return bad("Not a repository");
  if (!validNumber(o.number)) return bad("Not a pull request number");
  return o;
}

const THREAD_KEYS = [
  "repo",
  "number",
  "thread",
  "path",
  "action",
  "text",
] as const;

/**
 * POST /api/pulls/thread: exactly these keys. A reply's text is a string
 * (checked further by the route: empty, too long, hidden characters);
 * resolve and reopen carry null
 */
export function readThreadBody(v: unknown): ThreadBody | ParamError {
  const o = strict(v, THREAD_KEYS);
  if (isParamError(o)) return o;
  if (typeof o.thread !== "string" || !THREAD_ID.test(o.thread))
    return bad("Not a review thread");
  if (typeof o.path !== "string" || !o.path || o.path.length > 1000)
    return bad("Not a file");
  if (!THREAD_ACTIONS.includes(o.action as ThreadAction))
    return bad("Not a thread action");
  const action = o.action as ThreadAction;
  if (action === "reply" ? typeof o.text !== "string" : o.text !== null)
    return bad("Not a reply");
  return {
    repo: o.repo as string,
    number: o.number as number,
    thread: o.thread,
    path: o.path,
    action,
    text: action === "reply" ? (o.text as string) : null,
  };
}

const RUN_CHECKS_KEYS = [
  "repo",
  "number",
  "head",
  "project",
  "file",
  "hash",
] as const;

/** POST /api/pulls/run-checks: exactly these keys */
export function readRunChecksBody(v: unknown): RunChecksBody | ParamError {
  const o = strict(v, RUN_CHECKS_KEYS);
  if (isParamError(o)) return o;
  if (typeof o.head !== "string" || !SHA.test(o.head))
    return bad("Not a commit");
  if (typeof o.project !== "string" || !/^[\w-]{1,100}$/.test(o.project))
    return bad("Not a project");
  if (typeof o.file !== "string" || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(o.file))
    return bad("Not a pipeline");
  if (typeof o.hash !== "string" || !/^[0-9a-f]{64}$/.test(o.hash))
    return bad("Not a pipeline version");
  return {
    repo: o.repo as string,
    number: o.number as number,
    head: o.head,
    project: o.project,
    file: o.file,
    hash: o.hash,
  };
}
