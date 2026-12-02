"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { toast } from "sonner";
import {
  NotificationSettings,
  NotificationEvent,
  defaultSettings,
  loadSettings,
  saveSettings,
  requestNotificationPermission,
  canSendBrowserNotification,
  sendBrowserNotification,
  playNotificationSound,
  setTabNotificationCount,
  flashTabTitle,
  clearTabNotifications,
} from "@/lib/notifications";

type SessionStatus = "idle" | "running" | "waiting" | "error" | "dead";

interface SessionState {
  id: string;
  name: string;
  status: SessionStatus;
}

export interface NotifyTarget {
  title?: string;
  actionLabel?: string;
  onClick?: () => void;
  /** The switch that allows it, when not the event's own */
  setting?: keyof NotificationSettings["events"];
}

/** Whether a session's change is kept quiet: the owner snoozed it */
export type QuietSession = (sessionId: string, status: string) => boolean;

export interface QuietHooks {
  /**
   * A snoozed session started waiting and was held quiet: the page may not
   * know yet that it is asking for permission, so it asks the server again
   */
  onHeld?: (sessionId: string) => void;
  /** The snooze is passed over: it is asking for permission */
  passed?: (sessionId: string) => boolean;
}

interface UseNotificationsOptions {
  onSessionClick?: (sessionId: string) => void;
}

export function useNotifications(options: UseNotificationsOptions = {}) {
  const { onSessionClick } = options;
  const [settings, setSettings] =
    useState<NotificationSettings>(defaultSettings);
  const [permissionGranted, setPermissionGranted] = useState(false);
  const previousStates = useRef<Map<string, SessionStatus>>(new Map());
  const waitingCount = useRef(0);
  // Track which sessions have been notified to prevent duplicates
  const notifiedSessions = useRef<Set<string>>(new Set());
  // The new look's snooze: a quiet session's changes are noted, not told
  // (app/page.tsx sets it); unset, everything is as before
  const quietRef = useRef<QuietSession | null>(null);
  const hooksRef = useRef<QuietHooks>({});
  // Snoozed sessions whose change to waiting was held quiet: told after all
  // once the snooze is passed over (a permission request), while they wait
  const held = useRef<Map<string, string>>(new Map());
  const notifyRef = useRef<
    ((event: NotificationEvent, id: string, name: string) => void) | null
  >(null);
  const releaseHeld = useCallback(() => {
    for (const [id, name] of held.current) {
      // Passed over: told as if there were no snooze. Ended, or the snooze
      // gone: dropped, never a late burst (the unread mark says it)
      if (hooksRef.current.passed?.(id)) {
        held.current.delete(id);
        notifyRef.current?.("waiting", id, name);
      } else if (!quietRef.current?.(id, "waiting")) held.current.delete(id);
    }
  }, []);
  const setQuiet = useCallback(
    (test: QuietSession | null, hooks: QuietHooks = {}) => {
      quietRef.current = test;
      hooksRef.current = hooks;
      if (!test) held.current.clear();
      releaseHeld();
    },
    [releaseHeld]
  );

  // Load settings on mount
  useEffect(() => {
    setSettings(loadSettings());
    setPermissionGranted(canSendBrowserNotification());
  }, []);

  // Request permission
  const requestPermission = useCallback(async () => {
    const granted = await requestNotificationPermission();
    setPermissionGranted(granted);
    return granted;
  }, []);

  // Update settings
  const updateSettings = useCallback(
    (newSettings: Partial<NotificationSettings>) => {
      setSettings((prev) => {
        const updated = { ...prev, ...newSettings };
        saveSettings(updated);
        return updated;
      });
    },
    []
  );

  // Toggle a specific event
  const toggleEvent = useCallback(
    (event: NotificationEvent, enabled: boolean) => {
      setSettings((prev) => {
        const updated = {
          ...prev,
          events: { ...prev.events, [event]: enabled },
        };
        saveSettings(updated);
        return updated;
      });
    },
    []
  );

  // Send notification for an event. Background agents aren't sessions, so
  // they bring their own title and click action
  const notify = useCallback(
    (
      event: NotificationEvent,
      sessionId: string,
      sessionName: string,
      message?: string,
      target?: NotifyTarget
    ) => {
      if (!settings.enabled || !settings.events[target?.setting ?? event])
        return;

      const titles: Record<NotificationEvent, string> = {
        waiting: `${sessionName} needs input`,
        error: `${sessionName} encountered an error`,
        completed: `${sessionName} completed`,
      };

      const title = target?.title ?? titles[event];
      const body = message || getDefaultMessage(event);
      const open = target?.onClick ?? (() => onSessionClick?.(sessionId));

      // In-app toast with click action
      const toastTypes: Record<
        NotificationEvent,
        "warning" | "error" | "success"
      > = {
        waiting: "warning",
        error: "error",
        completed: "success",
      };
      toast[toastTypes[event]](title, {
        description: body,
        action: {
          label: target?.actionLabel ?? "Go to session",
          onClick: open,
        },
      });

      // Browser notification (only if page not focused)
      if (settings.browserNotifications && permissionGranted) {
        sendBrowserNotification(
          title,
          { body, tag: `agentos-${event}-${sessionId}` },
          open
        );
      }

      // Sound
      if (settings.sound) {
        playNotificationSound(event);
      }

      // Flash tab title
      if (event === "waiting") {
        flashTabTitle(`Waiting: ${sessionName}`);
      }
    },
    [settings, permissionGranted, onSessionClick]
  );
  notifyRef.current = notify;

  // Check for state changes and notify
  const checkStateChanges = useCallback(
    (sessions: SessionState[], activeSessionId?: string | null) => {
      if (!settings.enabled) return;

      let newWaitingCount = 0;

      sessions.forEach((session) => {
        const prevStatus = previousStates.current.get(session.id);
        const currentStatus = session.status;
        // Snoozed: no toast, sound, browser notification or tab count. A
        // session asking for permission is never quiet (passed over)
        const quiet = quietRef.current?.(session.id, currentStatus) ?? false;

        // Track waiting count
        if (currentStatus === "waiting" && !quiet) {
          newWaitingCount++;
        }

        // Skip if no previous state (initial load)
        if (prevStatus === undefined) {
          previousStates.current.set(session.id, currentStatus);
          return;
        }

        // Skip if status unchanged
        if (prevStatus === currentStatus) return;
        if (prevStatus === "waiting") held.current.delete(session.id);

        // Skip notifications for the currently active/focused session
        if (session.id === activeSessionId) {
          previousStates.current.set(session.id, currentStatus);
          return;
        }

        // Detect transitions and notify (with deduplication)
        const notifyKey = `${session.id}-${currentStatus}`;

        if (currentStatus === "waiting" && prevStatus !== "waiting") {
          if (!notifiedSessions.current.has(notifyKey)) {
            notifiedSessions.current.add(notifyKey);
            if (!quiet) notify("waiting", session.id, session.name);
            else {
              held.current.set(session.id, session.name);
              hooksRef.current.onHeld?.(session.id);
            }
          }
        } else if (currentStatus === "error" && prevStatus !== "error") {
          if (!notifiedSessions.current.has(notifyKey)) {
            notifiedSessions.current.add(notifyKey);
            if (!quiet) notify("error", session.id, session.name);
          }
        } else if (
          currentStatus === "idle" &&
          (prevStatus === "running" || prevStatus === "waiting")
        ) {
          const completedKey = `${session.id}-completed`;
          if (!notifiedSessions.current.has(completedKey)) {
            notifiedSessions.current.add(completedKey);
            if (!quiet) notify("completed", session.id, session.name);
          }
        }

        // Clear notification tracking when status changes away from notified state
        if (prevStatus !== currentStatus) {
          notifiedSessions.current.delete(`${session.id}-${prevStatus}`);
          if (prevStatus === "idle") {
            notifiedSessions.current.delete(`${session.id}-completed`);
          }
        }

        previousStates.current.set(session.id, currentStatus);
      });
      // A held session that is now asking for permission is told now
      if (held.current.size) releaseHeld();

      // Update tab badge
      if (newWaitingCount !== waitingCount.current) {
        waitingCount.current = newWaitingCount;
        setTabNotificationCount(newWaitingCount);
      }
    },
    [settings.enabled, notify, releaseHeld]
  );

  // Clear notifications when focused
  useEffect(() => {
    const handleFocus = () => {
      // Don't clear count, just stop flashing
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        // User returned to tab
      }
    };

    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      clearTabNotifications();
    };
  }, []);

  return {
    settings,
    permissionGranted,
    requestPermission,
    updateSettings,
    toggleEvent,
    notify,
    checkStateChanges,
    setQuiet,
  };
}

function getDefaultMessage(event: NotificationEvent): string {
  switch (event) {
    case "waiting":
      return "Session is waiting for your input";
    case "error":
      return "Something went wrong";
    case "completed":
      return "Task has finished";
  }
}
