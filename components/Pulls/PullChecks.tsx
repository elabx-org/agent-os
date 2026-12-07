"use client";

import { useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  X,
} from "lucide-react";
import { RunMark } from "@/components/Runs/RunMark";
import { usePullCheck } from "@/data/pulls";
import type {
  Blocker,
  CheckState,
  PullCheck,
  PullView,
} from "@/lib/pulls/types";
import {
  NOTHING_BLOCKING,
  NOT_READY,
  SEND_CHECK_LABEL,
  SENT_FAILURE_TOAST,
  blockerText,
  checkStateWord,
  checksLine,
  cleanMergeLine,
  localLine,
  logLine,
  partLine,
  unsavedWords,
} from "@/lib/pulls/words";
import { durationText, runStateWord } from "@/lib/runs/format";
import { cn } from "@/lib/utils";
import { openPage } from "@/stores/workspacePage";
import { checkDraftFor, checkTook, sha7, sortChecks } from "./filters";
import { AutofixRow } from "./PullAutofix";
import { PlainLine, Retry } from "./PullList";
import { ChecksDiffer, RunChecks } from "./PullRunChecks";
import { choiceFor, DraftPreview, SendBar, type SendCtx } from "./SendBar";

/** A section's small heading, as Runs' aside has them */
export function SectionHead({
  children,
  right,
}: {
  children: React.ReactNode;
  right?: React.ReactNode;
}) {
  return (
    <h3 className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] flex min-w-0 items-baseline gap-2 px-1 text-[13px] font-semibold">
      <span className="min-w-0 truncate">{children}</span>
      {right !== undefined && (
        <>
          <span className="flex-1" />
          <span className="flex-none font-normal tabular-nums">{right}</span>
        </>
      )}
    </h3>
  );
}

export type Tone = "bad" | "warn" | "ok" | "q";

export function Dot({ tone, word }: { tone: Tone; word: string }) {
  const base =
    "relative grid h-[18px] w-[18px] flex-none place-items-center rounded-full nx-desk:h-4 nx-desk:w-4";
  const icon = "h-[11px] w-[11px] nx-desk:h-[10px] nx-desk:w-[10px]";
  const sr = <span className="sr-only">{word}</span>;
  if (tone === "bad")
    return (
      <span className={cn(base, "bg-nx-bad-bg text-nx-bad")}>
        <X aria-hidden className={icon} strokeWidth={3} />
        {sr}
      </span>
    );
  if (tone === "ok")
    return (
      <span className={cn(base, "bg-nx-ok-bg text-nx-ok")}>
        <Check aria-hidden className={icon} strokeWidth={3} />
        {sr}
      </span>
    );
  if (tone === "warn")
    return (
      <span className={cn(base, "bg-nx-warn-bg text-nx-warn")}>
        <span aria-hidden className="text-[11px] leading-none font-bold">
          !
        </span>
        {sr}
      </span>
    );
  return (
    <span className={base}>
      <span
        aria-hidden
        className="border-nx-q absolute inset-0 rounded-full border-[1.5px] border-dashed"
      />
      {sr}
    </span>
  );
}

const BLOCKER_TONE: Record<Blocker["kind"], Tone> = {
  checks_failing: "bad",
  conflicts: "bad",
  changes_requested: "warn",
  threads_open: "warn",
  checks_running: "q",
  draft: "q",
  review_required: "q",
  behind: "q",
  blocked: "q",
  unknown: "q",
};

/** "Not ready to merge" and GitHub's reasons, in plain words */
export function Blockers({ view }: { view: PullView }) {
  const base = view.pull.base;
  const none = view.blockers.length === 0;
  return (
    <section
      aria-label={none ? NOTHING_BLOCKING : NOT_READY}
      data-pull-blockers
      className="flex min-w-0 flex-col gap-2"
    >
      <h3 className="nx-desk:text-[length:var(--nx-fs)] flex items-center gap-2 px-1 text-[15px] font-semibold">
        <Dot
          tone={none ? "ok" : "bad"}
          word={none ? "Nothing blocking" : "Blocked"}
        />
        {none ? NOTHING_BLOCKING : NOT_READY}
      </h3>
      <ul className="flex flex-col gap-1.5 px-1">
        {view.blockers.map((b) => (
          <li
            key={b.kind}
            className="nx-desk:text-[length:var(--nx-fs-sm)] flex min-w-0 items-center gap-2 text-[14px]"
          >
            <Dot tone={BLOCKER_TONE[b.kind]} word="" />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {blockerText(b, base)}
            </span>
          </li>
        ))}
        {view.cleanMerge && (
          <li className="nx-desk:text-[length:var(--nx-fs-sm)] flex min-w-0 items-center gap-2 text-[14px]">
            <Dot tone="ok" word="" />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {cleanMergeLine(base)}
            </span>
          </li>
        )}
      </ul>
    </section>
  );
}

const STATE_TONE: Record<CheckState, string> = {
  failed: "text-nx-bad",
  running: "text-nx-run",
  passed: "text-muted-foreground",
  skipped: "text-muted-foreground",
  neutral: "text-muted-foreground",
};

/** A check's mark: Runs' marks for the states they share */
export function CheckMark({ state }: { state: CheckState }) {
  if (state === "skipped" || state === "neutral")
    return <RunMark state="cancelled" />;
  return <RunMark state={state} />;
}

/** "GitHub checks · 7d2e4b1": compact rows (name, state word, duration) */
export function CheckSummary({
  view,
  touch,
}: {
  view: PullView;
  touch: boolean;
}) {
  const checks = sortChecks(view.checks);
  return (
    <section
      aria-label="GitHub checks"
      data-pull-checks-short
      className="flex min-w-0 flex-col gap-1"
    >
      <SectionHead right={sha7(view.pull.headSha)}>GitHub checks</SectionHead>
      {checks.length === 0 ? (
        <PlainLine className="px-1">{checksLine(view.pull.checks)}</PlainLine>
      ) : (
        <ul className="flex flex-col">
          {checks.map((c, i) => (
            <li
              key={`${c.name}:${i}`}
              className={cn(
                "flex min-w-0 items-center gap-2.5 px-1",
                touch ? "min-h-[40px]" : "min-h-[32px]"
              )}
            >
              <CheckMark state={c.state} />
              <span className="nx-desk:text-[length:var(--nx-fs-sm)] min-w-0 flex-1 truncate text-[14px]">
                {c.name}
              </span>
              <span
                className={cn(
                  "nx-desk:text-[length:var(--nx-fs-xs)] flex-none text-[12px] tabular-nums",
                  STATE_TONE[c.state]
                )}
              >
                {checkStateWord(c.state)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Runs on AgentOS for the same commit, or the chat's latest; why they
 * differ from GitHub's checks when they do; and "Run checks on <machine>"
 */
export function LocalRuns({ view, touch }: { view: PullView; touch: boolean }) {
  if (view.local.state === "off") return null;
  const { match, runs } = view.local;
  const { heading, line } = localLine(match, sha7(view.pull.headSha));
  return (
    <section
      aria-label={heading}
      data-pull-local={match ?? "none"}
      className="flex min-w-0 flex-col gap-2"
    >
      <SectionHead>{heading}</SectionHead>
      {line && <PlainLine className="px-1">{line}</PlainLine>}
      {runs.length > 0 && (
        <ul className="flex flex-col">
          {runs.map((r) => {
            const meta = [
              r.trigger ? `Started by ${r.trigger}` : null,
              r.machine,
              runStateWord(r.state),
              r.durationMs === null ? null : durationText(r.durationMs),
              unsavedWords(r.unsaved),
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => openPage({ kind: "runs", runId: r.id })}
                  aria-label={`${r.title}, ${meta}. Open the run`}
                  className={cn(
                    "hover:bg-accent active:bg-accent focus-visible:ring-ring flex w-full min-w-0 items-center gap-2.5 rounded-[8px] px-1.5 text-left focus-visible:ring-2 focus-visible:outline-none",
                    touch ? "min-h-[44px] py-1.5" : "min-h-[38px] py-1"
                  )}
                >
                  <RunMark state={r.state} />
                  <span className="flex min-w-0 flex-col">
                    <span className="nx-desk:text-[length:var(--nx-fs)] truncate text-[14px]">
                      {r.title}
                    </span>
                    <span className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] text-[12px] [overflow-wrap:anywhere]">
                      {meta}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <ChecksDiffer view={view} />
      <RunChecks view={view} />
    </section>
  );
}

/** One failed check, opened: its summary, the end of its log, Send */
function CheckOpen({
  view,
  check,
  send,
}: {
  view: PullView;
  check: PullCheck;
  send: SendCtx;
}) {
  const { data, isPending, isError, refetch } = usePullCheck(
    view.pull.repo,
    view.pull.number,
    check.name
  );
  const sendable = choiceFor(send, "failure").kind !== "blocked";
  const [log, setLog] = useState(false);
  if (isPending)
    return <PlainLine className="px-1">Reading this check…</PlainLine>;
  if (isError || !data)
    return (
      <Retry
        line="AgentOS couldn't read this check."
        retry={() => void refetch()}
      />
    );
  if (data.state !== "ok")
    return (
      <Retry
        line={partLine(data.state, "this check")}
        retry={() => void refetch()}
      />
    );
  const noLog = logLine(data.log);
  const text = checkDraftFor(view.pull, check, data);
  return (
    <div
      className="flex min-w-0 flex-col gap-2.5 px-1 pb-2"
      data-pull-check-open
    >
      {data.title && (
        <p className="nx-desk:text-[length:var(--nx-fs)] text-[15px] font-medium [overflow-wrap:anywhere]">
          {data.title}
        </p>
      )}
      {data.summary && (
        <p className="text-foreground/85 nx-desk:text-[length:var(--nx-fs-sm)] max-h-[240px] overflow-y-auto text-[14px] leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap">
          {data.summary}
        </p>
      )}
      {noLog ? (
        <PlainLine>{noLog}</PlainLine>
      ) : (
        <div className="flex min-w-0 flex-col gap-2">
          <div>
            <button
              type="button"
              onClick={() => setLog(!log)}
              aria-expanded={log}
              className="pill pill-secondary nx-desk:h-[var(--nx-btn-sm)] nx-desk:text-[length:var(--nx-fs-sm)] inline-flex h-[38px] items-center gap-1.5 px-3.5 text-[14px]"
            >
              {log ? (
                <ChevronDown aria-hidden className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight aria-hidden className="h-3.5 w-3.5" />
              )}
              {log ? "Hide the log" : "Show the log"}
            </button>
          </div>
          {log && (
            <div
              ref={(el) => {
                // The end of a log is what matters: open at its foot
                if (el) el.scrollTop = el.scrollHeight;
              }}
              role="log"
              aria-label={`The last ${data.tail.length} lines of the log`}
              className="run-log nx-desk:text-[12px] max-h-[360px] overflow-y-auto rounded-[10px] px-3 py-2.5 font-mono text-[12.5px] leading-[1.45] [overflow-wrap:anywhere] whitespace-pre-wrap"
            >
              {data.tail.join("\n")}
            </div>
          )}
        </div>
      )}
      <SendBar
        send={send}
        what="failure"
        label={SEND_CHECK_LABEL}
        landed={SENT_FAILURE_TOAST}
        text={text}
        disabled={false}
      />
      {sendable && <DraftPreview text={text} />}
    </div>
  );
}

/** The Checks tab: GitHub's checks (a failed one opens) and Local runs */
export function ChecksTab({
  view,
  send,
  touch,
}: {
  view: PullView;
  send: SendCtx;
  touch: boolean;
}) {
  const checks = sortChecks(view.checks);
  const [open, setOpen] = useState<string | null>(
    () => checks.find((c) => c.state === "failed")?.name ?? null
  );
  return (
    <div className="flex min-w-0 flex-col gap-5" data-pull-tab="checks">
      <section
        aria-label="GitHub checks"
        className="flex min-w-0 flex-col gap-1"
      >
        <SectionHead
          right={checks.length ? checksLine(view.pull.checks) : undefined}
        >
          {`GitHub checks · ${sha7(view.pull.headSha)}`}
        </SectionHead>
        {checks.length === 0 && (
          <PlainLine className="px-1">{checksLine(view.pull.checks)}</PlainLine>
        )}
        <ul className="flex flex-col gap-px">
          {checks.map((c, i) => {
            const took = checkTook(c);
            const failed = c.state === "failed";
            const isOpen = failed && open === c.name;
            const body = (
              <>
                <CheckMark state={c.state} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="nx-desk:text-[length:var(--nx-fs)] truncate text-[15px] font-medium">
                    {c.name}
                  </span>
                  {(c.workflow || c.description) && (
                    <span className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] truncate text-[12px]">
                      {[c.workflow, c.description].filter(Boolean).join(" · ")}
                    </span>
                  )}
                </span>
                <span
                  className={cn(
                    "nx-desk:text-[length:var(--nx-fs-xs)] flex-none text-[12px] font-medium",
                    STATE_TONE[c.state]
                  )}
                >
                  {checkStateWord(c.state)}
                </span>
                <span className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] w-[64px] flex-none text-right text-[12px] tabular-nums">
                  {took}
                </span>
              </>
            );
            const row = cn(
              "flex w-full min-w-0 items-center gap-2.5 rounded-[10px] px-2 text-left",
              touch ? "min-h-[52px] py-2" : "min-h-[44px] py-1.5"
            );
            return (
              <li key={`${c.name}:${i}`} className="flex min-w-0 flex-col">
                {failed ? (
                  <button
                    type="button"
                    onClick={() => setOpen(isOpen ? null : c.name)}
                    aria-expanded={isOpen}
                    className={cn(
                      row,
                      "hover:bg-accent focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-none",
                      isOpen && "bg-nx-bad-bg/60"
                    )}
                  >
                    {body}
                    {isOpen ? (
                      <ChevronDown
                        aria-hidden
                        className="text-muted-foreground h-4 w-4 flex-none"
                      />
                    ) : (
                      <ChevronRight
                        aria-hidden
                        className="text-muted-foreground h-4 w-4 flex-none"
                      />
                    )}
                  </button>
                ) : (
                  <div className={row}>{body}</div>
                )}
                {isOpen && (
                  <div className="flex min-w-0 flex-col gap-2 pt-2 pl-8">
                    {c.url && (
                      <a
                        href={c.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-nx-ac2 nx-desk:text-[length:var(--nx-fs-sm)] inline-flex min-h-[38px] items-center gap-1 self-start px-1 text-[14px] font-medium hover:underline"
                      >
                        Open on GitHub
                        <ExternalLink aria-hidden className="h-3.5 w-3.5" />
                      </a>
                    )}
                    <CheckOpen view={view} check={c} send={send} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>
      <AutofixRow view={view} hubName={send.hubName} />
      <LocalRuns view={view} touch={touch} />
    </div>
  );
}
