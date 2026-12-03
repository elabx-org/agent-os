/**
 * What a pull request route was asked, checked: a repository that is one
 * of this server's projects', a pull request number, a check's name.
 * Unknown keys are ignored. Pure.
 */

import { isRepoSlug, PR_NUMBER_MAX, slugKey } from "./types";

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
