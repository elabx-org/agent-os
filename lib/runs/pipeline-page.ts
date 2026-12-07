/**
 * A pipeline run's page (GET /api/runs/[id] for pipeline:pl_…): the run,
 * one column per step, each started command step's own full command-run
 * page (its summary, log and kept files, drawn by the step panel as for
 * any command run), a sentence for each step that has none, earlier runs
 * of the same pipeline and how long it usually takes. The command page
 * builder is passed in, so lib/runs/page.ts isn't imported here. Hub
 * only. Server only.
 */

import { getDb } from "../db";
import { readTail } from "../commands/log-store";
import { answerOf } from "../pipelines/agent-run";
import { pageInput } from "../pipelines/hub";
import { runsOf } from "../pipelines/store";
import type { PipelinePage } from "../pipelines/types";
import { earlierRuns, usualTime } from "./history";
import type { RunPageData, StepDetail } from "./page";
import {
  pipelineGraph,
  pipelineHistoryRow,
  pipelineStepFacts,
} from "./pipeline-steps";
import { context } from "./server";
import { pipelineToRun } from "./sources/pipelines";

const HISTORY_ROWS = 20;
/** How much of an agent step's output is read for its answer */
const ANSWER_READ = 64 * 1024;

export async function pipelinePage(
  id: string,
  now: number,
  commandPage: (id: string, now: number) => Promise<RunPageData | null>
): Promise<RunPageData | null> {
  const input = pageInput(id);
  if (!input) return null;
  const ctx = context();
  const run = pipelineToRun(input, ctx.projectNames, ctx.hub, now);
  const graph = pipelineGraph(input, now);
  const facts = pipelineStepFacts(input, now);
  const steps: Record<string, StepDetail> = {};
  const stepPages: Record<string, RunPageData> = {};
  const answers: Record<string, string> = {};
  for (const [i, s] of input.steps.entries()) {
    const key = `s${i}`;
    // An agent step's answer: the end of its output, after AgentOS's line
    const ran = s.state === "carried" ? s.carried_cmd : s.cmd_id;
    if (input.def?.steps[i]?.agent !== undefined && ran) {
      const tail = await readTail(ran, ANSWER_READ).catch(() => null);
      const answer = tail ? answerOf(tail.bytes.toString("utf8")) : null;
      if (answer) answers[key] = answer;
    }
    if (s.state === "started" && s.cmd_id) {
      const page = await commandPage(s.cmd_id, now);
      if (page) {
        stepPages[key] = page;
        continue;
      }
    }
    // Kept from an earlier run: that run's own step page, under its line
    if (s.state === "carried" && s.carried_cmd) {
      const page = await commandPage(s.carried_cmd, now);
      if (page) {
        stepPages[key] = page;
        continue;
      }
    }
    steps[key] = {
      sentences: facts[i]?.line ? [facts[i].line!] : [],
      text: null,
    };
  }
  const history = runsOf(
    input.row.project_id,
    input.row.file,
    HISTORY_ROWS + 1,
    input.row.home ?? null
  )
    .filter((r) => r.id !== input.row.id)
    .map((r) => pipelineHistoryRow(r, input.machineName));
  const live = run.state === "running" || run.state === "queued";
  const session = run.startedBy
    ? {
        id: run.startedBy.sessionId,
        exists: !!getDb()
          .prepare(`SELECT 1 FROM sessions WHERE id = ?`)
          .get(run.startedBy.sessionId),
      }
    : null;
  const pipeline: PipelinePage | null = input.def
    ? {
        facts: run.pipeline!,
        definition: input.def,
        text: input.row.text,
        stepPages,
        answers,
      }
    : null;
  return {
    run,
    graph,
    summary: null,
    steps,
    notes: null,
    kept: null,
    changes: null,
    earlier: earlierRuns(history, run.id),
    usual: live ? usualTime(history) : null,
    tail: null,
    session,
    logKind: null,
    pipeline,
  };
}
