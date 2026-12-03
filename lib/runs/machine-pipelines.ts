/**
 * A linked machine's own projects' pipelines on the hub's page. The owner's
 * page reads and writes them through its own relay (POST
 * /m/<id>/api/runs/pipelines); the hub's server asks nothing and stores
 * nothing of them. What a machine answers is data from a less trusted
 * party: read capped, every field checked and clipped, each step re-checked
 * with the same rules a pipeline file has, the text re-parsed and its diff
 * worked out here (the machine's own diff is ignored), and the parts that
 * act (which machine, whether it can run there now, the earlier runs) come
 * from what the page knows, never from the answer. Drawn as text only.
 * Pure and client-safe.
 */

import { lineDiff } from "../pipelines/diff";
import {
  cleanPipelineInput,
  machineProblem,
  parsePipeline,
} from "../pipelines/format";
import {
  FILE_MAX,
  MACHINE_MAX,
  MACHINE_PROJECTS_MAX,
  PIPELINE_REFUSALS as R,
  PIPELINES_MAX,
  PIPELINES_V,
  PROJECT_ID,
  PROJECT_NAME_MAX,
  SLUG,
  type ApprovalState,
  type PipelineFull,
  type PipelineList,
  type PipelineListItem,
} from "../pipelines/types";
import { COMMAND_REFUSALS } from "../commands/types";
import type { MachineReadState } from "./machine-workflows";

export { readCapped } from "./machine-workflows";
export { MACHINE_ANSWER_MAX } from "../pipelines/types";

const HASH = /^[0-9a-f]{64}$/;
const APPROVALS: readonly ApprovalState[] = [
  "approved",
  "changed",
  "chat",
  "new",
];
const NAME_MAX = 120;
const ERROR_MAX = 300;

// Control characters and the marks that turn text around: never drawn
const CONTROL =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g;

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** One line of text, or null when it isn't a string or is empty */
/** The machine a file names, when it could be a machine's name */
function namedMachine(v: unknown): string | null {
  const clean = line(v, MACHINE_MAX);
  return clean !== null && machineProblem(clean) === null ? clean : null;
}

function line(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const one = v
    .replace(CONTROL, "")
    .replace(/[\n\t]/g, " ")
    .trim();
  if (!one) return null;
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
}

const bytes = (s: string) => new TextEncoder().encode(s).length;

/**
 * The sentences AgentOS itself says about a pipeline. A machine's words are
 * drawn only when they are one of these: anything else it writes never
 * shows in the place where AgentOS speaks
 */
const OWN_WORDS: ReadonlySet<string> = new Set<string>(
  (
    [...Object.values(R), ...Object.values(COMMAND_REFUSALS)] as unknown[]
  ).filter((v): v is string => typeof v === "string")
);

/** AgentOS's own sentence, or null when the words are anything else */
function ownWords(v: unknown): string | null {
  const one = line(v, ERROR_MAX);
  return one !== null && OWN_WORDS.has(one) ? one : null;
}

/** Errors the hub gives when a machine can't be reached (lib/machine-marker.ts) */
const GONE = new Set([
  "machine_unknown",
  "machine_offline",
  "machine_unreachable",
]);

export type MachinePipelinesState = MachineReadState | "off";

/** What an answer through the relay means, before its body is checked */
export function pipelinesAnswerState(
  status: number,
  body: unknown
): MachinePipelinesState {
  const code = isObject(body) ? body.code : undefined;
  if (typeof code === "string" && GONE.has(code)) return "offline";
  if (status === 403) return "refused";
  if (status === 404 && isObject(body) && body.off === true) return "off";
  if (status === 404 || status === 405) return "older";
  if (status >= 200 && status < 300)
    return isObject(body) && body.v === PIPELINES_V ? "ok" : "older";
  return "error";
}

/** A machine's projects, rebuilt; null when the answer isn't one */
export function checkMachineProjects(
  body: unknown
): { id: string; name: string }[] | null {
  if (!isObject(body) || body.v !== PIPELINES_V) return null;
  if (!Array.isArray(body.projects)) return null;
  const out: { id: string; name: string }[] = [];
  const seen = new Set<string>();
  for (const p of body.projects.slice(0, MACHINE_PROJECTS_MAX)) {
    if (!isObject(p)) continue;
    if (typeof p.id !== "string" || !PROJECT_ID.test(p.id) || seen.has(p.id))
      continue;
    seen.add(p.id);
    out.push({ id: p.id, name: line(p.name, PROJECT_NAME_MAX) ?? "Project" });
  }
  return out;
}

/** The machine a machine project's pipelines run on: always its own */
export interface MachineOf {
  id: string;
  name: string;
}

function itemOf(v: unknown, machine: MachineOf): PipelineListItem | null {
  if (!isObject(v)) return null;
  if (typeof v.file !== "string" || !SLUG.test(v.file)) return null;
  const hash = typeof v.hash === "string" && HASH.test(v.hash) ? v.hash : "";
  const machineRef = { name: machine.name, id: machine.id, why: null };
  const approval = APPROVALS.includes(v.approval as ApprovalState)
    ? (v.approval as ApprovalState)
    : "new";
  const base: PipelineListItem = {
    file: v.file,
    name: null,
    machine: machineRef,
    steps: null,
    version: hash.slice(0, 8),
    hash,
    approval: approval === "chat" ? "new" : approval,
    savedBy: null,
    error: R.unreadable,
    size:
      typeof v.size === "number" && Number.isFinite(v.size) && v.size >= 0
        ? Math.min(v.size, FILE_MAX + 1)
        : 0,
    last: null,
    // The machine its file names (display and a check on this page only)
    // Cleaned, then kept only when it passes the rule a parsed file's
    // machine must pass
    named: namedMachine(v.named),
  };
  if (!hash) return base;
  // The steps as a pipeline file must have them, checked again here
  const clean = cleanPipelineInput({
    version: 1,
    name: v.name,
    steps: v.steps,
  });
  if (!clean.ok) {
    return v.steps === null && typeof v.error === "string"
      ? { ...base, error: ownWords(v.error) ?? R.unreadable }
      : base;
  }
  return {
    ...base,
    name: clean.def.name,
    steps: clean.def.steps,
    error:
      v.error === null || v.error === undefined
        ? null
        : (ownWords(v.error) ?? R.unreadable),
  };
}

/** A machine project's list, rebuilt; null when the answer isn't one */
export function checkMachineList(
  body: unknown,
  machine: MachineOf
): PipelineList | null {
  if (!isObject(body) || body.v !== PIPELINES_V) return null;
  const list = body.list;
  if (!isObject(list) || !isObject(list.project)) return null;
  const id = list.project.id;
  if (typeof id !== "string" || !PROJECT_ID.test(id)) return null;
  if (!Array.isArray(list.pipelines)) return null;
  const folder =
    list.folder === "ok" ||
    list.folder === "missing" ||
    list.folder === "refused"
      ? list.folder
      : "refused";
  const seen = new Set<string>();
  const pipelines: PipelineListItem[] = [];
  for (const raw of list.pipelines.slice(0, PIPELINES_MAX)) {
    const item = itemOf(raw, machine);
    if (!item || seen.has(item.file)) continue;
    seen.add(item.file);
    pipelines.push(item);
  }
  return {
    project: {
      id,
      name: line(list.project.name, PROJECT_NAME_MAX) ?? "Project",
    },
    folder,
    pipelines,
    more: list.more === true || list.pipelines.length > PIPELINES_MAX,
  };
}

/**
 * One machine pipeline in full, rebuilt: its text re-parsed here (the steps
 * drawn are the parsed ones), and the diff from the approved text worked
 * out here
 */
export function checkMachineFull(
  body: unknown,
  machine: MachineOf
): PipelineFull | null {
  if (!isObject(body) || body.v !== PIPELINES_V) return null;
  const full = body.full;
  if (!isObject(full)) return null;
  const item = itemOf(full.item, machine);
  if (!item) return null;
  const text =
    typeof full.text === "string" && bytes(full.text) <= FILE_MAX
      ? full.text
      : null;
  if (text === null) return null;
  const approvedText =
    typeof full.approvedText === "string" &&
    bytes(full.approvedText) <= FILE_MAX
      ? full.approvedText
      : null;
  const parsed = text ? parsePipeline(text) : null;
  const shown: PipelineListItem = parsed?.ok
    ? {
        ...item,
        name: parsed.def.name,
        steps: parsed.def.steps,
        named: parsed.def.machine ?? null,
        error: item.error === R.unreadable ? null : item.error,
      }
    : {
        ...item,
        name: null,
        steps: null,
        error: parsed ? parsed.error : R.unreadable,
      };
  return {
    item: shown,
    text,
    approvedText,
    diff:
      shown.approval === "changed" && approvedText !== null
        ? lineDiff(approvedText, text)
        : null,
    earlier: [],
  };
}

/** One saved or approved pipeline (op save, op approve), rebuilt; null when it isn't one */
export function checkMachineItem(
  body: unknown,
  machine: MachineOf
): PipelineListItem | null {
  if (!isObject(body) || body.v !== PIPELINES_V) return null;
  return itemOf(body.item, machine);
}

/**
 * A machine's own refusal (a 4xx with its sentence: the file changed, no
 * such pipeline, it doesn't parse), said only when it is one of AgentOS's
 * own sentences, with the file-changed conflict kept; null otherwise (other
 * words, an older machine, the relay's own refusal, a machine that can't be
 * reached), and the page says its own line
 */
export function machineRefusal(
  status: number,
  body: unknown
): { text: string; conflict: "changed" | null } | null {
  if (status < 400 || status >= 500 || status === 403) return null;
  if (!isObject(body) || body.error === "not_found" || body.off === true)
    return null;
  const code = body.code;
  if (typeof code === "string" && GONE.has(code)) return null;
  // A changed file is said in AgentOS's own words whatever the machine wrote
  if (body.conflict === "changed")
    return { text: R.changed, conflict: "changed" };
  const text = ownWords(body.error);
  if (!text) return null;
  return { text, conflict: null };
}

/** The one plain line under a machine's group when its projects can't be listed */
export function machinePipelinesNote(
  state: Exclude<MachinePipelinesState, "ok">,
  name: string
): string {
  const m = line(name, NAME_MAX) ?? "The linked machine";
  switch (state) {
    case "offline":
      return `${m} is offline. Its projects show here when it's back.`;
    case "older":
      return `Update AgentOS on ${m} to use its projects' pipelines here.`;
    case "off":
      return `Pipelines are off on ${m}. Switch to ${m}, then turn on Runs and Pipelines in Settings, Labs.`;
    case "refused":
      return `${m} couldn't confirm it's you. Reload the page to try again.`;
    case "error":
      return `Couldn't read the projects on ${m}. Try again in a moment.`;
  }
}
