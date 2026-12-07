/**
 * "Why local and GitHub checks differ": when a pull request's GitHub
 * checks and a run on AgentOS ended on the same head commit with different
 * results (one passed, one failed), a short plain note of the concrete
 * differences both sides report: the commit, the system and processor
 * (a machine against the runner labels the GitHub job asked for), tool
 * versions when both sides give them, steps only one side has, and which
 * step failed where. Nothing is guessed and no model is asked: what a side
 * doesn't report is left out. Pure and client-safe.
 */

import type { RunState } from "../runs/types";
import type { CheckState, LocalRun, PullCheck, PullLocal } from "./types";

export type OsName = "Linux" | "macOS" | "Windows";
export type ArchName = "x64" | "arm64";
export type StepResult = "passed" | "failed" | "skipped" | "other";

export interface SideStep {
  name: string;
  state: StepResult;
  /** The GitHub job it is in */
  group?: string;
}

/** What one side reports about its run */
export interface SideFacts {
  /** "GitHub" or the machine's name */
  name: string;
  result: "passed" | "failed";
  commit: string | null;
  os: OsName | null;
  arch: ArchName | null;
  /** Tool to version, only what this side itself reported */
  versions: Record<string, string> | null;
  /** null: this side doesn't report its steps */
  steps: SideStep[] | null;
}

export const NO_DIFFERENCE = "No difference found in what both sides report.";

/** GitHub's own bookkeeping steps, in every Actions job */
const RUNNER_STEPS = new Set(["set up job", "complete job"]);

const key = (name: string) => name.trim().toLowerCase();
const sha7 = (sha: string) => sha.slice(0, 7);
const quoted = (s: SideStep) =>
  s.group ? `“${s.name}” in ${s.group}` : `“${s.name}”`;

/** The system and processor the runner labels name outright */
export function runnerFacts(labels: readonly string[]): {
  os: OsName | null;
  arch: ArchName | null;
} {
  let os: OsName | null = null;
  let arch: ArchName | null = null;
  for (const raw of labels) {
    const l = raw.toLowerCase();
    if (l === "linux" || l.startsWith("ubuntu-")) os ??= "Linux";
    else if (l === "macos" || l.startsWith("macos-")) os ??= "macOS";
    else if (l === "windows" || l.startsWith("windows-")) os ??= "Windows";
    if (l === "x64") arch ??= "x64";
    else if (l === "arm64" || /^(?:ubuntu|windows)-.*-arm$/.test(l))
      arch ??= "arm64";
  }
  return { os, arch };
}

/** A machine's system and processor, from Node's own words */
export function platformFacts(
  platform: string | null | undefined,
  arch: string | null | undefined
): { os: OsName | null; arch: ArchName | null } {
  const os: OsName | null =
    platform === "linux"
      ? "Linux"
      : platform === "darwin"
        ? "macOS"
        : platform === "win32"
          ? "Windows"
          : null;
  const a: ArchName | null =
    arch === "x64" ? "x64" : arch === "arm64" ? "arm64" : null;
  return { os, arch: a };
}

export function stepResultOf(state: CheckState | string): StepResult {
  if (state === "passed" || state === "failed" || state === "skipped")
    return state;
  return "other";
}

/** GitHub's checks as one result: null while any runs or none ended */
export function githubResult(
  checks: readonly Pick<PullCheck, "state">[]
): "passed" | "failed" | null {
  if (!checks.length) return null;
  if (checks.some((c) => c.state === "running")) return null;
  if (checks.some((c) => c.state === "failed")) return "failed";
  return checks.some((c) => c.state === "passed") ? "passed" : null;
}

export function localResult(state: RunState): "passed" | "failed" | null {
  if (state === "passed") return "passed";
  if (state === "failed") return "failed";
  return null;
}

/**
 * The newest local run on the head commit that ended passed or failed,
 * when its result differs from GitHub's; else null
 */
export function differingRun(
  checks: readonly Pick<PullCheck, "state">[],
  local: PullLocal
): LocalRun | null {
  if (local.state !== "ok" || local.match !== "commit") return null;
  const gh = githubResult(checks);
  if (!gh) return null;
  const ended = local.runs
    .filter((r) => localResult(r.state))
    .sort((a, b) => b.startedAt - a.startedAt)[0];
  if (!ended) return null;
  return localResult(ended.state) !== gh ? ended : null;
}

function listNames(steps: SideStep[]): string {
  const shown = steps.slice(0, 5).map(quoted).join(", ");
  return steps.length > 5 ? `${shown} and ${steps.length - 5} more` : shown;
}

/** The note's lines: concrete differences only, or NO_DIFFERENCE */
export function differenceLines(gh: SideFacts, local: SideFacts): string[] {
  const out: string[] = [];
  const L = local.name;
  if (gh.commit && local.commit && gh.commit !== local.commit)
    out.push(
      `Different commit: GitHub ran ${sha7(gh.commit)}, ${L} ran ${sha7(local.commit)}.`
    );
  if (gh.os && local.os && gh.os !== local.os)
    out.push(
      `Different system: GitHub's runner is ${gh.os}, ${L} is ${local.os}.`
    );
  if (gh.arch && local.arch && gh.arch !== local.arch)
    out.push(
      `Different processor: GitHub's runner is ${gh.arch}, ${L} is ${local.arch}.`
    );
  if (gh.versions && local.versions) {
    for (const tool of Object.keys(gh.versions).sort()) {
      const theirs = local.versions[tool];
      if (theirs !== undefined && theirs !== gh.versions[tool])
        out.push(`${tool} ${gh.versions[tool]} on GitHub, ${theirs} on ${L}.`);
    }
  }
  const ghSteps = gh.steps?.filter((s) => !RUNNER_STEPS.has(key(s.name)));
  const lcSteps = local.steps;
  if (ghSteps && lcSteps) {
    const ghNames = new Set(ghSteps.map((s) => key(s.name)));
    const lcNames = new Set(lcSteps.map((s) => key(s.name)));
    const onlyGh = ghSteps.filter((s) => !lcNames.has(key(s.name)));
    const onlyLc = lcSteps.filter((s) => !ghNames.has(key(s.name)));
    if (onlyGh.length) out.push(`Only on GitHub: ${listNames(onlyGh)}.`);
    if (onlyLc.length) out.push(`Only on ${L}: ${listNames(onlyLc)}.`);
  }
  const said = new Set<string>();
  const failedLine = (
    step: SideStep,
    where: string,
    other: SideStep[] | null | undefined,
    otherName: string
  ) => {
    const twin = other?.find((s) => key(s.name) === key(step.name));
    if (!twin) return `${quoted(step)} failed on ${where}.`;
    if (twin.state === "passed")
      return `${quoted(step)} failed on ${where} and passed on ${otherName}.`;
    if (twin.state === "failed") return `${quoted(step)} failed on both.`;
    return `${quoted(step)} failed on ${where} and didn't run on ${otherName}.`;
  };
  for (const s of ghSteps ?? []) {
    if (s.state !== "failed") continue;
    said.add(key(s.name));
    out.push(failedLine(s, "GitHub", lcSteps, L));
  }
  for (const s of lcSteps ?? []) {
    if (s.state !== "failed" || said.has(key(s.name))) continue;
    out.push(failedLine(s, L, ghSteps, "GitHub"));
  }
  return out.length ? out : [NO_DIFFERENCE];
}
