"use client";

import { useEffect, useRef, type RefObject } from "react";
import { proxy, useSnapshot } from "valtio";
import { placesStore } from "@/stores/places";
import { runDraftStore, takeRunDraft } from "@/stores/runDraft";

// Read in place of the drafts store while Runs are off: nothing to hear
const idle = proxy<{ pending: null }>({ pending: null });

/**
 * A run's failure the run page put on its way to this chat: added below
 * what is already typed, through the composer's own onChange (so it is
 * saved and synced like typing), and the caret put at its end. Never sent.
 */
export function useRunDraft({
  sessionId,
  active,
  value,
  onChange,
  textareaRef,
}: {
  sessionId: string | null | undefined;
  active: boolean;
  value: string;
  onChange: (text: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}): void {
  const places = useSnapshot(placesStore);
  const { pending } = useSnapshot(
    places.runs || places.pullRequests ? runDraftStore : idle
  );
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };
  useEffect(() => {
    if (!pending || !sessionId || !active || pending.sessionId !== sessionId) {
      return;
    }
    // Only a chat's own message box: never the terminal's (marked
    // data-composer), where sending types into the terminal
    const el = textareaRef.current;
    if (!el || el.hasAttribute("data-composer")) return;
    const text = takeRunDraft(sessionId);
    if (!text) return;
    const { value: now, onChange: change } = latest.current;
    const next = now.trim() ? `${now.trimEnd()}\n\n${text}` : text;
    change(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
      el.scrollTop = el.scrollHeight;
    });
  }, [pending, sessionId, active, textareaRef]);
}
