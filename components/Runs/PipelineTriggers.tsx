"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  addPipelineTrigger,
  changePipelineTrigger,
  pipelineKeys,
  removePipelineTrigger,
  setPipelineTriggerCap,
  usePipelineTriggers,
} from "@/data/pipelines";
import {
  DAY_NAMES,
  nextRuns,
  ordinal,
  whenText,
} from "@/lib/automations/rules";
import type { ScheduleKind } from "@/lib/automations/types";
import {
  PER_HOUR_MAX,
  TRIGGERS_MAX,
  stateLine,
  type TriggerKind,
  type TriggerSpec,
  type TriggerView,
} from "@/lib/pipelines/triggers";
import { runStateWord } from "@/lib/runs/format";
import type { RunState } from "@/lib/runs/types";
import { openPage } from "@/stores/workspacePage";
import { cn } from "@/lib/utils";
import { PILL } from "./PipelineConfirm";

const TEXT = "nx-desk:text-[length:var(--nx-fs)] text-[15px]";
const SMALL = "nx-desk:text-[length:var(--nx-fs-sm)] text-[13px]";
const FIELD =
  "bg-nx-b2 border-nx-ln nx-desk:h-[32px] nx-desk:text-[length:var(--nx-fs)] h-[44px] min-w-0 rounded-[10px] border px-2.5 text-[15px]";
const LABEL =
  "text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] text-[13px] font-semibold";

const KINDS: { id: TriggerKind; label: string }[] = [
  { id: "push", label: "On a push" },
  { id: "pull_request", label: "On a pull request" },
  { id: "schedule", label: "On a schedule" },
];

const HOW_OFTEN: { id: Exclude<ScheduleKind, "manual">; label: string }[] = [
  { id: "weekdays", label: "Weekdays" },
  { id: "daily", label: "Every day" },
  { id: "weekly", label: "Once a week" },
  { id: "monthly", label: "Once a month" },
];

const CAPS = [1, 2, 3, 6, 12, 24, PER_HOUR_MAX];

/** On or off, as a switch the size of a finger */
function Switch({
  on,
  label,
  disabled,
  onChange,
}: {
  on: boolean;
  label: string;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className="flex h-[44px] w-[52px] flex-none items-center justify-center disabled:opacity-50"
    >
      <span
        className={cn(
          "relative h-[24px] w-[40px] rounded-full transition-colors",
          on ? "bg-primary" : "bg-nx-b3"
        )}
      >
        <span
          className={cn(
            "absolute top-[2px] h-[20px] w-[20px] rounded-full bg-white shadow transition-[left]",
            on ? "left-[18px]" : "left-[2px]"
          )}
        />
      </span>
    </button>
  );
}

const lastRunWord = (state: string) =>
  runStateWord(state as RunState).toLowerCase();

/**
 * A pipeline's triggers, on its page (Labs' Pipeline triggers): each with
 * its switch, what it last did and when it runs next, Add trigger, and the
 * runs an hour. Only a version the owner approved runs: when the file
 * changed since, it says so plainly. Turning one on may ask the owner's
 * iPhone; turning one off never does
 */
export function PipelineTriggers({
  project,
  file,
  touch,
  onOpenRun,
}: {
  project: string;
  file: string;
  touch: boolean;
  onOpenRun: () => void;
}) {
  const query = usePipelineTriggers(project, file, true);
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [capOpen, setCapOpen] = useState(false);
  const refresh = () =>
    qc.invalidateQueries({ queryKey: pipelineKeys.triggers(project, file) });

  const act = async (key: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(key);
    setRefused(null);
    try {
      await fn();
      toast.success(done);
      await refresh();
    } catch (e) {
      setRefused(e instanceof Error ? e.message : "That didn't work.");
    } finally {
      setBusy(null);
    }
  };

  const data = query.data;
  const now = Date.now();
  return (
    <section
      aria-label="Triggers"
      data-pipeline-triggers
      className="bg-nx-b2 flex min-w-0 flex-col gap-2.5 rounded-[10px] px-3 py-2.5"
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <h3 className={cn(TEXT, "font-semibold")}>Triggers</h3>
        <p className={cn(SMALL, "text-muted-foreground")}>
          Run this pipeline by itself. Only a version you approved runs, on the
          machine it names.
        </p>
      </div>
      {query.isPending && (
        <p className={cn(SMALL, "text-muted-foreground")}>Reading…</p>
      )}
      {query.isError && (
        <p className={cn(SMALL, "text-nx-bad")}>
          {query.error instanceof Error
            ? query.error.message
            : "Couldn't read its triggers."}
        </p>
      )}
      {data && !data.approved && data.triggers.length > 0 && (
        <p
          data-trigger-needs-approval
          className="bg-nx-warn-bg rounded-[8px] px-2.5 py-2 text-[14px]"
        >
          Needs your approval again. This pipeline changed since you approved
          it, so its triggers don&apos;t run. Approve this version below and
          they run again.
        </p>
      )}
      {data && data.triggers.length > 0 && (
        <ul aria-label="Pipeline triggers" className="flex min-w-0 flex-col">
          {data.triggers.map((t) => (
            <TriggerRow
              key={t.id}
              t={t}
              now={now}
              tz={data.timeZone}
              busy={busy === t.id}
              touch={touch}
              onOpenRun={onOpenRun}
              onSwitch={(on) =>
                void act(
                  t.id,
                  () => changePipelineTrigger(project, file, t.id, { on }),
                  on ? "Trigger on" : "Trigger off"
                )
              }
              onRemove={() =>
                void act(
                  t.id,
                  () => removePipelineTrigger(project, file, t.id),
                  "Trigger removed"
                )
              }
            />
          ))}
        </ul>
      )}
      {data && data.triggers.length === 0 && !adding && (
        <p className={cn(SMALL, "text-muted-foreground")}>No triggers yet.</p>
      )}
      {refused && (
        <p role="alert" className={cn(SMALL, "text-nx-bad")}>
          {refused}
        </p>
      )}
      {data && adding && (
        <AddTrigger
          timeZone={data.timeZone}
          defaultBranch={data.defaultBranch}
          busy={busy === "add"}
          onCancel={() => setAdding(false)}
          onAdd={(spec) =>
            void act(
              "add",
              async () => {
                await addPipelineTrigger(project, file, spec, true);
                setAdding(false);
              },
              "Trigger added and on"
            )
          }
        />
      )}
      {data && (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <p className={cn(SMALL, "text-muted-foreground min-w-0")}>
            {`At most ${data.perHour} triggered run${data.perHour === 1 ? "" : "s"} an hour · ${data.firedLastHour} in the last hour`}
          </p>
          <div className="flex flex-wrap gap-2">
            {capOpen ? (
              <select
                aria-label="Triggered runs an hour"
                value={data.perHour}
                disabled={busy === "cap"}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  setCapOpen(false);
                  void act(
                    "cap",
                    () => setPipelineTriggerCap(project, file, n),
                    `At most ${n} an hour`
                  );
                }}
                className={cn(FIELD, "w-[150px]")}
              >
                {[...new Set([...CAPS, data.perHour])]
                  .sort((a, b) => a - b)
                  .map((n) => (
                    <option key={n} value={n}>
                      {`${n} an hour`}
                    </option>
                  ))}
              </select>
            ) : (
              <button
                type="button"
                onClick={() => setCapOpen(true)}
                className={cn(PILL, "pill-secondary")}
              >
                Change limit
              </button>
            )}
            {!adding && (
              <button
                type="button"
                onClick={() => setAdding(true)}
                disabled={data.triggers.length >= TRIGGERS_MAX}
                className={cn(PILL, "pill-secondary")}
              >
                Add trigger
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function TriggerRow({
  t,
  now,
  tz,
  busy,
  touch,
  onOpenRun,
  onSwitch,
  onRemove,
}: {
  t: TriggerView;
  now: number;
  tz: string;
  busy: boolean;
  touch: boolean;
  onOpenRun: () => void;
  onSwitch: (on: boolean) => void;
  onRemove: () => void;
}) {
  const line = stateLine(t);
  const zone = t.spec.kind === "schedule" ? t.spec.timezone : tz;
  const facts = [
    t.nextAt !== null ? `Next: ${whenText(t.nextAt, now, zone)}` : null,
    t.firedAt !== null
      ? `Last fired: ${whenText(t.firedAt, now, zone)}`
      : t.on
        ? "Hasn't fired yet"
        : null,
  ].filter(Boolean);
  const warn = t.state === "paused" || t.state === "needs_approval";
  return (
    <li
      data-trigger={t.id}
      data-trigger-state={t.state}
      className="border-nx-ln flex min-w-0 items-start gap-2 border-t py-2 first:border-t-0"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={cn(TEXT, "font-medium [overflow-wrap:anywhere]")}>
          {t.text}
        </span>
        {line && (
          <span
            className={cn(
              SMALL,
              warn ? "text-nx-warn" : "text-muted-foreground",
              "[overflow-wrap:anywhere]"
            )}
          >
            {line}
          </span>
        )}
        {facts.length > 0 && (
          <span className={cn(SMALL, "text-muted-foreground")}>
            {facts.join(" · ")}
          </span>
        )}
        {t.lastLine && (
          <span
            className={cn(
              SMALL,
              "text-muted-foreground [overflow-wrap:anywhere]"
            )}
          >
            {t.lastLine}
          </span>
        )}
        <div className="flex flex-wrap items-center gap-x-3">
          {t.lastRun && (
            <button
              type="button"
              onClick={() => {
                openPage({ kind: "runs", runId: t.lastRun!.id });
                onOpenRun();
              }}
              className={cn(
                SMALL,
                "text-nx-ac2 font-medium hover:underline",
                touch && "min-h-[38px]"
              )}
            >
              {`Open run #${t.lastRun.number} (${lastRunWord(t.lastRun.state)})`}
            </button>
          )}
          <button
            type="button"
            onClick={onRemove}
            disabled={busy}
            aria-label={`Remove trigger: ${t.text}`}
            className={cn(
              SMALL,
              "text-muted-foreground hover:text-foreground font-medium hover:underline disabled:opacity-50",
              touch && "min-h-[38px]"
            )}
          >
            Remove
          </button>
        </div>
      </div>
      <Switch
        on={t.on}
        disabled={busy}
        label={t.on ? `Turn off: ${t.text}` : `Turn on: ${t.text}`}
        onChange={onSwitch}
      />
    </li>
  );
}

function AddTrigger({
  timeZone,
  defaultBranch,
  busy,
  onCancel,
  onAdd,
}: {
  timeZone: string;
  defaultBranch: string | null;
  busy: boolean;
  onCancel: () => void;
  onAdd: (spec: TriggerSpec) => void;
}) {
  const [kind, setKind] = useState<TriggerKind>("push");
  const [branch, setBranch] = useState("");
  const [base, setBase] = useState("");
  const [often, setOften] =
    useState<Exclude<ScheduleKind, "manual">>("weekdays");
  const [time, setTime] = useState("08:00");
  const [weekday, setWeekday] = useState(1);
  const [monthDay, setMonthDay] = useState(1);
  const [zone, setZone] = useState(timeZone);

  const when =
    often === "weekly"
      ? { kind: often, time, day: weekday }
      : often === "monthly"
        ? { kind: often, time, day: monthDay }
        : { kind: often, time };
  const spec: TriggerSpec =
    kind === "push"
      ? { kind, branch: branch.trim() || null }
      : kind === "pull_request"
        ? { kind, base: base.trim() || null }
        : { kind, when, timezone: zone.trim() || timeZone };
  let next: string | null = null;
  if (kind === "schedule") {
    try {
      const at = nextRuns(when, Date.now(), zone.trim() || timeZone, 1)[0];
      next = at ? whenText(at, Date.now(), zone.trim() || timeZone) : null;
    } catch {
      next = null;
    }
  }

  return (
    <form
      aria-label="Add trigger"
      onSubmit={(e) => {
        e.preventDefault();
        onAdd(spec);
      }}
      className="border-nx-ln flex min-w-0 flex-col gap-3 border-t pt-2.5"
    >
      <fieldset className="flex min-w-0 flex-col gap-1.5">
        <legend className={cn(LABEL, "mb-1.5")}>When it runs</legend>
        <div className="flex min-w-0 flex-wrap gap-2">
          {KINDS.map((k) => (
            <label
              key={k.id}
              className={cn(
                "flex min-h-[44px] cursor-pointer items-center gap-2 rounded-full border px-3.5",
                "nx-desk:min-h-[32px]",
                kind === k.id
                  ? "border-primary bg-nx-acbg"
                  : "border-nx-ln bg-nx-b2"
              )}
            >
              <input
                type="radio"
                name="trigger-kind"
                value={k.id}
                checked={kind === k.id}
                onChange={() => setKind(k.id)}
                className="accent-primary h-4 w-4"
              />
              <span className={TEXT}>{k.label}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {kind === "push" && (
        <label className="flex min-w-0 flex-col gap-1.5">
          <span className={LABEL}>Branch</span>
          <input
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
            placeholder={defaultBranch ?? "The default branch"}
            maxLength={100}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            className={FIELD}
          />
          <span className={cn(SMALL, "text-muted-foreground")}>
            Leave it empty for the default branch. Use * for any part, as in
            release/*. It runs the pushed commit, checked out fresh.
          </span>
        </label>
      )}
      {kind === "pull_request" && (
        <label className="flex min-w-0 flex-col gap-1.5">
          <span className={LABEL}>Into branch</span>
          <input
            value={base}
            onChange={(e) => setBase(e.target.value)}
            placeholder="Any branch"
            maxLength={100}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            className={FIELD}
          />
          <span className={cn(SMALL, "text-muted-foreground")}>
            It runs each new commit of an open pull request, once. Pull requests
            from forks never run.
          </span>
        </label>
      )}
      {kind === "schedule" && (
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className={LABEL}>When</span>
          <div className="flex min-w-0 flex-wrap gap-2">
            <select
              aria-label="How often"
              value={often}
              onChange={(e) =>
                setOften(e.target.value as Exclude<ScheduleKind, "manual">)
              }
              className={cn(FIELD, "min-w-[150px] flex-1")}
            >
              {HOW_OFTEN.map((k) => (
                <option key={k.id} value={k.id}>
                  {k.label}
                </option>
              ))}
            </select>
            {often === "weekly" && (
              <select
                aria-label="Day of the week"
                value={weekday}
                onChange={(e) => setWeekday(Number(e.target.value))}
                className={cn(FIELD, "flex-1")}
              >
                {DAY_NAMES.map((d, i) => (
                  <option key={d} value={i}>
                    {d}s
                  </option>
                ))}
              </select>
            )}
            {often === "monthly" && (
              <select
                aria-label="Day of the month"
                value={monthDay}
                onChange={(e) => setMonthDay(Number(e.target.value))}
                className={cn(FIELD, "flex-1")}
              >
                {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
                  <option key={d} value={d}>
                    The {ordinal(d)}
                  </option>
                ))}
              </select>
            )}
            <input
              type="time"
              aria-label="At"
              value={time}
              step={60}
              onChange={(e) => setTime(e.target.value.slice(0, 5))}
              className={cn(FIELD, "w-[120px] flex-none")}
            />
          </div>
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className={LABEL}>Timezone</span>
            <input
              value={zone}
              onChange={(e) => setZone(e.target.value)}
              maxLength={64}
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className={FIELD}
            />
          </label>
          <span className={cn(SMALL, "text-muted-foreground")}>
            {`It runs the project's last commit, checked out fresh.${next ? ` Next: ${next}.` : ""} A missed time runs once, late; an offline machine is waited for up to 2 hours, then that time is skipped.`}
          </span>
        </div>
      )}
      <div className="flex flex-col-reverse gap-2 min-[440px]:flex-row min-[440px]:justify-end">
        <button
          type="button"
          onClick={onCancel}
          className={cn(PILL, "pill-secondary")}
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={busy}
          className={cn(PILL, "pill-primary px-5")}
        >
          {busy ? "Adding…" : "Add and turn on"}
        </button>
      </div>
    </form>
  );
}
