/**
 * On a linked machine: the answer to its hub's pull requests ask (the link
 * word in lib/link/pulls-word.ts). Which GitHub repository each of this
 * machine's projects points at, and which branch each of its recent chats
 * is on. Read with git by argument list (lib/pulls/remote.ts); GitHub is
 * never asked from here. Kept 90 seconds; callers at the same time share one
 * answer. Server only.
 */

import { getAllProjects } from "../projects";
import type { Session } from "../db";
import {
  PULLS_CHATS_MAX,
  PULLS_REPOS_MAX,
  type MachineChatWord,
  type MachineRepo,
} from "../link/pulls-word";
import { hubSessions, knownRepos, sessionSlug } from "./remote";

export interface PullsAnswerOut {
  repos: MachineRepo[];
  chats: MachineChatWord[];
}

// Longer than the hub waits before asking again (TTL.machineOk, 60 s), so
// an ask on time finds the answer ready and doesn't run git again
const KEEP_MS = 90_000;
const RECENT_MS = 14 * 24 * 60 * 60_000;

const shared = globalThis as typeof globalThis & {
  __agentosPullsAnswer?: { at: number; value: PullsAnswerOut };
  __agentosPullsAnswerRun?: Promise<PullsAnswerOut>;
};

/** A database time ("2026-12-03 10:00:00", UTC) in ms; 0 when unreadable */
export function sessionTime(value: string | null | undefined): number {
  if (!value) return 0;
  const t = Date.parse(
    /Z$|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(" ", "T")}Z`
  );
  return Number.isFinite(t) ? t : 0;
}

/** The chats worth telling the hub about: newest first, at most 100 */
export function chatsToTell(
  sessions: readonly Session[],
  now: number
): Session[] {
  return sessions
    .filter(
      (s) =>
        !s.moved_to &&
        (s.branch_name || s.pr_url) &&
        now - sessionTime(s.updated_at) <= RECENT_MS
    )
    .sort((a, b) => sessionTime(b.updated_at) - sessionTime(a.updated_at))
    .slice(0, PULLS_CHATS_MAX);
}

async function compute(): Promise<PullsAnswerOut> {
  const now = Date.now();
  const known = await knownRepos();
  const repos: MachineRepo[] = known.repos
    .slice(0, PULLS_REPOS_MAX)
    .map((r) => ({ slug: r.slug, project: r.projects[0] }))
    .filter((r) => !!r.project);
  const projects = new Map(getAllProjects().map((p) => [p.id, p]));
  const chats = await Promise.all(
    chatsToTell(hubSessions(), now).map(
      async (s): Promise<MachineChatWord> => ({
        sessionId: s.id,
        name: s.name,
        agent: s.agent_type,
        slug: s.branch_name
          ? await sessionSlug(s, projects.get(s.project_id ?? "")).catch(
              () => null
            )
          : null,
        branch: s.branch_name,
        prUrl: s.pr_url,
        live: !s.settled_at && !s.moved_to,
        updatedAt: sessionTime(s.updated_at),
      })
    )
  );
  return { repos, chats };
}

/** What the hub asked for, kept 90 seconds */
export function pullsAnswer(): Promise<PullsAnswerOut> {
  const known = shared.__agentosPullsAnswer;
  if (known && Date.now() - known.at < KEEP_MS)
    return Promise.resolve(known.value);
  shared.__agentosPullsAnswerRun ??= compute()
    .then((value) => {
      shared.__agentosPullsAnswer = { at: Date.now(), value };
      return value;
    })
    .finally(() => {
      shared.__agentosPullsAnswerRun = undefined;
    });
  return shared.__agentosPullsAnswerRun;
}
