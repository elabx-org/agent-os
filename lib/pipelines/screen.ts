/**
 * The words and the form model of the Pipelines screens (Runs, Labs'
 * Pipelines): how a pipeline's row, its machine and its steps read, what
 * the confirmation says before anything runs, and the editor's plain form
 * to and from a pipeline definition. Pure and client-safe.
 */

import { keepFromText } from "../commands/keep";
import { LIMIT_CHOICES } from "../commands/screen-text";
import { HERE, limitWords } from "../commands/types";
import { durationText, fullWhenText } from "../runs/format";
import type { RunState } from "../runs/types";
import { nameProblem, stepKind, stepProblem } from "./format";
import { serializeSimFields, simStepWords } from "./sim-steps";
import {
  extraStepWords,
  isPoseStep,
  serializeExtraFields,
} from "./extra-steps";
import {
  AGENT_TASK_MAX,
  HOURS_DEFAULT,
  HOURS_MAX,
  MINUTES_DEFAULT,
  QUESTION_MAX,
  PIPELINE_REFUSALS as R,
  RESERVED_NAMES,
  STEP_NAME_MAX,
  STEPS_MAX,
  type AllowedBy,
  type ApprovalState,
  type DiffLine,
  type PipelineDef,
  type PipelineFacts,
  type PipelineListItem,
  type PipelineStepDef,
  type ReservedKind,
  type SpaceMode,
  type StepKind,
  type StepProgress,
} from "./types";

export const STEP_NAME_MISSING = "A step needs a name.";

export const stepsWord = (n: number) => (n === 1 ? "1 step" : `${n} steps`);

/** "Approved", "Changed since you approved it", … */
export function approvalWords(
  item: Pick<PipelineListItem, "approval" | "savedBy" | "error">
): string {
  if (item.error) return cantReadWords(item.error);
  return approvalStateWords(item.approval, item.savedBy?.name ?? null);
}

export function approvalStateWords(
  approval: ApprovalState,
  savedBy: string | null = null
): string {
  switch (approval) {
    case "approved":
      return "Approved";
    case "changed":
      return "Changed since you approved it";
    case "chat":
      return `Saved by ${savedBy ?? "a chat"}. Not approved yet.`;
    case "new":
      return "Not approved yet";
  }
}

/** The file's own layout is wrong: said in one plain sentence to the owner */
const LAYOUT_PROBLEMS: ReadonlySet<string> = new Set([
  R.not_object,
  R.bad_json,
  R.version,
  R.step_object,
  R.run_or_uses,
  R.neither,
  R.uses_unknown,
  R.reserved_extra,
  R.keep_going,
]);
const LAYOUT_PATTERN = /isn't something a (?:pipeline|step) holds\.$/;

export const LAYOUT_WORDS = "It isn't written the way AgentOS expects.";

/**
 * A server's sentence about a file, in the owner's words: a file whose
 * layout is wrong says so plainly, without the file format's own words (a
 * chat gets those, to fix the file)
 */
export function ownerProblem(error: string): string {
  return LAYOUT_PROBLEMS.has(error) || LAYOUT_PATTERN.test(error)
    ? LAYOUT_WORDS
    : error;
}

/** "Can't be read: it isn't written the way AgentOS expects." */
export function cantReadWords(raw: string): string {
  if (raw === R.unreadable) return "Can't be read";
  const error = ownerProblem(raw);
  const first = error.charAt(0);
  // A sentence that starts with a quote or a capital name stays as it is
  const lower =
    /^[A-Z](?![A-Z])/.test(error) && !/^(?:AgentOS|JSON)\b/.test(error)
      ? first.toLowerCase() + error.slice(1)
      : error;
  return `Can't be read: ${lower}`;
}

/** The machine a pipeline names, in words */
export function machineName(
  machine: Pick<PipelineListItem["machine"], "id" | "name">
): string {
  return machine.id === HERE ? "this server" : machine.name;
}

/** "Runs on Mac Studio", or "Runs on this server, where the project is" */
export function machineLine(
  machine: Pick<PipelineListItem["machine"], "id" | "name">
): string {
  return machine.id === HERE
    ? "Runs on this server, where the project is"
    : `Runs on ${machine.name}`;
}

/**
 * A row's second line: "Mac Studio · 4 steps · Approved"; when it can't
 * run, why, in place of the approval ("Build box isn't linked")
 */
export function rowLine(item: PipelineListItem): string {
  if (item.error || !item.steps) return approvalWords(item);
  const where = item.machine.id === HERE ? "This server" : item.machine.name;
  return [
    where,
    stepsWord(item.steps.length),
    whyNotWords(item) ?? approvalWords(item),
  ].join(" · ");
}

/** Why a readable pipeline can't run, short enough for its row; null when it can */
export function whyNotWords(item: PipelineListItem): string | null {
  if (item.error || !item.steps) return null;
  if (!item.steps.some(runsSomething)) return "No command steps yet";
  if (!item.machine.why) return null;
  if (item.machine.id === null) return `${item.machine.name} isn't linked`;
  return "Can't run there now";
}

/** A name as it looks: NFKC, any case, no blank or ignorable letters */
const looks = (name: string) =>
  name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{Default_Ignorable_Code_Point}]+/gu, "");

/**
 * Another pipeline in the list looks the same by name ("Lint" and "lint"):
 * the row then says its file name too, so the two can be told apart
 */
export function sameLooking(
  item: Pick<PipelineListItem, "file" | "name">,
  all: readonly Pick<PipelineListItem, "file" | "name">[]
): boolean {
  const mine = looks(item.name ?? item.file);
  return all.some(
    (other) =>
      other.file !== item.file && looks(other.name ?? other.file) === mine
  );
}

/** It can be run from the page: readable, with a command step */
export function canRun(item: PipelineListItem): boolean {
  return (
    !item.error &&
    !item.machine.why &&
    !!item.steps &&
    item.steps.some(runsSomething)
  );
}

/** A step that runs something itself: a command, or a task for Claude */
const runsSomething = (s: PipelineStepDef) =>
  s.run !== undefined || s.agent !== undefined;

export interface StepFacts {
  name: string;
  kind: StepKind;
  /** A command step's command, as it runs */
  command: string | null;
  /** "30 minutes limit" */
  limit: string | null;
  keepGoing: boolean;
  keep: string[];
  /** A simulator step: what it does, in words ("Installs build/App.app in a temporary iPhone Duo and opens it.") */
  note: string | null;
  /** An agent step's task, or an approve step's question, as the file has it */
  text: string | null;
  /** Where its test report is read from ("test-results/**\/*.xml"); null: none named */
  report: string | null;
}

/** What one step does, for the view, the confirmation and the editor */
export function stepFacts(step: PipelineStepDef): StepFacts {
  if (step.uses !== undefined)
    return {
      name: step.name,
      kind: step.uses,
      command: null,
      limit: null,
      keepGoing: false,
      keep: [],
      note: simStepWords(step),
      text: null,
      report: null,
    };
  if (step.approve !== undefined || isPoseStep(step))
    return {
      name: step.name,
      kind: stepKind(step),
      command: null,
      limit: null,
      keepGoing: false,
      keep: [],
      note: extraStepWords(step),
      text: step.approve ?? null,
      report: null,
    };
  const limit = `${limitWords((step.minutes ?? MINUTES_DEFAULT) * 60_000)} limit`;
  if (step.agent !== undefined)
    return {
      name: step.name,
      kind: "agent",
      command: null,
      limit,
      keepGoing: !!step.keepGoing,
      keep: step.keep ?? [],
      note: extraStepWords(step),
      text: step.agent,
      report: step.report ?? null,
    };
  return {
    name: step.name,
    kind: "command",
    command: step.run ?? "",
    limit,
    keepGoing: !!step.keepGoing,
    keep: step.keep ?? [],
    note: null,
    text: null,
    report: step.report ?? null,
  };
}

/** "Reads its test report from test-results/**\/*.xml" */
export const reportWords = (report: string | null) =>
  report ? `Reads its test report from ${report}` : null;

/** "Keeps build/App.app and report.xml" */
export function keepWords(keep: readonly string[]): string | null {
  if (keep.length === 0) return null;
  if (keep.length === 1) return `Keeps ${keep[0]}`;
  return `Keeps ${keep.slice(0, -1).join(", ")} and ${keep[keep.length - 1]}`;
}

export interface ConfirmInput {
  name: string;
  /** The machine's name; "this server" for this server */
  machine: string;
  /** Whose code: the project's or the chat's name */
  codeName: string;
  approved: boolean;
  /** "Run again": the run it repeats */
  again: { number: number; version: string } | null;
  /** Why it isn't approved, when known: changed since, or saved by a chat */
  state?: ApprovalState;
  /** The chat that saved it ("chat") */
  savedBy?: string | null;
  /** No list of what changed could be drawn ("changed") */
  noChangeList?: boolean;
  /** shared (the default): one copy of the code for every step; fresh: an older machine */
  copy?: SpaceMode;
  /** A project that lives only on that machine: its code is the machine's own */
  home?: boolean;
  /** "Run again from": the step it starts at, in the copy run #number left */
  againFrom?: {
    step: string;
    number: number;
    /** No command step comes before it: nothing is kept from the earlier run */
    first?: boolean;
  } | null;
}

export interface ConfirmText {
  title: string;
  body: string;
  approval: string | null;
  again: string | null;
  button: string;
}

/** What the confirmation says before anything runs */
export function confirmText(c: ConfirmInput): ConfirmText {
  const from = c.againFrom ?? null;
  return {
    title: from
      ? `Run ${c.name} again from ${from.step}?`
      : c.again
        ? `Run ${c.name} again?`
        : `Run ${c.name}?`,
    body: from
      ? from.first
        ? `On ${c.machine}, in the copy of the code that run #${from.number} left behind, with the files ${from.step} made before it stopped, not the code as it is now. Run again starts from the code as it is now.`
        : `On ${c.machine}, in the copy of the code that run #${from.number} left behind, with the files its steps made. The steps before ${from.step} don't run again: they keep their results from #${from.number}.`
      : copyBody(c),
    approval: c.approved
      ? null
      : c.state === "changed"
        ? c.noChangeList
          ? "This changed since you approved it. Check each step before you run it. Running it approves the new version."
          : "This changed since you approved it. Look at what changed above. Running it approves the new version."
        : c.state === "chat"
          ? `${c.savedBy ?? "A chat"} saved this version. You haven't approved it yet. Running it approves it.`
          : "You haven't approved this version yet. Running it approves it.",
    again: c.again
      ? `The same version as #${c.again.number} (Version ${c.again.version}).`
      : null,
    // The step's name is in the title: a long one never widens the button
    button: from
      ? "Run again from this step"
      : c.approved
        ? "Run"
        : "Approve and run",
  };
}

const ONE_COPY =
  "The code is copied once, and every step works in that one copy, so each step sees what the steps before it made.";

/** Where and on whose code, and how its steps share the code */
function copyBody(c: ConfirmInput): string {
  if (c.home)
    return `On ${c.machine}, with the code of ${c.codeName} there as it is now, unsaved changes included. ${ONE_COPY}`;
  if (c.copy === "fresh")
    return `On ${c.machine}, with ${c.codeName}'s code as it is now. ${c.machine} runs an older AgentOS, so each step gets its own fresh copy of the code. Update AgentOS there to share one copy between steps.`;
  return `On ${c.machine}, with ${c.codeName}'s code as it is now, unsaved changes included. ${ONE_COPY}`;
}

// ---- the second slice's run page words ----

/** "14:05", "tomorrow at 14:05", or "Sat 5 Dec, 14:05" (local time) */
export function untilWords(at: number, now: number): string {
  const d = new Date(at);
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const day = (t: number) => {
    const x = new Date(t);
    return new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  };
  const days = Math.round((day(at) - day(now)) / 86_400_000);
  if (days <= 0) return time;
  if (days === 1) return `tomorrow at ${time}`;
  return fullWhenText(at, now);
}

/**
 * The one muted line under a failed or stopped pipeline run's actions:
 * whether its copy of the code is still there to run again from a step.
 * null while it runs, after a pass, and while the machine hasn't said
 */
export function copyLine(
  facts: Pick<PipelineFacts, "space" | "againFrom" | "copyGone">,
  state: RunState,
  machine: string,
  now: number
): string | null {
  if (state !== "failed" && state !== "cancelled") return null;
  if (facts.space === "fresh")
    return "Each step of this run had its own copy of the code, so it can run again only from the start.";
  if (facts.againFrom)
    return `Its copy of the code stays on ${machine} until ${untilWords(facts.againFrom.until, now)}, so it can run again from ${facts.againFrom.name}.`;
  if (facts.copyGone)
    return "Its copy of the code is gone, so it can run again only from the start.";
  return null;
}

/** The going step in everyday words: what it is doing, then how long it usually takes and what comes next */
export function progressWords(
  progress: StepProgress,
  now: number
): { doing: string; after: string | null } {
  const since = progress.since;
  const doing =
    progress.doing ??
    (since !== null
      ? `Running for ${durationText(Math.max(0, now - since))}`
      : "Running");
  const usual =
    progress.usualMs !== null && progress.usualMs > 0
      ? `This step usually takes ${durationText(Math.round(progress.usualMs / 1000) * 1000)} on ${progress.machine}.`
      : null;
  const next = progress.next ? `Next: ${progress.next}.` : null;
  const after = [usual, next].filter(Boolean).join(" ");
  return { doing, after: after || null };
}

const squashName = (s: string) =>
  s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * A machine project's pipeline whose file names another machine: the
 * server refuses to start it (home_machine), so the page says so first.
 * Null when it names none, or names the machine the project is on
 */
export function homeMachineProblem(
  named: string | null | undefined,
  place: { id: string; name: string }
): string | null {
  if (!named) return null;
  if (named === place.id || squashName(named) === squashName(place.name))
    return null;
  return R.home_machine(named, place.name);
}

/** The editor of a machine project: saving drops another machine's name */
export const homeMachineDropped = (named: string, machine: string) =>
  `This pipeline says it runs on ${named}. Saving it here removes that, so it runs on ${machine}, where the project is.`;

/** A machine project's machine line: it runs where the project is */
export const homeLine = (machine: string) =>
  `Runs on ${machine}, where the project is`;

/** Approving on the machine failed: the run didn't start */
export const homeApproveFailed = (machine: string) =>
  `Couldn't approve it on ${machine}. Nothing ran.`;

/** Where a project in the sheet lives: this server, or a linked machine */
export type PipelinePlace =
  | { kind: "hub" }
  | { kind: "machine"; id: string; name: string };

export const HUB_PLACE: PipelinePlace = { kind: "hub" };

/** The picker's value for a project: "hub:<id>" or "<m_ id>:<id>" */
export const placeValue = (place: PipelinePlace, project: string) =>
  `${place.kind === "hub" ? "hub" : place.id}:${project}`;

export interface PlaceGroup {
  /** "On this server", "On Mac Studio" */
  label: string;
  place: PipelinePlace;
  projects: { id: string; name: string }[];
  /** One plain line when its projects can't be listed */
  note: string | null;
}

/**
 * The picker's groups: this server's projects first, then each linked
 * machine's, by name. A machine with a note (offline, older, off) keeps
 * its group so the owner sees why it has no projects
 */
export function placeGroups(
  hub: readonly { id: string; name: string }[],
  machines: readonly {
    id: string;
    name: string;
    projects: { id: string; name: string }[];
    note: string | null;
  }[]
): PlaceGroup[] {
  const out: PlaceGroup[] = [
    {
      label: "On this server",
      place: HUB_PLACE,
      projects: [...hub],
      note: null,
    },
  ];
  for (const m of [...machines].sort((a, b) => a.name.localeCompare(b.name)))
    out.push({
      label: `On ${m.name}`,
      place: { kind: "machine", id: m.id, name: m.name },
      projects: m.projects,
      note: m.note,
    });
  return out;
}

/** A picked value back to its place and project; null when it isn't one */
export function fromPlaceValue(
  value: string,
  groups: readonly PlaceGroup[]
): { place: PipelinePlace; project: string } | null {
  const at = value.indexOf(":");
  if (at < 0) return null;
  const where = value.slice(0, at);
  const project = value.slice(at + 1);
  for (const g of groups) {
    const key = g.place.kind === "hub" ? "hub" : g.place.id;
    if (key === where && g.projects.some((p) => p.id === project))
      return { place: g.place, project };
  }
  return null;
}

/** A run's version counts as the owner's once they confirmed or approved it */
export const ownerApproved = (allowedBy: AllowedBy) => allowedBy !== "own";

/** A diff line as text: "+ ", "- " or "  " first */
export const diffText = (line: DiffLine) =>
  line.kind === "~"
    ? line.text
    : `${line.kind === " " ? " " : line.kind} ${line.text}`;

/** "3 lines", for a command of more than one line; null for one line */
export function linesWord(command: string): string | null {
  const n = command.split("\n").length;
  return n > 1 ? `${n} lines` : null;
}

// ---- the editor's form ----

export interface StepForm {
  /** Stable for React while steps move */
  key: string;
  name: string;
  kind: StepKind;
  run: string;
  minutes: number;
  keepGoing: boolean;
  /** One path per line */
  keepText: string;
  /** A command or agent step's test report: a path or pattern; "" for the usual places */
  report: string;
  /** An agent step's task for Claude */
  task: string;
  /** An approve step's question, and how many hours it waits */
  question: string;
  hours: number;
  /**
   * A simulator or screenshots-in-each-pose step's own fields, kept as the
   * file has them (not edited here)
   */
  sim?: Record<string, unknown>;
}

/** The kinds of step the editor makes and edits itself */
export type EditKind = "command" | "agent" | "approve";
export const EDIT_KINDS: readonly EditKind[] = ["command", "agent", "approve"];
export const EDIT_KIND_WORDS: Record<EditKind, string> = {
  command: "Command",
  agent: "Claude",
  approve: "Approval",
};
export const isEditKind = (k: StepKind): k is EditKind =>
  (EDIT_KINDS as readonly string[]).includes(k);

/** The wait choices for an approve step, in hours */
export const HOURS_CHOICES = [1, 4, 24, 72, HOURS_MAX] as const;
export function hoursOptions(current: number): number[] {
  return [...new Set<number>([...HOURS_CHOICES, current])].sort(
    (a, b) => a - b
  );
}
export const hoursShortText = (h: number) =>
  h % 24 === 0 && h >= 24
    ? `${h / 24} ${h === 24 ? "day" : "days"}`
    : `${h} ${h === 1 ? "hour" : "hours"}`;

/** The editor's own words for a step's problems (the file's mention its keys) */
export const FORM_WORDS = {
  task_missing: "Write the task for Claude.",
  task_long: `The task is at most ${AGENT_TASK_MAX} characters.`,
  question_missing: "Write the question you will be asked.",
  question_bad: `The question is one line, at most ${QUESTION_MAX} characters.`,
  report:
    "The test report is a path or a pattern inside the code, such as test-results/**/*.xml.",
} as const;

export interface PipelineForm {
  name: string;
  /** A machine's name; null: this server, where the project is */
  machine: string | null;
  steps: StepForm[];
}

let keys = 0;
const nextKey = () => `step-${++keys}`;

export function newStep(kind: EditKind = "command"): StepForm {
  return {
    key: nextKey(),
    name: "",
    kind,
    run: "",
    minutes: MINUTES_DEFAULT,
    keepGoing: false,
    keepText: "",
    report: "",
    task: "",
    question: "",
    hours: HOURS_DEFAULT,
  };
}

/** The form for a definition, or a new pipeline with one empty step */
export function toForm(def: PipelineDef | null): PipelineForm {
  if (!def) return { name: "", machine: null, steps: [newStep()] };
  return {
    name: def.name,
    machine: def.machine ?? null,
    steps: def.steps.map((s) => ({
      key: nextKey(),
      name: s.name,
      kind: stepKind(s),
      run: s.run ?? "",
      minutes: s.minutes ?? MINUTES_DEFAULT,
      keepGoing: !!s.keepGoing,
      keepText: (s.keep ?? []).join("\n"),
      report: s.report ?? "",
      task: s.agent ?? "",
      question: s.approve ?? "",
      hours: s.hours ?? HOURS_DEFAULT,
      ...(s.uses !== undefined ? { sim: serializeSimFields(s) } : {}),
      ...(isPoseStep(s) ? { sim: serializeExtraFields(s) } : {}),
    })),
  };
}

const keepList = (text: string): string[] => {
  const check = keepFromText(text);
  return check.ok ? check.paths : text.split("\n").filter((l) => l.trim());
};

/** A command as typed or pasted, without empty lines at its ends */
export const trimCommand = (run: string) =>
  run.replace(/^(?:[ \t]*\r?\n)+/, "").replace(/(?:\r?\n[ \t]*)+$/, "");

/** The definition the form holds (checked by the server's own rules) */
export function fromForm(form: PipelineForm): PipelineDef {
  const def: PipelineDef = {
    version: 1,
    name: form.name.trim(),
    steps: form.steps.map((s) => {
      const name = s.name.trim();
      if (s.kind === "poses")
        return { name, ...(s.sim ?? {}) } as PipelineStepDef;
      if (!isEditKind(s.kind))
        return { name, uses: s.kind, ...(s.sim ?? {}) } as PipelineStepDef;
      if (s.kind === "approve") {
        const step: PipelineStepDef = { name, approve: s.question.trim() };
        if (s.hours !== HOURS_DEFAULT) step.hours = s.hours;
        return step;
      }
      const step: PipelineStepDef =
        s.kind === "agent"
          ? { name, agent: s.task.trim() }
          : { name, run: trimCommand(s.run) };
      if (s.minutes !== MINUTES_DEFAULT) step.minutes = s.minutes;
      if (s.keepGoing) step.keepGoing = true;
      const keep = keepList(s.keepText);
      if (keep.length) step.keep = keep;
      if (s.report.trim()) step.report = s.report.trim();
      return step;
    }),
  };
  if (form.machine !== null) def.machine = form.machine;
  return def;
}

/** Each field's problem, by "name", "steps" or "steps.<i>.<field>" */
export function formProblems(form: PipelineForm): Record<string, string> {
  const out: Record<string, string> = {};
  const name = nameProblem(form.name.trim());
  if (name) out.name = name;
  if (form.steps.length === 0) out.steps = R.steps_missing;
  if (form.steps.length > STEPS_MAX) out.steps = R.steps_many;
  form.steps.forEach((s, i) => {
    const stepName = nameProblem(s.name.trim(), STEP_NAME_MAX);
    if (stepName)
      out[`steps.${i}.name`] =
        stepName === R.name_missing ? STEP_NAME_MISSING : stepName;
    if (!isEditKind(s.kind)) return;
    if (s.kind === "approve") {
      const q = s.question.trim();
      if (!q) out[`steps.${i}.approve`] = FORM_WORDS.question_missing;
      else {
        const check = stepProblem(
          { name: "Step", approve: q, hours: s.hours },
          i
        );
        if (!check.ok) {
          const field = check.field.split(".").pop() ?? "approve";
          out[`steps.${i}.${field}`] ??=
            field === "approve" ? FORM_WORDS.question_bad : check.error;
        }
      }
      return;
    }
    const keep = keepFromText(s.keepText);
    if (!keep.ok) out[`steps.${i}.keep`] = keep.error;
    if (s.kind === "agent" && !s.task.trim())
      out[`steps.${i}.agent`] = FORM_WORDS.task_missing;
    const check = stepProblem(
      {
        // The name is checked above, by itself
        name: "Step",
        ...(s.kind === "agent"
          ? { agent: s.task.trim() || "-" }
          : { run: trimCommand(s.run) }),
        minutes: s.minutes,
        ...(s.keepGoing ? { keepGoing: true } : {}),
        ...(s.report.trim() ? { report: s.report.trim() } : {}),
      },
      i
    );
    if (!check.ok) {
      const field = check.field.split(".").pop() ?? "run";
      out[`steps.${i}.${field}`] ??=
        field === "agent"
          ? FORM_WORDS.task_long
          : field === "report"
            ? FORM_WORDS.report
            : check.error;
    }
  });
  return out;
}

/** Moves a step up (-1) or down (+1); the same list when it can't */
export function moveStep<T>(steps: readonly T[], i: number, by: -1 | 1): T[] {
  const j = i + by;
  if (i < 0 || i >= steps.length || j < 0 || j >= steps.length)
    return [...steps];
  const next = [...steps];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

export function removeStep<T>(steps: readonly T[], i: number): T[] {
  return steps.filter((_, at) => at !== i);
}

/** The time limits offered: the usual ones, and the file's own when it is another */
export function limitOptions(current: number): number[] {
  const all = new Set<number>([...LIMIT_CHOICES, current]);
  return [...all].sort((a, b) => a - b);
}

export const limitOptionText = (minutes: number) =>
  limitWords(minutes * 60_000);

/** The same, short enough for four in a row on a phone: "10 min", "1 hour" */
export function limitShortText(minutes: number): string {
  if (minutes % 60 === 0) {
    const h = minutes / 60;
    return `${h} ${h === 1 ? "hour" : "hours"}`;
  }
  return `${minutes} min`;
}

export const reservedTitle = (kind: ReservedKind) => RESERVED_NAMES[kind];

/** A simulator or screenshots-in-each-pose step in the editor: what it does, in words */
export const simFormWords = (s: StepForm) =>
  isEditKind(s.kind)
    ? ""
    : s.kind === "poses"
      ? extraStepWords({ name: s.name, ...(s.sim ?? {}) } as PipelineStepDef)
      : simStepWords({ name: s.name, uses: s.kind, ...(s.sim ?? {}) });

/** A kept step's title in the editor ("Screenshots in each pose") */
export const keptTitle = (kind: StepKind) =>
  kind === "poses"
    ? "Screenshots in each pose"
    : isEditKind(kind)
      ? ""
      : RESERVED_NAMES[kind];
