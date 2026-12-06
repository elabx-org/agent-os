"use client";

import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldAlert, X } from "lucide-react";
import { useFlag } from "@/hooks/useFlags";
import { fetchAsUser, refusalText } from "@/lib/client/user-fetch";
import type { ApprovalResetView } from "@/app/api/approvals/reset/route";

export const RESET_QUERY_KEY = ["approvals-reset"] as const;

/** "24 hours", "1 hour", "5 minutes": the wait in words */
export function spanText(ms: number): string {
  const unit = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  if (ms >= 3_600_000) return unit(Math.round(ms / 3_600_000), "hour");
  if (ms >= 60_000) return unit(Math.round(ms / 60_000), "minute");
  return unit(Math.max(1, Math.round(ms / 1000)), "second");
}

/** "23 h 12 min", "12 min", "under a minute" */
export function leftText(ms: number): string {
  if (ms < 60_000) return "under a minute";
  const minutes = Math.floor(ms / 60_000);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/**
 * The lost-phone reset (lib/owner-approval/reset.ts) as the page sees it,
 * with the time left counted down here from what the server said. Only
 * while Labs' phoneApproval is on
 */
export function useApprovalReset() {
  const on = useFlag("phoneApproval");
  const query = useQuery<ApprovalResetView>({
    queryKey: RESET_QUERY_KEY,
    queryFn: async () => {
      const res = await fetch("/api/approvals/reset", { cache: "no-store" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(refusalText(body));
      }
      return res.json();
    },
    enabled: on,
    staleTime: 0,
    retry: false,
    refetchInterval: 60_000,
  });
  const [now, setNow] = useState(() => Date.now());
  const pending = on ? (query.data?.reset ?? null) : null;
  useEffect(() => {
    if (!pending) return;
    const tick = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(tick);
  }, [pending]);
  const leftMs = pending
    ? Math.max(0, pending.leftMs - (now - query.dataUpdatedAt))
    : 0;
  const { refetch } = query;
  // Its time came: the server completes it on the next read
  useEffect(() => {
    if (pending && leftMs === 0) void refetch();
  }, [pending, leftMs, refetch]);
  return { on, query, pending, leftMs };
}

/** Cancels the pending reset; the error in words, or null */
export async function cancelApprovalReset(): Promise<string | null> {
  try {
    const res = await fetchAsUser("/api/approvals/reset/cancel", {
      method: "POST",
    });
    if (res.ok) return null;
    const body = await res.json().catch(() => ({}));
    return refusalText(body);
  } catch {
    return "Couldn't reach the server";
  }
}

/**
 * Mounted once (Providers), on every page: while a phone approval reset is
 * waiting to complete, a slim bar at the top with the time left and
 * Cancel. Hiding it lasts until the page loads again
 */
export function ApprovalResetBanner() {
  const queryClient = useQueryClient();
  const { pending, leftMs } = useApprovalReset();
  const [hidden, setHidden] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  if (!pending || hidden === pending.id) return null;

  const cancel = async () => {
    setBusy(true);
    setFailed(null);
    const error = await cancelApprovalReset();
    setBusy(false);
    setFailed(error);
    void queryClient.invalidateQueries({ queryKey: RESET_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: ["approvals-log"] });
  };

  return (
    <div
      role="status"
      className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+8px)] z-[60] flex justify-center px-3"
    >
      <div className="bg-card border-border/70 pointer-events-auto flex w-full max-w-lg items-center gap-2.5 rounded-2xl border py-1.5 pr-1.5 pl-3 shadow-lg">
        <ShieldAlert
          aria-hidden
          className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-500"
        />
        <p className="min-w-0 flex-1 text-[13px] leading-snug">
          <span className="font-semibold">Phone approval reset</span>{" "}
          <span className="text-muted-foreground">
            {failed ?? `completes in ${leftText(leftMs)}`}
          </span>
        </p>
        <button
          type="button"
          disabled={busy}
          onClick={cancel}
          className="pill pill-secondary pill-sm shrink-0 active:opacity-80 disabled:opacity-50"
        >
          Cancel it
        </button>
        <button
          type="button"
          aria-label="Hide until the page loads again"
          onClick={() => setHidden(pending.id)}
          className="text-muted-foreground grid h-8 w-8 shrink-0 place-items-center rounded-full active:opacity-70"
        >
          <X aria-hidden className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
