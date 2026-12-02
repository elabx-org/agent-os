"use client";

/**
 * The owner's marks on sessions (unread, snooze, pinned sessions), a
 * session's note and pinned messages: typed calls to /api/attention for the
 * new look's screens. Every call carries the "hub" machine marker, so it is
 * answered by the server whose page this is even while the tab looks at a
 * linked machine. Nothing here runs while the new look is off: no request,
 * no timer.
 */

import { useCallback, useMemo } from "react";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useSnapshot } from "valtio";
import { toast } from "sonner";
import { useSharedPoll } from "@/hooks/useSharedPoll";
import { fetchAsUser, refusalText } from "@/lib/client/user-fetch";
import { tabMachine } from "@/lib/client/machine";
import { HUB_TARGET, MACHINE_HEADER } from "@/lib/machine-marker";
import { placesStore } from "@/stores/places";
import { sessionKeys } from "@/data/sessions/keys";
import { suppressSeen } from "@/stores/attention";
import {
  isUnread,
  snoozeState,
  unreadReason,
  type SnoozeState,
} from "@/lib/attention/rules";
import {
  DEFAULT_SNOOZE_TIMES,
  markKey,
  splitMarkKey,
  type AttentionMark,
  type MarkMachine,
  type PinnedMessage,
  type SnoozeTimes,
} from "@/lib/attention/types";

export type { AttentionMark, PinnedMessage, SnoozeTimes };

export const attentionKeys = {
  all: ["attention"] as const,
  note: (key: string) => ["attention", "note", key] as const,
};

/** The marks poll: other devices' reads and snoozes show within this */
export const ATTENTION_POLL_MS = 10_000;

/** fetchAsUser, always answered by the page's own server */
export function attentionFetch(
  path: string,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set(MACHINE_HEADER, HUB_TARGET);
  if (init.body !== undefined) headers.set("content-type", "application/json");
  return fetchAsUser(path, { ...init, headers });
}

/**
 * The mark key's machine for a session row: rows from the page's own list
 * have no target (the tab's machine, or this server); rows from another
 * machine's list (data/machines.ts useMachineSources) carry tag.target
 */
export function attentionTarget(target?: string | null): MarkMachine {
  const tab = tabMachine();
  if (!target) return tab ?? "";
  if (target === HUB_TARGET) return tab ? "" : HUB_TARGET;
  return target;
}

/** A row's mark key: `attentionKey(session.id)` for the page's own list */
export function attentionKey(sessionId: string, target?: string | null) {
  return markKey(attentionTarget(target), sessionId);
}

interface AttentionList {
  now: number;
  times: SnoozeTimes;
  marks: AttentionMark[];
}

/** The server's flag is off (404 off): everything new stays hidden */
interface Off {
  off: true;
}

class AttentionError extends Error {}

async function readJson(res: Response) {
  return (await res.json().catch(() => ({}))) as Record<string, unknown>;
}

async function fetchMarks(): Promise<AttentionList | Off> {
  const res = await attentionFetch("/api/attention");
  const body = await readJson(res);
  if (res.status === 404 && body.error === "off") return { off: true };
  if (!res.ok) throw new AttentionError(refusalText(body as never));
  return body as unknown as AttentionList;
}

export interface Attention {
  /** The new look is on and the server keeps marks: show what's new */
  available: boolean;
  times: SnoozeTimes;
  mark: (key: string) => AttentionMark | null;
  /** Unread, and not the session being looked at */
  unread: (key: string, onScreen?: boolean) => boolean;
  /** Why, for a spoken name: "Finished a turn"; null when not unread */
  unreadWhy: (key: string) => string | null;
  /** none | snoozed | passed (a prompt passed over it), as of now */
  snooze: (key: string, status?: string | null) => SnoozeState;
  /** Snoozed and not passed over: left out of counts and notifications */
  quiet: (key: string, status?: string | null) => boolean;
  /** Pinned, for another machine's session (this server's use pinned_order) */
  pinned: (key: string) => boolean;
  /** Every mark that is snoozed now (for the Snoozed filter and Settings) */
  snoozed: AttentionMark[];
  /** Ask the server again now, not at the next poll */
  refresh: () => Promise<unknown>;
  /** When the marks were last read from the server (ms, this device) */
  updatedAt: number;
}

const NONE: Attention = {
  available: false,
  times: DEFAULT_SNOOZE_TIMES,
  mark: () => null,
  unread: () => false,
  unreadWhy: () => null,
  snooze: () => "none",
  quiet: () => false,
  pinned: () => false,
  snoozed: [],
  refresh: () => Promise.resolve(),
  updatedAt: 0,
};

/**
 * The marks, on one shared 10s poll while the new look is on. Snooze ends
 * are worked out at render time: no ticker
 */
export function useAttention(): Attention {
  const { newLook: look, flagsKnown } = useSnapshot(placesStore);
  // Only once the flags are known: never on the boot script's guess
  const newLook = look && flagsKnown;
  const queryClient = useQueryClient();
  const { data, dataUpdatedAt } = useQuery({
    queryKey: attentionKeys.all,
    queryFn: fetchMarks,
    enabled: newLook,
    staleTime: ATTENTION_POLL_MS / 2,
    retry: 1,
  });
  useSharedPoll(attentionKeys.all, ATTENTION_POLL_MS, newLook);

  return useMemo(() => {
    if (!newLook || !data || "off" in data) return NONE;
    const refresh = () =>
      queryClient.refetchQueries({ queryKey: attentionKeys.all, exact: true });
    const byKey = new Map(data.marks.map((m) => [markKey(m.machine, m.id), m]));
    const mark = (key: string) => byKey.get(key) ?? null;
    const now = Date.now();
    return {
      available: true,
      times: data.times ?? DEFAULT_SNOOZE_TIMES,
      mark,
      unread: (key, onScreen = false) => isUnread(mark(key), onScreen),
      unreadWhy: (key) => unreadReason(mark(key)),
      snooze: (key, status) => snoozeState(mark(key), Date.now(), status),
      quiet: (key, status) =>
        snoozeState(mark(key), Date.now(), status) === "snoozed",
      pinned: (key) => mark(key)?.pinned ?? false,
      snoozed: data.marks.filter((m) => snoozeState(m, now, null) !== "none"),
      refresh,
      updatedAt: dataUpdatedAt,
    };
  }, [newLook, data, dataUpdatedAt, queryClient]);
}

// ── Changes ────────────────────────────────────────────────────────────

type Op =
  | { op: "read" }
  | { op: "unread" }
  | { op: "snooze"; until: number | null }
  | { op: "unsnooze" }
  | { op: "pin" }
  | { op: "unpin" };

/** The mark as it will be once the server has it */
function applied(
  mark: AttentionMark | undefined,
  key: string,
  change: Op,
  now: number
): AttentionMark {
  const { machine, id } = splitMarkKey(key);
  const base: AttentionMark = mark ?? {
    machine,
    id,
    seenAt: null,
    unreadAt: null,
    eventAt: null,
    eventKind: null,
    asking: false,
    snoozedAt: null,
    snoozeUntil: null,
    pinned: false,
    hasNote: false,
    pinCount: 0,
  };
  switch (change.op) {
    case "read":
      return { ...base, seenAt: now, unreadAt: null };
    case "unread":
      return { ...base, unreadAt: now };
    case "snooze":
      return { ...base, snoozedAt: now, snoozeUntil: change.until };
    case "unsnooze":
      return { ...base, snoozedAt: null, snoozeUntil: null };
    case "pin":
      return { ...base, pinned: machine !== "" };
    case "unpin":
      return { ...base, pinned: false };
  }
}

function patchList(
  queryClient: QueryClient,
  key: string,
  change: Op
): AttentionList | Off | undefined {
  const before = queryClient.getQueryData<AttentionList | Off>(
    attentionKeys.all
  );
  if (!before || "off" in before) return before;
  const now = Date.now();
  const k = (m: AttentionMark) => markKey(m.machine, m.id);
  const current = before.marks.find((m) => k(m) === key);
  const next = applied(current, key, change, now);
  queryClient.setQueryData<AttentionList>(attentionKeys.all, {
    ...before,
    marks: current
      ? before.marks.map((m) => (k(m) === key ? next : m))
      : [next, ...before.marks],
  });
  return before;
}

async function post(body: Record<string, unknown>) {
  const res = await attentionFetch("/api/attention", {
    method: "POST",
    body: JSON.stringify(body),
  });
  const data = await readJson(res);
  if (!res.ok) throw new AttentionError(refusalText(data as never));
  return data;
}

const FAILED: Record<Op["op"], string> = {
  read: "Couldn't mark it as read",
  unread: "Couldn't mark it as unread",
  snooze: "Couldn't snooze it",
  unsnooze: "Couldn't end the snooze",
  pin: "Couldn't pin it",
  unpin: "Couldn't unpin it",
};

export interface AttentionActions {
  markRead: (key: string) => void;
  markUnread: (key: string) => void;
  /** until: ms (from snoozeChoices), or null for "until I end it" */
  snooze: (key: string, until: number | null) => void;
  unsnooze: (key: string) => void;
  /** Ends every snooze listed (Settings, "End all") */
  unsnoozeAll: (keys: readonly string[]) => void;
  pin: (key: string) => void;
  unpin: (key: string) => void;
  setTimes: (times: SnoozeTimes) => void;
  /** Forgets a machine's marks for sessions no longer in its full list */
  prune: (machine: MarkMachine, present: readonly string[]) => void;
}

/**
 * The owner's changes, shown at once (optimistic) and confirmed by the
 * server; a refusal or failure is said in a toast and the list refetched
 */
export function useAttentionActions(): AttentionActions {
  const queryClient = useQueryClient();
  const { mutate } = useMutation({
    mutationFn: ({ key, change }: { key: string; change: Op }) => {
      const { machine, id } = splitMarkKey(key);
      const body: Record<string, unknown> = { op: change.op, machine, id };
      if (change.op === "snooze") {
        if (change.until === null) body.forever = true;
        else body.until = change.until;
      }
      return post(body);
    },
    onMutate: async ({ key, change }) => {
      await queryClient.cancelQueries({ queryKey: attentionKeys.all });
      return { before: patchList(queryClient, key, change) };
    },
    onError: (error, { change }, context) => {
      if (context?.before)
        queryClient.setQueryData(attentionKeys.all, context.before);
      toast.error(`${FAILED[change.op]}. ${error.message}`);
    },
    onSettled: (_data, _error, { key, change }) => {
      queryClient.invalidateQueries({ queryKey: attentionKeys.all });
      // This server's own pins are the session list's pinned_order
      if (
        (change.op === "pin" || change.op === "unpin") &&
        !splitMarkKey(key).machine
      )
        queryClient.invalidateQueries({ queryKey: sessionKeys.all });
    },
  });

  const { mutate: saveTimes } = useMutation({
    mutationFn: (times: SnoozeTimes) => post({ op: "times", ...times }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: attentionKeys.all }),
    onError: (error) =>
      toast.error(`Couldn't save the snooze times. ${error.message}`),
  });

  const { mutate: prune } = useMutation({
    mutationFn: ({
      machine,
      present,
    }: {
      machine: MarkMachine;
      present: readonly string[];
    }) => post({ op: "prune", machine, present }),
  });

  const run = useCallback(
    (key: string, change: Op) => mutate({ key, change }),
    [mutate]
  );

  return useMemo(
    () => ({
      markRead: (key) => run(key, { op: "read" }),
      markUnread: (key) => {
        // On screen now: not "seen" again until it has left the screen
        suppressSeen(key);
        run(key, { op: "unread" });
      },
      snooze: (key, until) => run(key, { op: "snooze", until }),
      unsnooze: (key) => run(key, { op: "unsnooze" }),
      unsnoozeAll: (keys) =>
        keys.forEach((key) => run(key, { op: "unsnooze" })),
      pin: (key) => run(key, { op: "pin" }),
      unpin: (key) => run(key, { op: "unpin" }),
      setTimes: (times) => saveTimes(times),
      prune: (machine, present) => prune({ machine, present }),
    }),
    [run, saveTimes, prune]
  );
}

// ── Note and pinned messages ───────────────────────────────────────────

export interface NoteData {
  text: string;
  updatedAt: number | null;
  pins: PinnedMessage[];
}

/**
 * A session's note and pinned messages, read when the Notes tab or sheet
 * opens (`open`) and again when the page comes back into view. Private:
 * only this page reads it, and nothing sends it to a session
 */
export function useNote(key: string | null, open: boolean) {
  const { newLook } = useSnapshot(placesStore);
  return useQuery({
    queryKey: attentionKeys.note(key ?? ""),
    queryFn: async (): Promise<NoteData> => {
      const { machine, id } = splitMarkKey(key!);
      const res = await attentionFetch(
        `/api/attention/note?machine=${encodeURIComponent(machine)}&id=${encodeURIComponent(id)}`
      );
      const body = await readJson(res);
      if (!res.ok) throw new AttentionError(refusalText(body as never));
      return body as unknown as NoteData;
    },
    enabled: newLook && open && !!key,
    refetchOnWindowFocus: open,
    staleTime: 0,
  });
}

/** Saves the note: the panel drives it with lib/attention/note-save.ts */
export async function saveNote(
  key: string,
  text: string
): Promise<{ updatedAt: number }> {
  const { machine, id } = splitMarkKey(key);
  const res = await attentionFetch("/api/attention/note", {
    method: "PUT",
    body: JSON.stringify({ machine, id, text }),
    keepalive: text.length < 60_000,
  });
  const body = await readJson(res);
  if (!res.ok)
    throw new AttentionError(
      res.status === 413
        ? "Too long: 10,000 characters at most"
        : refusalText(body as never)
    );
  return body as { updatedAt: number };
}

export interface PinInput {
  itemId: string;
  role: "user" | "assistant";
  /** The row's plain text: the server keeps one line of 280 characters */
  excerpt: string;
  ts: string | null;
}

/** Pin and unpin a message; the note query and the counts refresh */
export function usePinActions(key: string | null) {
  const queryClient = useQueryClient();
  const settle = useCallback(() => {
    if (key)
      queryClient.invalidateQueries({ queryKey: attentionKeys.note(key) });
    queryClient.invalidateQueries({ queryKey: attentionKeys.all, exact: true });
  }, [key, queryClient]);

  const add = useMutation({
    mutationFn: async (pin: PinInput) => {
      const { machine, id } = splitMarkKey(key!);
      const res = await attentionFetch("/api/attention/pins", {
        method: "POST",
        body: JSON.stringify({ machine, id, ...pin }),
      });
      const body = await readJson(res);
      if (res.status === 409)
        throw new AttentionError("50 pinned messages at most. Unpin one first");
      if (!res.ok) throw new AttentionError(refusalText(body as never));
      return (body as { pin: PinnedMessage }).pin;
    },
    onMutate: (pin) => {
      if (!key) return;
      queryClient.setQueryData<NoteData>(attentionKeys.note(key), (old) =>
        old && !old.pins.some((p) => p.itemId === pin.itemId)
          ? {
              ...old,
              pins: [...old.pins, { ...pin, pinnedAt: Date.now() }],
            }
          : old
      );
    },
    onError: (error) => toast.error(`Couldn't pin it. ${error.message}`),
    onSettled: settle,
  });

  const remove = useMutation({
    mutationFn: async (itemId: string) => {
      const { machine, id } = splitMarkKey(key!);
      const res = await attentionFetch("/api/attention/pins", {
        method: "DELETE",
        body: JSON.stringify({ machine, id, itemId }),
      });
      const body = await readJson(res);
      if (!res.ok) throw new AttentionError(refusalText(body as never));
      return body as { removed: number };
    },
    onMutate: (itemId) => {
      if (!key) return;
      queryClient.setQueryData<NoteData>(attentionKeys.note(key), (old) =>
        old
          ? { ...old, pins: old.pins.filter((p) => p.itemId !== itemId) }
          : old
      );
    },
    onError: (error) => toast.error(`Couldn't unpin it. ${error.message}`),
    onSettled: settle,
  });

  return {
    pinMessage: add.mutate,
    unpinMessage: remove.mutate,
  };
}
