"use client";

import { useMemo } from "react";
import { SectionHeader } from "@/components/rows/AgentRow";
import { SettingGroup, SettingRow } from "@/components/Settings/SettingGroup";
import {
  attentionKey,
  useAttention,
  useAttentionActions,
  type SnoozeTimes,
} from "@/data/attention";
import { useMachines } from "@/data/machines";
import { useSessionsQuery } from "@/data/sessions/queries";
import { displayTitle, useListTitles } from "@/hooks/useSessionTitles";
import { clockText, olderMachines, snoozeShort } from "@/lib/attention/rules";
import { hhmmMinutes, markKey } from "@/lib/attention/types";
import { tabMachine } from "@/lib/client/machine";
import { HUB_TARGET } from "@/lib/machine-marker";
import { serverNameOr } from "@/lib/server-name";
import { EndSnoozeButton, deviceZone, useMachineSessions } from "./RowMarks";

/** Every half hour from `from` to `to` ("HH:MM") */
function halfHours(from: number, to: number): string[] {
  const out: string[] = [];
  for (let m = from * 60; m <= to * 60; m += 30)
    out.push(
      `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`
    );
  return out;
}
const EVENINGS = halfHours(15, 23);
const MORNINGS = halfHours(5, 11);

/**
 * Settings, Notifications (the new look): every snoozed session in one
 * place, each with End, and the times "this evening" and "tomorrow
 * morning" mean. Nothing while the owner's marks are off
 */
export function SnoozedSettings() {
  const attention = useAttention();
  if (!attention.available) return null;
  return <Snoozed />;
}

function Snoozed() {
  const attention = useAttention();
  const { unsnoozeAll, setTimes } = useAttentionActions();
  const sessions = useSessionsQuery().data?.sessions;
  const machineRows = useMachineSessions();
  const { data: machines } = useMachines();
  const snoozed = attention.snoozed;
  // The tab's own list: keyed for the tab's machine (attentionKey)
  const local = useMemo(() => {
    const keys = new Set(snoozed.map((m) => markKey(m.machine, m.id)));
    return (sessions ?? []).filter((s) => keys.has(attentionKey(s.id)));
  }, [sessions, snoozed]);
  const titles = useListTitles(local);
  const now = Date.now();
  const tz = deviceZone();
  const tab = tabMachine();
  const machineName = (machine: string) =>
    machine === HUB_TARGET || (machine === "" && tab)
      ? serverNameOr(machines?.serverName, "the server")
      : (machines?.machines.find((m) => m.id === machine)?.name ??
        "another machine");
  const rows = snoozed.map((m) => {
    const key = markKey(m.machine, m.id);
    const here = local.find((s) => attentionKey(s.id) === key);
    const there = here ? undefined : machineRows.get(key);
    const name = here
      ? displayTitle(here, titles).title
      : there
        ? `${displayTitle(there.session, {}).title} on ${there.tag.name}`
        : m.machine || tab
          ? `A session on ${machineName(m.machine)}`
          : "A session that has ended";
    return { key, name, until: snoozeShort(m, now, tz) };
  });
  // Machines whose AgentOS can't hear the snoozes set here (older ones);
  // nothing is said until the machine list has answered
  const behind = machines
    ? olderMachines(
        snoozed.map((m) => m.machine).filter((id) => id.startsWith("m_")),
        machines.machines
      )
    : null;
  const times = attention.times;
  const pick = (change: Partial<SnoozeTimes>) =>
    setTimes({ ...times, ...change });

  return (
    <div data-nx="snoozed-settings">
      <SectionHeader className="px-5 pt-4">Snoozed sessions</SectionHeader>
      <SettingGroup>
        {rows.length === 0 ? (
          <SettingRow
            as="div"
            label="Nothing is snoozed"
            hint="Snooze a session from its menu to quiet it for a while. A permission request always comes through."
          />
        ) : (
          <>
            {rows.map((r) => (
              <SettingRow as="div" key={r.key} label={r.name} hint={r.until}>
                <EndSnoozeButton title={r.name} markKey={r.key} />
              </SettingRow>
            ))}
            {rows.length > 1 && (
              <SettingRow as="div" label="End every snooze">
                <button
                  type="button"
                  onClick={() => unsnoozeAll(rows.map((r) => r.key))}
                  className="text-foreground border-border hover:bg-accent nx-touch:min-h-[38px] rounded-full border px-3 py-1 text-[13px] font-medium"
                >
                  End all
                </button>
              </SettingRow>
            )}
          </>
        )}
        <SettingRow
          as="div"
          label="This evening means"
          hint="When a snooze until this evening ends"
        >
          <TimeSelect
            label="This evening means"
            value={times.evening}
            options={EVENINGS}
            onChange={(evening) => pick({ evening })}
          />
        </SettingRow>
        <SettingRow
          as="div"
          label="Tomorrow morning means"
          hint="When a snooze until tomorrow morning ends"
        >
          <TimeSelect
            label="Tomorrow morning means"
            value={times.morning}
            options={MORNINGS}
            onChange={(morning) => pick({ morning })}
          />
        </SettingRow>
      </SettingGroup>
      <p className="text-muted-foreground px-5 pt-1.5 text-xs">
        A snoozed session sends no alerts and doesn&apos;t count as needing you.
        A permission request still comes through. Times are in this
        device&apos;s time zone.
        {behind && ` ${behind}`}
      </p>
    </div>
  );
}

function TimeSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: string[];
  onChange: (value: string) => void;
}) {
  const list = options.includes(value) ? options : [value, ...options];
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="bg-secondary text-foreground nx-touch:min-h-[38px] rounded-lg px-2 py-1 text-[13px]"
    >
      {list.map((t) => (
        <option key={t} value={t}>
          {clockText(hhmmMinutes(t) ?? 0)}
        </option>
      ))}
    </select>
  );
}
