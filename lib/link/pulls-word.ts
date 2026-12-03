/**
 * The link word for pull requests (Labs' "Pull requests"): the hub asks an
 * approved machine, on a sealed link where both named CAP_PULLS, which
 * GitHub repository each of its projects points at and which branch each of
 * its chats is on. The machine answers with data only: owner/name pairs,
 * branch names and chat names, each checked here field by field and capped.
 * The hub still does every read from GitHub with its own sign-in, knows
 * which machine answered from the link itself (never from the message),
 * and nothing here can lead to a write. Pure apart from the waiter map.
 */

import { isBranchName } from "../pulls/slug";
import { stripHidden } from "../pulls/text";
import { isRepoSlug, PR_NUMBER_MAX, slugKey } from "../pulls/types";

export const CAP_PULLS = "pulls1";
/** How long the hub waits for an answer */
export const PULLS_ASK_MS = 6000;
export const PULLS_REPOS_MAX = 10;
export const PULLS_CHATS_MAX = 100;

/** Hub to machine */
export interface PullsAskFrame {
  t: "pulls-ask";
  id: number;
}

/** Machine to hub, unchecked: parsePullsAnswer reads it */
export interface PullsReposFrame {
  t: "pulls-repos";
  id: number;
  v: 1;
  repos: unknown;
  chats: unknown;
}

/** One of the machine's projects and the repository it points at */
export interface MachineRepo {
  slug: string;
  project: { id: string; name: string };
}

/** One of the machine's chats on a branch or with a pull request */
export interface MachineChatWord {
  sessionId: string;
  name: string;
  agent: string;
  /** The repository its branch is in; null when the machine couldn't say */
  slug: string | null;
  branch: string | null;
  prUrl: string | null;
  live: boolean;
  updatedAt: number;
}

export interface PullsAnswer {
  repos: MachineRepo[];
  chats: MachineChatWord[];
}

const ID = /^[\w-]{1,100}$/;
const AGENT = /^[a-z][a-z0-9-]{0,30}$/;
// eslint-disable-next-line no-control-regex
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/g;

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** A name from the machine: hidden characters and controls gone, trimmed, capped; "" when nothing is left */
export function cleanName(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  const s = stripHidden(v.slice(0, max * 4))
    .replace(CONTROLS, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/** Only a https://github.com/<owner>/<name>/pull/<n> link */
export function cleanPrUrl(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 300) return null;
  const m =
    /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/([1-9]\d{0,8})$/.exec(v);
  return m && isRepoSlug(m[1]) && Number(m[2]) <= PR_NUMBER_MAX ? v : null;
}

/**
 * A machine's answer, field by field: only v 1 with two lists; the lists
 * are cut to their caps before anything is looked at; a bad item is
 * dropped; unknown keys are left behind. Null when the shape is wrong
 */
export function parsePullsAnswer(
  raw: unknown,
  now = Date.now()
): PullsAnswer | null {
  if (!isObject(raw) || raw.v !== 1) return null;
  if (!Array.isArray(raw.repos) || !Array.isArray(raw.chats)) return null;
  const repos: MachineRepo[] = [];
  const seen = new Set<string>();
  for (const r of raw.repos.slice(0, PULLS_REPOS_MAX)) {
    if (!isObject(r) || !isRepoSlug(r.slug) || !isObject(r.project)) continue;
    const key = slugKey(r.slug);
    if (seen.has(key)) continue;
    const id = r.project.id;
    const name = cleanName(r.project.name, 80);
    if (typeof id !== "string" || !ID.test(id) || !name) continue;
    seen.add(key);
    repos.push({ slug: r.slug, project: { id, name } });
  }
  const chats: MachineChatWord[] = [];
  for (const c of raw.chats.slice(0, PULLS_CHATS_MAX)) {
    if (!isObject(c)) continue;
    const sessionId = c.sessionId;
    const name = cleanName(c.name, 200);
    if (typeof sessionId !== "string" || !ID.test(sessionId) || !name) continue;
    const branch = isBranchName(c.branch) ? c.branch : null;
    const prUrl = cleanPrUrl(c.prUrl);
    if (!branch && !prUrl) continue;
    const updatedAt =
      typeof c.updatedAt === "number" &&
      Number.isFinite(c.updatedAt) &&
      c.updatedAt > 0 &&
      c.updatedAt <= now + 86_400_000
        ? c.updatedAt
        : 0;
    chats.push({
      sessionId,
      name,
      agent:
        typeof c.agent === "string" && AGENT.test(c.agent) ? c.agent : "claude",
      slug: isRepoSlug(c.slug) ? c.slug : null,
      branch,
      prUrl,
      live: c.live === true,
      updatedAt,
    });
  }
  return { repos, chats };
}

// The hub's waiters: one per machine, for exactly the ask it sent

interface Waiter {
  id: number;
  resolve: (answer: PullsAnswer | null) => void;
  timer: NodeJS.Timeout;
}

const shared = globalThis as typeof globalThis & {
  __agentosPullsWaiters?: Map<string, Waiter>;
  __agentosPullsAskId?: number;
};

const waiters = () => (shared.__agentosPullsWaiters ??= new Map());

const ASK_ID_MAX = 2 ** 31 - 1;

/** The next ask's id: 1 to 2^31-1, then round again */
export function nextAskId(): number {
  const next = (shared.__agentosPullsAskId ?? 0) + 1;
  shared.__agentosPullsAskId = next > ASK_ID_MAX ? 1 : next;
  return shared.__agentosPullsAskId;
}

/**
 * Waits for this machine's answer to ask `id`; null when none comes in
 * time. A newer ask to the same machine ends this one with null
 */
export function expectPulls(
  machineId: string,
  id: number,
  ms = PULLS_ASK_MS
): Promise<PullsAnswer | null> {
  const map = waiters();
  const old = map.get(machineId);
  if (old) {
    clearTimeout(old.timer);
    map.delete(machineId);
    old.resolve(null);
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (map.get(machineId)?.id === id) map.delete(machineId);
      resolve(null);
    }, ms);
    map.set(machineId, { id, resolve, timer });
  });
}

/**
 * A "pulls-repos" frame from the machine the link says it is from: it
 * answers only the waiter for that machine and that ask; anything else is
 * dropped. True when it was taken
 */
export function pullsArrived(machineId: string, frame: unknown): boolean {
  if (!isObject(frame)) return false;
  const map = waiters();
  const w = map.get(machineId);
  if (!w || frame.id !== w.id) return false;
  const answer = parsePullsAnswer(frame);
  map.delete(machineId);
  clearTimeout(w.timer);
  w.resolve(answer);
  return true;
}

/** The ask couldn't be sent: its waiter ends with null at once */
export function cancelPulls(machineId: string, id: number): void {
  const map = waiters();
  const w = map.get(machineId);
  if (!w || w.id !== id) return;
  map.delete(machineId);
  clearTimeout(w.timer);
  w.resolve(null);
}
