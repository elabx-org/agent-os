/**
 * The plain words of "Run checks on <machine>" and the differences note,
 * shared by the server and the page. Pure and client-safe.
 */

export const RUN_CHECKS_WORDS = {
  fork: "This pull request is from a fork. AgentOS never runs a fork's code on your machines.",
  closed: "This pull request isn't open.",
  moved:
    "The pull request has a newer commit than the page showed. Read it again first.",
  noProject:
    "That project isn't behind this repository on this server, so nothing was started.",
  off: "Turn on Runs and Pipelines in Settings, Labs, to run checks here.",
  readFailed:
    "AgentOS couldn't read the pull request again first, so nothing was started.",
  reading: "Reading this project's pipelines…",
  readError: "AgentOS couldn't read this project's pipelines.",
  noFolder:
    "No project on this server has this repository as its folder, so there's nowhere to run its checks.",
} as const;

/** "Run checks on Mac Studio" */
export const runChecksLabel = (machine: string) => `Run checks on ${machine}`;

/** No approved pipeline to offer, and how many are waiting for approval */
export function noPipelineLine(
  projects: string[],
  notApproved: number
): string {
  const where = projects.length === 1 ? projects[0] : "these projects";
  const base = `No approved pipeline in ${where}. Save and approve one on the project's Pipelines page.`;
  if (!notApproved) return base;
  return `${base} ${notApproved === 1 ? "1 pipeline is" : `${notApproved} pipelines are`} waiting for your approval.`;
}

export const DIFFER_TITLE = "Why local and GitHub checks differ";
export const DIFFER_READING = "Comparing what both sides report…";
export const DIFFER_ERROR = "AgentOS couldn't compare the two runs.";

/** "GitHub failed, Mac Studio passed" */
export function differHead(localPassed: boolean, machine: string): string {
  return localPassed
    ? `GitHub's checks failed, the run on ${machine} passed.`
    : `GitHub's checks passed, the run on ${machine} failed.`;
}
