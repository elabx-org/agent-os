"use client";

import { useEffect, useReducer, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { PinOff } from "lucide-react";
import {
  attentionKeys,
  saveNote,
  useNote,
  usePinActions,
} from "@/data/attention";
import {
  NOTE_COUNT_FROM,
  NOTE_DEBOUNCE_MS,
  nextSave,
  noteReduce,
  noteStart,
  noteStatus,
  noteStatusText,
  retryDelay,
} from "@/lib/attention/note-save";
import { NOTE_MAX, type PinnedMessage } from "@/lib/attention/types";
import { dayTimeText } from "@/lib/attention/rules";
import { cn } from "@/lib/utils";
import { deviceZone } from "./RowMarks";

/**
 * The owner's note on a session and the messages they pinned: the dock's
 * Notes tab on the desktop and the Mac app, a sheet on touch. The note is
 * the owner's alone: it saves by itself to this page's server and is never
 * sent to the session.
 */
export function NotesPanel({
  markKey,
  touch,
  onJump,
  className,
}: {
  markKey: string;
  touch: boolean;
  /** A pinned message was picked: scroll the chat to it */
  onJump: (itemId: string) => void;
  className?: string;
}) {
  const { data, isError } = useNote(markKey, true);
  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain",
        className
      )}
    >
      <NoteEditor
        markKey={markKey}
        loaded={data ? { text: data.text, at: data.updatedAt } : null}
        touch={touch}
      />
      {isError && !data && (
        <p className="text-nx-t3 text-[length:var(--nx-fs-sm)]">
          Couldn&apos;t load the note. It tries again when you come back.
        </p>
      )}
      <PinnedList
        markKey={markKey}
        pins={data?.pins ?? null}
        touch={touch}
        onJump={onJump}
      />
    </div>
  );
}

function NoteEditor({
  markKey,
  loaded,
  touch,
}: {
  markKey: string;
  loaded: { text: string; at: number | null } | null;
  touch: boolean;
}) {
  const queryClient = useQueryClient();
  const [s, dispatch] = useReducer(noteReduce, undefined, () => noteStart());
  const [ready, setReady] = useState(false);
  const loadedText = loaded?.text;
  const loadedAt = loaded?.at ?? null;
  useEffect(() => {
    if (loadedText === undefined) return;
    dispatch({ type: "load", text: loadedText, at: loadedAt });
    setReady(true);
  }, [loadedText, loadedAt]);

  // Saves a pause after the last key
  useEffect(() => {
    if (!ready || s.text === s.saved) return;
    const timer = setTimeout(
      () => dispatch({ type: "flush" }),
      NOTE_DEBOUNCE_MS
    );
    return () => clearTimeout(timer);
  }, [ready, s.text, s.saved]);

  // One save at a time; the latest text wins
  const send = nextSave(s);
  useEffect(() => {
    if (send === null) return;
    dispatch({ type: "sent", text: send });
    saveNote(markKey, send)
      .then(({ updatedAt }) => {
        dispatch({ type: "done", text: send, at: updatedAt });
        queryClient.invalidateQueries({
          queryKey: attentionKeys.all,
          exact: true,
        });
      })
      .catch(() => dispatch({ type: "fail" }));
  }, [send, markKey, queryClient]);

  // A failed save tries again at 2, 5 and 15 seconds
  const delay = retryDelay(s);
  useEffect(() => {
    if (delay === null) return;
    const timer = setTimeout(() => dispatch({ type: "retry" }), delay);
    return () => clearTimeout(timer);
  }, [delay, s.failures]);

  // Leaving the page or closing the panel keeps what was typed
  const latest = useRef(s);
  latest.current = s;
  useEffect(() => {
    const keep = () => {
      const now = latest.current;
      if (now.text !== now.saved && now.text.length <= NOTE_MAX)
        void saveNote(markKey, now.text).catch(() => {});
    };
    window.addEventListener("pagehide", keep);
    return () => {
      window.removeEventListener("pagehide", keep);
      keep();
    };
  }, [markKey]);

  // "Saved 2 minutes ago" moves on while the panel is open
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (s.savedAt === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [s.savedAt]);

  const status = noteStatus(s);
  const words = noteStatusText(s, now);
  const id = `note-${markKey.replace(/[^A-Za-z0-9_-]/g, "_")}`;
  return (
    <section className="flex flex-none flex-col gap-1.5">
      <label
        htmlFor={id}
        className="text-nx-t3 text-[length:var(--nx-fs-xs)] font-semibold"
      >
        Note for yourself
      </label>
      <textarea
        id={id}
        value={s.text}
        disabled={!ready}
        onChange={(e) => dispatch({ type: "edit", text: e.target.value })}
        onBlur={() => dispatch({ type: "flush" })}
        placeholder={
          ready ? "What this session is for, what to check later" : "Loading…"
        }
        aria-describedby={`${id}-status`}
        aria-invalid={status === "tooLong" || undefined}
        rows={touch ? 5 : 6}
        data-nx="note"
        className={cn(
          "bg-nx-b2 border-nx-ln text-foreground placeholder:text-nx-t3 max-h-[40vh] min-h-[7rem] w-full resize-y rounded-[var(--nx-card-radius)] border px-3 py-2.5 leading-relaxed [overflow-wrap:anywhere] outline-none focus-visible:border-[var(--nx-ac2)]",
          touch ? "text-[16px]" : "text-[length:var(--nx-fs)]",
          status === "tooLong" && "border-nx-bad"
        )}
      />
      <div className="flex min-h-[1.25rem] items-center gap-2 text-[length:var(--nx-fs-xs)]">
        <span
          id={`${id}-status`}
          role="status"
          aria-live="polite"
          className={cn(
            "text-nx-t3 min-w-0 flex-1 truncate",
            (status === "failed" || status === "tooLong") && "text-nx-bad",
            status === "retrying" && "text-nx-warn"
          )}
        >
          {words}
        </span>
        {status === "failed" && (
          <button
            type="button"
            onClick={() => dispatch({ type: "retry" })}
            className="text-foreground border-nx-ln hover:bg-nx-b3 nx-touch:min-h-[38px] rounded-full border px-2.5 py-0.5 font-medium"
          >
            Retry
          </button>
        )}
        {s.text.length > NOTE_COUNT_FROM && (
          <span
            className={cn(
              "text-nx-t3 flex-none tabular-nums",
              status === "tooLong" && "text-nx-bad"
            )}
          >
            {s.text.length.toLocaleString("en")} /{" "}
            {NOTE_MAX.toLocaleString("en")}
          </span>
        )}
      </div>
      <p className="text-nx-t3 text-[length:var(--nx-fs-xs)]">
        Only you see this. It is never sent to the session.
      </p>
    </section>
  );
}

function PinnedList({
  markKey,
  pins,
  touch,
  onJump,
}: {
  markKey: string;
  pins: PinnedMessage[] | null;
  touch: boolean;
  onJump: (itemId: string) => void;
}) {
  const { unpinMessage } = usePinActions(markKey);
  const tz = deviceZone();
  return (
    <section
      aria-labelledby={`${markKey}-pins`}
      className="flex min-h-0 flex-none flex-col gap-1.5"
    >
      <h3
        id={`${markKey}-pins`}
        className="text-nx-t3 text-[length:var(--nx-fs-xs)] font-semibold"
      >
        Pinned messages
        {pins && pins.length > 0 && (
          <span className="tabular-nums"> · {pins.length}</span>
        )}
      </h3>
      {pins === null ? null : pins.length === 0 ? (
        <p className="text-nx-t3 text-[length:var(--nx-fs-sm)]">
          {touch
            ? "Nothing pinned yet. Hold a message and pick Pin message."
            : "Nothing pinned yet. Right-click a message and pick Pin message."}
        </p>
      ) : (
        <ul className="flex flex-col gap-1" data-nx="pins">
          {pins.map((pin) => {
            const who = pin.role === "user" ? "You" : "Claude";
            const ms = pin.ts ? Date.parse(pin.ts) : NaN;
            const when = Number.isFinite(ms)
              ? dayTimeText(ms, Date.now(), tz)
              : null;
            return (
              <li
                key={pin.itemId}
                className="bg-nx-b2 flex min-w-0 items-start gap-1 rounded-[var(--nx-row-radius)]"
              >
                <button
                  type="button"
                  onClick={() => onJump(pin.itemId)}
                  aria-label={`${who}: ${pin.excerpt}. Show in the chat`}
                  className={cn(
                    "hover:bg-nx-b3 flex min-w-0 flex-1 flex-col gap-0.5 rounded-[var(--nx-row-radius)] px-2.5 py-2 text-left",
                    touch && "min-h-[44px]"
                  )}
                >
                  <span className="text-nx-t3 flex items-center gap-1.5 text-[length:var(--nx-fs-xs)] font-medium">
                    {who}
                    {when && <span className="tabular-nums">· {when}</span>}
                  </span>
                  <span className="text-foreground line-clamp-2 text-[length:var(--nx-fs-sm)] [overflow-wrap:anywhere]">
                    {pin.excerpt}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => unpinMessage(pin.itemId)}
                  aria-label="Unpin message"
                  title="Unpin message"
                  className={cn(
                    "text-nx-t3 hover:text-foreground hover:bg-nx-b3 grid flex-none place-items-center rounded-md",
                    touch ? "h-[44px] w-[44px]" : "mt-1 mr-1 h-7 w-7"
                  )}
                >
                  <PinOff aria-hidden className="h-3.5 w-3.5" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
