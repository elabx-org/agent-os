"use client";

import { useState } from "react";
import { useSnapshot } from "valtio";
import { toast } from "sonner";
import { confirmAction } from "@/components/ui/confirm";
import { Switch } from "@/components/ui/switch";
import { setCommandsHere, setMachineCommands } from "@/data/commands";
import { placesStore } from "@/stores/places";

/** "Commands are off for Mac Studio. 1 running command was cancelled." */
export function commandsOffToast(name: string, cancelled: number) {
  if (cancelled <= 0) return;
  toast.success(
    `Commands are off for ${name}. ${
      cancelled === 1
        ? "1 running command was cancelled."
        : `${cancelled} running commands were cancelled.`
    }`
  );
}

function Row({
  id,
  title,
  detail,
  note,
  checked,
  disabled,
  onCheckedChange,
}: {
  id: string;
  title: string;
  detail: string;
  note?: string | null;
  checked: boolean;
  disabled: boolean;
  onCheckedChange: (next: boolean) => void;
}) {
  return (
    <div className="row items-start gap-3 py-3 pl-[68px]">
      <label htmlFor={id} className="min-w-0 flex-1">
        <span className="block text-[15px]">{title}</span>
        <span className="text-muted-foreground block text-[13px]">
          {detail}
        </span>
        {note && (
          <span className="mt-1 block text-[13px] text-amber-700 dark:text-amber-400">
            {note}
          </span>
        )}
      </label>
      <Switch
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
      />
    </div>
  );
}

/**
 * "Let sessions here run commands there by themselves", for a linked machine
 * (Labs' Runs on only). It needs "Let sessions on this server use it";
 * it can always be turned off, and off cancels what runs there
 */
export function MachineCommandsRow({
  id,
  name,
  agents,
  allowed,
  online,
  ready,
  onChange,
}: {
  id: string;
  name: string;
  agents: boolean;
  allowed: boolean;
  online: boolean;
  /** Its AgentOS can run commands; null while offline */
  ready: boolean | null;
  onChange: () => void;
}) {
  const { runs } = useSnapshot(placesStore);
  const [saving, setSaving] = useState(false);
  if (!runs) return null;
  const on = agents && allowed;
  const flip = async (next: boolean) => {
    // Turning it off needs no asking
    if (next) {
      const ok = await confirmAction({
        title: `Let sessions run commands on ${name}?`,
        message: `Any session on this server will be able to run a command on ${name} without asking you first, such as a build or a test. Whatever a session decides to run, runs there as your user, in a throwaway copy of its code, and can do anything you can do on ${name}. Each run shows in Runs, where you can cancel it. You can turn this off at any time; runs still going are cancelled.`,
        confirmLabel: "Allow",
        cancelLabel: "Not now",
      });
      if (!ok) return;
    }
    setSaving(true);
    try {
      const done = await setMachineCommands(id, next);
      if (!next) commandsOffToast(name, done.cancelled ?? 0);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "That didn't work. Try again."
      );
    } finally {
      setSaving(false);
      onChange();
    }
  };
  return (
    <Row
      id={`machine-commands-${id}`}
      title="Let sessions here run commands there by themselves"
      detail={
        !agents
          ? `Needs "Let sessions on this server use it". When on, a session here can run a command on ${name} in a copy of its code without asking you first.`
          : on
            ? `On: a session on this server can run a command on ${name} in a copy of its code without asking you first. It runs as your user there. Each one shows in Runs, where you can cancel it.`
            : `Off: sessions here can't run commands on ${name} by themselves. Jobs work as before.`
      }
      note={
        on && online && ready === false
          ? `${name} needs to update AgentOS before it can run commands. It updates itself within a few minutes of this server.`
          : null
      }
      checked={on}
      // Can always be turned off
      disabled={saving || (!agents && !allowed)}
      onCheckedChange={(next) => void flip(next)}
    />
  );
}

/** The same for this server itself (Labs' Runs on only) */
export function HereCommandsRow({
  on,
  name,
  onChange,
}: {
  on: boolean;
  /** This server's name, for the toast */
  name: string;
  onChange: () => void;
}) {
  const { runs } = useSnapshot(placesStore);
  const [saving, setSaving] = useState(false);
  if (!runs) return null;
  const flip = async (next: boolean) => {
    if (next) {
      const ok = await confirmAction({
        title: "Let sessions run commands on this server?",
        message:
          "Any session here will be able to run a command on this server without asking you first, such as a build or a test. Whatever a session decides to run, runs as your user, in a throwaway copy of its code, and can do anything you can do here. That includes changing AgentOS's own settings, such as what sessions may do on your linked machines. Each run shows in Runs, where you can cancel it. You can turn this off at any time; runs still going are cancelled.",
        confirmLabel: "Allow",
        cancelLabel: "Not now",
      });
      if (!ok) return;
    }
    setSaving(true);
    try {
      const done = await setCommandsHere(next);
      if (!next) commandsOffToast(name, done.cancelled ?? 0);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "That didn't work. Try again."
      );
    } finally {
      setSaving(false);
      onChange();
    }
  };
  return (
    <Row
      id="here-commands"
      title="Let sessions run commands on this server by themselves"
      detail={
        on
          ? "On: a session here can run a command on this server in a copy of its code without asking you first. It runs as your user and can change AgentOS's own settings. Each one shows in Runs, where you can cancel it."
          : "Off: sessions can't start command runs on this server. Sessions themselves work as before."
      }
      checked={on}
      disabled={saving}
      onCheckedChange={(next) => void flip(next)}
    />
  );
}
