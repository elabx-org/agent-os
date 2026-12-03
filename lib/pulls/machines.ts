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
export type ListedRepo = KnownRepo & {
  machine?: { id: string; name: string };
  /** Other machines that name the same repository, by their names here */
  alsoOn?: string[];
};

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
 * How long a read may wait for the machines:
 *   "known"    never waits: the last answer each machine gave (even an
 *              old one), and an ask in the background when it is due. The
 *              one pull request, its changes, threads and checks, the sheet
 *              and the writes use this, so a slow machine never holds them.
 *   "list"     the list: like "known", but a machine never asked before is
 *              waited for at most LIST_WAIT_MS
 *   "refresh"  the owner pressed Refresh: asks again past 15 s and waits
 */
export type MachineWait = "known" | "list" | "refresh";

/** The list waits this long for a machine it has never heard from */
export const LIST_WAIT_MS = 1_500;

interface Kept {
  word: MachineWord;
  at: number;
}

/** A word is due to be asked again past this age */
const dueAfter = (w: MachineWord) =>
  w.state === "ok" ? TTL.machineOk : TTL.machineProblem;

function askInto(id: string, name: string): Promise<MachineWord> {
  const mem = memory();
  return mem.inflight.run(`machine:${id}`, async () => {
    const w = await askOne(id, name);
    mem.machineWords.set(id, { word: w, at: Date.now() }, TTL.machineKeep);
    return w;
  });
}

/** Resolves to the word, or to null once `ms` have passed */
const within = (p: Promise<MachineWord>, ms: number) =>
  new Promise<MachineWord | null>((resolve) => {
    const t = setTimeout(() => resolve(null), ms);
    p.then(
      (w) => {
        clearTimeout(t);
        resolve(w);
      },
      () => {
        clearTimeout(t);
        resolve(null);
      }
    );
  });

/**
 * What each approved machine said, in the machines list's order. An answer
 * is asked again after 60 s (15 s when it wasn't one), in the background
 * unless the owner pressed Refresh; the last one is used meanwhile, for up
 * to 10 minutes. "asking": no answer yet, one is on its way
 */
export async function machineWords(wait: MachineWait): Promise<MachineWord[]> {
  if (!getFlag("machines") || isMachineMode()) return [];
  const mem = memory();
  const approved = listMachines().filter((m) => m.status === "approved");
  return Promise.all(
    approved.map(async (m): Promise<MachineWord> => {
      const peek = mem.machineWords.peek(m.id);
      const kept = peek ? (peek.value as Kept) : null;
      const age = kept ? Date.now() - kept.at : Infinity;
      // The name as it is now; the rest as it was said
      const named = (w: MachineWord) => ({ ...w, name: m.name });
      if (wait === "refresh") {
        if (kept && age < TTL.freshGap) return named(kept.word);
        return named(await askInto(m.id, m.name));
      }
      if (kept && age < dueAfter(kept.word)) return named(kept.word);
      const asking = askInto(m.id, m.name);
      asking.catch(() => {});
      if (kept) return named(kept.word);
      // An offline or older machine is known at once; the list also waits
      // a little for one never heard from
      const w = await within(asking, wait === "list" ? LIST_WAIT_MS : 0);
      if (w) return named(w);
      return { id: m.id, name: m.name, state: "asking", answer: null };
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
  // The machine-only ones, so a second machine naming one is said too
  const fromMachine = new Map<string, ListedRepo>();
  let leftOut = hub.reposLeftOut;
  for (const w of words) {
    if (w.state !== "ok" || !w.answer) continue;
    let fromThis = 0;
    for (const r of w.answer.repos) {
      const key = slugKey(r.slug);
      const earlier = fromMachine.get(key);
      if (earlier && earlier.machine?.id !== w.id) {
        const also = (earlier.alsoOn ??= []);
        if (!also.includes(w.name)) also.push(w.name);
        continue;
      }
      if (seen.has(key)) continue;
      if (fromThis >= PULLS_REPOS_MAX) break;
      fromThis++;
      seen.add(key);
      if (repos.length >= COUNTS.repos) {
        leftOut++;
        continue;
      }
      const listed: ListedRepo = {
        slug: r.slug,
        label: r.project.name,
        projects: [{ id: `m:${w.id}:${r.project.id}`, name: r.project.name }],
        machine: { id: w.id, name: w.name },
      };
      fromMachine.set(key, listed);
      repos.push(listed);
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
