/**
 * A pipeline file, strictly: one JSON object with exactly the keys it may
 * hold, each checked by itself (the same command and keep-list checks a
 * command run gets), and the one canonical text AgentOS writes. A file
 * written by hand is read in any formatting; what runs is always what was
 * parsed from the exact bytes that were hashed. Pure and client-safe: the
 * editor shows the same sentences.
 */

import { cleanKeepList } from "../commands/keep";
import { cleanCommandText } from "../commands/types";
import { cleanSimFields, serializeSimFields } from "./sim-steps";
import {
  COMMAND_BLANK_LINES_MAX,
  COMMAND_SPACES_MAX,
  FILE_MAX,
  isReserved,
  MACHINE_MAX,
  MINUTES_DEFAULT,
  MINUTES_MAX,
  MINUTES_MIN,
  NAME_MAX,
  PIPELINE_REFUSALS as R,
  SLUG_MAX,
  STEP_NAME_MAX,
  STEPS_MAX,
  type ParseResult,
  type PipelineDef,
  type PipelineField,
  type PipelineStepDef,
  type StepKind,
} from "./types";

const TOP_KEYS = ["version", "name", "machine", "steps"];
const STEP_KEYS = [
  "name",
  "run",
  "uses",
  "minutes",
  "keepGoing",
  "keep",
  "app",
  "device",
  "bundle_id",
  "shots",
];
const SIM_KEYS = ["app", "device", "bundle_id", "shots"];
/** A letter or digit first, then letters, digits, spaces and a few marks */
const NAME_CHARS = /^[\p{L}\p{N}][\p{L}\p{N} .,\-_:()+&'/#]*$/u;
/**
 * Letters that draw as nothing (the Hangul fillers and the rest Unicode
 * calls ignorable), so "Lint" and "Lint" plus a filler would look the same
 */
const BLANK_LETTERS = /\p{Default_Ignorable_Code_Point}/u;

/**
 * What draws as blank space in a command besides a space, a tab and a new
 * line: the other spaces Unicode has (no-break, em, ideographic and so on),
 * the letters it calls ignorable (zero width, the Hangul fillers) and the
 * empty Braille cell. A command may hold none of them, or "swift build"
 * followed by 3,000 of them would push what really runs out of sight
 */
const BLANK_IN_COMMAND =
  /[^\P{White_Space} \t\n]|\p{Default_Ignorable_Code_Point}|\u2800/u;

/** UTF-8 bytes of a text */
export const byteLength = (text: string) =>
  new TextEncoder().encode(text).length;

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** Why a name can't be used; null when it can */
export function nameProblem(value: unknown, max = NAME_MAX): string | null {
  if (typeof value !== "string" || !value.trim()) return R.name_missing;
  if (value.length > max) {
    return max === NAME_MAX
      ? R.name_long
      : max === STEP_NAME_MAX
        ? R.step_name_long
        : R.machine_long;
  }
  if (value.trim() !== value || /\s\s/.test(value)) return R.name_spaces;
  if (!NAME_CHARS.test(value)) return R.name_chars;
  if (BLANK_LETTERS.test(value)) return R.name_blank;
  return null;
}

/**
 * Characters no machine's name holds: control characters, the marks that
 * turn text around or join it, line breaks, and the few that only read as
 * a command or markup (a file's machine is shown on the page and named to
 * chats)
 */
const NOT_IN_A_NAME = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp};|`$<>\\{}]/u;

/**
 * Why a machine's name can't be used; null when it can. Machines are named
 * by their owners ("Elmer’s Mac Studio"), so there is no list of allowed
 * characters: the name is matched against the linked machines (by name or
 * id) where the pipeline runs. Only what can't be drawn plainly, or reads
 * as a command, is refused
 */
export function machineProblem(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return R.machine_chars;
  if (value.length > MACHINE_MAX) return R.machine_long;
  if (
    value.trim() !== value ||
    /\s\s/.test(value) ||
    NOT_IN_A_NAME.test(value) ||
    BLANK_LETTERS.test(value)
  )
    return R.machine_chars;
  return null;
}

/**
 * Why a step's command can't be shown in full at a glance; null when it
 * can. Every line of it is drawn when the owner looks, so nothing may push
 * a later line out of sight: no empty line at its ends, no long run of
 * empty lines, no long run of spaces
 */
export function commandShapeProblem(command: string): string | null {
  if (BLANK_IN_COMMAND.test(command)) return R.command_blank;
  const lines = command.split("\n");
  const blank = (line: string) => !line.trim();
  if (blank(lines[0]) || blank(lines[lines.length - 1])) return R.command_edges;
  let run = 0;
  for (const line of lines) {
    run = blank(line) ? run + 1 : 0;
    if (run > COMMAND_BLANK_LINES_MAX) return R.command_blank_lines;
  }
  if (new RegExp(`[ \\t]{${COMMAND_SPACES_MAX + 1}}`).test(command))
    return R.command_spaces;
  return null;
}

type StepCheck =
  | { ok: true; step: PipelineStepDef }
  | { ok: false; error: string; field: PipelineField };

/** One step, checked; the def it becomes leaves out its defaults */
export function stepProblem(value: unknown, i: number): StepCheck {
  const at = (key: string): PipelineField => `steps.${i}.${key}`;
  if (!isObject(value))
    return { ok: false, error: R.step_object, field: `steps.${i}.name` };
  for (const key of Object.keys(value)) {
    if (!STEP_KEYS.includes(key))
      return { ok: false, error: R.unknown_step_key(key), field: at(key) };
  }
  const nameError = nameProblem(value.name, STEP_NAME_MAX);
  if (nameError) return { ok: false, error: nameError, field: at("name") };
  const step: PipelineStepDef = { name: value.name as string };
  const hasRun = value.run !== undefined;
  const hasUses = value.uses !== undefined;
  if (hasRun && hasUses)
    return { ok: false, error: R.run_or_uses, field: at("run") };
  if (!hasRun && !hasUses)
    return { ok: false, error: R.neither, field: at("run") };
  if (hasUses) {
    if (!isReserved(value.uses))
      return { ok: false, error: R.uses_unknown, field: at("uses") };
    for (const key of ["minutes", "keepGoing", "keep"]) {
      if (value[key] !== undefined)
        return { ok: false, error: R.reserved_extra, field: at(key) };
    }
    step.uses = value.uses;
    const sim = cleanSimFields(value, value.uses);
    if (!sim.ok) return { ok: false, error: sim.error, field: at(sim.key) };
    Object.assign(step, sim.fields);
    return { ok: true, step };
  }
  for (const key of SIM_KEYS) {
    if (value[key] !== undefined)
      return { ok: false, error: R.sim_key(key, "command"), field: at(key) };
  }
  const command = cleanCommandText(value.run);
  if (!command.ok) return { ok: false, error: command.error, field: at("run") };
  const shape = commandShapeProblem(command.text);
  if (shape) return { ok: false, error: shape, field: at("run") };
  step.run = command.text;
  if (value.minutes !== undefined) {
    const m = value.minutes;
    if (
      typeof m !== "number" ||
      !Number.isInteger(m) ||
      m < MINUTES_MIN ||
      m > MINUTES_MAX
    )
      return { ok: false, error: R.minutes, field: at("minutes") };
    if (m !== MINUTES_DEFAULT) step.minutes = m;
  }
  if (value.keepGoing !== undefined) {
    if (typeof value.keepGoing !== "boolean")
      return { ok: false, error: R.keep_going, field: at("keepGoing") };
    if (value.keepGoing) step.keepGoing = true;
  }
  if (value.keep !== undefined) {
    const keep = cleanKeepList(value.keep);
    if (!keep.ok) return { ok: false, error: keep.error, field: at("keep") };
    if (keep.paths.length) step.keep = keep.paths;
  }
  return { ok: true, step };
}

/** A pipeline from an object (the editor's, a chat's save, a parsed file) */
export function cleanPipelineInput(value: unknown): ParseResult {
  if (!isObject(value))
    return { ok: false, error: R.not_object, field: "file" };
  for (const key of Object.keys(value)) {
    if (!TOP_KEYS.includes(key))
      return { ok: false, error: R.unknown_key(key), field: "file" };
  }
  if (value.version !== 1)
    return { ok: false, error: R.version, field: "version" };
  const nameError = nameProblem(value.name);
  if (nameError) return { ok: false, error: nameError, field: "name" };
  const def: PipelineDef = {
    version: 1,
    name: value.name as string,
    steps: [],
  };
  if (value.machine !== undefined) {
    const machineError = machineProblem(value.machine);
    if (machineError)
      return { ok: false, error: machineError, field: "machine" };
    def.machine = value.machine as string;
  }
  const steps = value.steps;
  if (!Array.isArray(steps) || steps.length === 0)
    return { ok: false, error: R.steps_missing, field: "steps" };
  if (steps.length > STEPS_MAX)
    return { ok: false, error: R.steps_many, field: "steps" };
  for (let i = 0; i < steps.length; i++) {
    const check = stepProblem(steps[i], i);
    if (!check.ok) return check;
    def.steps.push(check.step);
  }
  return { ok: true, def };
}

/** A file's text, strictly */
export function parsePipeline(text: string): ParseResult {
  if (typeof text !== "string")
    return { ok: false, error: R.unreadable, field: "file" };
  if (byteLength(text) > FILE_MAX)
    return { ok: false, error: R.too_big, field: "file" };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, error: R.bad_json, field: "file" };
  }
  return cleanPipelineInput(value);
}

/** The one text AgentOS writes: two-space JSON, keys in order, defaults left out */
export function serializePipeline(def: PipelineDef): string {
  const out: Record<string, unknown> = { version: 1, name: def.name };
  if (def.machine !== undefined) out.machine = def.machine;
  out.steps = def.steps.map((s) => {
    const step: Record<string, unknown> = { name: s.name };
    if (s.uses !== undefined) {
      step.uses = s.uses;
      return Object.assign(step, serializeSimFields(s));
    }
    step.run = s.run;
    if (s.minutes !== undefined && s.minutes !== MINUTES_DEFAULT)
      step.minutes = s.minutes;
    if (s.keepGoing) step.keepGoing = true;
    if (s.keep && s.keep.length) step.keep = s.keep;
    return step;
  });
  return `${JSON.stringify(out, null, 2)}\n`;
}

export const stepKind = (s: PipelineStepDef): StepKind => s.uses ?? "command";

/** Its time limit in minutes */
export const stepMinutes = (s: PipelineStepDef): number =>
  s.minutes ?? MINUTES_DEFAULT;

/** At least one step runs a command */
export const hasCommandSteps = (def: Pick<PipelineDef, "steps">) =>
  def.steps.some((s) => s.uses === undefined);

/**
 * A file name from a pipeline's name: lowercase letters and digits, every
 * other run a dash, at most 48; "-2", "-3"… when taken; "pipeline" when
 * nothing is left
 */
export function slugFromName(
  name: string,
  taken: Iterable<string> = []
): string {
  const used = new Set(taken);
  const base =
    name
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+/, "")
      .slice(0, SLUG_MAX)
      .replace(/-+$/, "") || "pipeline";
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const slug = `${base.slice(0, SLUG_MAX - suffix.length).replace(/-+$/, "")}${suffix}`;
    if (!used.has(slug)) return slug;
  }
}
