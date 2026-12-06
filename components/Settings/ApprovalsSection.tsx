"use client";

import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useFlag } from "@/hooks/useFlags";
import { fetchAsUser, refusalText } from "@/lib/client/user-fetch";
import type { ApprovalLogView } from "@/app/api/approvals/log/route";
import type { ApprovalKeysView } from "@/app/api/approvals/keys/route";
import {
  cancelApprovalReset,
  leftText,
  RESET_QUERY_KEY,
  spanText,
  useApprovalReset,
} from "@/components/ApprovalResetBanner";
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

/** "1cf5 8321 4f33": a key id as the Mac app's window shows it */
const shortKey = (keyId: string) =>
  (keyId.slice(0, 12).match(/.{1,4}/g) ?? []).join(" ");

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
 * "Lost your phone?": starts the 24-hour reset (lib/owner-approval/reset.ts)
 * after an in-page confirm, and while one waits, the time left and Cancel
 */
function LostPhone() {
  const queryClient = useQueryClient();
  const { query, pending, leftMs } = useApprovalReset();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const wait = spanText(query.data?.durationMs ?? 24 * 3_600_000);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: RESET_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: ["approvals-keys"] });
    void queryClient.invalidateQueries({ queryKey: ["approvals-log"] });
  };

  const start = async () => {
    setBusy(true);
    setFailed(null);
    try {
      const res = await fetchAsUser("/api/approvals/reset", { method: "POST" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setFailed(refusalText(body));
      }
    } catch {
      setFailed("Couldn't reach the server");
    } finally {
      setBusy(false);
      setConfirming(false);
      refresh();
    }
  };

  const cancel = async () => {
    setBusy(true);
    setFailed(await cancelApprovalReset());
    setBusy(false);
    refresh();
  };

  if (query.isLoading) return null;
  if (query.error) return <Note tone="error">{query.error.message}</Note>;
  // Ask-first off: nothing to reset
  if (!pending && query.data?.mode !== "on") return null;

  return (
    <>
      <Heading>Lost your phone?</Heading>
      {pending ? (
        <SettingGroup className="my-0">
          <SettingRow
            as="div"
            label={`Reset completes in ${leftText(leftMs)}`}
            hint={
              <>
                Started {when(pending.startedAt)}
                {pending.startedBy && ` from ${pending.startedBy}`}. Until then
                ask-first stays on. Then it turns off and all phones are
                removed.
              </>
            }
          >
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={cancel}
            >
              Cancel reset
            </Button>
          </SettingRow>
        </SettingGroup>
      ) : (
        <SettingGroup className="my-0">
          <SettingRow
            as="div"
            label="Reset phone approval"
            hint={`If the phone that approves changes is lost, start a reset here. Every device gets a notice now and again before it completes. After ${wait}, ask-first turns off and all phones are removed, so you can add a new one. Any signed-in device can cancel it.`}
          >
            {!confirming && (
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() => setConfirming(true)}
              >
                Start reset
              </Button>
            )}
          </SettingRow>
          {confirming && (
            <div className="flex flex-col gap-2.5 px-3.5 py-3">
              <p className="text-[15px]">
                Start the reset? In {wait}, ask-first turns off and every phone
                is removed, unless someone cancels it first.
              </p>
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() => setConfirming(false)}
                >
                  Not now
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={busy}
                  onClick={start}
                >
                  Start reset
                </Button>
              </div>
            </div>
          )}
        </SettingGroup>
      )}
      {failed && <Note tone="error">{failed}</Note>}
    </>
  );
}

/**
 * Labs' phoneApproval: the iPhones and Macs that can approve owner changes, and the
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
    void queryClient.invalidateQueries({ queryKey: RESET_QUERY_KEY });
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
              ? "Add your iPhone or Mac first, from the AgentOS app on it"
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
      {failed && <Note tone="error">{failed}</Note>}
      <LostPhone />
      {data.requests.length > 0 && (
        <>
          <Heading>Asking to approve</Heading>
          <SettingGroup className="my-0">
            {data.requests.map((r) => (
              <div
                key={r.machineId}
                className="flex min-h-[56px] items-center gap-3 px-3.5 py-2.5"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] break-words">
                    {r.deviceName} asks to approve changes
                  </span>
                  <span className="text-muted-foreground block text-[13px]">
                    Mac{r.machineName !== r.deviceName && ` "${r.machineName}"`}{" "}
                    · key <span className="font-mono">{shortKey(r.keyId)}</span>{" "}
                    · Check its window shows the same key
                  </span>
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    send(`/api/approvals/requests/${r.machineId}`, {
                      method: "DELETE",
                    })
                  }
                >
                  Dismiss
                </Button>
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    send(`/api/approvals/requests/${r.machineId}`, {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ keyId: r.keyId }),
                    })
                  }
                >
                  Add
                </Button>
              </div>
            ))}
          </SettingGroup>
        </>
      )}
      <Heading>Phones and Macs that can approve</Heading>
      {data.keys.length === 0 ? (
        <Note>
          None yet. Add your iPhone from the AgentOS app on it, or your Mac from
          the AgentOS Mac app (Phone approval… in its menu).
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
                  {key.platform === "mac" ? "Mac" : "iPhone"} · Added{" "}
                  {when(key.createdAt)}
                  {key.lastUsedAt
                    ? ` · Last used ${when(key.lastUsedAt)}`
                    : " · Not used yet"}
                  {key.revokedAt && ` · Removed ${when(key.revokedAt)}`}
                </span>
                {key.approvedBy === null && key.revokedAt === null && (
                  <span className="block text-[13px] text-amber-600 dark:text-amber-500">
                    Added with your sign-in only, not approved on a phone or Mac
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

/** What it stops, one line each (docs/phone-approval.md says more) */
const STOPS = [
  "A chat tricked by something it read asks to merge or turn on full access: your iPhone shows the change, and you tap Deny.",
  "A chat tries to raise its own powers: it waits for your Face ID.",
  "Someone using your signed-in browser can look, but merging, deleting sessions and machine switches still need your iPhone.",
  "Only the exact change you pressed is approved: the two words on the page and on your iPhone must match.",
];

/** "How this works", closed until tapped */
function HowItWorks() {
  return (
    <details className="group mt-1 mr-[var(--settings-gutter-r,20px)] mb-2 ml-[calc(var(--settings-gutter-l,20px)+4px)]">
      <summary className="text-primary flex min-h-[44px] cursor-pointer list-none items-center gap-1.5 text-[15px] [&::-webkit-details-marker]:hidden">
        <span
          aria-hidden
          className="inline-block transition-transform group-open:rotate-90"
        >
          ›
        </span>
        How this works
      </summary>
      <div className="flex flex-col gap-2 pb-2 text-[13px]">
        <p>
          So only you can do the owner-only things in AgentOS, even if a chat
          misbehaves or your sign-in is stolen.
        </p>
        <ul className="text-muted-foreground flex list-disc flex-col gap-1 pl-4">
          {STOPS.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <p className="text-muted-foreground">
          Not covered yet: a signed-in browser can open a terminal, which runs
          as AgentOS&apos;s own user, and a chat can change AgentOS&apos;s files
          directly.
        </p>
      </div>
    </details>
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
      <HowItWorks />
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
