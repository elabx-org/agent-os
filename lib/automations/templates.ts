/**
 * Labs' Automations, the built-in starting points: each a draft the form
 * fills in for the owner to change and save. Read-only by what they ask: none
 * of them tells its chat to change, push, merge or delete anything. Pure and
 * client-safe.
 */

import type { NotifyChoice, Schedule } from "./types";

export interface AutomationTemplate {
  id: string;
  /** The template's own name in the list */
  title: string;
  /** One line on what it does */
  blurb: string;
  name: string;
  schedule: Schedule;
  prompt: string;
  notify: NotifyChoice;
}

export const TEMPLATES: readonly AutomationTemplate[] = [
  {
    id: "morning-prs",
    title: "Morning pull requests",
    blurb: "Weekdays at 08:00: the open pull requests that need you.",
    name: "Morning pull request summary",
    schedule: { kind: "weekdays", time: "08:00" },
    prompt:
      "Look at every open pull request in this project. List the ones waiting on my review, the ones with failing checks and the ones asking me a question, each with one line on why. Change nothing.",
    notify: "something",
  },
  {
    id: "nightly-deps",
    title: "Nightly dependency check",
    blurb: "Every day at 22:00: outdated or vulnerable dependencies.",
    name: "Nightly dependency check",
    schedule: { kind: "daily", time: "22:00" },
    prompt:
      "Check this project's dependencies for security advisories and major updates. List what needs attention, most urgent first, with the version it is on and the one to move to. Don't install, update or commit anything.",
    notify: "something",
  },
  {
    id: "weekly-branches",
    title: "Weekly stale branches report",
    blurb: "Mondays at 09:00: branches with no commits for a month. Read-only.",
    name: "Stale branches report",
    schedule: { kind: "weekly", time: "09:00", day: 1 },
    prompt:
      "List the branches in this project, local and remote, with no commits in the last 30 days: each with its last commit date, its author and whether it was merged. This is a report only: don't delete, rename or push anything.",
    notify: "finished",
  },
  {
    id: "daily-failures",
    title: "Daily failing runs digest",
    blurb: "Weekdays at 17:00: today's failed CI runs and why.",
    name: "Failing runs digest",
    schedule: { kind: "weekdays", time: "17:00" },
    prompt:
      "Look at today's CI runs for this project. For each one that failed, say which workflow, which step and the likely cause in one line. Change nothing.",
    notify: "something",
  },
];

export function templateById(id: string): AutomationTemplate | null {
  return TEMPLATES.find((t) => t.id === id) ?? null;
}
