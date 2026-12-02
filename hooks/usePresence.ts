"use client";

import { useEffect, useRef } from "react";
import { fetchAsUser } from "@/lib/client/user-fetch";

const CLIENT_KEY = "agentos:client-id";
const BEAT_MS = 20_000;

function clientId(): string {
  try {
    let id = sessionStorage.getItem(CLIENT_KEY);
    if (!id) {
      id = crypto.randomUUID();
      sessionStorage.setItem(CLIENT_KEY, id);
    }
    return id;
  } catch {
    return "anonymous";
  }
}

/** A session on screen, keyed as the owner's marks are (lib/attention) */
export interface SeenKey {
  machine: string;
  id: string;
}

/**
 * Tells the server which session this page shows while it is on screen, so
 * phone notifications skip the session you are already looking at.
 *
 * `seen` (the new look only): the sessions whose Chat or Terminal is on
 * screen, sent with every beat so reading on one device clears the unread
 * mark on the others. Left out, the body is exactly as before.
 */
export function usePresence(
  sessionId: string | undefined,
  seen?: readonly SeenKey[]
) {
  const current = useRef(sessionId);
  current.current = sessionId;
  const seenRef = useRef(seen);
  seenRef.current = seen;
  const seenKey = seen?.map((k) => `${k.machine}:${k.id}`).join(",");

  useEffect(() => {
    const id = clientId();
    const report = () => {
      const visible = document.visibilityState === "visible";
      const body = JSON.stringify({
        clientId: id,
        sessionId: current.current ?? null,
        visible,
        ...(seenRef.current && { seen: visible ? seenRef.current : [] }),
      });
      // On screen: as the user, re-proving a cookie a server restart made
      // stale, since only the user's page counts as watching
      if (document.visibilityState === "visible") {
        fetchAsUser("/api/push/presence", {
          method: "POST",
          body,
          keepalive: true,
        }).catch(() => {});
        return;
      }
      // A beacon still goes out as the app moves to the background
      if (!navigator.sendBeacon?.("/api/push/presence", body)) {
        fetch("/api/push/presence", {
          method: "POST",
          body,
          keepalive: true,
        }).catch(() => {});
      }
    };
    report();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") report();
    }, BEAT_MS);
    document.addEventListener("visibilitychange", report);
    window.addEventListener("pagehide", report);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", report);
      window.removeEventListener("pagehide", report);
    };
  }, []);

  // Report a session switch, or a change of what is on screen, straight away
  useEffect(() => {
    if (document.visibilityState !== "visible") return;
    fetchAsUser("/api/push/presence", {
      method: "POST",
      body: JSON.stringify({
        clientId: clientId(),
        sessionId: sessionId ?? null,
        visible: true,
        ...(seenRef.current && { seen: seenRef.current }),
      }),
    }).catch(() => {});
  }, [sessionId, seenKey]);
}
