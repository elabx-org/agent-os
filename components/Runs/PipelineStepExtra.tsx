"use client";

import { useState } from "react";
import { answerApproveStep } from "@/data/pipelines";
import { PipelineError } from "@/data/pipelines";
import { failedTestsLine, testCounts } from "@/lib/pipelines/junit";
import { untilWords } from "@/lib/pipelines/screen";
import type {
  PipelineStepFacts,
  TestCase,
  TestSummary,
} from "@/lib/pipelines/types";
import { durationText } from "@/lib/runs/format";
import { cn } from "@/lib/utils";

const LABEL =
  "text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] text-[13px] font-semibold";
const TEXT =
  "nx-desk:text-[length:var(--nx-fs-sm)] text-[14px] [overflow-wrap:anywhere]";
const BOX =
  "bg-nx-b1 border-border w-full min-w-0 rounded-[10px] border px-3 py-2 whitespace-pre-wrap";

/**
 * What a pipeline step of a new kind shows above its tabs on the run page:
 * an agent step's task and Claude's answer, an approve step's question
 * with the owner's Approve and Reject, and any step's test report (its
 * counts, the failed tests with their messages first, the slowest; the raw
 * output stays on the Log tab). Plain text only: every word is the file's
 * or the report's, never followed
 */
export function PipelineStepExtra({
  facts,
  index,
  answer,
  run,
  touch,
  now,
  onAnswered,
}: {
  facts: PipelineStepFacts;
  index: number;
  /** An agent step's answer, once Claude answered */
  answer: string | null;
  /** The run (its pl_ id), its pipeline and project, for an approval */
  run: { id: string; file: string; project: string; live: boolean };
  touch: boolean;
  now: number;
  onAnswered: () => void;
}) {
  const parts: React.ReactNode[] = [];
  if (facts.task != null)
    parts.push(
      <section key="task" data-pipeline-task="" className="flex flex-col gap-1">
        <h4 className={LABEL}>Task for Claude</h4>
        <p className={cn(BOX, TEXT)}>{facts.task}</p>
        {answer !== null && (
          <>
            <h4 className={cn(LABEL, "mt-1.5")}>Claude answered</h4>
            <p data-pipeline-answer="" className={cn(BOX, TEXT)}>
              {answer}
            </p>
          </>
        )}
      </section>
    );
  if (facts.question != null)
    parts.push(
      <ApproveBox
        key="approve"
        facts={facts}
        index={index}
        run={run}
        touch={touch}
        now={now}
        onAnswered={onAnswered}
      />
    );
  if (facts.tests) parts.push(<TestReport key="tests" t={facts.tests} />);
  if (parts.length === 0) return null;
  return <div className="flex min-w-0 flex-col gap-3">{parts}</div>;
}

function ApproveBox({
  facts,
  index,
  run,
  touch,
  now,
  onAnswered,
}: {
  facts: PipelineStepFacts;
  index: number;
  run: { id: string; file: string; project: string; live: boolean };
  touch: boolean;
  now: number;
  onAnswered: () => void;
}) {
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const asking = facts.asking && run.live ? facts.asking : null;
  const send = async (answer: "approve" | "reject") => {
    setBusy(answer);
    setRefused(null);
    try {
      await answerApproveStep(run.id, {
        step: index,
        answer,
        file: run.file,
        project: run.project,
      });
      onAnswered();
    } catch (e) {
      setRefused(
        e instanceof PipelineError || e instanceof Error
          ? e.message
          : "It didn't work."
      );
    } finally {
      setBusy(null);
    }
  };
  const pill = cn(
    "pill focus-visible:ring-ring max-w-full focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50",
    touch
      ? "h-[44px] px-4 text-[15px]"
      : "h-[var(--nx-btn-sm)] px-3 text-[length:var(--nx-fs-sm)]"
  );
  return (
    <section
      data-pipeline-approve=""
      data-asking={asking ? "" : undefined}
      className={cn(
        "flex min-w-0 flex-col gap-2 rounded-[10px] border px-3 py-2.5",
        asking ? "bg-nx-warn-bg border-transparent" : "bg-nx-b1 border-border"
      )}
    >
      <h4 className={LABEL}>{asking ? "Waiting for you" : "Question"}</h4>
      <p className={cn(TEXT, "font-medium whitespace-pre-wrap")}>
        {facts.question}
      </p>
      {asking ? (
        <>
          <p className={cn(TEXT, "text-muted-foreground")}>
            {`Approve to go on, or reject to stop the run. If nobody answers by ${untilWords(asking.until, now)}, the run fails.`}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              data-testid="pipeline-approve"
              disabled={busy !== null}
              onClick={() => void send("approve")}
              className={cn(pill, "pill-primary")}
            >
              {busy === "approve" ? "Approving…" : "Approve"}
            </button>
            <button
              type="button"
              data-testid="pipeline-reject"
              disabled={busy !== null}
              onClick={() => void send("reject")}
              className={cn(pill, "pill-secondary")}
            >
              {busy === "reject" ? "Rejecting…" : "Reject"}
            </button>
          </div>
        </>
      ) : (
        facts.line && (
          <p className={cn(TEXT, "text-muted-foreground")}>{facts.line}</p>
        )
      )}
      {refused && (
        <p role="alert" className={cn(TEXT, "text-nx-bad")}>
          {refused}
        </p>
      )}
    </section>
  );
}

const msText = (ms: number | null) => (ms === null ? null : durationText(ms));

function CaseRow({ c, failed }: { c: TestCase; failed: boolean }) {
  const took = msText(c.ms);
  return (
    <li className="flex min-w-0 flex-col gap-0.5">
      <p className={cn(TEXT, "flex min-w-0 gap-2")}>
        <span
          className={cn(
            "min-w-0 flex-1 [overflow-wrap:anywhere]",
            failed && "font-medium"
          )}
        >
          {c.suite ? `${c.name} · ${c.suite}` : c.name}
        </span>
        {took && (
          <span className="text-muted-foreground flex-none tabular-nums">
            {took}
          </span>
        )}
      </p>
      {failed && c.message && (
        <p
          className={cn(
            BOX,
            "nx-desk:text-[length:var(--nx-fs-xs)] max-h-[8lh] overflow-x-hidden overflow-y-auto font-mono text-[12px] [overflow-wrap:anywhere]"
          )}
        >
          {c.message}
        </p>
      )}
    </li>
  );
}

function TestReport({ t }: { t: TestSummary }) {
  const failedLine = failedTestsLine(t);
  const took = msText(t.ms);
  return (
    <section
      data-pipeline-tests=""
      className="bg-nx-b1 border-border flex min-w-0 flex-col gap-2 rounded-[10px] border px-3 py-2.5"
    >
      <h4 className={LABEL}>Test report</h4>
      <p className={cn(TEXT, "flex flex-wrap gap-x-3 gap-y-0.5 font-medium")}>
        <span className="text-nx-ok">{`${t.passed} passed`}</span>
        {t.failed > 0 && (
          <span className="text-nx-bad">{`${t.failed} failed`}</span>
        )}
        {t.skipped > 0 && (
          <span className="text-muted-foreground">{`${t.skipped} skipped`}</span>
        )}
        {took && (
          <span className="text-muted-foreground font-normal">{took}</span>
        )}
      </p>
      <span className="sr-only">{testCounts(t)}</span>
      {failedLine && <p className={cn(TEXT, "text-nx-bad")}>{failedLine}</p>}
      {t.failures.length > 0 && (
        <ul aria-label="Failed tests" className="flex min-w-0 flex-col gap-2">
          {t.failures.map((c, i) => (
            <CaseRow key={`f${i}`} c={c} failed />
          ))}
        </ul>
      )}
      {t.slowest.length > 0 && (
        <>
          <h5 className={cn(LABEL, "mt-1")}>Slowest</h5>
          <ul
            aria-label="Slowest tests"
            className="flex min-w-0 flex-col gap-1"
          >
            {t.slowest.map((c, i) => (
              <CaseRow key={`s${i}`} c={c} failed={false} />
            ))}
          </ul>
        </>
      )}
      <p className={cn(TEXT, "text-muted-foreground")}>
        {`From ${t.files.join(", ")}${t.partial ? ". Only the first tests were read." : ""}. The full output is on the Log tab.`}
      </p>
    </section>
  );
}
