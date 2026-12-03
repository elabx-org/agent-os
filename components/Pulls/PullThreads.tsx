"use client";

import { useMemo, useState } from "react";
import { EyeOff } from "lucide-react";
import { usePullThreads } from "@/data/pulls";
import type { PullThread, PullView } from "@/lib/pulls/types";
import {
  NO_THREADS,
  PICK_COMMENTS_LINE,
  SENT_COMMENTS_TOAST,
  moreRepliesLine,
  partLine,
  sendCommentsLabel,
  threadsLine,
} from "@/lib/pulls/words";
import { cn } from "@/lib/utils";
import {
  ageText,
  hideResolvedAtFirst,
  shownThreads,
  threadPlace,
  threadsDraftFor,
} from "./filters";
import { LongText } from "./LongText";
import { Chip } from "./PullRow";
import { PlainLine, Retry } from "./PullList";
import { choiceFor, DraftPreview, SendBar, type SendCtx } from "./SendBar";

/** The last lines of the code a thread is on, in the diff's colours */
function Hunk({ lines }: { lines: string[] }) {
  if (!lines.length) return null;
  return (
    <div
      aria-label="The code it is on"
      className="run-log nx-desk:text-[12px] overflow-x-auto rounded-[8px] px-0 py-1.5 font-mono text-[12.5px] leading-[1.5]"
    >
      {lines.map((l, i) => (
        <div
          key={i}
          className={cn(
            "px-3 whitespace-pre",
            l.startsWith("+") && "bg-nx-ok-bg",
            l.startsWith("-") && "bg-nx-bad-bg"
          )}
        >
          {l || " "}
        </div>
      ))}
    </div>
  );
}

function ThreadCard({
  thread,
  now,
  picked,
  onPick,
}: {
  thread: PullThread;
  now: number;
  /** Null when there's nowhere to send it: no tick box */
  picked: boolean | null;
  onPick: (on: boolean) => void;
}) {
  const place = threadPlace(thread);
  return (
    <li
      data-pull-thread={thread.resolved ? "resolved" : "open"}
      className={cn(
        "bg-card flex min-w-0 flex-col gap-2.5 rounded-2xl px-3.5 py-3",
        thread.resolved && "opacity-80"
      )}
    >
      <div className="flex min-w-0 items-start gap-2.5">
        {!thread.resolved && picked !== null && (
          <label className="-m-2 grid h-[38px] w-[38px] flex-none cursor-pointer place-items-center">
            <input
              type="checkbox"
              checked={picked}
              onChange={(e) => onPick(e.target.checked)}
              aria-label={`Send ${place}`}
              className="accent-primary h-[18px] w-[18px]"
            />
          </label>
        )}
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 pt-px">
          <span className="nx-desk:text-[length:var(--nx-fs-sm)] min-w-0 text-[14px] font-medium [overflow-wrap:anywhere]">
            {place}
          </span>
          {thread.outdated && <Chip tone="plain">Outdated</Chip>}
          {thread.resolved && <Chip tone="ok">Resolved</Chip>}
        </div>
      </div>
      <Hunk lines={thread.hunk} />
      <ul className="flex min-w-0 flex-col gap-2.5">
        {thread.comments.map((c, i) => (
          <li key={i} className="flex min-w-0 flex-col gap-0.5">
            <span className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] text-[12px]">
              {`${c.author} · ${ageText(c.at, now)}`}
            </span>
            <LongText
              text={c.body}
              limit={700}
              className="nx-desk:text-[length:var(--nx-fs)] text-[15px] leading-relaxed"
            />
          </li>
        ))}
      </ul>
      {thread.moreComments > 0 && (
        <PlainLine className="text-[13px]">
          {moreRepliesLine(thread.moreComments)}
        </PlainLine>
      )}
    </li>
  );
}

/** Review threads: open ones first and picked, Send the picked to the chat */
export function ThreadsTab({
  view,
  send,
  now,
  touch,
}: {
  view: PullView;
  send: SendCtx;
  now: number;
  touch: boolean;
}) {
  const { data, isPending, isError, refetch } = usePullThreads(
    view.pull.repo,
    view.pull.number,
    true
  );
  const ok = data?.state === "ok" ? data : null;
  const threads = useMemo(() => ok?.threads ?? [], [ok]);
  const [hide, setHide] = useState<boolean | null>(null);
  const hideResolved = hide ?? hideResolvedAtFirst(threads);
  // Every open thread is picked until the owner says otherwise
  const [unpicked, setUnpicked] = useState<Set<string>>(() => new Set());
  const picked = threads.filter((t) => !t.resolved && !unpicked.has(t.id));
  // Nowhere to send them: only the line that says so, no tick boxes
  const sendable = choiceFor(send, "comments").kind !== "blocked";
  const text = useMemo(
    () => (sendable && picked.length ? threadsDraftFor(view.pull, picked) : ""),
    [sendable, picked, view.pull]
  );

  if (isPending)
    return <PlainLine className="px-1">Reading the review threads…</PlainLine>;
  if (isError || !data)
    return (
      <Retry
        line="AgentOS couldn't read the review threads."
        retry={() => void refetch()}
      />
    );
  if (!ok)
    return (
      <Retry
        line={partLine(
          data.state as Exclude<typeof data.state, "ok">,
          "the review threads"
        )}
        retry={() => void refetch()}
      />
    );
  if (threads.length === 0)
    return <PlainLine className="px-1">{NO_THREADS}</PlainLine>;

  const shown = shownThreads(threads, hideResolved);
  const resolved = threads.filter((t) => t.resolved).length;
  return (
    <div className="flex min-w-0 flex-col gap-3" data-pull-tab="threads">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="nx-desk:text-[length:var(--nx-fs)] min-w-0 flex-1 text-[15px] font-medium">
          {threadsLine(ok.open, resolved)}
        </span>
        {resolved > 0 && (
          <button
            type="button"
            aria-pressed={hideResolved}
            onClick={() => setHide(!hideResolved)}
            className={cn(
              "pill pill-secondary nx-desk:h-[var(--nx-btn-sm)] nx-desk:text-[length:var(--nx-fs-sm)] inline-flex h-[38px] items-center gap-1.5 px-3.5 text-[14px]",
              hideResolved && "bg-nx-acbg text-nx-ac2"
            )}
          >
            <EyeOff aria-hidden className="h-3.5 w-3.5" />
            Hide resolved
          </button>
        )}
      </div>
      {shown.length === 0 ? (
        <PlainLine className="px-1">Every thread is resolved.</PlainLine>
      ) : (
        <ul className="flex min-w-0 flex-col gap-2">
          {shown.map((t) => (
            <ThreadCard
              key={t.id}
              thread={t}
              now={now}
              picked={sendable ? !unpicked.has(t.id) : null}
              onPick={(on) =>
                setUnpicked((prev) => {
                  const next = new Set(prev);
                  if (on) next.delete(t.id);
                  else next.add(t.id);
                  return next;
                })
              }
            />
          ))}
        </ul>
      )}
      {ok.open > 0 && (
        <div
          className={cn(
            "bg-background border-border flex min-w-0 flex-col gap-1 border-t pt-3",
            // Flush with the bottom of the page's scroller (past its own
            // bottom padding), so no scrolled thread shows under the bar
            touch &&
              "sticky bottom-[calc(-1.5rem-env(safe-area-inset-bottom))] -mx-1 px-1 pb-[calc(0.5rem+env(safe-area-inset-bottom))]"
          )}
        >
          {sendable && picked.length === 0 ? (
            <PlainLine className="px-1">
              <span data-pull-pick-none>{PICK_COMMENTS_LINE}</span>
            </PlainLine>
          ) : (
            <SendBar
              send={send}
              what="comments"
              label={sendCommentsLabel(picked.length)}
              landed={SENT_COMMENTS_TOAST}
              text={text}
              disabled={picked.length === 0}
            />
          )}
          {sendable && picked.length > 0 && <DraftPreview text={text} />}
        </div>
      )}
    </div>
  );
}
