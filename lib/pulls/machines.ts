/**
 * Projects that live only on a linked machine: the hub asks each approved
 * machine over the link (lib/link/pulls-word.ts) which GitHub repository
 * its projects point at and which branch its chats are on, then reads those
 * repositories from GitHub itself, with its own sign-in. A machine can make
 * the hub read at most 10 repositories it names, inside the hub's cap of
 * 40, each labelled with that machine; a repository the hub has itself
 * always stays the hub's. Nothing a machine sends can lead to a write.
 * Hub only; asked only while the "pullRequests" flag is on and a route asks.
 */

import { getFlag } from "../flags";
import { isMachineMode } from "../link/machine";
import {
  cancelPulls,
  CAP_PULLS,
  expectPulls,
  nextAskId,
  PULLS_REPOS_MAX,
  type PullsAnswer,
} from "../link/pulls-word";
import { linkHub } from "../link/server";
import { listMachines } from "../link/store";
import { memory, TTL } from "./cache";
import type { ChatCandidate } from "./match";
import type { KnownRepo, KnownRepos } from "./remote";
import { COUNTS, slugKey, type PullMachineNote } from "./types";

export interface MachineWord {
  id: string;
  name: string;
  state: PullMachineNote["state"];
  answer: PullsAnswer | null;
}

/** A repository known from a linked machine's project */
export type ListedRepo = KnownRepo & { machine?: { id: string; name: string } };

export type ListedRepos = Omit<KnownRepos, "repos"> & { repos: ListedRepo[] };

async function askOne(id: string, name: string): Promise<MachineWord> {
  const hub = linkHub();
  if (hub.presence(id) !== "online")
    return { id, name, state: "offline", answer: null };
  if (hub.hasCap(id, CAP_PULLS) !== true)
    return { id, name, state: "old", answer: null };
  const ask = nextAskId();
  const wait = expectPulls(id, ask);
  if (!hub.askPulls(id, ask)) {
    cancelPulls(id, ask);
    await wait;
    return { id, name, state: "old", answer: null };
  }
  const answer = await wait;
  return answer
    ? { id, name, state: "ok", answer }
    : { id, name, state: "no_answer", answer: null };
}

/**
 * What each approved machine said, in the machines list's order. Kept 60 s
 * when it answered, 15 s otherwise; Refresh asks again only past 15 s
 */
export async function machineWords(fresh: boolean): Promise<MachineWord[]> {
  if (!getFlag("machines") || isMachineMode()) return [];
  const mem = memory();
  const approved = listMachines().filter((m) => m.status === "approved");
  return Promise.all(
    approved.map(async (m) => {
      const known = mem.machineWords.peek(m.id);
      if (known && !(fresh && known.age >= TTL.freshGap)) {
        const w = known.value as MachineWord;
        // The name as it is now; the rest as it was said
        return { ...w, name: m.name };
      }
      return mem.inflight.run(`machine:${m.id}`, async () => {
        const w = await askOne(m.id, m.name);
        mem.machineWords.set(
          m.id,
          w,
          w.state === "ok" ? TTL.machineOk : TTL.machineProblem
        );
        return w;
      });
    })
  );
}

/**
 * The hub's repositories first, then each machine's that the hub doesn't
 * have, at most 10 per machine and 40 in all; the rest count as left out.
 * Pure
 */
export function mergeRepos(
  hub: KnownRepos,
  words: readonly MachineWord[]
): ListedRepos {
  const repos: ListedRepo[] = [...hub.repos];
  const seen = new Set(repos.map((r) => slugKey(r.slug)));
  let leftOut = hub.reposLeftOut;
  for (const w of words) {
    if (w.state !== "ok" || !w.answer) continue;
    let fromThis = 0;
    for (const r of w.answer.repos) {
      const key = slugKey(r.slug);
      if (seen.has(key)) continue;
      if (fromThis >= PULLS_REPOS_MAX) break;
      fromThis++;
      seen.add(key);
      if (repos.length >= COUNTS.repos) {
        leftOut++;
        continue;
      }
      repos.push({
        slug: r.slug,
        label: r.project.name,
        projects: [{ id: `m:${w.id}:${r.project.id}`, name: r.project.name }],
        machine: { id: w.id, name: w.name },
      });
    }
  }
  return { repos, noGithub: hub.noGithub, reposLeftOut: leftOut };
}

/**
 * Machines' chats that could be behind one of these pull requests: on one
 * of their branches or with their exact link. Pure
 */
export function machineCandidates(
  words: readonly MachineWord[],
  branches: ReadonlySet<string>,
  urls: ReadonlySet<string | null>
): ChatCandidate[] {
  const out: ChatCandidate[] = [];
  for (const w of words) {
    if (w.state !== "ok" || !w.answer) continue;
    for (const c of w.answer.chats) {
      const onBranch = !!c.branch && branches.has(c.branch);
      const byUrl = !!c.prUrl && urls.has(c.prUrl);
      if (!onBranch && !byUrl) continue;
      out.push({
        sessionId: c.sessionId,
        name: c.name,
        agent: c.agent,
        slug: onBranch ? c.slug : null,
        branch: c.branch,
        prUrl: c.prUrl,
        live: c.live,
        updatedAt: c.updatedAt,
        machine: { id: w.id, name: w.name },
      });
    }
  }
  return out;
}

/** The notes for the page: each approved machine and what it said */
export const machineNotes = (words: readonly MachineWord[]) =>
  words.map(({ id, name, state }) => ({ id, name, state }));
