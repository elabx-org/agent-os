"use client";

import { useId, useState } from "react";
import { Play } from "lucide-react";
import { usePullDiffer, usePullPipelines, useRunChecks } from "@/data/pulls";
import { differingRun } from "@/lib/pulls/differ";
import {
  DIFFER_ERROR,
  DIFFER_READING,
  DIFFER_TITLE,
  RUN_CHECKS_WORDS,
  differHead,
  noPipelineLine,
  runChecksLabel,
} from "@/lib/pulls/run-checks-words";
import type { PullView, RunChecksPipeline } from "@/lib/pulls/types";
import { partLine } from "@/lib/pulls/words";
import { cn } from "@/lib/utils";
import { PlainLine, Retry } from "./PullList";

const pickKey = (p: Pick<RunChecksPipeline, "project" | "file">) =>
  `${p.project.id}/${p.file}`;

/**
 * "Run checks on <machine>": one of the project's saved, approved
 * pipelines on the pull request's head commit, as a clean checkout on the
 * pipeline's machine. The owner picks which; the last pick per project is
 * kept on the server. A fork's pull request offers nothing and says why
 */
export function RunChecks({ view }: { view: PullView }) {
  const { pull } = view;
  const { data, isPending, isError, refetch } = usePullPipelines(
    pull.repo,
    pull.number,
    true
  );
  const start = useRunChecks();
  const selectId = useId();
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ line: string; ok: boolean } | null>(
    null
  );

  let body: React.ReactNode;
  if (isPending)
    body = (
      <PlainLine>
        <span data-pull-run-checks-why="reading">
          {RUN_CHECKS_WORDS.reading}
        </span>
      </PlainLine>
    );
  else if (isError || !data)
    body = (
      <Retry line={RUN_CHECKS_WORDS.readError} retry={() => void refetch()} />
    );
  else if (data.state === "off")
    body = (
      <PlainLine>
        <span data-pull-run-checks-why="off">{RUN_CHECKS_WORDS.off}</span>
      </PlainLine>
    );
  else if (data.state !== "ok")
    body = (
      <Retry
        line={partLine(data.state, "this pull request")}
        retry={() => void refetch()}
      />
    );
  else if (!data.projects.length)
    body = (
      <PlainLine>
        <span data-pull-run-checks-why="no_project">
          {RUN_CHECKS_WORDS.noFolder}
        </span>
      </PlainLine>
    );
  else if (!data.pipelines.length)
    body = (
      <PlainLine>
        <span data-pull-run-checks-why="none">
          {noPipelineLine(
            data.projects.map((p) => p.name),
            data.notApproved
          )}
        </span>
      </PlainLine>
    );
  else {
    const list = data.pipelines;
    const lastPicked = list.find((p) => data.last[p.project.id] === p.file);
    const chosen =
      list.find((p) => pickKey(p) === picked) ?? lastPicked ?? list[0];
    const manyProjects = data.projects.length > 1;
    const why = data.fork
      ? RUN_CHECKS_WORDS.fork
      : !data.open
        ? RUN_CHECKS_WORDS.closed
        : chosen.why;
    const go = async () => {
      setBusy(true);
      setResult(null);
      try {
        const answer = await start({
          repo: pull.repo,
          number: pull.number,
          head: pull.headSha,
          project: chosen.project.id,
          file: chosen.file,
          hash: chosen.hash,
        });
        setResult({ line: answer.line, ok: answer.state === "started" });
      } finally {
        setBusy(false);
      }
    };
    body = (
      <div className="flex min-w-0 flex-col gap-2">
        {list.length > 1 && (
          <div className="flex min-w-0 flex-col gap-1">
            <label
              htmlFor={selectId}
              className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] text-[12px]"
            >
              Pipeline
            </label>
            <select
              id={selectId}
              data-pull-run-checks-pick
              value={pickKey(chosen)}
              disabled={busy}
              onChange={(e) => {
                setPicked(e.target.value);
                setResult(null);
              }}
              className="bg-nx-b2 border-nx-ln nx-desk:min-h-[var(--nx-btn-sm)] nx-desk:text-[length:var(--nx-fs-sm)] min-h-[44px] w-full min-w-0 rounded-[10px] border px-2.5 text-[15px]"
            >
              {list.map((p) => (
                <option key={pickKey(p)} value={pickKey(p)}>
                  {manyProjects ? `${p.name} · ${p.project.name}` : p.name}
                </option>
              ))}
            </select>
          </div>
        )}
        {list.length === 1 && (
          <PlainLine>{`Pipeline: ${chosen.name}`}</PlainLine>
        )}
        <button
          type="button"
          data-pull-run-checks-start
          disabled={busy || !!why}
          onClick={() => void go()}
          className="pill pill-secondary nx-desk:h-[var(--nx-btn-sm)] nx-desk:text-[length:var(--nx-fs-sm)] inline-flex h-[44px] max-w-full min-w-0 items-center justify-center gap-1.5 self-start px-4 text-[15px] disabled:opacity-50"
        >
          <Play aria-hidden className="h-4 w-4 flex-none" />
          <span className="min-w-0 truncate">
            {busy ? "Starting…" : runChecksLabel(chosen.machine.name)}
          </span>
        </button>
        {why && (
          <PlainLine className="text-[13px]">
            <span
              data-pull-run-checks-why={
                data.fork ? "fork" : !data.open ? "closed" : "machine"
              }
            >
              {why}
            </span>
          </PlainLine>
        )}
        {result && (
          <p
            role={result.ok ? "status" : "alert"}
            data-pull-run-checks-line={result.ok ? "started" : "refused"}
            className={cn(
              "nx-desk:text-[length:var(--nx-fs-xs)] text-[13px] [overflow-wrap:anywhere]",
              result.ok ? "text-muted-foreground" : "text-nx-bad"
            )}
          >
            {result.line}
          </p>
        )}
      </div>
    );
  }
  return (
    <div data-pull-run-checks className="flex min-w-0 flex-col gap-2 px-1">
      {body}
    </div>
  );
}

/**
 * "Why local and GitHub checks differ": shown only when the newest local
 * run on the head commit and GitHub's checks ended differently. Concrete
 * differences only, read from what both sides report
 */
export function ChecksDiffer({ view }: { view: PullView }) {
  const run = differingRun(view.checks, view.local);
  const { data, isPending, isError, refetch } = usePullDiffer(
    view.pull.repo,
    view.pull.number,
    run ? `${run.id}:${run.state}` : null
  );
  if (!run) return null;
  let body: React.ReactNode;
  if (isPending) body = <PlainLine>{DIFFER_READING}</PlainLine>;
  else if (isError || !data)
    body = <Retry line={DIFFER_ERROR} retry={() => void refetch()} />;
  else if (data.state !== "ok")
    body = (
      <Retry
        line={partLine(data.state, "GitHub's checks")}
        retry={() => void refetch()}
      />
    );
  else if (!data.differ) return null;
  else
    body = (
      <ul className="flex min-w-0 list-disc flex-col gap-1 pl-5">
        {data.lines.map((l, i) => (
          <li
            key={i}
            className="nx-desk:text-[length:var(--nx-fs-sm)] text-[14px] leading-relaxed [overflow-wrap:anywhere]"
          >
            {l}
          </li>
        ))}
      </ul>
    );
  return (
    <section
      aria-label={DIFFER_TITLE}
      data-pull-differ
      className="bg-nx-warn-bg/40 flex min-w-0 flex-col gap-1.5 rounded-[12px] px-3 py-2.5"
    >
      <h4 className="nx-desk:text-[length:var(--nx-fs)] text-[14px] font-semibold">
        {DIFFER_TITLE}
      </h4>
      <PlainLine className="text-[13px]">
        {differHead(run.state === "passed", run.machine)}
      </PlainLine>
      {body}
    </section>
  );
}
