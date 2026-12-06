"use client";

import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Smartphone } from "lucide-react";
import { toast } from "sonner";
import {
  simAnswerAsk,
  simKeys,
  simRevokeGrant,
  useSimAsks,
  useSimDevices,
  useSimTypes,
} from "@/data/simulator";
import type { SimChatAsk, SimChatGrant } from "@/lib/sim/chat-types";
import { cn } from "@/lib/utils";

/** A simulator AgentOS made for a run or a chat: never offered as the owner's own */
const MADE_BY_AGENTOS = /^AgentOS (run|chat) [0-9a-f]{6,12} [0-9a-f]{4}$/;

const btn =
  "inline-flex min-h-8 items-center justify-center gap-1.5 rounded-lg px-3 text-[13px] font-medium disabled:opacity-50 nx-touch:min-h-11 pointer-coarse:min-h-11";
const select =
  "bg-secondary text-foreground min-w-0 max-w-full rounded-lg px-2 py-1 text-[13px] nx-touch:min-h-11 pointer-coarse:min-h-11 min-h-8";

function Btn({
  children,
  onClick,
  tone = "plain",
  disabled,
}: {
  children: ReactNode;
  onClick: () => void;
  tone?: "plain" | "primary" | "quiet";
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        btn,
        tone === "primary" && "bg-primary text-primary-foreground",
        tone === "plain" &&
          "bg-secondary text-foreground hover:bg-secondary/80",
        tone === "quiet" && "text-muted-foreground hover:bg-secondary"
      )}
    >
      {children}
    </button>
  );
}

function ago(at: number): string {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  return m === 1 ? "1 min ago" : `${m} min ago`;
}

type Choice = "temp" | "mine" | null;

/** "Toolbar fix wants to use a simulator to take screenshots", with the owner's three answers */
function AskCard({
  ask,
  busy,
  onAnswer,
}: {
  ask: SimChatAsk;
  busy: boolean;
  onAnswer: (
    a:
      | { choice: "temp"; type: string }
      | { choice: "device"; udid: string; name: string }
      | { choice: "no" }
  ) => void;
}) {
  const [open, setOpen] = useState<Choice>(null);
  const place = { id: ask.machineId, kind: "machine" as const };
  const typesQ = useSimTypes(place, open === "temp");
  const devicesQ = useSimDevices(open === "mine" ? place : null);
  const types = typesQ.data?.types ?? [];
  const mine = (devicesQ.data?.devices ?? []).filter(
    (d) => !MADE_BY_AGENTOS.test(d.name)
  );
  const [type, setType] = useState("");
  const [udid, setUdid] = useState("");
  const chosenType =
    type || types.find((t) => t === ask.named) || types[0] || "";
  const chosen = mine.find((d) => d.udid === udid) ?? mine[0] ?? null;

  return (
    <div
      data-sim-ask={ask.id}
      className="bg-card border-border flex flex-col gap-2 rounded-xl border px-3.5 py-3"
    >
      <div className="min-w-0">
        <p className="text-[15px] font-semibold [overflow-wrap:anywhere]">
          {ask.title} wants to {ask.want}
        </p>
        <p className="text-muted-foreground text-[13px] [overflow-wrap:anywhere]">
          On {ask.machineName} · asked {ago(ask.at)}
          {ask.named ? ` · it named ${ask.named}` : ""}
        </p>
        <p className="text-muted-foreground mt-1 text-[13px]">
          Which simulator may it use?
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Btn
          tone={open === "temp" ? "primary" : "plain"}
          disabled={busy}
          onClick={() => setOpen(open === "temp" ? null : "temp")}
        >
          A temporary simulator
        </Btn>
        <Btn
          tone={open === "mine" ? "primary" : "plain"}
          disabled={busy}
          onClick={() => setOpen(open === "mine" ? null : "mine")}
        >
          One of mine…
        </Btn>
        <Btn
          tone="quiet"
          disabled={busy}
          onClick={() => onAnswer({ choice: "no" })}
        >
          Not now
        </Btn>
      </div>
      {open === "temp" && (
        <div className="bg-secondary/50 flex flex-col gap-2 rounded-lg p-2.5">
          {typesQ.isError ? (
            <p className="text-muted-foreground text-[13px]">
              {ask.machineName} can't list its device types. It may need to
              update AgentOS, which it does by itself within a few minutes.
            </p>
          ) : types.length === 0 ? (
            <p className="text-muted-foreground text-[13px]">
              {typesQ.isLoading
                ? "Loading the device types"
                : `${ask.machineName} has no device types to make one of.`}
            </p>
          ) : (
            <>
              <label className="flex flex-wrap items-center gap-2 text-[13px]">
                <span>Device type</span>
                <select
                  aria-label="Device type"
                  value={chosenType}
                  onChange={(e) => setType(e.target.value)}
                  className={select}
                >
                  {types.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>
              <p className="text-muted-foreground text-[12px]">
                AgentOS makes it for this chat only and deletes it when you stop
                it, when the chat ends, or after 30 minutes unused.
              </p>
              <div>
                <Btn
                  tone="primary"
                  disabled={busy || !chosenType}
                  onClick={() => onAnswer({ choice: "temp", type: chosenType })}
                >
                  {busy ? "Making it" : `Make a temporary ${chosenType}`}
                </Btn>
              </div>
            </>
          )}
        </div>
      )}
      {open === "mine" && (
        <div className="bg-secondary/50 flex flex-col gap-2 rounded-lg p-2.5">
          {devicesQ.isError ? (
            <p className="text-muted-foreground text-[13px]">
              {ask.machineName}'s simulators can't be listed right now.
            </p>
          ) : mine.length === 0 ? (
            <p className="text-muted-foreground text-[13px]">
              {devicesQ.isLoading
                ? "Loading your simulators"
                : `${ask.machineName} has no simulators of yours.`}
            </p>
          ) : (
            <>
              <label className="flex flex-wrap items-center gap-2 text-[13px]">
                <span>Simulator</span>
                <select
                  aria-label="Simulator"
                  value={chosen?.udid ?? ""}
                  onChange={(e) => setUdid(e.target.value)}
                  className={select}
                >
                  {mine.map((d) => (
                    <option key={d.udid} value={d.udid}>
                      {d.name} · {d.runtime}
                    </option>
                  ))}
                </select>
              </label>
              <p className="text-muted-foreground text-[12px]">
                Only this chat, and only this simulator. It can tap, type,
                install and take screenshots on it.
              </p>
              <div>
                <Btn
                  tone="primary"
                  disabled={busy || !chosen}
                  onClick={() =>
                    chosen &&
                    onAnswer({
                      choice: "device",
                      udid: chosen.udid,
                      name: chosen.name,
                    })
                  }
                >
                  {chosen ? `Let it use ${chosen.name}` : "Let it use this one"}
                </Btn>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function grantLine(g: SimChatGrant): string {
  if (g.state === "making")
    return `Making a temporary ${g.deviceType ?? "simulator"} on ${g.machineName}`;
  if (g.state === "ending")
    return `Deleting ${g.deviceName} on ${g.machineName}`;
  return g.kind === "temp"
    ? `${g.deviceType ?? "Temporary"}, made for it, on ${g.machineName}`
    : `${g.deviceName} on ${g.machineName}`;
}

/** "This chat may use: iPhone Air · Stop" */
function GrantRow({
  grant,
  busy,
  showTitle,
  onStop,
}: {
  grant: SimChatGrant;
  busy: boolean;
  showTitle: boolean;
  onStop: () => void;
}) {
  return (
    <div
      data-sim-grant={grant.state}
      className="bg-secondary flex min-h-11 min-w-0 items-center gap-2 rounded-lg px-2.5 py-1.5"
    >
      <Smartphone
        aria-hidden
        className="text-muted-foreground h-4 w-4 flex-none"
      />
      <span className="flex min-w-0 flex-1 flex-col leading-tight">
        <span className="truncate text-[13px] font-medium">
          {showTitle ? `${grant.title} may use` : "This chat may use"}
          {grant.state === "active" ? `: ${grant.deviceName}` : ""}
        </span>
        <span className="text-muted-foreground truncate text-[12px]">
          {grantLine(grant)}
        </span>
      </span>
      {grant.state !== "making" && (
        <Btn tone="plain" disabled={busy} onClick={onStop}>
          {grant.state === "ending" ? "Try again" : "Stop"}
        </Btn>
      )}
    </div>
  );
}

/**
 * Which simulator chats may use, at the top of the simulator panel: a
 * chat's question (a temporary simulator, one of the owner's, or not now)
 * and what each chat may use now, with Stop. Every chat's shows, so the
 * sign outside the panel always leads to the question; `session` (the
 * dock's tab beside a chat) puts that chat's first and calls it "This
 * chat". Nothing at all when there is nothing to show
 */
export function SimChatAsks({ session }: { session?: string }) {
  const q = useSimAsks();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const own = (x: { session: string }) => (x.session === session ? 0 : 1);
  const asks = [...(q.data?.asks ?? [])].sort((a, b) => own(a) - own(b));
  const grants = [...(q.data?.grants ?? [])].sort((a, b) => own(a) - own(b));
  if (asks.length === 0 && grants.length === 0) return null;

  const run = async (id: string, f: () => Promise<unknown>) => {
    setBusy(id);
    try {
      await f();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "It didn't work");
    } finally {
      setBusy(null);
      void queryClient.invalidateQueries({ queryKey: simKeys.asks() });
      void queryClient.invalidateQueries({ queryKey: simKeys.chats() });
    }
  };

  return (
    <section
      aria-label="Which simulator chats may use"
      className="flex flex-none flex-col gap-2"
    >
      {asks.map((a) => (
        <AskCard
          key={a.id}
          ask={a}
          busy={busy === a.id}
          onAnswer={(answer) =>
            void run(a.id, () => simAnswerAsk(a.id, answer))
          }
        />
      ))}
      {grants.map((g) => (
        <GrantRow
          key={`${g.session} ${g.machineId} ${g.since}`}
          grant={g}
          showTitle={g.session !== session}
          busy={busy === `${g.session} ${g.machineId}`}
          onStop={() =>
            void run(`${g.session} ${g.machineId}`, () =>
              simRevokeGrant(g.session, g.machineId)
            )
          }
        />
      ))}
    </section>
  );
}
