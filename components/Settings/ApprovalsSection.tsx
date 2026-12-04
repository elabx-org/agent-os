"use client";

import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchAsUser, refusalText } from "@/lib/client/user-fetch";
import type { ApprovalLogView } from "@/app/api/approvals/log/route";
import { SettingGroup } from "./SettingGroup";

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

/**
 * Settings → Phone approval (preview), while Labs' phoneApprovalLog is
 * on: which owner-only changes will ask for the owner's phone once it is
 * set up (lib/owner-approval). Read only: nothing is blocked yet.
 */
export function ApprovalsSection() {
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
      <Note>
        Nothing is blocked yet. This lists changes that will ask for your phone
        once it is set up.
      </Note>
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
                    {row.outcome === "refused" && " · Refused"}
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
