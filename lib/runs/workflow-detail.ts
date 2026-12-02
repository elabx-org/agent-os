/**
 * A workflow run in full for its page: each agent's state, times, tokens,
 * what it was asked, how it ended and the start of what it returned, and
 * the run's own narrator lines. Read from the files Claude Code keeps
 * beside the session's transcript (lib/claude-workflows.ts names them):
 *
 *   <session>/workflows/<runId>.json   the summary, written when the run ends
 *   <session>/subagents/workflows/<runId>/journal.jsonl   started, result, failed
 *   <session>/subagents/workflows/<runId>/agent-<id>.jsonl  its conversation
 *
 * parseWorkflowDetail is pure; readWorkflowDetail reads the files (server).
 * Nothing is invented: a field the files don't hold stays null.
 */

import fs from "fs";
import path from "path";
import { firstTask } from "../agent-tree-log";
import { listWorkflows, type WorkflowInfo } from "../claude-workflows";
import type {
  AgentStepState,
  WorkflowAgentDetail,
  WorkflowDetail,
} from "./steps";
import { WORKFLOW_RUN_ID } from "./types";

export { WORKFLOW_RUN_ID };
const AGENT_ID = /^[\w-]{1,100}$/;

const PROMPT_MAX = 300;
const RESULT_MAX = 1200;
const ERROR_MAX = 600;
const NOTES_LINES = 300;
const NOTE_MAX = 500;
const AGENTS_MAX = 500;
const HEAD_BYTES = 64 * 1024;
const SUMMARY_BYTES = 4 * 1024 * 1024;
const JOURNAL_BYTES = 16 * 1024 * 1024;

/** What is read of one agent's own files */
export interface AgentFiles {
  /** The first line's timestamp, epoch ms */
  firstAt: number | null;
  /** The first user message's text */
  prompt: string | null;
  /** Its conversation file's last change */
  mtime: number | null;
}

export interface WorkflowFiles {
  runId: string;
  /** The list's own read of it (name, phases, status, tokens) */
  info: WorkflowInfo | null;
  /** The parsed summary json, once the run ended */
  summary: unknown;
  journal: string | null;
  agents: Record<string, AgentFiles>;
}

const str = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.trim()
    ? v.length > max
      ? `${v.slice(0, max - 1)}…`
      : v
    : null;

/** "Ask once" text: whitespace folded, clipped */
const oneLine = (v: string | null, max: number): string | null => {
  if (!v) return null;
  const t = v.replace(/\s+/g, " ").trim();
  return t ? (t.length > max ? `${t.slice(0, max - 1)}…` : t) : null;
};

/** An epoch ms from a number or an ISO text */
export function timeOf(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) {
    // Seconds, not ms
    return v < 1e11 ? v * 1000 : v;
  }
  if (typeof v === "string") {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

const count = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : null;

interface JournalAgent {
  label: string;
  phase: string | null;
  result: string | null;
  failed: boolean;
  error: string | null;
  ended: boolean;
}

function readJournal(text: string | null): Map<string, JournalAgent> {
  const out = new Map<string, JournalAgent>();
  if (!text) return out;
  for (const line of text.split("\n")) {
    if (!line) continue;
    let e: Record<string, unknown>;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    const id = typeof e.agentId === "string" ? e.agentId : null;
    if (!id || !AGENT_ID.test(id)) continue;
    let a = out.get(id);
    if (!a) {
      if (out.size >= AGENTS_MAX) continue;
      a = {
        label: "Agent",
        phase: null,
        result: null,
        failed: false,
        error: null,
        ended: false,
      };
      out.set(id, a);
    }
    if (e.type === "started") {
      if (typeof e.label === "string") a.label = e.label;
      if (typeof e.phase === "string") a.phase = e.phase;
    } else if (e.type === "result") {
      a.ended = true;
      a.result = str(e.result, RESULT_MAX);
    } else if (e.type === "failed") {
      a.ended = true;
      a.failed = true;
      a.error = str(e.error, ERROR_MAX) ?? a.error;
    }
  }
  return out;
}

type Progress = Record<string, unknown>;

export function parseWorkflowDetail(f: WorkflowFiles): WorkflowDetail {
  const summary =
    f.summary && typeof f.summary === "object"
      ? (f.summary as Record<string, unknown>)
      : null;
  const progress: Progress[] = Array.isArray(summary?.workflowProgress)
    ? (summary!.workflowProgress as Progress[]).filter(
        (p) => p && typeof p === "object"
      )
    : [];
  const summaryPhases = progress
    .filter((p) => p.type === "workflow_phase" && typeof p.title === "string")
    .map((p) => p.title as string);
  const summaryAgents = new Map<string, Progress>();
  for (const p of progress) {
    if (
      p.type === "workflow_agent" &&
      typeof p.agentId === "string" &&
      AGENT_ID.test(p.agentId) &&
      summaryAgents.size < AGENTS_MAX
    ) {
      summaryAgents.set(p.agentId, p);
    }
  }
  const journal = readJournal(f.journal);

  let status: WorkflowInfo["status"];
  if (f.info) status = f.info.status;
  else if (summary) {
    status =
      summary.status === "completed"
        ? "done"
        : summary.status === "killed" || summary.status === "stopped"
          ? "stopped"
          : "failed";
  } else status = "stopped";
  const live = status === "running";

  const ids = [...journal.keys()];
  for (const id of summaryAgents.keys()) if (!ids.includes(id)) ids.push(id);
  const infoTokens = new Map(
    (f.info?.agents ?? []).map((a) => [a.agentId, a] as const)
  );

  const agents: WorkflowAgentDetail[] = ids.map((id) => {
    const j = journal.get(id);
    const s = summaryAgents.get(id);
    const files = f.agents[id];
    let state: AgentStepState;
    if (
      s &&
      (s.state === "done" || s.state === "error" || s.state === "progress")
    ) {
      state =
        s.state === "done"
          ? "passed"
          : s.state === "error"
            ? "failed"
            : live
              ? "going"
              : "cancelled";
    } else if (j?.failed) state = "failed";
    else if (j?.ended) state = "passed";
    else state = live ? "going" : "cancelled";
    const startedAt = timeOf(s?.startedAt) ?? files?.firstAt ?? null;
    const took = count(s?.durationMs);
    let endedAt: number | null = null;
    if (state !== "going") {
      if (startedAt !== null && took !== null) endedAt = startedAt + took;
      else if (j?.ended && files?.mtime) endedAt = files.mtime;
      if (endedAt !== null && startedAt !== null && endedAt < startedAt)
        endedAt = null;
    }
    return {
      agentId: id,
      label:
        (typeof s?.label === "string" ? s.label : null) ?? j?.label ?? "Agent",
      phase:
        j?.phase ??
        (typeof s?.phaseTitle === "string" ? s.phaseTitle : null) ??
        infoTokens.get(id)?.phase ??
        null,
      state,
      startedAt,
      endedAt,
      tokens: count(s?.tokens) ?? infoTokens.get(id)?.tokens ?? null,
      model:
        (typeof s?.model === "string" ? s.model : null) ??
        infoTokens.get(id)?.model ??
        null,
      prompt: oneLine(
        str(s?.promptPreview, 4000) ?? files?.prompt ?? null,
        PROMPT_MAX
      ),
      result: str(s?.resultPreview, RESULT_MAX) ?? j?.result ?? null,
      error: str(s?.error, ERROR_MAX) ?? j?.error ?? null,
    };
  });

  const logs = Array.isArray(summary?.logs)
    ? (summary!.logs as unknown[])
        .filter((l): l is string => typeof l === "string")
        .slice(-NOTES_LINES)
        .map((l) => (l.length > NOTE_MAX ? `${l.slice(0, NOTE_MAX - 1)}…` : l))
    : null;

  const startedAt =
    timeOf(summary?.startTime) ?? timeOf(f.info?.startedAt) ?? null;
  const durationMs = count(summary?.durationMs);
  const updated = timeOf(f.info?.updatedAt);
  return {
    runId: f.runId,
    name:
      f.info?.name ??
      (typeof summary?.workflowName === "string"
        ? summary.workflowName
        : null) ??
      "Workflow",
    status,
    phases: f.info?.phases?.length ? f.info.phases : summaryPhases,
    agents,
    notes: !live && logs && logs.length ? logs : null,
    startedAt,
    endedAt: live
      ? null
      : startedAt !== null && durationMs !== null
        ? startedAt + durationMs
        : updated,
    durationMs,
  };
}

// ---- reading the files (server) ----

function readCapped(file: string, max: number): string | null {
  try {
    const fd = fs.openSync(
      file,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW
    );
    try {
      const size = fs.fstatSync(fd).size;
      const want = Math.min(size, max);
      const buf = Buffer.alloc(want);
      fs.readSync(fd, buf, 0, want, 0);
      return buf.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

/** Kept while an agent's file is unchanged: a running page asks every few seconds */
const headCache = new Map<string, { key: string; files: AgentFiles }>();

async function agentFiles(dir: string, id: string): Promise<AgentFiles> {
  const file = path.join(dir, `agent-${id}.jsonl`);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(file);
  } catch {
    return { firstAt: null, prompt: null, mtime: null };
  }
  if (!stat.isFile()) return { firstAt: null, prompt: null, mtime: null };
  const key = `${stat.size}:${stat.mtimeMs}`;
  const hit = headCache.get(file);
  if (hit && hit.key === key) return hit.files;
  let firstAt: number | null = null;
  const head = readCapped(file, HEAD_BYTES);
  const first = head?.split("\n")[0];
  if (first) {
    try {
      firstAt = timeOf(JSON.parse(first)?.timestamp);
    } catch {
      firstAt = null;
    }
  }
  const prompt = await firstTask(file).catch(() => null);
  const files = { firstAt, prompt, mtime: stat.mtimeMs };
  if (headCache.size > 2000) headCache.clear();
  headCache.set(file, { key, files });
  return files;
}

/** A workflow run of a session's transcript, in full; null when there is none */
export async function readWorkflowDetail(
  transcriptFile: string,
  runId: string
): Promise<WorkflowDetail | null> {
  if (!WORKFLOW_RUN_ID.test(runId)) return null;
  const base = transcriptFile.replace(/\.jsonl$/, "");
  const dir = path.join(base, "subagents", "workflows", runId);
  const info =
    listWorkflows(transcriptFile).find((w) => w.runId === runId) ?? null;
  if (!info && !fs.existsSync(dir)) return null;
  const summaryText = readCapped(
    path.join(base, "workflows", `${runId}.json`),
    SUMMARY_BYTES
  );
  let summary: unknown = null;
  try {
    summary = summaryText ? JSON.parse(summaryText) : null;
  } catch {
    summary = null;
  }
  const journal = readCapped(path.join(dir, "journal.jsonl"), JOURNAL_BYTES);
  const ids = new Set<string>();
  for (const id of readJournal(journal).keys()) ids.add(id);
  for (const a of info?.agents ?? [])
    if (AGENT_ID.test(a.agentId)) ids.add(a.agentId);
  const progress = (summary as { workflowProgress?: unknown } | null)
    ?.workflowProgress;
  if (Array.isArray(progress)) {
    for (const p of progress as Progress[]) {
      if (
        p?.type === "workflow_agent" &&
        typeof p.agentId === "string" &&
        AGENT_ID.test(p.agentId)
      )
        ids.add(p.agentId);
    }
  }
  const agents: Record<string, AgentFiles> = {};
  for (const id of [...ids].slice(0, AGENTS_MAX)) {
    agents[id] = await agentFiles(dir, id);
  }
  return parseWorkflowDetail({ runId, info, summary, journal, agents });
}
