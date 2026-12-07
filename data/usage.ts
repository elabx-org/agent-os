"use client";

import { useCallback, useMemo, useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchOn } from "@/lib/client/machine";
import { refusalText, reprove } from "@/lib/client/user-fetch";
import { HUB_TARGET } from "@/lib/machine-marker";
import type {
  AccountLimits,
  RescanAnswer,
  UsageAccountsAnswer,
  UsageAnswer,
  UsageRange,
} from "@/lib/usage/types";
import {
  accountsAcross,
  type AccountsReadState,
  type MachineAccountsView,
} from "@/lib/usage/accounts-view";
import { isOnline, useMachines } from "@/data/machines";
import { useFlag } from "@/hooks/useFlags";

/**
 * Labs' Usage: this server's totals (app/api/usage) and, while Linked
 * machines is on, each online machine's own, read by this page down the
 * link the way it reads anything else there. Only totals come back.
 * Nothing is asked while the flag is off
 */

export const usageKeys = {
  all: ["usage"] as const,
  on: (target: string, range: UsageRange, tz: string) =>
    [...usageKeys.all, target, range, tz] as const,
  accounts: (target: string) => [...usageKeys.all, "accounts", target] as const,
};

const SERVER_LINE = "AgentOS couldn't be reached. Try again.";

export class UsageError extends Error {
  /** The machine doesn't share usage: its flag is off, or it's older */
  off = false;
}

/** The page's own time zone, so days are the viewer's days */
export function viewerTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** As the owner's page, with a fresh proof once when it went stale */
async function call(
  target: string,
  path: string,
  init?: RequestInit
): Promise<Response> {
  let res = await fetchOn(target, path, init);
  if (res.status === 403) {
    const body = (await res
      .clone()
      .json()
      .catch(() => null)) as { reason?: string } | null;
    if (body?.reason === "no_proof") {
      await reprove();
      res = await fetchOn(target, path, init);
    }
  }
  return res;
}

async function readUsage(
  target: string,
  range: UsageRange,
  tz: string
): Promise<UsageAnswer> {
  let res: Response;
  try {
    res = await call(
      target,
      `/api/usage?range=${range}&tz=${encodeURIComponent(tz)}`
    );
  } catch {
    throw new UsageError(SERVER_LINE);
  }
  if (res.ok) return (await res.json()) as UsageAnswer;
  const body = (await res.json().catch(() => ({}))) as {
    error?: string;
    reason?: string;
  };
  const error = new UsageError(
    res.status === 403
      ? refusalText(body)
      : res.status === 404
        ? "Usage is off. Turn it on in Settings, Labs."
        : SERVER_LINE
  );
  error.off = res.status === 404;
  throw error;
}

/** This server's usage for the range, read again every minute */
export function useUsage(range: UsageRange) {
  const on = useFlag("usage");
  const tz = useMemo(viewerTimeZone, []);
  return useQuery({
    queryKey: usageKeys.on(HUB_TARGET, range, tz),
    queryFn: () => readUsage(HUB_TARGET, range, tz),
    enabled: on,
    staleTime: 15_000,
    refetchInterval: 60_000,
    placeholderData: (previous) => previous,
    retry: 1,
  });
}

export interface MachineUsageState {
  id: string;
  name: string;
  data: UsageAnswer | null;
  /** It answered that Usage is off there (or it has no Usage yet) */
  off: boolean;
  loading: boolean;
  error: string | null;
}

/** Each online linked machine's usage, while Linked machines is on */
export function useMachinesUsage(range: UsageRange): MachineUsageState[] {
  const on = useFlag("usage");
  const tz = useMemo(viewerTimeZone, []);
  const { data } = useMachines();
  const machines = on && data?.enabled ? data.machines.filter(isOnline) : [];
  const results = useQueries({
    queries: machines.map((m) => ({
      queryKey: usageKeys.on(m.id, range, tz),
      queryFn: () => readUsage(m.id, range, tz),
      staleTime: 15_000,
      refetchInterval: 60_000,
      retry: false,
    })),
  });
  return machines.map((m, i) => {
    const r = results[i];
    const error = r?.error instanceof UsageError ? r.error : null;
    return {
      id: m.id,
      name: m.name,
      data: r?.data ?? null,
      off: !!error?.off,
      loading: !!r?.isPending,
      error: error && !error.off ? error.message : null,
    };
  });
}

/** Scan now: this server reads what's new, then the page reads again */
export function useRescan() {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const run = useCallback(async () => {
    setBusy(true);
    setLine(null);
    try {
      const res = await call(HUB_TARGET, "/api/usage/rescan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          error?: string;
          reason?: string;
        };
        setLine(res.status === 403 ? refusalText(body) : SERVER_LINE);
        return;
      }
      (await res.json()) as RescanAnswer;
      await client.invalidateQueries({ queryKey: usageKeys.all });
    } catch {
      setLine(SERVER_LINE);
    } finally {
      setBusy(false);
    }
  }, [client]);
  return { run, busy, line };
}

/** A machine's accounts and their limits could not be shared */
class AccountsOff extends Error {}

async function readAccounts(target: string): Promise<AccountLimits[]> {
  let res: Response;
  try {
    res = await call(target, "/api/usage/accounts");
  } catch {
    throw new Error(SERVER_LINE);
  }
  // Off there, or an AgentOS from before it shared them
  if (res.status === 404) throw new AccountsOff("off");
  if (!res.ok) throw new Error(SERVER_LINE);
  return ((await res.json()) as UsageAccountsAnswer).accounts;
}

/**
 * Labs' AI accounts on the usage page: every account of this server and of
 * each linked machine with its limits, read from each when the page is
 * viewed (down the link, as the owner's page); offline machines say when
 * they were last seen. `here` and `machines` are the page's usage answers,
 * for each account's activity. Nothing is asked while either flag is off
 */
export function useAccountsAcross(
  here: UsageAnswer | null,
  machines: readonly MachineUsageState[]
): MachineAccountsView[] | null {
  const usageOn = useFlag("usage");
  const accountsOn = useFlag("accounts");
  const on = usageOn && accountsOn;
  const { data } = useMachines();
  const linked =
    on && data?.enabled
      ? data.machines.filter((m) => m.status === "approved")
      : [];
  const targets = on
    ? [HUB_TARGET, ...linked.filter(isOnline).map((m) => m.id)]
    : [];
  const results = useQueries({
    queries: targets.map((target) => ({
      queryKey: usageKeys.accounts(target),
      queryFn: () => readAccounts(target),
      staleTime: 30_000,
      refetchInterval: 60_000,
      retry: false,
    })),
  });
  if (!on) return null;
  const readOf = (target: string) => {
    const r = results[targets.indexOf(target)];
    const read: AccountsReadState = !r
      ? "loading"
      : r.error instanceof AccountsOff
        ? "off"
        : r.isError
          ? "error"
          : r.isPending
            ? "loading"
            : "ok";
    return { read, limits: r?.data ?? null };
  };
  return accountsAcross([
    {
      id: HUB_TARGET,
      name: "This server",
      here: true,
      online: true,
      lastSeen: null,
      ...readOf(HUB_TARGET),
      totals: here?.accounts ?? null,
    },
    ...linked.map((m) => ({
      id: m.id,
      name: m.name,
      here: false,
      online: isOnline(m),
      lastSeen: m.lastSeen,
      ...(isOnline(m)
        ? readOf(m.id)
        : { read: "loading" as const, limits: null }),
      totals: machines.find((u) => u.id === m.id)?.data?.accounts ?? null,
    })),
  ]);
}
