"use client";

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useHubPeer, type MachineView } from "@/data/machines";
import {
  simChatsOffHub,
  simCheck,
  simKeys,
  simSaveSettings,
  simSetChats,
  useSimDevices,
  useSimHere,
  useSimTargets,
} from "@/data/simulator";
import { useFlag } from "@/hooks/useFlags";
import {
  PAGE_TEXT,
  checkedAgo,
  runningLine,
  usageWhen,
} from "@/lib/sim/client/view";
import {
  KEEP_CHOICES,
  MOST_CHOICES,
  type SimHere,
  type SimSettings,
  type SimTarget,
} from "@/lib/sim/protocol";
import { CheckRow } from "./SimControls";
import { confirmAction } from "@/components/ui/confirm";
import { Switch } from "@/components/ui/switch";
import {
  CHAT_TEXT,
  chatSwitchAway,
  chatSwitchView,
} from "@/lib/sim/client/chat-view";

const keepText = (m: SimSettings["keepMinutes"]) =>
  m === 0 ? "Until I stop it" : `${m} minutes`;

/** The plain line for what a Mac can do now */
function statusLine(h: SimHere, mac: string): string {
  switch (h.state) {
    case "ready":
      return "Ready to use";
    case "building":
      return `Setting up the live picture on ${mac}. The first time takes about a minute.`;
    case "no_xcode":
      return (
        PAGE_TEXT.noXcode(mac).heading + ". " + PAGE_TEXT.noXcode(mac).line
      );
    case "license":
      return `${PAGE_TEXT.license(mac).heading}. ${PAGE_TEXT.license(mac).line}`;
    case "failed":
      return (
        h.text ??
        `AgentOS couldn't set up the live picture on ${mac}. It shows a still every 2 seconds instead.`
      );
    case "unsupported":
    case "stills":
      return (
        h.text ??
        `Live picture isn't available with this Xcode yet. It shows a still every 2 seconds instead.`
      );
  }
}

/**
 * On a linked Mac's own AgentOS (not the server it is linked to) with its
 * simulator here: the server's name and this Mac's, for the line that says
 * where the simulator's settings are. null anywhere else. The Mac's own
 * page doesn't know the server's address, so it names it only
 */
export function useSimSettingsOnHub(): { hub: string; mac: string } | null {
  const { data: peer } = useHubPeer();
  const { data } = useSimTargets();
  if (!peer?.machine) return null;
  const here = data?.targets.find((t) => t.kind === "here");
  if (!here) return null;
  return {
    hub: peer.hubName?.trim() || "the server it is linked to",
    mac: peer.name?.trim() || here.name,
  };
}

/** The line itself, for the Mac's own Settings, Machines */
export function SimSettingsOnHub({
  where,
}: {
  where: { hub: string; mac: string };
}) {
  return (
    <p
      data-sim-settings-on-hub=""
      className="text-muted-foreground px-[calc(var(--settings-gutter-l,20px)+4px)] pb-3 text-[14px]"
    >
      {PAGE_TEXT.settingsOnHub(where.hub, where.mac)}
    </p>
  );
}

/**
 * Settings, Machines, <Mac>: what its iOS Simulator can do from here (Labs'
 * iOS Simulator on only): the checks, Keep it running for, Most at once,
 * what runs now and recent use
 */
export function SimulatorSettingsRow({ machine }: { machine: MachineView }) {
  const on = useFlag("simulator");
  if (!on) return null;
  return <SimulatorSettingsOn machine={machine} />;
}

function SimulatorSettingsOn({ machine }: { machine: MachineView }) {
  const { data } = useSimTargets();
  const target = data?.targets.find((t) => t.id === machine.id) ?? null;
  if (!target) return null;
  return (
    <SimulatorFacts
      target={target}
      hubName={data?.hubName ?? "this server"}
      agents={machine.agents === true}
    />
  );
}

function SimulatorFacts({
  target,
  hubName,
  agents,
}: {
  target: SimTarget;
  /** This server's name, for the chats switch's words */
  hubName: string;
  /** "Let sessions on this server use it" for this Mac */
  agents: boolean;
}) {
  const queryClient = useQueryClient();
  const ready = target.state === "ready" ? target : null;
  const hereQ = useSimHere(ready);
  const devicesQ = useSimDevices(ready);
  const [busy, setBusy] = useState(false);
  const [chatsSaving, setChatsSaving] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const mac = target.name;

  const shell = (children: React.ReactNode) => (
    <div
      data-sim-settings={target.id}
      className="row flex-col items-stretch gap-2 py-3 pl-[68px]"
    >
      <span className="block text-[15px]">iOS Simulator</span>
      {children}
    </div>
  );

  // The Mac can't be asked: chats can still be turned off on this server
  const away = (line: React.ReactNode) =>
    shell(
      <>
        <span className="text-muted-foreground text-[13px]">{line}</span>
        <ChatsOffAway target={target} />
      </>
    );
  if (target.state === "offline") return away(`${mac} is offline.`);
  if (target.state === "older") return away(PAGE_TEXT.older(mac).line);
  if (hereQ.isError)
    return away(
      (hereQ.error as { text?: string })?.text ??
        PAGE_TEXT.unreachable(mac).line
    );
  const h = hereQ.data;
  if (!h) return null;

  const check = async () => {
    setBusy(true);
    try {
      await simCheck(target);
    } catch {
      toast.error(`Couldn't check ${mac}`);
    }
    setBusy(false);
    void queryClient.invalidateQueries({ queryKey: simKeys.here(target.id) });
  };
  const save = async (next: SimSettings) => {
    try {
      await simSaveSettings(target.id, next);
      toast.success("Saved");
    } catch {
      toast.error(`Couldn't save the simulator settings for ${mac}`);
    }
    void queryClient.invalidateQueries({ queryKey: simKeys.all });
  };

  // "Let chats use the simulator": kept on the Mac, flipped only from here
  const chats = chatSwitchView(h.chats, hubName, mac, agents, target.chats);
  const flipChats = async (next: boolean) => {
    // Turning it off needs no asking
    if (next) {
      const ok = await confirmAction({
        title: CHAT_TEXT.confirmTitle(mac),
        message: CHAT_TEXT.confirmMessage(hubName, mac),
        confirmLabel: CHAT_TEXT.allow,
        cancelLabel: CHAT_TEXT.notNow,
      });
      if (!ok) return;
    }
    setChatsSaving(true);
    try {
      await simSetChats(target, next);
      if (next) toast.success(CHAT_TEXT.savedOn);
      else toast.success(CHAT_TEXT.savedOff(mac));
    } catch {
      toast.error(CHAT_TEXT.failed(mac));
    }
    setChatsSaving(false);
    void queryClient.invalidateQueries({ queryKey: simKeys.here(target.id) });
    // The hub's half shows in the targets; the sign asks again at once
    void queryClient.invalidateQueries({ queryKey: simKeys.targets() });
    void queryClient.invalidateQueries({ queryKey: simKeys.chats() });
  };

  const devices = devicesQ.data?.devices ?? [];
  const running = devices.filter(
    (d) => d.state === "booted" || d.state === "booting"
  );
  const settings = h.settings;
  const runtimes = h.runtimes.length ? h.runtimes.join(", ") : null;
  const select =
    "bg-secondary text-foreground flex-none rounded-lg px-2 py-1 text-[13px] nx-touch:min-h-[40px] pointer-coarse:min-h-[40px]";

  return shell(
    <>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-[13px] font-semibold">{statusLine(h, mac)}</span>
        <span className="text-muted-foreground text-[13px]">
          · {checkedAgo(h.checkedAt, now)}
        </span>
        <button
          type="button"
          onClick={() => void check()}
          disabled={busy || h.state === "building"}
          className="pill pill-sm nx-touch:min-h-[40px] ml-auto disabled:opacity-60 pointer-coarse:min-h-[40px]"
        >
          {busy || h.state === "building" ? "Checking" : "Check again"}
        </button>
      </div>
      <ul className="flex flex-col">
        <CheckRow
          ok={!!h.xcode}
          title={h.xcode ? `Xcode ${h.xcode.version} found` : "Xcode not found"}
          detail={h.xcodePath ?? undefined}
        />
        <CheckRow
          ok={h.deviceCount > 0}
          title={
            h.deviceCount > 0
              ? `${runtimes ?? "iOS"} simulator${h.runtimes.length > 1 ? "s" : ""} installed`
              : "No iOS simulator installed"
          }
          detail={
            devices.length
              ? devices
                  .slice(0, 3)
                  .map((d) => d.name)
                  .join(", ")
              : undefined
          }
        />
        <CheckRow
          ok={!!h.helper?.built && h.state === "ready"}
          title={
            h.helper?.built
              ? "Simulator helper ready"
              : "Simulator helper not set up yet"
          }
          detail={
            h.helper
              ? `Version ${h.helper.version}${h.helper.built ? ` · built on ${mac}` : ""}`
              : "AgentOS sets it up the first time you watch"
          }
        />
        <CheckRow
          ok
          title="No macOS permission prompts needed"
          detail="No Screen Recording or Accessibility access asked for"
        />
      </ul>
      <label className="flex items-center justify-between gap-3">
        <span className="min-w-0 flex-1">
          <span className="block text-[15px]">Keep it running for</span>
          <span className="text-muted-foreground block text-[13px]">
            After the last viewer closes. Then AgentOS shuts down a simulator it
            started.
          </span>
        </span>
        <select
          aria-label="Keep it running for"
          value={settings.keepMinutes}
          onChange={(e) =>
            void save({
              ...settings,
              keepMinutes: Number(e.target.value) as SimSettings["keepMinutes"],
            })
          }
          className={select}
        >
          {KEEP_CHOICES.map((m) => (
            <option key={m} value={m}>
              {keepText(m)}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center justify-between gap-3">
        <span className="block min-w-0 flex-1 text-[15px]">Most at once</span>
        <select
          aria-label="Most at once"
          value={settings.most}
          onChange={(e) =>
            void save({
              ...settings,
              most: Number(e.target.value) as SimSettings["most"],
            })
          }
          className={select}
        >
          {MOST_CHOICES.map((n) => (
            <option key={n} value={n}>
              {n} simulator{n === 1 ? "" : "s"}
            </option>
          ))}
        </select>
      </label>
      <div
        data-sim-chats={chats.older ? "older" : chats.on ? "on" : "off"}
        className="flex items-start justify-between gap-3"
      >
        <label htmlFor={`sim-chats-${target.id}`} className="min-w-0 flex-1">
          <span className="block text-[15px]">{CHAT_TEXT.switchTitle}</span>
          <span className="text-muted-foreground block text-[13px]">
            {chats.detail}
          </span>
          {chats.note && (
            <span className="mt-1 block text-[13px] text-amber-700 dark:text-amber-400">
              {chats.note}
            </span>
          )}
        </label>
        <Switch
          id={`sim-chats-${target.id}`}
          checked={chats.on}
          // Can always be turned off; an older Mac has no switch to flip
          disabled={chatsSaving || chats.older}
          onCheckedChange={(next) => void flipChats(next)}
        />
      </div>
      {chats.clearMac && (
        <button
          type="button"
          data-sim-chats-clear
          disabled={chatsSaving}
          onClick={() => void flipChats(false)}
          className="bg-secondary hover:bg-accent nx-touch:h-11 h-8 self-start rounded-full px-3 text-[13px] font-medium"
        >
          {CHAT_TEXT.clearMac(mac)}
        </button>
      )}
      <div className="flex flex-col gap-0.5">
        <span className="flex items-baseline justify-between gap-2">
          <span className="text-[15px]">Simulators now</span>
          <span className="text-muted-foreground text-[13px]">
            {runningLine(running.length, settings.most)}
          </span>
        </span>
        {running.map((d) => (
          <span key={d.udid} className="text-[13px] [overflow-wrap:anywhere]">
            {d.name}
            <span className="text-muted-foreground">
              {" · "}
              {d.live ? "Live" : "Not watched"}
              {typeof d.chat === "string" && d.chat
                ? ` · Used by ${Array.from(d.chat).slice(0, 60).join("")}`
                : ""}
              {d.startedByAgentOS ? " · Started by AgentOS" : ""}
            </span>
          </span>
        ))}
      </div>
      {h.recent.length > 0 && (
        <div className="flex flex-col gap-0.5">
          <span className="text-[15px]">Recent use</span>
          {h.recent.slice(0, 5).map((r, i) => (
            <span
              key={`${r.at}-${i}`}
              className="text-muted-foreground text-[13px] [overflow-wrap:anywhere]"
            >
              {r.text} · {usageWhen(r.at, now)}
            </span>
          ))}
        </div>
      )}
      <p className="text-muted-foreground text-[13px]">{chats.sentence}</p>
    </>
  );
}

/**
 * "Let chats use the simulator" while the Mac is offline, older or can't be
 * reached: shown only while this server's half is on, and only to turn it
 * off (that half alone stops chats; the Mac's own is changed once it can be
 * asked)
 */
function ChatsOffAway({ target }: { target: SimTarget }) {
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState(false);
  const view = chatSwitchAway(target.chats, target.name);
  if (!view) return null;
  const off = async () => {
    setSaving(true);
    try {
      await simChatsOffHub(target);
      toast.success(CHAT_TEXT.savedOff(target.name));
    } catch {
      toast.error(CHAT_TEXT.failed(target.name));
    }
    setSaving(false);
    void queryClient.invalidateQueries({ queryKey: simKeys.targets() });
    void queryClient.invalidateQueries({ queryKey: simKeys.chats() });
  };
  return (
    <div
      data-sim-chats="away"
      className="flex items-start justify-between gap-3"
    >
      <label htmlFor={`sim-chats-away-${target.id}`} className="min-w-0 flex-1">
        <span className="block text-[15px]">{CHAT_TEXT.switchTitle}</span>
        <span className="text-muted-foreground block text-[13px]">
          {view.detail}
        </span>
      </label>
      <Switch
        id={`sim-chats-away-${target.id}`}
        checked={view.on}
        disabled={saving}
        // Only off from here: turning it on needs the Mac
        onCheckedChange={(next) => {
          if (!next) void off();
        }}
      />
    </div>
  );
}
