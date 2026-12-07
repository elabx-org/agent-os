"use client";

import { Loader2 } from "lucide-react";
import {
  PROMPT_POLL_SLOW_MS,
  useAnswerPrompt,
  useSessionPrompt,
} from "@/data/prompts/queries";
import { useReplyContextState } from "@/hooks/useReplyContext";
import { isAnswerableQuestion } from "@/lib/permission-card";
import { cn } from "@/lib/utils";

/**
 * The question a to-do's chat is waiting on, answered here through the
 * same route Now and the chat use (POST /api/sessions/[id]/prompt, with the
 * prompt's fingerprint so a stale tap can't land on another prompt). A
 * permission request is never answered here: it stays the owner's in the
 * chat, and the card only says so. The chat must be on this tab's machine
 */
export function TodoQuestion({
  sessionId,
  title,
  touch,
  onOpenChat,
}: {
  sessionId: string;
  title: string;
  touch: boolean;
  onOpenChat?: (() => void) | null;
}) {
  // Each read is a tmux capture: cards read slowly, an answer reads again
  const { data: prompt, isLoading } = useSessionPrompt(sessionId, {
    pollMs: PROMPT_POLL_SLOW_MS,
  });
  const { context, loading } = useReplyContextState(sessionId, !!prompt);
  const { answer, answering, error } = useAnswerPrompt(sessionId);
  const small = touch ? "text-[13px]" : "text-[length:var(--nx-fs-sm)]";
  const text = touch ? "text-[15px]" : "text-[length:var(--nx-fs)]";

  if (isLoading || (prompt && loading))
    return (
      <p className={cn("text-nx-t3 flex items-center gap-1.5", small)}>
        <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
        Reading the chat…
      </p>
    );
  if (!prompt) return null;
  if (!isAnswerableQuestion(context, prompt))
    return (
      <p data-todo-permission className={cn("text-nx-t2", small)}>
        It wants your permission.{" "}
        {onOpenChat ? (
          <button
            type="button"
            onClick={onOpenChat}
            className="text-primary font-medium underline-offset-2 hover:underline"
          >
            Open the chat to answer
          </button>
        ) : (
          "Open the chat to answer."
        )}
      </p>
    );

  return (
    <div
      data-todo-question
      role="group"
      aria-label={`The question for ${title}`}
      className="bg-nx-b1 border-nx-ln flex min-w-0 flex-col gap-2 rounded-[10px] border px-2.5 py-2"
    >
      {prompt.question && (
        <p className={cn("font-medium [overflow-wrap:anywhere]", text)}>
          {prompt.question}
        </p>
      )}
      {prompt.description && (
        <p
          className={cn(
            "text-nx-t2 line-clamp-3 [overflow-wrap:anywhere] whitespace-pre-line",
            small
          )}
        >
          {prompt.description}
        </p>
      )}
      <div className="flex min-w-0 flex-wrap gap-1.5">
        {prompt.options.map((option) => (
          <button
            key={`${option.index}-${option.label}`}
            type="button"
            data-todo-answer={option.index}
            disabled={answering !== null}
            onClick={() => void answer(option, prompt.fingerprint)}
            className={cn(
              "pill pill-secondary inline-flex max-w-full min-w-0 items-center gap-1.5 px-3 disabled:opacity-60",
              touch
                ? "min-h-[44px] text-[14px]"
                : "min-h-[28px] text-[length:var(--nx-fs-sm)]"
            )}
          >
            {answering === option.index && (
              <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
            )}
            <span className="truncate">{option.label}</span>
          </button>
        ))}
      </div>
      {error && (
        <p role="status" className={cn("text-nx-bad", small)}>
          {error}
        </p>
      )}
    </div>
  );
}
