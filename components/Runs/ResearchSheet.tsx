"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { startResearch } from "@/data/asks";
import { runKeys } from "@/data/runs";
import { useViewport } from "@/hooks/useViewport";
import { QUESTION_MAX, type AskDepth } from "@/lib/asks/types";
import { cn } from "@/lib/utils";
import { openPage } from "@/stores/workspacePage";

const LABEL =
  "text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] text-[13px] font-semibold";

const DEPTHS: { value: AskDepth; label: string; hint: string }[] = [
  {
    value: "quick",
    label: "Quick",
    hint: "About 3 to 5 sources, a short answer",
  },
  {
    value: "thorough",
    label: "Thorough",
    hint: "About 8 to 15 sources, a fuller report",
  },
];

/**
 * "Research" (Runs): a question and how deep to go; then the run's own
 * page. A bottom sheet on touch, a dialog with a mouse
 */
export function ResearchSheet({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { isTouch } = useViewport();
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        // A sheet on touch closes by Cancel or a swipe: no small corner button
        showCloseButton={!isTouch}
        className="nx-desk:max-w-[560px] gap-4 sm:max-w-[560px]"
      >
        <DialogHeader className="text-left">
          <DialogTitle>Research</DialogTitle>
          <DialogDescription>
            A Claude chat on this server searches and reads the web, then writes
            you a report with its sources. It can do that without asking;
            anything else it asks you first.
          </DialogDescription>
        </DialogHeader>
        {open && <ResearchForm onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function ResearchForm({ onClose }: { onClose: () => void }) {
  const { isTouch } = useViewport();
  const client = useQueryClient();
  const [question, setQuestion] = useState("");
  const [depth, setDepth] = useState<AskDepth>("quick");
  const [starting, setStarting] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);

  const text = question.trim();
  const tooLong = text.length > QUESTION_MAX;
  const problem = !text
    ? "Type a question."
    : tooLong
      ? `A question can be up to ${QUESTION_MAX} characters.`
      : null;

  const start = async () => {
    if (problem || starting) return;
    setStarting(true);
    setRefused(null);
    try {
      const ask = await startResearch({ question: text, depth });
      await client.refetchQueries({ queryKey: runKeys.all });
      toast.success("Research started");
      onClose();
      openPage({ kind: "runs", runId: `ask:${ask.id}` });
    } catch (e) {
      setRefused(e instanceof Error ? e.message : "It didn't start.");
    } finally {
      setStarting(false);
    }
  };

  return (
    <form
      className="flex min-w-0 flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void start();
      }}
    >
      <label className="flex min-w-0 flex-col gap-1.5">
        <span className={LABEL}>Question</span>
        <textarea
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void start();
            }
          }}
          rows={4}
          placeholder="What should I know before moving our database to SQLite?"
          aria-invalid={tooLong ? true : undefined}
          aria-describedby="research-count"
          className={cn(
            "bg-nx-b1 border-border focus-visible:ring-ring nx-desk:rounded-[8px] field-sizing-content max-h-[calc(10lh+1rem)] min-h-[calc(4lh+1rem)] w-full min-w-0 resize-none rounded-xl border px-3 py-2 [overflow-wrap:anywhere] whitespace-pre-wrap focus-visible:ring-2 focus-visible:outline-none",
            isTouch ? "text-[16px]" : "text-[length:var(--nx-fs)]"
          )}
        />
        <span
          id="research-count"
          role={tooLong ? "status" : undefined}
          className={cn(
            "nx-desk:text-[length:var(--nx-fs-sm)] text-[13px] tabular-nums",
            tooLong ? "text-nx-warn" : "text-muted-foreground"
          )}
        >
          {tooLong
            ? `${text.length} of ${QUESTION_MAX} characters. Make it shorter.`
            : `${text.length} of ${QUESTION_MAX} characters`}
        </span>
      </label>

      <fieldset className="flex min-w-0 flex-col gap-1.5">
        <legend className={cn(LABEL, "mb-1.5")}>How deep</legend>
        <div
          role="radiogroup"
          aria-label="How deep"
          className="seg bg-foreground/[0.06] flex w-full"
        >
          {DEPTHS.map((d) => (
            <button
              key={d.value}
              type="button"
              role="radio"
              aria-checked={depth === d.value}
              onClick={() => setDepth(d.value)}
              className={cn(
                "nx-desk:h-[28px] nx-desk:text-[length:var(--nx-fs-sm)] focus-visible:ring-ring min-w-0 flex-1 rounded-full px-2 text-[15px] whitespace-nowrap focus-visible:ring-2 focus-visible:outline-none",
                isTouch ? "h-[44px]" : "h-[38px]",
                depth === d.value
                  ? "bg-background font-semibold shadow-sm"
                  : "text-muted-foreground"
              )}
            >
              {d.label}
            </button>
          ))}
        </div>
        <span className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] text-[13px]">
          {DEPTHS.find((d) => d.value === depth)?.hint}. It is stopped after 30
          minutes.
        </span>
      </fieldset>

      {refused && (
        <p
          role="alert"
          className="text-nx-bad text-[14px] [overflow-wrap:anywhere]"
        >
          {refused}
        </p>
      )}

      <div className="flex flex-col-reverse gap-2 min-[440px]:flex-row min-[440px]:justify-end">
        <button
          type="button"
          onClick={onClose}
          className="pill pill-secondary nx-desk:h-[var(--nx-btn-sm)] nx-desk:text-[length:var(--nx-fs-sm)] h-[44px] px-4 text-[15px]"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={!!problem || starting}
          title={problem ?? undefined}
          className="pill pill-primary nx-desk:h-[var(--nx-btn-sm)] nx-desk:text-[length:var(--nx-fs-sm)] h-[44px] px-5 text-[15px] disabled:opacity-50"
        >
          {starting ? "Starting…" : "Start"}
        </button>
      </div>
    </form>
  );
}
