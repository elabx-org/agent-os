"use client";

import { useEffect, useMemo, useState } from "react";
import { Laptop, Server, Sparkles } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PILL, useFoldStyle } from "@/components/Runs/PipelineConfirm";
import type { TodoWorld } from "@/components/Todos/useTodoWorld";
import { useHubWrite } from "@/data/automations";
import { useViewport } from "@/hooks/useViewport";
import { draftFromSentence, SENTENCE_MAX } from "@/lib/automations/draft";
import {
  DAY_NAMES,
  everyText,
  nextRuns,
  ordinal,
  whenText,
  zonedParts,
} from "@/lib/automations/rules";
import { TEMPLATES } from "@/lib/automations/templates";
import {
  HERE,
  NAME_MAX,
  NOTIFY_CHOICES,
  NOTIFY_LABEL,
  PERMISSION_LABEL,
  PROMPT_MAX,
  type AutoPermission,
  type Automation,
  type NotifyChoice,
  type Schedule,
  type ScheduleKind,
} from "@/lib/automations/types";
import { cn } from "@/lib/utils";

const FIELD =
  "bg-nx-b2 border-nx-ln nx-desk:h-[32px] nx-desk:text-[length:var(--nx-fs)] h-[44px] min-w-0 rounded-[10px] border px-2.5 text-[15px]";
const LABEL = "text-nx-t3 text-[13px] font-medium";

const KINDS: { id: ScheduleKind; label: string }[] = [
  { id: "weekdays", label: "Weekdays" },
  { id: "daily", label: "Every day" },
  { id: "weekly", label: "Once a week" },
  { id: "monthly", label: "Once a month" },
  { id: "hourly", label: "Every hour" },
  { id: "interval", label: "Every few minutes or hours" },
  { id: "manual", label: "Only when I try it" },
];

/** The gaps an interval offers, in minutes */
const EVERY_CHOICES = [15, 20, 30, 45, 90, 120, 180, 240, 360, 480, 720];

const two = (n: number) => String(n).padStart(2, "0");

const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** "Thu 3 Dec, Fri 4 Dec, Mon 7 Dec at 08:00" in the server's timezone */
function nextLine(schedule: Schedule, tz: string): string | null {
  const now = Date.now();
  const runs = nextRuns(schedule, now, tz, 3);
  if (!runs.length) return null;
  if (schedule.kind === "hourly" || schedule.kind === "interval")
    return runs.map((t) => whenText(t, now, tz)).join(", ");
  const days = runs.map((t) => {
    const p = zonedParts(t, tz);
    return `${DAY_NAMES[p.weekday].slice(0, 3)} ${p.day} ${SHORT_MONTHS[p.month - 1]}`;
  });
  return `${days.join(", ")} at ${schedule.time}`;
}

/**
 * New automation, or editing one: its name, what each run's new chat is
 * sent, where (this server or a linked machine that lets chats use it, and
 * a project there), when, and its permission. Full access is never
 * offered; a linked machine's run always asks first. Saving turns it on
 */
export function AutomationForm({
  open,
  editing,
  world,
  timeZone,
  onClose,
  onSaved,
}: {
  open: boolean;
  editing: Automation | null;
  world: TodoWorld;
  timeZone: string;
  onClose: () => void;
  onSaved?: (a: Automation) => void;
}) {
  const { isTouch } = useViewport();
  const foldStyle = useFoldStyle();
  const write = useHubWrite();
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [target, setTarget] = useState<string>(HERE);
  const [projectId, setProjectId] = useState("");
  const [kind, setKind] = useState<ScheduleKind>("weekdays");
  const [time, setTime] = useState("08:00");
  const [weekday, setWeekday] = useState(1);
  const [monthDay, setMonthDay] = useState(1);
  const [minute, setMinute] = useState(0);
  const [every, setEvery] = useState(30);
  const [permission, setPermission] = useState<AutoPermission>("manual");
  const [notify, setNotify] = useState<NotifyChoice>("failed");
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const [sentence, setSentence] = useState("");
  const [notes, setNotes] = useState<string[] | null>(null);

  useEffect(() => {
    if (!open) return;
    setLine(null);
    setBusy(false);
    setSentence("");
    setNotes(null);
    const a = editing;
    setName(a?.name ?? "");
    setPrompt(a?.prompt ?? "");
    setTarget(
      a && world.machines.some((m) => m.id === a.target) ? a.target : HERE
    );
    setProjectId(a?.projectId ?? "");
    setKind(a?.schedule.kind ?? "weekdays");
    setTime(
      a && !["manual", "hourly", "interval"].includes(a.schedule.kind)
        ? a.schedule.time
        : "08:00"
    );
    setMinute(
      a?.schedule.kind === "hourly" ? Number(a.schedule.time.slice(3)) || 0 : 0
    );
    setEvery(a?.schedule.kind === "interval" ? (a.schedule.every ?? 30) : 30);
    setNotify(a?.notify ?? "failed");
    setWeekday(a?.schedule.kind === "weekly" ? (a.schedule.day ?? 1) : 1);
    setMonthDay(a?.schedule.kind === "monthly" ? (a.schedule.day ?? 1) : 1);
    setPermission(a?.permission ?? "manual");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editing?.id]);

  const projects = world.projectsOn(target);
  const project = projects?.find((p) => p.id === projectId) ?? null;
  const machine = world.machines.find((m) => m.id === target);
  const onMachine = target !== HERE;
  const shownPermission: AutoPermission = onMachine ? "manual" : permission;

  /** A draft's or a template's schedule into the fields */
  const putSchedule = (s: Schedule) => {
    setKind(s.kind);
    if (s.kind === "hourly") setMinute(Number(s.time.slice(3)) || 0);
    else if (s.kind === "interval") setEvery(s.every ?? 30);
    else if (s.kind !== "manual") setTime(s.time);
    if (s.kind === "weekly") setWeekday(s.day ?? 1);
    if (s.kind === "monthly") setMonthDay(s.day ?? 1);
  };

  /** "every weekday at 8 check …": a draft in the fields, nothing saved */
  const fillFromSentence = () => {
    if (!sentence.trim()) return;
    const draft = draftFromSentence(sentence, projects ?? []);
    if (draft.name) setName(draft.name);
    if (draft.prompt) setPrompt(draft.prompt);
    if (draft.schedule) putSchedule(draft.schedule);
    if (draft.projectId) setProjectId(draft.projectId);
    setNotes(draft.notes);
  };

  const fillFromTemplate = (id: string) => {
    const t = TEMPLATES.find((x) => x.id === id);
    if (!t) return;
    setName(t.name);
    setPrompt(t.prompt);
    putSchedule(t.schedule);
    setNotify(t.notify);
    setNotes([
      `Filled in from ${t.title}. Pick a project, check it, then save.`,
    ]);
  };

  const schedule = useMemo<Schedule>(() => {
    if (kind === "manual") return { kind, time: "00:00" };
    if (kind === "hourly") return { kind, time: `00:${two(minute)}` };
    if (kind === "interval") return { kind, time: "00:00", every };
    if (kind === "weekly") return { kind, time, day: weekday };
    if (kind === "monthly") return { kind, time, day: monthDay };
    return { kind, time };
  }, [kind, time, weekday, monthDay, minute, every]);
  const next = nextLine(schedule, timeZone);

  const ready =
    !!name.trim() &&
    !!prompt.trim() &&
    name.length <= NAME_MAX &&
    prompt.length <= PROMPT_MAX &&
    !!projectId &&
    /^\d\d:\d\d$/.test(time);

  const save = async () => {
    if (busy || !ready) return;
    setBusy(true);
    setLine(null);
    const body = {
      name,
      prompt,
      target,
      projectId,
      projectName: project?.name ?? editing?.projectName ?? null,
      schedule,
      permission: shownPermission,
      notify,
      ...(editing ? {} : { enabled: true }),
    };
    const result = await write<{ automation: Automation }>(
      editing ? `/api/automations/${editing.id}` : "/api/automations",
      editing ? "PATCH" : "POST",
      body
    );
    setBusy(false);
    if (!result.ok) {
      setLine(result.line);
      return;
    }
    onSaved?.(result.data.automation);
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        showCloseButton={!isTouch}
        style={foldStyle}
        className="nx-desk:max-w-[560px] max-h-[min(90vh,900px)] gap-4 overflow-y-auto after:hidden sm:max-w-[560px]"
        data-automation-form
      >
        <DialogHeader className="text-left">
          <DialogTitle>
            {editing ? "Edit automation" : "New automation"}
          </DialogTitle>
          <DialogDescription className="text-nx-t2 text-[14px]">
            Each run starts a fresh chat with what you write here.
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex min-w-0 flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {!editing && (
            <div
              data-automation-describe
              className="bg-nx-b1 border-nx-ln flex min-w-0 flex-col gap-2 rounded-[12px] border p-3"
            >
              <label className="flex min-w-0 flex-col gap-1.5">
                <span className={LABEL}>Say it in a sentence</span>
                <textarea
                  data-automation-sentence
                  value={sentence}
                  onChange={(e) => setSentence(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      fillFromSentence();
                    }
                  }}
                  maxLength={SENTENCE_MAX}
                  rows={2}
                  placeholder="Every weekday at 8 check the open pull requests and summarise"
                  className="bg-nx-b2 border-nx-ln nx-desk:text-[length:var(--nx-fs)] min-h-[64px] min-w-0 rounded-[10px] border px-2.5 py-2 text-[15px]"
                />
              </label>
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-automation-fill
                  disabled={!sentence.trim()}
                  onClick={fillFromSentence}
                  className={cn(PILL, "pill-secondary inline-flex gap-1.5")}
                >
                  <Sparkles aria-hidden className="h-4 w-4" />
                  Fill in the form
                </button>
                <span className="text-nx-t3 min-w-0 text-[13px]">
                  Read here, by fixed rules. Nothing is saved until you press
                  Save.
                </span>
              </div>
              <div className="flex min-w-0 flex-col gap-1.5">
                <span className={LABEL}>Or start from</span>
                <div className="flex min-w-0 flex-wrap gap-2">
                  {TEMPLATES.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      data-automation-template={t.id}
                      title={t.blurb}
                      onClick={() => fillFromTemplate(t.id)}
                      className="border-nx-ln bg-nx-b2 active:bg-accent nx-desk:min-h-[32px] nx-desk:text-[length:var(--nx-fs-sm)] min-h-[44px] max-w-full rounded-full border px-3.5 text-left text-[14px] [overflow-wrap:anywhere]"
                    >
                      {t.title}
                    </button>
                  ))}
                </div>
              </div>
              {notes && (
                <ul
                  role="status"
                  data-automation-draft-notes
                  className="text-nx-t2 flex min-w-0 flex-col gap-0.5 text-[13px] [overflow-wrap:anywhere]"
                >
                  {notes.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className={LABEL}>Name</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={NAME_MAX * 2}
              placeholder="Morning pull request summary"
              className={FIELD}
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className={LABEL}>What it sends</span>
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={4}
              placeholder="Look at every open pull request. List the ones that wait on my review, have failing checks or ask me a question. Change nothing."
              className="bg-nx-b2 border-nx-ln nx-desk:text-[length:var(--nx-fs)] min-h-[104px] min-w-0 rounded-[10px] border px-2.5 py-2 text-[15px]"
            />
            {prompt.length > PROMPT_MAX && (
              <span className="text-nx-bad text-[13px]">
                That is {prompt.length - PROMPT_MAX} characters too long.
              </span>
            )}
          </label>
          <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className={cn(LABEL, "mb-1.5")}>Where</legend>
            {world.machines.map((m) => {
              const Icon = m.id === HERE ? Server : Laptop;
              const on = m.id === target;
              return (
                <label
                  key={m.id}
                  className={cn(
                    "flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-[12px] border px-3",
                    on ? "border-primary bg-nx-acbg" : "border-nx-ln bg-nx-b2"
                  )}
                >
                  <input
                    type="radio"
                    name="automation-target"
                    value={m.id}
                    checked={on}
                    onChange={() => {
                      setTarget(m.id);
                      setProjectId("");
                    }}
                    className="accent-primary h-4 w-4 flex-none"
                  />
                  <Icon aria-hidden className="text-nx-t2 h-4 w-4 flex-none" />
                  <span className="nx-desk:text-[length:var(--nx-fs)] min-w-0 flex-1 truncate text-[15px]">
                    {m.name}
                  </span>
                  <span className="text-nx-t3 text-[13px]">
                    {m.online ? "Online" : "Offline"}
                  </span>
                </label>
              );
            })}
            {world.machines.length === 1 && (
              <p className="text-nx-t3 text-[13px]">
                Linked machines that let chats use them show here too.
              </p>
            )}
          </fieldset>
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className={LABEL}>Project, a fresh chat each time</span>
            <select
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              className={FIELD}
            >
              <option value="">Pick a project</option>
              {editing &&
                editing.projectId &&
                editing.target === target &&
                !projects?.some((p) => p.id === editing.projectId) && (
                  <option value={editing.projectId}>
                    {editing.projectName ?? "Its project"}
                  </option>
                )}
              {(projects ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            {!projects && (
              <span className="text-nx-t3 text-[13px]">
                Reading {machine?.name ?? "the machine"}&apos;s projects…
              </span>
            )}
          </label>
          <div className="flex min-w-0 flex-col gap-1.5">
            <span className={LABEL}>When</span>
            <div className="flex min-w-0 flex-wrap gap-2">
              <select
                aria-label="How often"
                value={kind}
                onChange={(e) => setKind(e.target.value as ScheduleKind)}
                className={cn(FIELD, "min-w-[150px] flex-1")}
              >
                {KINDS.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.label}
                  </option>
                ))}
              </select>
              {kind === "weekly" && (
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
              {kind === "monthly" && (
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
              {kind === "hourly" && (
                <select
                  aria-label="Minutes past the hour"
                  value={minute}
                  onChange={(e) => setMinute(Number(e.target.value))}
                  className={cn(FIELD, "flex-1")}
                >
                  {Array.from({ length: 12 }, (_, i) => i * 5).map((m) => (
                    <option key={m} value={m}>
                      {m === 0 ? "On the hour" : `${m} minutes past`}
                    </option>
                  ))}
                  {minute % 5 !== 0 && (
                    <option value={minute}>{minute} minutes past</option>
                  )}
                </select>
              )}
              {kind === "interval" && (
                <select
                  aria-label="How long between runs"
                  value={every}
                  onChange={(e) => setEvery(Number(e.target.value))}
                  className={cn(FIELD, "flex-1")}
                >
                  {(EVERY_CHOICES.includes(every)
                    ? EVERY_CHOICES
                    : [...EVERY_CHOICES, every].sort((x, y) => x - y)
                  ).map((m) => (
                    <option key={m} value={m}>
                      Every {everyText(m)}
                    </option>
                  ))}
                </select>
              )}
              {!["manual", "hourly", "interval"].includes(kind) && (
                <input
                  type="time"
                  aria-label="At"
                  value={time}
                  step={60}
                  onChange={(e) => setTime(e.target.value.slice(0, 5))}
                  className={cn(FIELD, "w-[120px] flex-none")}
                />
              )}
            </div>
            <span className="text-nx-t3 text-[13px]">
              {kind === "manual"
                ? "It runs only when you press Try it once."
                : `${timeZone}${next ? ` · next: ${next}` : ""}`}
            </span>
          </div>
          <fieldset className="flex min-w-0 flex-col gap-1.5">
            <legend className={cn(LABEL, "mb-1.5")}>Permission</legend>
            <div className="flex min-w-0 flex-wrap gap-2">
              {(["manual", "acceptEdits"] as const).map((p) => {
                const on = shownPermission === p;
                const off = onMachine && p !== "manual";
                return (
                  <label
                    key={p}
                    className={cn(
                      "flex min-h-[44px] cursor-pointer items-center gap-2 rounded-full border px-3.5",
                      on
                        ? "border-primary bg-nx-acbg"
                        : "border-nx-ln bg-nx-b2",
                      off && "cursor-not-allowed opacity-50"
                    )}
                  >
                    <input
                      type="radio"
                      name="automation-permission"
                      value={p}
                      checked={on}
                      disabled={off}
                      onChange={() => setPermission(p)}
                      className="accent-primary h-4 w-4"
                    />
                    <span className="nx-desk:text-[length:var(--nx-fs)] text-[15px]">
                      {PERMISSION_LABEL[p]}
                    </span>
                  </label>
                );
              })}
            </div>
            <span className="text-nx-t3 text-[13px]">
              {onMachine
                ? `On ${machine?.name ?? "a linked machine"} a run always asks first. Full access is never offered.`
                : "Full access is never offered for automations."}
            </span>
          </fieldset>
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className={LABEL}>Tell me</span>
            <select
              data-automation-notify-choice
              value={notify}
              onChange={(e) => setNotify(e.target.value as NotifyChoice)}
              className={FIELD}
            >
              {NOTIFY_CHOICES.map((c) => (
                <option key={c} value={c}>
                  {NOTIFY_LABEL[c]}
                </option>
              ))}
            </select>
            <span className="text-nx-t3 text-[13px]">
              {notify === "something"
                ? `Each run is asked to answer "Nothing to report" when there's nothing, and then you aren't told. `
                : ""}
              Your notification settings still apply. With Title only on, no
              summary text is sent.
            </span>
          </label>
          <div className="bg-nx-b1 border-nx-ln text-nx-t2 nx-desk:text-[length:var(--nx-fs-sm)] flex flex-col gap-1 rounded-[10px] border px-3 py-2 text-[14px]">
            <span>Pauses after 3 failures in a row.</span>
            <span>
              If {onMachine ? (machine?.name ?? "the machine") : "it"} is
              offline when a run is due, it waits up to 2 hours, then skips it
              and tells you.
            </span>
          </div>
          {line && (
            <p
              role="status"
              className="text-nx-bad text-[14px] [overflow-wrap:anywhere]"
            >
              {line}
            </p>
          )}
          <p className="text-nx-t3 text-[13px]">
            {editing
              ? "Changes apply from its next run."
              : "It goes on when you save. You can pause or edit it any time."}
          </p>
          <div className="flex flex-col-reverse gap-2 min-[440px]:flex-row min-[440px]:justify-end">
            <button
              type="button"
              onClick={onClose}
              className={cn(PILL, "pill-secondary")}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy || !ready}
              className={cn(PILL, "pill-primary px-5")}
            >
              {busy ? "Saving…" : "Save automation"}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
