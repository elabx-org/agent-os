/**
 * What changed in a pipeline since the owner approved it, said in words
 * step by step ("Added step 2, Push"), from the two parsed definitions,
 * never from the file's own lines: the owner reads what will run
 * differently, not the file format. Steps are matched by name, in order;
 * a renamed step reads as one removed and one added, each with its
 * command. Pure and client-safe.
 */

import { limitWords } from "../commands/types";
import { parsePipeline } from "./format";
import { simStepWords } from "./sim-steps";
import {
  MINUTES_DEFAULT,
  type PipelineDef,
  type PipelineStepDef,
} from "./types";

export interface PipelineChange {
  /** One plain sentence */
  text: string;
  /** A command as it was, shown under the sentence */
  before: string | null;
  /** A command as it is now */
  after: string | null;
}

/** How a step of the new version reads beside the approved one */
export type StepMark = "New step" | "Changed";

export interface PipelineChanges {
  changes: PipelineChange[];
  /** By the new version's step index */
  marks: Record<number, StepMark>;
}

const where = (def: PipelineDef) => def.machine ?? "this server";
const minutesText = (s: PipelineStepDef) =>
  limitWords((s.minutes ?? MINUTES_DEFAULT) * 60_000);
const keepText = (keep: readonly string[] | undefined) =>
  keep && keep.length ? keep.join(", ") : null;
const sameList = (a?: readonly string[], b?: readonly string[]) =>
  (a ?? []).join("\n") === (b ?? []).join("\n");

const change = (
  text: string,
  before: string | null = null,
  after: string | null = null
): PipelineChange => ({ text, before, after });

/** What one matched step changed, in order: kind, command, limit, keep going, files */
function stepChanges(
  name: string,
  was: PipelineStepDef,
  now: PipelineStepDef
): PipelineChange[] {
  const out: PipelineChange[] = [];
  if (was.uses !== now.uses) {
    if (now.uses !== undefined)
      out.push(
        change(
          was.uses !== undefined
            ? `${name} is now another simulator step. ${simStepWords(now)}`
            : `${name} no longer runs a command. ${simStepWords(now)}`,
          was.run ?? null
        )
      );
    else out.push(change(`${name} now runs a command.`, null, now.run ?? null));
    return out;
  }
  if (now.uses !== undefined) {
    // A simulator step: what it does, as it will run
    if (simStepWords(was) !== simStepWords(now))
      out.push(
        change(
          `${name} changed. It was: ${simStepWords(was)} Now: ${simStepWords(now)}`
        )
      );
    return out;
  }
  if (was.run !== now.run)
    out.push(
      change(`${name}: the command changed.`, was.run ?? null, now.run ?? null)
    );
  if (minutesText(was) !== minutesText(now))
    out.push(
      change(
        `${name}: the time limit changed from ${minutesText(was)} to ${minutesText(now)}.`
      )
    );
  if (!!was.keepGoing !== !!now.keepGoing)
    out.push(
      change(
        now.keepGoing
          ? `${name} now keeps going if it fails.`
          : `${name} now stops the pipeline if it fails.`
      )
    );
  if (!sameList(was.keep, now.keep)) {
    const kept = keepText(now.keep);
    out.push(
      change(
        kept
          ? `${name} now keeps ${kept}.`
          : `${name} no longer keeps any files.`
      )
    );
  }
  return out;
}

/** From the approved version to the one in the project now */
export function pipelineChanges(
  was: PipelineDef,
  now: PipelineDef
): PipelineChanges {
  const changes: PipelineChange[] = [];
  const marks: Record<number, StepMark> = {};
  if (was.name !== now.name)
    changes.push(change(`The name changed from ${was.name} to ${now.name}.`));
  if (where(was) !== where(now))
    changes.push(
      change(`Where it runs changed from ${where(was)} to ${where(now)}.`)
    );

  // Each new step takes the first approved step of its name not yet taken
  const taken = new Set<number>();
  const matchOf = now.steps.map((s) => {
    const i = was.steps.findIndex(
      (w, at) => !taken.has(at) && w.name === s.name
    );
    if (i >= 0) taken.add(i);
    return i;
  });

  was.steps.forEach((s, i) => {
    if (!taken.has(i))
      changes.push(
        change(`Removed ${s.name} (it was step ${i + 1}).`, s.run ?? null)
      );
  });
  now.steps.forEach((s, j) => {
    const i = matchOf[j];
    if (i < 0) {
      marks[j] = "New step";
      changes.push(
        change(
          s.uses !== undefined
            ? `Added step ${j + 1}, ${s.name}. ${simStepWords(s)}`
            : `Added step ${j + 1}, ${s.name}.`,
          null,
          s.run ?? null
        )
      );
      return;
    }
    const these = stepChanges(s.name, was.steps[i], s);
    if (these.length) {
      marks[j] = "Changed";
      changes.push(...these);
    }
  });

  // The steps both versions have, in a different order
  const kept = matchOf.filter((i) => i >= 0);
  if (kept.some((i, at) => at > 0 && i < kept[at - 1]))
    changes.push(
      change(
        `The steps run in a new order: ${now.steps.map((s) => s.name).join(", ")}.`
      )
    );

  if (changes.length === 0)
    changes.push(
      change(
        "Only the way the file is written changed. The steps are the same."
      )
    );
  return { changes, marks };
}

/** The same from the two files' texts; null when either can't be read */
export function changesSince(
  approvedText: string | null,
  text: string
): PipelineChanges | null {
  if (approvedText === null) return null;
  const was = parsePipeline(approvedText);
  const now = parsePipeline(text);
  return was.ok && now.ok ? pipelineChanges(was.def, now.def) : null;
}
