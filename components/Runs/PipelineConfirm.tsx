"use client";

import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PipelineError } from "@/data/pipelines";
import { useSpreadFold } from "@/components/views/SessionSpread";
import { FOLD_CLEAR } from "@/hooks/useHinge";
import { useViewport } from "@/hooks/useViewport";
import type { PipelineChanges } from "@/lib/pipelines/changes";
import {
  confirmText,
  ownerProblem,
  type ConfirmInput,
} from "@/lib/pipelines/screen";
import { PIPELINE_REFUSALS, type PipelineStepDef } from "@/lib/pipelines/types";
import type { RunView } from "@/lib/runs/types";
import { cn } from "@/lib/utils";
import { openPage } from "@/stores/workspacePage";
import { PipelineSteps } from "./PipelineSteps";
import { ChangeList } from "./PipelineText";
import { useRunsLayout } from "./layout";

/**
 * On the open Duo the sheet keeps to the right page, clear of the hinge;
 * elsewhere it sits where every dialog does
 */
export function useFoldStyle(): React.CSSProperties | undefined {
  const fold = useSpreadFold();
  const { isTouch } = useViewport();
  if (!fold) return undefined;
  const clear = fold.end > fold.start ? 0 : FOLD_CLEAR;
  const left = Math.ceil(fold.end + clear) + (isTouch ? 0 : 16);
  return isTouch
    ? { left, right: 0, width: "auto", maxWidth: "none", margin: 0 }
    : { left, right: 16, width: "auto", maxWidth: "none", translate: "0 -50%" };
}

/** Touch-sized controls wherever the run page has them (not the desktop bar) */
export function useTouchSizes(): boolean {
  const { isTouch } = useViewport();
  const { bar, mode } = useRunsLayout();
  return !bar && (isTouch || mode !== "desktop");
}

export const PILL =
  "pill nx-desk:h-[var(--nx-btn-sm)] nx-desk:text-[length:var(--nx-fs-sm)] h-[44px] px-4 text-[15px] disabled:opacity-50";

/** The file changed after it was shown: a 409 that says so */
export const isChanged = (e: unknown) =>
  e instanceof PipelineError &&
  e.status === 409 &&
  (e.conflict === "changed" || e.message === PIPELINE_REFUSALS.changed);

/**
 * Before anything runs: where, on whose code, and every step's exact
 * command, parsed from the same bytes the server will run. Running a
 * version the owner hasn't approved approves it, and this says so
 */
export function PipelineConfirmBody({
  input,
  steps,
  changes = null,
  run,
  onCancel,
  onDone,
  onShowNew,
  onRefused,
  stepsFrom = 0,
}: {
  input: ConfirmInput;
  steps: readonly PipelineStepDef[];
  /** Changed since the owner approved it: what changed, said first */
  changes?: PipelineChanges | null;
  run: () => Promise<RunView>;
  onCancel: () => void;
  onDone: () => void;
  /** After a 409: show the pipeline as it is now */
  onShowNew: (() => void) | null;
  /** It didn't start: the refusal, for the caller to act on too */
  onRefused?: (error: unknown) => void;
  /** The steps shown start at this one ("run again from") */
  stepsFrom?: number;
}) {
  const text = confirmText({ ...input, noChangeList: !changes });
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);

  const go = async () => {
    setBusy(true);
    setRefused(null);
    setChanged(false);
    try {
      const started = await run();
      onDone();
      openPage({ kind: "runs", runId: started.id });
    } catch (e) {
      if (isChanged(e)) setChanged(true);
      else
        setRefused(
          e instanceof Error ? ownerProblem(e.message) : "It didn't start."
        );
      onRefused?.(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <p className="nx-desk:text-[length:var(--nx-fs)] text-[15px]">
        {text.body}
      </p>
      {text.again && (
        <p className="text-muted-foreground nx-desk:text-[length:var(--nx-fs)] text-[14px]">
          {text.again}
        </p>
      )}
      {changes && (
        <section
          aria-label="Changed since you approved it"
          className="bg-nx-warn-bg flex min-w-0 flex-col gap-2.5 rounded-[10px] px-3 py-2.5"
        >
          <h3 className="nx-desk:text-[length:var(--nx-fs)] text-[15px] font-semibold">
            Changed since you approved it
          </h3>
          <ChangeList changes={changes.changes} />
        </section>
      )}
      <PipelineSteps
        steps={steps}
        marks={changes?.marks ?? null}
        start={stepsFrom}
      />
      {text.approval && (
        <p className="bg-nx-warn-bg nx-desk:text-[length:var(--nx-fs-sm)] rounded-[10px] px-3 py-2 text-[14px]">
          {text.approval}
        </p>
      )}
      {changed && (
        <div
          role="alert"
          className="bg-nx-b1 border-border flex flex-col items-start gap-2 rounded-[10px] border px-3 py-2.5"
        >
          <p className="nx-desk:text-[length:var(--nx-fs)] text-[14px]">
            {PIPELINE_REFUSALS.changed}
          </p>
          {onShowNew && (
            <button
              type="button"
              onClick={onShowNew}
              className={cn(PILL, "pill-secondary")}
            >
              Show the new version
            </button>
          )}
        </div>
      )}
      {refused && (
        <p
          role="alert"
          className="text-nx-bad nx-desk:text-[length:var(--nx-fs)] text-[14px] [overflow-wrap:anywhere]"
        >
          {refused}
        </p>
      )}
      <div className="flex flex-col-reverse gap-2 min-[440px]:flex-row min-[440px]:justify-end">
        <button
          type="button"
          onClick={onCancel}
          className={cn(PILL, "pill-secondary")}
        >
          Not now
        </button>
        <button
          type="button"
          onClick={() => void go()}
          disabled={busy || changed}
          className={cn(PILL, "pill-primary max-w-full min-w-0 px-5")}
        >
          <span className="truncate">{busy ? "Starting…" : text.button}</span>
        </button>
      </div>
    </div>
  );
}

/** The confirmation by itself, for a run page's "Run again" */
export function PipelineConfirmDialog({
  open,
  onClose,
  input,
  steps,
  run,
  onRefused,
  stepsFrom,
}: {
  open: boolean;
  onClose: () => void;
  input: ConfirmInput;
  steps: readonly PipelineStepDef[];
  run: () => Promise<RunView>;
  onRefused?: (error: unknown) => void;
  stepsFrom?: number;
}) {
  const { isTouch } = useViewport();
  const text = confirmText(input);
  const foldStyle = useFoldStyle();
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        showCloseButton={!isTouch}
        style={foldStyle}
        className="nx-desk:max-w-[560px] max-h-[min(88vh,860px)] gap-4 overflow-y-auto after:hidden sm:max-w-[560px]"
      >
        <DialogHeader className="text-left">
          <DialogTitle className="[overflow-wrap:anywhere]">
            {text.title}
          </DialogTitle>
          <DialogDescription className="sr-only">
            What runs, step by step
          </DialogDescription>
        </DialogHeader>
        {open && (
          <PipelineConfirmBody
            input={input}
            steps={steps}
            run={run}
            onCancel={onClose}
            onDone={onClose}
            onShowNew={null}
            onRefused={onRefused}
            stepsFrom={stepsFrom}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Before a pipeline run is cancelled: the step in flight stops, the rest
 * don't run. Its own dialog, so on the open Duo it keeps to the right page
 * and its buttons have the touch size the run page has
 */
export function PipelineCancelDialog({
  open,
  onClose,
  onCancelRun,
}: {
  open: boolean;
  onClose: () => void;
  onCancelRun: () => void;
}) {
  const touch = useTouchSizes();
  const foldStyle = useFoldStyle();
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        showCloseButton={false}
        style={foldStyle}
        className="nx-desk:max-w-[420px] gap-4 sm:max-w-[420px]"
      >
        <DialogHeader className="text-left">
          <DialogTitle>Cancel this pipeline run?</DialogTitle>
          <DialogDescription className="nx-desk:text-[length:var(--nx-fs)] text-[15px]">
            The step that is running stops now, and the steps after it
            won&apos;t run. The output so far is kept.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col-reverse gap-2 min-[440px]:flex-row min-[440px]:justify-end">
          <button
            type="button"
            onClick={onClose}
            className={cn(PILL, "pill-secondary", touch && "min-h-[44px]")}
          >
            Keep it running
          </button>
          <button
            type="button"
            onClick={() => {
              onClose();
              onCancelRun();
            }}
            className={cn(
              PILL,
              "text-nx-bad border-border border bg-transparent px-5",
              touch && "min-h-[44px]"
            )}
          >
            Cancel run
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
