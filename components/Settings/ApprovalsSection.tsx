"use client";

import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useFlag } from "@/hooks/useFlags";
import { fetchAsUser, refusalText } from "@/lib/client/user-fetch";
import type { ApprovalLogView } from "@/app/api/approvals/log/route";
import type { ApprovalKeysView } from "@/app/api/approvals/keys/route";
import { SettingGroup, SettingRow } from "./SettingGroup";

/** The section's grey heading above its card (.t-sec) */
function Heading({ children }: { children: ReactNode }) {
  return (
    <h3 className="t-sec mt-5 mr-[var(--settings-gutter-r,20px)] mb-2 ml-[calc(var(--settings-gutter-l,20px)+4px)] first:mt-0">
      {children}
    </h3>
  );
}

function Note({ children, tone }: { children: ReactNode; tone?: "error" }) {
  return (
    <p
      className={
        "px-[calc(var(--settings-gutter-l,20px)+4px)] pt-1.5 text-[13px] " +
        (tone === "error" ? "text-red-500" : "text-muted-foreground")
      }
    >
      {children}
    </p>
  );
}

function when(at: number): string {
  const date = new Date(at);
  const today = new Date().toDateString() === date.toDateString();
  return date.toLocaleString(undefined, {
    ...(today ? {} : { day: "numeric", month: "short" }),
    hour: "numeric",
    minute: "2-digit",
  });
}

/** After the time and device of a log row: what happened, in words */
const OUTCOME_WORDS: Partial<Record<string, string>> = {
  refused: "Refused",
  asked: "Asked your iPhone",
  approved: "Approved",
  denied: "Cancelled",
  expired: "Ran out of time",
  spent: "Done",
};

function useKeys() {
  return useQuery<ApprovalKeysView>({
    queryKey: ["approvals-keys"],
    queryFn: async () => {
      const res = await fetchAsUser("/api/approvals/keys");
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(refusalText(body));
      }
      return res.json();
    },
    staleTime: 0,
    retry: false,
  });
}

/**
 * Labs' phoneApproval: the iPhones that can approve owner changes, and the
 * switch that makes those changes wait for one. Revoking and the switch go
 * through fetchAsUser, so they ask the phone themselves when they must
 */
function PhoneKeys() {
  const queryClient = useQueryClient();
  const { data, error, isLoading } = useKeys();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["approvals-keys"] });
    void queryClient.invalidateQueries({ queryKey: ["approvals-log"] });
  };

  const send = async (url: string, init: RequestInit) => {
    setBusy(true);
    setFailed(null);
    try {
      const res = await fetchAsUser(url, init);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setFailed(refusalText(body));
      }
    } catch {
      setFailed("Couldn't reach the server");
    } finally {
      setBusy(false);
      refresh();
    }
  };

  if (isLoading) return null;
  if (error) return <Note tone="error">{error.message}</Note>;
  if (!data) return null;
  const usable = data.keys.filter((k) => k.revokedAt === null);
  const on = data.mode === "on";

  return (
    <>
      <Heading>Your iPhone</Heading>
      <SettingGroup className="my-0">
        <SettingRow
          label="Ask my iPhone first"
          hint={
            usable.length === 0
              ? "Add your iPhone first, from the AgentOS app on it"
              : "Owner-only changes wait until you approve them on your iPhone"
          }
        >
          <Switch
            checked={on}
            disabled={busy || (!on && usable.length === 0)}
            onCheckedChange={(next) =>
              send("/api/approvals/mode", {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ mode: next ? "on" : "off" }),
              })
            }
          />
        </SettingRow>
      </SettingGroup>
      <Note>
        Turn this on only after enrolling. A lost phone needs the recovery step,
        which is not built yet.
      </Note>
      {failed && <Note tone="error">{failed}</Note>}
      <Heading>Phones that can approve</Heading>
      {data.keys.length === 0 ? (
        <Note>
          None yet. Adding your iPhone is done from the AgentOS app on it.
          {data.testKeys &&
            " This server takes test keys: scripts/approval-test-sign.mjs adds one."}
        </Note>
      ) : (
        <SettingGroup className="my-0">
          {data.keys.map((key) => (
            <div
              key={key.id}
              className="flex min-h-[56px] items-center gap-3 px-3.5 py-2.5"
            >
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] break-words">
                  {key.deviceName}
                  {key.test && " (test key)"}
                </span>
                <span className="text-muted-foreground block text-[13px]">
                  Added {when(key.createdAt)}
                  {key.lastUsedAt
                    ? ` · Last used ${when(key.lastUsedAt)}`
                    : " · Not used yet"}
                  {key.revokedAt && ` · Removed ${when(key.revokedAt)}`}
                </span>
                {key.approvedBy === null && key.revokedAt === null && (
                  <span className="block text-[13px] text-amber-600 dark:text-amber-500">
                    Added with your sign-in only, not approved on a phone
                  </span>
                )}
              </span>
              {key.revokedAt === null && (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    send(`/api/approvals/keys/${key.id}`, { method: "DELETE" })
                  }
                >
                  Remove
                </Button>
              )}
            </div>
          ))}
        </SettingGroup>
      )}
    </>
  );
}

/**
 * Settings → Phone approval, while Labs' phoneApprovalLog or phoneApproval
 * is on (lib/owner-approval): the enrolled iPhones and the switch
 * (phoneApproval), and the log of owner-only changes and their approvals
 */
export function ApprovalsSection() {
  const phone = useFlag("phoneApproval");
  const { data, error, isLoading } = useQuery<ApprovalLogView>({
    queryKey: ["approvals-log"],
    queryFn: async () => {
      const res = await fetchAsUser("/api/approvals/log?limit=20");
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(refusalText(body));
      }
      return res.json();
    },
    staleTime: 0,
    retry: false,
  });

  return (
    <div className="flex flex-col pb-4">
      {phone ? (
        <PhoneKeys />
      ) : (
        <Note>
          Nothing is blocked yet. This lists changes that will ask for your
          phone once it is set up.
        </Note>
      )}
      {isLoading ? null : error ? (
        <Note tone="error">{error.message}</Note>
      ) : !data ? null : (
        <>
          <Heading>Last 7 days</Heading>
          {data.counts.length === 0 ? (
            <Note>None yet.</Note>
          ) : (
            <SettingGroup className="my-0">
              {data.counts.map((c) => (
                <div
                  key={c.kind}
                  className="flex min-h-[48px] items-center gap-3 px-3.5 py-2.5"
                >
                  <span className="min-w-0 flex-1 text-[15px]">{c.name}</span>
                  <span className="text-muted-foreground shrink-0 text-[15px] tabular-nums">
                    {c.count}
                  </span>
                </div>
              ))}
            </SettingGroup>
          )}
          <Heading>Latest</Heading>
          {data.rows.length === 0 ? (
            <Note>None yet.</Note>
          ) : (
            <SettingGroup className="my-0">
              {data.rows.map((row) => (
                <div
                  key={row.id}
                  className="flex min-h-[48px] flex-col justify-center px-3.5 py-2.5"
                >
                  <span className="block text-[15px] break-words">
                    {row.summary}
                  </span>
                  <span className="text-muted-foreground block text-[13px]">
                    {when(row.at)}
                    {row.device && ` · ${row.device}`}
                    {OUTCOME_WORDS[row.outcome] &&
                      ` · ${OUTCOME_WORDS[row.outcome]}`}
                  </span>
                </div>
              ))}
            </SettingGroup>
          )}
        </>
      )}
    </div>
  );
}
