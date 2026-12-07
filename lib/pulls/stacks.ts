/**
 * Stacked pull requests: open pull requests in one repository where one's
 * base branch is another's head branch, so each goes into the one below
 * it. Found from the open list alone (each pull request's head and base
 * branch), and the one rule they lead to: a pull request that goes into
 * another open pull request's branch is merged after that one, not before.
 * Pure and client-safe: the list, the sheet and the merge route share it.
 *
 * Defensive by design: a fork's branch lives in the fork, so it is never
 * the one below; two open pull requests from the same branch make the one
 * below unclear, so neither is linked; a loop (each going into the other)
 * is no stack. Nothing here ever reorders, rebases or moves a branch.
 */

import { slugKey, type PullItem } from "./types";

export type StackPull = Pick<
  PullItem,
  "repo" | "number" | "branch" | "base" | "cross"
>;

export interface StackMember {
  number: number;
  /** 1 is the bottom */
  level: number;
  /** The one it goes into; null for the bottom */
  below: number | null;
  /** The ones that go into it, lowest number first */
  above: number[];
  /** The highest level on a chain through it: "level of top" */
  top: number;
}

export interface PullStack {
  repo: string;
  /** The bottom one: its base is no open pull request's branch */
  bottom: number;
  /** The branch the bottom one goes into */
  base: string;
  /** Bottom first, each one's own above it before the next (depth first) */
  members: StackMember[];
  /** The longest chain, bottom to top */
  height: number;
  /** Two or more go into the same one: it splits */
  splits: boolean;
}

const key = (repo: string, n: number) => `${slugKey(repo)}#${n}`;
const branchKey = (repo: string, branch: string) =>
  `${slugKey(repo)}\n${branch}`;

/** Each pull request's head branch, for the ones that can be below another */
function headIndex(pulls: readonly StackPull[]): Map<string, StackPull[]> {
  const heads = new Map<string, StackPull[]>();
  for (const p of pulls) {
    if (p.cross || !p.branch) continue;
    const k = branchKey(p.repo, p.branch);
    const list = heads.get(k);
    if (list) list.push(p);
    else heads.set(k, [p]);
  }
  return heads;
}

/** The same pull request listed twice counts once: the first */
function unique(pulls: readonly StackPull[]): StackPull[] {
  const seen = new Set<string>();
  const out: StackPull[] = [];
  for (const p of pulls) {
    const k = key(p.repo, p.number);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(p);
  }
  return out;
}

/**
 * Every stack in the list: two or more open pull requests linked bottom to
 * top. In the order their bottoms first appear in the list
 */
export function findStacks(input: readonly StackPull[]): PullStack[] {
  const pulls = unique(input);
  const heads = headIndex(pulls);
  const byKey = new Map(pulls.map((p) => [key(p.repo, p.number), p]));
  // The one below each, only when exactly one open pull request is from its base
  const below = new Map<string, string>();
  for (const p of pulls) {
    if (!p.base) continue;
    const from = (heads.get(branchKey(p.repo, p.base)) ?? []).filter(
      (q) => q.number !== p.number
    );
    if (from.length === 1)
      below.set(key(p.repo, p.number), key(p.repo, from[0].number));
  }
  // Each one's bottom, or null when its chain runs into a loop
  const bottomOf = new Map<string, string | null>();
  for (const p of pulls) {
    const start = key(p.repo, p.number);
    if (bottomOf.has(start)) continue;
    const path: string[] = [];
    const onPath = new Set<string>();
    let cur: string | undefined = start;
    let found: string | null = null;
    while (cur !== undefined) {
      if (bottomOf.has(cur)) {
        found = bottomOf.get(cur)!;
        break;
      }
      if (onPath.has(cur)) {
        found = null;
        break;
      }
      path.push(cur);
      onPath.add(cur);
      const next = below.get(cur);
      if (next === undefined) {
        found = cur;
        break;
      }
      cur = next;
    }
    for (const k of path) bottomOf.set(k, found);
  }
  // The ones above each, lowest number first
  const above = new Map<string, string[]>();
  for (const [k, b] of below) {
    if (!bottomOf.get(k)) continue;
    const list = above.get(b);
    if (list) list.push(k);
    else above.set(b, [k]);
  }
  for (const list of above.values())
    list.sort((a, b) => byKey.get(a)!.number - byKey.get(b)!.number);

  const stacks: PullStack[] = [];
  const done = new Set<string>();
  for (const p of pulls) {
    const bottom = bottomOf.get(key(p.repo, p.number));
    if (!bottom || done.has(bottom) || !above.get(bottom)?.length) continue;
    done.add(bottom);
    stacks.push(buildStack(byKey.get(bottom)!, byKey, above));
  }
  return stacks;
}

function buildStack(
  bottom: StackPull,
  byKey: Map<string, StackPull>,
  above: Map<string, string[]>
): PullStack {
  const members: StackMember[] = [];
  // Depth first without recursion: a long chain can't run out of stack
  const todo: { k: string; level: number; below: number | null }[] = [
    { k: key(bottom.repo, bottom.number), level: 1, below: null },
  ];
  while (todo.length) {
    const { k, level, below } = todo.pop()!;
    const ups = above.get(k) ?? [];
    members.push({
      number: byKey.get(k)!.number,
      level,
      below,
      above: ups.map((u) => byKey.get(u)!.number),
      top: level,
    });
    for (let i = ups.length - 1; i >= 0; i--)
      todo.push({ k: ups[i], level: level + 1, below: byKey.get(k)!.number });
  }
  // Each one's top: the highest level among those above it, itself at least
  const byNumber = new Map(members.map((m) => [m.number, m]));
  for (let i = members.length - 1; i >= 0; i--) {
    const m = members[i];
    for (const u of m.above) m.top = Math.max(m.top, byNumber.get(u)!.top);
  }
  return {
    repo: bottom.repo,
    bottom: bottom.number,
    base: bottom.base,
    members,
    height: Math.max(...members.map((m) => m.level)),
    splits: members.some((m) => m.above.length > 1),
  };
}

/** The stack a pull request is in, and its place there; null when alone */
export function stackPlace(
  stacks: readonly PullStack[],
  repo: string,
  n: number
): { stack: PullStack; member: StackMember } | null {
  const r = slugKey(repo);
  for (const stack of stacks) {
    if (slugKey(stack.repo) !== r) continue;
    const member = stack.members.find((m) => m.number === n);
    if (member) return { stack, member };
  }
  return null;
}

/** Why a merge waits: the open pull request it goes into, and the stack's bottom */
export interface MergeWait {
  /** The open pull request whose branch this one goes into */
  below: number;
  /** The bottom of its stack; null when that isn't clear (a loop, two from one branch) */
  bottom: number | null;
}

/**
 * The merge rule: a pull request whose base is the head branch of another
 * open pull request in the same repository (not a fork's) waits for that
 * one. It holds even where the stack itself isn't clear. Null when it can
 * merge as far as the order goes
 */
export function mergeWait(
  open: readonly StackPull[],
  pull: StackPull
): MergeWait | null {
  if (!pull.base) return null;
  const rest = unique(open).filter(
    (p) => !(slugKey(p.repo) === slugKey(pull.repo) && p.number === pull.number)
  );
  const from = rest
    .filter(
      (p) =>
        !p.cross &&
        slugKey(p.repo) === slugKey(pull.repo) &&
        p.branch === pull.base
    )
    .sort((a, b) => a.number - b.number);
  if (!from.length) return null;
  // This one as it is now (a fresh read), with the rest of the list
  const place = stackPlace(findStacks([...rest, pull]), pull.repo, pull.number);
  return {
    below: from[0].number,
    bottom:
      from.length === 1 && place && place.member.below === from[0].number
        ? place.stack.bottom
        : null,
  };
}
