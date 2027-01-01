"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { startCompare, useCompareModels } from "@/data/asks";
import { runKeys } from "@/data/runs";
import { useViewport } from "@/hooks/useViewport";
import { tallyText } from "@/lib/asks/compare";
import { COMPARE_MAX, COMPARE_MIN, COMPARE_PROMPT_MAX } from "@/lib/asks/types";
import { cn } from "@/lib/utils";
import { openPage } from "@/stores/workspacePage";

const LABEL =
  "text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] text-[13px] font-semibold";

/**
 * "Compare models" (Runs): one prompt and two to four models to answer
 * it; then the comparison's own page. A bottom sheet on touch, a dialog
 * with a mouse
 */
export function CompareSheet({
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
          <DialogTitle>Compare models</DialogTitle>
          <DialogDescription>
            Each model answers your prompt in its own chat on this server, which
            asks you first before it does anything. You see the answers as A, B,
            C with the names hidden; pick the best and the names show.
          </DialogDescription>
        </DialogHeader>
        {open && <CompareForm onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function CompareForm({ onClose }: { onClose: () => void }) {
  const { isTouch } = useViewport();
  const client = useQueryClient();
  const models = useCompareModels(true);
  const [question, setQuestion] = useState("");
  const [ticked, setTicked] = useState<string[]>([]);
  const [starting, setStarting] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);

  const text = question.trim();
  const tooLong = text.length > COMPARE_PROMPT_MAX;
  const problem = !text
    ? "Type a prompt."
    : tooLong
      ? `A prompt can be up to ${COMPARE_PROMPT_MAX} characters.`
      : ticked.length < COMPARE_MIN || ticked.length > COMPARE_MAX
        ? `Pick ${COMPARE_MIN} to ${COMPARE_MAX} models.`
        : null;

  const toggle = (id: string) =>
    setTicked((list) =>
      list.includes(id)
        ? list.filter((x) => x !== id)
        : list.length >= COMPARE_MAX
          ? list
          : [...list, id]
    );

  const start = async () => {
    if (problem || starting) return;
    setStarting(true);
    setRefused(null);
    try {
      const ask = await startCompare({ question: text, models: ticked });
      await client.refetchQueries({ queryKey: runKeys.all });
      toast.success("Comparison started");
      onClose();
      openPage({ kind: "runs", runId: `ask:${ask.id}` });
    } catch (e) {
      setRefused(e instanceof Error ? e.message : "It didn't start.");
    } finally {
      setStarting(false);
    }
  };

  const tally = (id: string) =>
    models.data?.tally.find((t) => t.id === id) ?? null;

  return (
    <form
      className="flex min-w-0 flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void start();
      }}
    >
      <label className="flex min-w-0 flex-col gap-1.5">
        <span className={LABEL}>Prompt</span>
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
          placeholder="Explain what a write-ahead log is to a new developer."
          aria-invalid={tooLong ? true : undefined}
          aria-describedby="compare-count"
          className={cn(
            "bg-nx-b1 border-border focus-visible:ring-ring nx-desk:rounded-[8px] field-sizing-content max-h-[calc(10lh+1rem)] min-h-[calc(4lh+1rem)] w-full min-w-0 resize-none rounded-xl border px-3 py-2 [overflow-wrap:anywhere] whitespace-pre-wrap focus-visible:ring-2 focus-visible:outline-none",
            isTouch ? "text-[16px]" : "text-[length:var(--nx-fs)]"
          )}
        />
        <span
          id="compare-count"
          role={tooLong ? "status" : undefined}
          className={cn(
            "nx-desk:text-[length:var(--nx-fs-sm)] text-[13px] tabular-nums",
            tooLong ? "text-nx-warn" : "text-muted-foreground"
          )}
        >
          {tooLong
            ? `${text.length} of ${COMPARE_PROMPT_MAX} characters. Make it shorter.`
            : `${text.length} of ${COMPARE_PROMPT_MAX} characters`}
        </span>
      </label>

      <fieldset className="flex min-w-0 flex-col gap-1.5">
        <legend className={cn(LABEL, "mb-1.5")}>
          {`Models, ${COMPARE_MIN} to ${COMPARE_MAX}`}
        </legend>
        {models.isPending ? (
          <p className="text-muted-foreground text-[14px]">Loading models…</p>
        ) : models.isError ? (
          <p role="alert" className="text-nx-bad text-[14px]">
            The models could not be loaded.
          </p>
        ) : (
          <ul className="border-border bg-nx-b1 flex min-w-0 flex-col divide-y rounded-[10px] border">
            {models.data.choices.map((choice) => {
              const on = ticked.includes(choice.id);
              const full = !on && ticked.length >= COMPARE_MAX;
              const line = tally(choice.id);
              return (
                <li key={choice.id} className="min-w-0">
                  <label
                    className={cn(
                      "flex min-w-0 cursor-pointer items-center gap-3 px-3",
                      isTouch ? "min-h-[52px] py-1.5" : "min-h-[40px] py-1",
                      full && "cursor-not-allowed opacity-50"
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={full}
                      onChange={() => toggle(choice.id)}
                      className="peer sr-only"
                    />
                    <span
                      aria-hidden
                      className={cn(
                        "peer-focus-visible:ring-ring grid h-5 w-5 flex-none place-items-center rounded-[5px] border peer-focus-visible:ring-2",
                        on
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border bg-background"
                      )}
                    >
                      {on && <Check className="h-3.5 w-3.5" />}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span
                        className={cn(
                          "[overflow-wrap:anywhere]",
                          isTouch ? "text-[16px]" : "text-[length:var(--nx-fs)]"
                        )}
                      >
                        {choice.name}
                      </span>
                      {line && (
                        <span className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] text-[12px]">
                          {tallyText(line)}
                        </span>
                      )}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        )}
        <span className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] text-[13px]">
          Counts are from comparisons you picked from. It is stopped after 15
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

      <div className="flex flex-col gap-2 min-[440px]:flex-row min-[440px]:items-center min-[440px]:justify-end">
        {problem && (text || ticked.length > 0) && (
          <p className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] text-[13px] min-[440px]:mr-auto">
            {problem}
          </p>
        )}
        <div className="flex flex-col-reverse gap-2 min-[440px]:flex-row">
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
      </div>
    </form>
  );
}
