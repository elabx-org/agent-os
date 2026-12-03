"use client";

import { keepWords, stepFacts } from "@/lib/pipelines/screen";
import type { PipelineStepDef } from "@/lib/pipelines/types";
import { cn } from "@/lib/utils";

/** Code stays in code letters, on the page's own light surface (as CommandFacts) */
export const CODE_BOX =
  "bg-nx-b1 border-border nx-desk:text-[length:var(--nx-fs-sm)] w-full min-w-0 overflow-x-hidden overflow-y-auto rounded-[10px] border px-3 py-2 font-mono text-[13px] [overflow-wrap:anywhere] whitespace-pre-wrap";

/**
 * A pipeline's steps in order, as they will run: each step's name, its
 * exact command, its time limit and what it keeps; a step that arrives
 * with the simulator says that nothing runs for it. Every word is drawn as
 * text: names and commands are the file's, never followed
 */
export function PipelineSteps({
  steps,
  failedAt = null,
}: {
  steps: readonly PipelineStepDef[];
  /** A step to mark as the one that failed */
  failedAt?: number | null;
}) {
  return (
    <ol aria-label="Steps" className="flex min-w-0 flex-col gap-3">
      {steps.map((s, i) => {
        const f = stepFacts(s);
        const meta = [
          f.limit,
          f.keepGoing ? "Keeps going if it fails" : null,
          keepWords(f.keep),
        ].filter(Boolean);
        return (
          <li
            key={i}
            className="flex min-w-0 gap-2.5"
            aria-label={`Step ${i + 1}: ${f.name}`}
          >
            <span
              aria-hidden
              className={cn(
                "nx-desk:h-[20px] nx-desk:w-[20px] nx-desk:text-[11px] mt-px grid h-[22px] w-[22px] flex-none place-items-center rounded-full text-[12px] font-semibold tabular-nums",
                failedAt === i
                  ? "bg-nx-bad text-white"
                  : "bg-foreground/[0.08] text-muted-foreground"
              )}
            >
              {i + 1}
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <p className="nx-desk:text-[length:var(--nx-fs)] text-[15px] font-medium [overflow-wrap:anywhere]">
                {f.name}
                {failedAt === i && (
                  <span className="text-nx-bad font-normal"> · Failed</span>
                )}
              </p>
              {f.command !== null ? (
                <pre className={cn(CODE_BOX, "max-h-[30vh]")}>{f.command}</pre>
              ) : (
                <p className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] text-[14px]">
                  {f.note}
                </p>
              )}
              {meta.length > 0 && (
                <p className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] text-[13px] [overflow-wrap:anywhere]">
                  {meta.join(" · ")}
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
