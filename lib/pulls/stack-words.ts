/**
 * The words the Pull requests page says about stacks: the list's "Stack of
 * 3" header and each row's place, and the pull request's Stack section.
 * The merge rule's own line is stackedLine in words.ts. Pure and
 * client-safe.
 */

import type { PullStack, StackMember } from "./stacks";
import type { PullItem } from "./types";

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

export const STACK_TITLE = "Stack";

/** "Stack of 3" */
export const stackHeader = (stack: Pick<PullStack, "members">) =>
  `Stack of ${stack.members.length}`;

/** "into main", beside the header: where the bottom one goes */
export const stackInto = (stack: Pick<PullStack, "base">) =>
  `into ${stack.base}`;

/** A row's place, bottom first: "1 of 3" */
export const placeText = (m: Pick<StackMember, "level" | "top">) =>
  `${m.level} of ${m.top}`;

/** The same read out */
export const placeWords = (m: Pick<StackMember, "level" | "top">) =>
  `${m.level} of ${m.top} in a stack, counting from the bottom`;

/** Two or more go into the same one */
export const STACK_SPLITS_LINE =
  "Two or more pull requests here go into the same one, so the stack splits.";

/** The Stack section's line for the bottom one, and for the rest */
export function stackRoleLine(
  stack: Pick<PullStack, "base" | "members">,
  m: Pick<StackMember, "level" | "below" | "above">
): string {
  if (m.below === null)
    return m.above.length
      ? `This is the bottom of the stack: it goes into ${stack.base}, and ${plural(m.above.length, "pull request goes", "pull requests go")} into it. Merge it first.`
      : `This is the bottom of the stack: it goes into ${stack.base}. Merge it first.`;
  return `This goes into the branch of #${m.below}. When #${m.below} is merged and its branch deleted, GitHub moves this one onto the branch #${m.below} went into.`;
}

/** A pull request's checks in a few words */
export function checksWords(item: Pick<PullItem, "checks">): string {
  const c = item.checks;
  if (c.failed > 0) return plural(c.failed, "check failing", "checks failing");
  if (c.running > 0) return "Checks running";
  if (c.total === 0) return "No checks";
  return "Checks passed";
}

/** Its review in a few words; null when GitHub said nothing */
export function reviewWords(item: Pick<PullItem, "review">): string | null {
  switch (item.review) {
    case "approved":
      return "Approved";
    case "changes_requested":
      return "Changes requested";
    case "review_required":
      return "Review needed";
    default:
      return null;
  }
}

/** "#421, 2 of 3, this one, Checks running, Review needed" read out */
export function stackRowLabel(
  item: Pick<PullItem, "number" | "title" | "checks" | "review" | "isDraft">,
  m: Pick<StackMember, "level" | "top">,
  current: boolean
): string {
  return [
    item.title,
    `number ${item.number}`,
    placeWords(m),
    current ? "this one" : null,
    item.isDraft ? "Draft" : null,
    checksWords(item),
    reviewWords(item),
  ]
    .filter(Boolean)
    .join(", ");
}
