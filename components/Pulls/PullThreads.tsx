"use client";

import { useId, useMemo, useState } from "react";
import {
  CheckCheck,
  EyeOff,
  MessageSquareReply,
  RotateCcw,
} from "lucide-react";
import { Markdown } from "@/components/Markdown";
import { usePullThreads, useThreadWrite } from "@/data/pulls";
import { replyProblem, threadRefusedLine } from "@/lib/pulls/thread-rules";
import {
  REPLY_MAX,
  type PullThread,
  type PullView,
  type ThreadAction,
} from "@/lib/pulls/types";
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
  cutText,
  hideResolvedAtFirst,
  shownThreads,
  threadPlace,
  threadsDraftFor,
} from "./filters";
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

/**
 * A comment's text, as GitHub-flavoured markdown through the app's own
 * renderer (raw HTML stays text, images become links, nothing runs). Past
 * `limit` characters it shows the start and "Show all"
 */
function CommentBody({ text, limit }: { text: string; limit: number }) {
  const [all, setAll] = useState(false);
  const long = text.length > limit;
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <Markdown
        text={long && !all ? cutText(text, limit) : text}
        className="nx-desk:text-[length:var(--nx-fs)] self-stretch text-[15px] [overflow-wrap:anywhere]"
      />
      {long && (
        <button
          type="button"
          onClick={() => setAll(!all)}
          aria-expanded={all}
          className="text-nx-ac2 nx-desk:min-h-0 nx-desk:text-[length:var(--nx-fs-sm)] min-h-[38px] text-[14px] font-medium hover:underline"
        >
          {all ? "Show less" : "Show all"}
        </button>
      )}
    </div>
  );
}

const SMALL_BTN =
  "pill pill-secondary nx-desk:h-[var(--nx-btn-sm)] nx-desk:text-[length:var(--nx-fs-sm)] inline-flex h-[38px] min-w-0 items-center gap-1.5 px-3.5 text-[14px] disabled:opacity-50";

/** Reply, resolve and reopen: the owner's, posted on GitHub as them */
function ThreadActions({
  view,
  thread,
  touch,
}: {
  view: PullView;
  thread: PullThread;
  touch: boolean;
}) {
  const write = useThreadWrite();
  const boxId = useId();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<ThreadAction | null>(null);
  const [said, setSaid] = useState<{ line: string; ok: boolean } | null>(null);
  const send = async (action: ThreadAction) => {
    setSaid(null);
    if (action === "reply") {
      const problem = replyProblem(text);
      if (problem) {
        setSaid({ line: threadRefusedLine(problem), ok: false });
        return;
      }
    }
    setBusy(action);
    try {
      const answer = await write({
        repo: view.pull.repo,
        number: view.pull.number,
        thread: thread.id,
        path: thread.path,
        action,
        text: action === "reply" ? text : null,
      });
      const ok = answer.state === "done";
      setSaid({ line: answer.line, ok });
      if (ok && action === "reply") {
        setText("");
        setOpen(false);
      }
    } finally {
      setBusy(null);
    }
  };
  const length = Array.from(text).length;
  return (
    <div className="flex min-w-0 flex-col gap-2" data-pull-thread-actions>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {!open && (
          <button
            type="button"
            data-pull-thread-reply
            disabled={busy !== null}
            onClick={() => {
              setOpen(true);
              setSaid(null);
            }}
            className={SMALL_BTN}
          >
            <MessageSquareReply aria-hidden className="h-3.5 w-3.5 flex-none" />
            Reply
          </button>
        )}
        <button
          type="button"
          data-pull-thread-resolve={thread.resolved ? "reopen" : "resolve"}
          disabled={busy !== null}
          onClick={() => void send(thread.resolved ? "unresolve" : "resolve")}
          className={SMALL_BTN}
        >
          {thread.resolved ? (
            <RotateCcw aria-hidden className="h-3.5 w-3.5 flex-none" />
          ) : (
            <CheckCheck aria-hidden className="h-3.5 w-3.5 flex-none" />
          )}
          {busy === "resolve"
            ? "Resolving…"
            : busy === "unresolve"
              ? "Reopening…"
              : thread.resolved
                ? "Reopen"
                : "Resolve"}
        </button>
      </div>
      {open && (
        <div className="flex min-w-0 flex-col gap-1.5">
          <label
            htmlFor={boxId}
            className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] text-[12px]"
          >
            Your reply, posted on GitHub as you exactly as written
          </label>
          <textarea
            id={boxId}
            data-pull-reply-box
            value={text}
            disabled={busy !== null}
            onChange={(e) => setText(e.target.value)}
            rows={touch ? 4 : 3}
            aria-invalid={length > REPLY_MAX || undefined}
            className={cn(
              "bg-nx-b2 border-nx-ln text-foreground placeholder:text-nx-t3 max-h-[40vh] min-h-[5rem] w-full min-w-0 resize-y rounded-[10px] border px-3 py-2 leading-relaxed [overflow-wrap:anywhere] outline-none focus-visible:border-[var(--nx-ac2)]",
              touch ? "text-[16px]" : "text-[length:var(--nx-fs)]",
              length > REPLY_MAX && "border-nx-bad"
            )}
          />
          {length > REPLY_MAX - 500 && (
            <PlainLine className="text-[12px]">
              {`${length} of ${REPLY_MAX} characters`}
            </PlainLine>
          )}
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <button
              type="button"
              data-pull-reply-send
              disabled={busy !== null || !text.trim()}
              onClick={() => void send("reply")}
              className={cn(SMALL_BTN, "pill-primary")}
            >
              {busy === "reply" ? "Posting…" : "Post reply"}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => {
                setOpen(false);
                setSaid(null);
              }}
              className={SMALL_BTN}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {said && (
        <p
          role={said.ok ? "status" : "alert"}
          data-pull-thread-line={said.ok ? "done" : "refused"}
          className={cn(
            "nx-desk:text-[length:var(--nx-fs-xs)] text-[13px] [overflow-wrap:anywhere]",
            said.ok ? "text-muted-foreground" : "text-nx-bad"
          )}
        >
          {said.line}
        </p>
      )}
    </div>
  );
}

function ThreadCard({
  view,
  thread,
  now,
  picked,
  onPick,
  touch,
}: {
  view: PullView;
  thread: PullThread;
  now: number;
  /** Null when there's nowhere to send it: no tick box */
  picked: boolean | null;
  onPick: (on: boolean) => void;
  touch: boolean;
}) {
  const place = threadPlace(thread);
  return (
    <li
      data-pull-thread={thread.resolved ? "resolved" : "open"}
      data-pull-thread-id={thread.id}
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
            <CommentBody text={c.body} limit={700} />
          </li>
        ))}
      </ul>
      {thread.moreComments > 0 && (
        <PlainLine className="text-[13px]">
          {moreRepliesLine(thread.moreComments)}
        </PlainLine>
      )}
      <ThreadActions view={view} thread={thread} touch={touch} />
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
              view={view}
              thread={t}
              now={now}
              touch={touch}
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
