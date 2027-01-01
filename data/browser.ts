"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchAsUser, refusalText } from "@/lib/client/user-fetch";
import {
  OWNER_POLL_MS,
  PANEL_POLL_MS,
  type BrowserSettingsView,
  type BrowserView,
} from "@/lib/browser/types";

/**
 * Labs' Browser for chats, the owner's side: Settings, Browser
 * (GET /api/browser), one chat's browser (GET /api/browser/sessions/<id>)
 * and its live picture, and the owner's changes. On this server's own
 * page only. Nothing is asked while the flag is off (the callers check)
 */

export const browserKeys = {
  all: ["chat-browser"] as const,
  settings: () => [...browserKeys.all, "settings"] as const,
  view: (id: string) => [...browserKeys.all, "view", id] as const,
};

export class BrowserError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

async function lineOf(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as {
    error?: string;
    reason?: string;
    text?: string;
  };
  if (res.status === 404 && body.error === "not_found")
    return (
      body.text ??
      "There is no browser for chats here. It runs on the server, for chats on the server, while Browser for chats is on in Settings, Labs."
    );
  if (res.status === 403) return body.text ?? refusalText(body);
  if (res.status >= 500 || !body.error)
    return "AgentOS couldn't be reached. Try again.";
  return body.error;
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetchAsUser(path, { cache: "no-store" });
  if (!res.ok) throw new BrowserError(await lineOf(res), res.status);
  return (await res.json()) as T;
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetchAsUser(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new BrowserError(await lineOf(res), res.status);
  return (await res.json()) as T;
}

export function useBrowserSettings(enabled = true) {
  return useQuery<BrowserSettingsView, BrowserError>({
    queryKey: browserKeys.settings(),
    queryFn: () => getJson("/api/browser"),
    enabled,
    staleTime: 0,
    retry: false,
  });
}

/** One chat's browser, asked again while the panel shows */
export function useBrowserView(sessionId: string, enabled = true) {
  return useQuery<BrowserView, BrowserError>({
    queryKey: browserKeys.view(sessionId),
    queryFn: () =>
      getJson(`/api/browser/sessions/${encodeURIComponent(sessionId)}`),
    enabled,
    refetchInterval: (q) =>
      q.state.error ? false : q.state.data?.open ? PANEL_POLL_MS : 5000,
    retry: false,
  });
}

/**
 * The live picture: a fresh one each time the last has come in, at least
 * PANEL_POLL_MS apart (OWNER_POLL_MS while the owner drives), only while
 * the browser is open and the panel is shown; a new tick asks at once. A
 * picture asked for before the one on screen never replaces it. The
 * object URL of the newest, or null
 */
export function useBrowserFrame(
  sessionId: string,
  open: boolean,
  tick = 0,
  fast = false
) {
  const [src, setSrc] = useState<string | null>(null);
  const urlRef = useRef<string | null>(null);
  // Each ask's number, and the number of the one on screen
  const askedRef = useRef(0);
  const shownRef = useRef(0);
  useEffect(() => {
    if (!open) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const every = fast ? OWNER_POLL_MS : PANEL_POLL_MS;
    const once = async () => {
      try {
        if (document.visibilityState === "visible") {
          const n = ++askedRef.current;
          const res = await fetchAsUser(
            `/api/browser/sessions/${encodeURIComponent(sessionId)}/screenshot`,
            { cache: "no-store" }
          );
          if (res.ok && !stop) {
            const blob = await res.blob();
            if (!stop && n > shownRef.current) {
              shownRef.current = n;
              const url = URL.createObjectURL(blob);
              if (urlRef.current) URL.revokeObjectURL(urlRef.current);
              urlRef.current = url;
              setSrc(url);
            }
          }
        }
      } catch {}
      if (!stop) timer = setTimeout(once, every);
    };
    void once();
    return () => {
      stop = true;
      if (timer) clearTimeout(timer);
    };
  }, [sessionId, open, tick, fast]);
  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    []
  );
  return open ? src : null;
}

/** The owner on one chat's browser: stop, answer, take over, input */
export function useBrowserAct(sessionId: string) {
  const queryClient = useQueryClient();
  return async (body: Record<string, unknown>) => {
    try {
      return await post<{ ok: true; owner?: boolean }>(
        `/api/browser/sessions/${encodeURIComponent(sessionId)}`,
        body
      );
    } finally {
      void queryClient.invalidateQueries({
        queryKey: browserKeys.view(sessionId),
      });
    }
  };
}

/** One change in Settings, Browser */
export function useBrowserChange() {
  const queryClient = useQueryClient();
  return async (body: Record<string, unknown>) => {
    try {
      return await post<Record<string, unknown>>("/api/browser/settings", body);
    } finally {
      void queryClient.invalidateQueries({ queryKey: browserKeys.all });
    }
  };
}
