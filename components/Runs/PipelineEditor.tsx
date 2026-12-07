"use client";

import { useId, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import type { CommandTarget } from "@/data/commands";
import { PipelineError, editPipeline, savePipeline } from "@/data/pipelines";
import { canPick, targetLine, targetStatus } from "@/lib/commands/screen-text";
import { HERE } from "@/lib/commands/types";
import { serializePipeline, slugFromName } from "@/lib/pipelines/format";
import {
  formProblems,
  fromForm,
  homeMachineDropped,
  homeMachineProblem,
  limitOptionText,
  limitOptions,
  limitShortText,
  moveStep,
  newStep,
  ownerProblem,
  removeStep,
  EDIT_KINDS,
  EDIT_KIND_WORDS,
  hoursOptions,
  hoursShortText,
  isEditKind,
  keptTitle,
  simFormWords,
  toForm,
  type PipelineForm,
  type StepForm,
} from "@/lib/pipelines/screen";
import {
  NAME_MAX,
  PIPELINE_DIR,
  PIPELINE_REFUSALS as R,
  STEP_NAME_MAX,
  STEPS_MAX,
  type PipelineDef,
  type PipelineListItem,
} from "@/lib/pipelines/types";
import { cn } from "@/lib/utils";
import { isChanged, PILL, useTouchSizes } from "./PipelineConfirm";
import { FileText, Disclosure } from "./PipelineText";

const LABEL =
  "text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] text-[13px] font-semibold";
const HINT =
  "text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] text-[13px]";
const PROBLEM =
  "text-nx-warn nx-desk:text-[length:var(--nx-fs-sm)] text-[13px]";
const FIELD =
  "bg-nx-b1 border-border nx-desk:h-[32px] nx-desk:text-[length:var(--nx-fs)] focus-visible:ring-ring nx-desk:rounded-[8px] h-[44px] w-full min-w-0 rounded-xl border px-3 focus-visible:ring-2 focus-visible:outline-none";
const AREA =
  "bg-nx-b1 border-border focus-visible:ring-ring nx-desk:rounded-[8px] field-sizing-content w-full min-w-0 resize-none rounded-xl border px-3 py-2 font-mono [overflow-wrap:anywhere] whitespace-pre-wrap focus-visible:ring-2 focus-visible:outline-none";

/**
 * "New pipeline" and "Edit": a plain form (its name, where it runs, its
 * steps with their command and time limit, in order), not a code box. It
 * writes the file in the project; saving from here approves that version.
 * The file's own text can be seen before saving
 */
export function PipelineEditor({
  project,
  item,
  def,
  taken,
  targets,
  onSaved,
  onCancel,
  onShowNew,
  home = null,
}: {
  project: { id: string; name: string };
  /** The pipeline being edited; null for a new one */
  item: PipelineListItem | null;
  def: PipelineDef | null;
  /** File names already in the project */
  taken: readonly string[];
  targets: readonly CommandTarget[];
  onSaved: (item: PipelineListItem) => void;
  onCancel: () => void;
  onShowNew: (() => void) | null;
  /**
   * A project that lives only on this linked machine: it runs there, and
   * saving goes to that machine (and approves the version there)
   */
  home?: {
    id: string;
    name: string;
    save: (
      def: PipelineDef,
      edit: { file: string; baseHash: string } | null
    ) => Promise<PipelineListItem>;
  } | null;
}) {
  const isTouch = useTouchSizes();
  const [form, setForm] = useState<PipelineForm>(() => toForm(def));
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  const ids = useId();

  const problems = useMemo(() => formProblems(form), [form]);
  const bad = Object.keys(problems).length > 0;
  const shown = (key: string, value: string) =>
    tried || value.length > 0 ? (problems[key] ?? null) : null;
  const text = serializePipeline(fromForm(form));
  const slug = item ? item.file : slugFromName(form.name.trim(), taken);

  const machines = targets.filter((t) => t.id !== HERE);
  const here = targets.find((t) => t.id === HERE) ?? null;
  const picked =
    form.machine === null
      ? here
      : (machines.find((t) => t.name === form.machine) ?? null);
  const unknownMachine =
    form.machine !== null && !machines.some((t) => t.name === form.machine);

  const setStep = (i: number, patch: Partial<StepForm>) =>
    setForm((f) => ({
      ...f,
      steps: f.steps.map((s, at) => (at === i ? { ...s, ...patch } : s)),
    }));

  const save = async () => {
    setTried(true);
    if (bad) return;
    setSaving(true);
    setRefused(null);
    setChanged(false);
    try {
      // A machine project runs where it is: no other machine is kept
      const next = fromForm(home ? { ...form, machine: null } : form);
      const saved = home
        ? await home.save(
            next,
            item ? { file: item.file, baseHash: item.hash } : null
          )
        : item
          ? await editPipeline(project.id, item.file, next, item.hash)
          : await savePipeline(project.id, next);
      onSaved(saved);
    } catch (e) {
      if (isChanged(e)) setChanged(true);
      else
        setRefused(
          e instanceof PipelineError || e instanceof Error
            ? ownerProblem(e.message)
            : "It couldn't be saved."
        );
    } finally {
      setSaving(false);
    }
  };

  const text16 = isTouch ? "text-[16px]" : "text-[13px]";
  const nameProblemShown = shown("name", form.name);

  return (
    <form
      className="flex min-w-0 flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label className="flex min-w-0 flex-col gap-1.5">
        <span className={LABEL}>Name</span>
        <input
          value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
          maxLength={NAME_MAX}
          placeholder="Name this pipeline"
          autoComplete="off"
          aria-invalid={nameProblemShown ? true : undefined}
          aria-describedby={nameProblemShown ? `${ids}-name` : undefined}
          className={cn(FIELD, isTouch ? "text-[16px]" : "text-[15px]")}
        />
        {nameProblemShown && (
          <span id={`${ids}-name`} role="status" className={PROBLEM}>
            {nameProblemShown}
          </span>
        )}
        {!item && form.name.trim() && !nameProblemShown && (
          <span className={cn(HINT, "[overflow-wrap:anywhere]")}>
            {`Saved as ${PIPELINE_DIR}/${slug}.json in ${project.name}.`}
          </span>
        )}
      </label>

      {home ? (
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className={LABEL}>Runs on</span>
          <p className="nx-desk:text-[length:var(--nx-fs)] text-[15px] [overflow-wrap:anywhere]">
            {`${home.name}, where the project is.`}
          </p>
          {form.machine !== null &&
            homeMachineProblem(form.machine, home) !== null && (
              <span
                className={cn(HINT, "text-nx-warn [overflow-wrap:anywhere]")}
              >
                {homeMachineDropped(form.machine, home.name)}
              </span>
            )}
        </div>
      ) : (
        <label className="flex min-w-0 flex-col gap-1.5">
          <span className={LABEL}>Runs on</span>
          <select
            value={form.machine ?? ""}
            onChange={(e) =>
              setForm({ ...form, machine: e.target.value || null })
            }
            className={cn(FIELD, isTouch ? "text-[16px]" : "text-[15px]")}
          >
            <option value="">This server, where the project is</option>
            {machines.map((t) => (
              <option key={t.id} value={t.name}>
                {t.name}
              </option>
            ))}
            {unknownMachine && (
              <option
                value={form.machine!}
              >{`${form.machine} (not linked)`}</option>
            )}
          </select>
          <span
            className={cn(
              HINT,
              picked && targetStatus(picked) === "update" && "text-nx-warn"
            )}
          >
            {unknownMachine
              ? R.no_machine(form.machine!)
              : picked
                ? canPick(picked)
                  ? "Ready"
                  : targetLine(picked)
                : null}
          </span>
        </label>
      )}

      <fieldset className="flex min-w-0 flex-col gap-3">
        <legend className={cn(LABEL, "mb-1.5")}>Steps</legend>
        <ol className="flex min-w-0 flex-col gap-3">
          {form.steps.map((s, i) => (
            <StepCard
              key={s.key}
              step={s}
              index={i}
              count={form.steps.length}
              problem={(field, value) => shown(`steps.${i}.${field}`, value)}
              touch={isTouch}
              text16={text16}
              onChange={(patch) => setStep(i, patch)}
              onMove={(by) =>
                setForm((f) => ({ ...f, steps: moveStep(f.steps, i, by) }))
              }
              onRemove={() =>
                setForm((f) => ({ ...f, steps: removeStep(f.steps, i) }))
              }
            />
          ))}
        </ol>
        {problems.steps && tried && (
          <span role="status" className={PROBLEM}>
            {problems.steps}
          </span>
        )}
        {form.steps.length >= STEPS_MAX ? (
          <p className={HINT}>A pipeline holds at most 20 steps.</p>
        ) : (
          <button
            type="button"
            onClick={() =>
              setForm((f) => ({ ...f, steps: [...f.steps, newStep()] }))
            }
            className={cn(
              PILL,
              "pill-secondary flex items-center gap-1.5 self-start"
            )}
          >
            <Plus aria-hidden className="h-4 w-4" />
            Add a step
          </button>
        )}
      </fieldset>

      <Disclosure label="See the file" touch={isTouch}>
        <FileText text={text} />
      </Disclosure>

      {changed && (
        <div
          role="alert"
          className="bg-nx-b1 border-border flex flex-col items-start gap-2 rounded-[10px] border px-3 py-2.5"
        >
          <p className="nx-desk:text-[length:var(--nx-fs)] text-[14px]">
            This pipeline changed since you opened it. Your edits are still
            here.
          </p>
          {onShowNew && (
            <button
              type="button"
              onClick={onShowNew}
              className={cn(PILL, "pill-secondary")}
            >
              Show the new version
            </button>
          )}
        </div>
      )}
      {refused && (
        <p
          role="alert"
          className="text-nx-bad nx-desk:text-[length:var(--nx-fs)] text-[14px] [overflow-wrap:anywhere]"
        >
          {refused}
        </p>
      )}
      {tried && bad && !refused && (
        <p role="status" className={PROBLEM}>
          Fix the fields marked above, then save.
        </p>
      )}

      <div className="flex flex-col gap-2 min-[440px]:flex-row min-[440px]:items-center">
        <span className={cn(HINT, "min-[440px]:mr-auto")}>
          Saving approves this version.
        </span>
        <div className="flex flex-col-reverse gap-2 min-[440px]:flex-row">
          <button
            type="button"
            onClick={onCancel}
            className={cn(PILL, "pill-secondary")}
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className={cn(PILL, "pill-primary px-5")}
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </form>
  );
}

function IconButton({
  label,
  disabled,
  onClick,
  touch,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  touch: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring grid flex-none place-items-center rounded-full focus-visible:ring-2 focus-visible:outline-none disabled:opacity-35 disabled:hover:bg-transparent",
        touch ? "h-[40px] w-[40px]" : "h-[28px] w-[28px]"
      )}
    >
      {children}
    </button>
  );
}

function StepCard({
  step,
  index,
  count,
  problem,
  touch,
  text16,
  onChange,
  onMove,
  onRemove,
}: {
  step: StepForm;
  index: number;
  count: number;
  problem: (field: string, value: string) => string | null;
  touch: boolean;
  text16: string;
  onChange: (patch: Partial<StepForm>) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}) {
  const id = useId();
  const reserved = !isEditKind(step.kind);
  const nameProblem = problem("name", step.name);
  const runProblem = problem("run", step.run);
  const keepProblem = problem("keep", step.keepText);
  const taskProblem = problem("agent", step.task);
  const questionProblem = problem("approve", step.question);
  const reportProblem = problem("report", step.report);
  return (
    <li
      aria-label={`Step ${index + 1}`}
      className="border-border flex min-w-0 flex-col gap-3 rounded-[12px] border px-3 py-3"
    >
      <div className="flex min-w-0 items-center gap-1">
        <h3 className="nx-desk:text-[length:var(--nx-fs)] min-w-0 flex-1 truncate text-[15px] font-semibold">
          {`Step ${index + 1}`}
        </h3>
        <IconButton
          label="Move up"
          disabled={index === 0}
          onClick={() => onMove(-1)}
          touch={touch}
        >
          <ArrowUp className="h-4 w-4" />
        </IconButton>
        <IconButton
          label="Move down"
          disabled={index === count - 1}
          onClick={() => onMove(1)}
          touch={touch}
        >
          <ArrowDown className="h-4 w-4" />
        </IconButton>
        <IconButton label="Remove" onClick={onRemove} touch={touch}>
          <Trash2 className="h-4 w-4" />
        </IconButton>
      </div>
      {reserved ? (
        <div className="flex min-w-0 flex-col gap-1">
          <p className="nx-desk:text-[length:var(--nx-fs)] text-[15px] [overflow-wrap:anywhere]">
            {step.name || keptTitle(step.kind)}
          </p>
          <p className={cn(HINT, "[overflow-wrap:anywhere]")}>
            {step.name && step.name !== keptTitle(step.kind)
              ? `${keptTitle(step.kind)}. ${simFormWords(step)}`
              : simFormWords(step)}
          </p>
        </div>
      ) : (
        <>
          <div
            role="radiogroup"
            aria-label="What this step does"
            data-testid="pipeline-step-kind"
            className="seg bg-foreground/[0.06] flex w-full"
          >
            {EDIT_KINDS.map((k) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={step.kind === k}
                data-kind={k}
                onClick={() => onChange({ kind: k })}
                className={cn(
                  "nx-desk:h-[28px] nx-desk:text-[length:var(--nx-fs-sm)] focus-visible:ring-ring h-[38px] min-w-0 flex-1 rounded-full px-1.5 text-[14px] whitespace-nowrap focus-visible:ring-2 focus-visible:outline-none",
                  step.kind === k
                    ? "bg-background font-semibold shadow-sm"
                    : "text-muted-foreground"
                )}
              >
                {EDIT_KIND_WORDS[k]}
              </button>
            ))}
          </div>
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className={LABEL}>Name</span>
            <input
              value={step.name}
              onChange={(e) => onChange({ name: e.target.value })}
              maxLength={STEP_NAME_MAX}
              placeholder="Name this step"
              autoComplete="off"
              aria-invalid={nameProblem ? true : undefined}
              aria-describedby={nameProblem ? `${id}-name` : undefined}
              className={cn(FIELD, touch ? "text-[16px]" : "text-[15px]")}
            />
            {nameProblem && (
              <span id={`${id}-name`} role="status" className={PROBLEM}>
                {nameProblem}
              </span>
            )}
          </label>
          {step.kind === "approve" ? (
            <>
              <label className="flex min-w-0 flex-col gap-1.5">
                <span className={LABEL}>Question</span>
                <input
                  value={step.question}
                  onChange={(e) => onChange({ question: e.target.value })}
                  maxLength={300}
                  placeholder="Ship this build to TestFlight?"
                  autoComplete="off"
                  data-testid="pipeline-step-question"
                  aria-invalid={questionProblem ? true : undefined}
                  aria-describedby={
                    questionProblem ? `${id}-approve` : `${id}-approve-hint`
                  }
                  className={cn(FIELD, touch ? "text-[16px]" : "text-[15px]")}
                />
                {questionProblem ? (
                  <span id={`${id}-approve`} role="status" className={PROBLEM}>
                    {questionProblem}
                  </span>
                ) : (
                  <span id={`${id}-approve-hint`} className={HINT}>
                    The run waits here until you approve or reject it on the run
                    page. Only you can answer.
                  </span>
                )}
              </label>
              <fieldset className="flex min-w-0 flex-col gap-1.5">
                <legend className={cn(LABEL, "mb-1.5")}>
                  Fail the run if nobody answers in
                </legend>
                <div
                  role="radiogroup"
                  aria-label="Wait for an answer"
                  className="seg bg-foreground/[0.06] flex w-full"
                >
                  {hoursOptions(step.hours).map((h) => (
                    <button
                      key={h}
                      type="button"
                      role="radio"
                      aria-checked={step.hours === h}
                      onClick={() => onChange({ hours: h })}
                      className={cn(
                        "nx-desk:h-[28px] nx-desk:text-[length:var(--nx-fs-sm)] focus-visible:ring-ring h-[38px] min-w-0 flex-1 rounded-full px-1 text-[13px] whitespace-nowrap focus-visible:ring-2 focus-visible:outline-none",
                        step.hours === h
                          ? "bg-background font-semibold shadow-sm"
                          : "text-muted-foreground"
                      )}
                    >
                      {hoursShortText(h)}
                    </button>
                  ))}
                </div>
              </fieldset>
            </>
          ) : (
            <>
              {step.kind === "agent" ? (
                <label className="flex min-w-0 flex-col gap-1.5">
                  <span className={LABEL}>Task for Claude</span>
                  <textarea
                    value={step.task}
                    onChange={(e) => onChange({ task: e.target.value })}
                    rows={3}
                    maxLength={4000}
                    placeholder="Fix the failing tests, then say what you changed."
                    data-testid="pipeline-step-task"
                    aria-invalid={taskProblem ? true : undefined}
                    aria-describedby={
                      taskProblem ? `${id}-agent` : `${id}-agent-hint`
                    }
                    className={cn(
                      AREA,
                      "max-h-[calc(10lh+1rem)] min-h-[calc(3lh+1rem)] font-sans",
                      text16
                    )}
                  />
                  {taskProblem ? (
                    <span id={`${id}-agent`} role="status" className={PROBLEM}>
                      {taskProblem}
                    </span>
                  ) : (
                    <span id={`${id}-agent-hint`} className={HINT}>
                      Claude works in the run&apos;s copy of the code on the
                      pipeline&apos;s machine, the way a job does there. Its
                      answer is this step&apos;s output.
                    </span>
                  )}
                </label>
              ) : (
                <label className="flex min-w-0 flex-col gap-1.5">
                  <span className={LABEL}>Command</span>
                  <textarea
                    value={step.run}
                    onChange={(e) => onChange({ run: e.target.value })}
                    rows={2}
                    placeholder="The command, as you would type it"
                    autoCapitalize="off"
                    autoCorrect="off"
                    autoComplete="off"
                    spellCheck={false}
                    aria-invalid={runProblem ? true : undefined}
                    aria-describedby={runProblem ? `${id}-run` : undefined}
                    className={cn(
                      AREA,
                      "max-h-[calc(8lh+1rem)] min-h-[calc(2lh+1rem)]",
                      text16
                    )}
                  />
                  {runProblem && (
                    <span id={`${id}-run`} role="status" className={PROBLEM}>
                      {runProblem}
                    </span>
                  )}
                </label>
              )}
              <fieldset className="flex min-w-0 flex-col gap-1.5">
                <legend className={cn(LABEL, "mb-1.5")}>Time limit</legend>
                <div
                  role="radiogroup"
                  aria-label="Time limit"
                  className="seg bg-foreground/[0.06] flex w-full"
                >
                  {limitOptions(step.minutes).map((m) => (
                    <button
                      key={m}
                      type="button"
                      role="radio"
                      aria-checked={step.minutes === m}
                      aria-label={limitOptionText(m)}
                      onClick={() => onChange({ minutes: m })}
                      className={cn(
                        "nx-desk:h-[28px] nx-desk:text-[length:var(--nx-fs-sm)] focus-visible:ring-ring h-[38px] min-w-0 flex-1 rounded-full px-1.5 text-[14px] whitespace-nowrap focus-visible:ring-2 focus-visible:outline-none",
                        step.minutes === m
                          ? "bg-background font-semibold shadow-sm"
                          : "text-muted-foreground"
                      )}
                    >
                      {limitShortText(m)}
                    </button>
                  ))}
                </div>
              </fieldset>
              <label className="flex min-h-[38px] min-w-0 cursor-pointer items-center gap-3">
                <span className="nx-desk:text-[length:var(--nx-fs)] min-w-0 flex-1 text-[15px]">
                  Keep going if this step fails
                </span>
                <Switch
                  checked={step.keepGoing}
                  onCheckedChange={(on) => onChange({ keepGoing: on })}
                />
              </label>
              <label className="flex min-w-0 flex-col gap-1.5">
                <span className={LABEL}>
                  Files to keep when it ends (optional)
                </span>
                <textarea
                  value={step.keepText}
                  onChange={(e) => onChange({ keepText: e.target.value })}
                  rows={1}
                  placeholder="A path, such as build/App.app"
                  autoCapitalize="off"
                  autoCorrect="off"
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={keepProblem ? true : undefined}
                  aria-describedby={
                    keepProblem ? `${id}-keep` : `${id}-keep-hint`
                  }
                  className={cn(
                    AREA,
                    "max-h-[calc(5lh+1rem)] min-h-[calc(1lh+1rem)]",
                    text16
                  )}
                />
                {keepProblem ? (
                  <span id={`${id}-keep`} role="status" className={PROBLEM}>
                    {keepProblem}
                  </span>
                ) : (
                  <span id={`${id}-keep-hint`} className={HINT}>
                    One per line, relative to the code. Up to 5.
                  </span>
                )}
              </label>
              <label className="flex min-w-0 flex-col gap-1.5">
                <span className={LABEL}>Test report (optional)</span>
                <input
                  value={step.report}
                  onChange={(e) => onChange({ report: e.target.value })}
                  maxLength={200}
                  placeholder="test-results/**/*.xml"
                  autoCapitalize="off"
                  autoCorrect="off"
                  autoComplete="off"
                  spellCheck={false}
                  data-testid="pipeline-step-report"
                  aria-invalid={reportProblem ? true : undefined}
                  aria-describedby={
                    reportProblem ? `${id}-report` : `${id}-report-hint`
                  }
                  className={cn(
                    FIELD,
                    "font-mono",
                    touch ? "text-[16px]" : "text-[14px]"
                  )}
                />
                {reportProblem ? (
                  <span id={`${id}-report`} role="status" className={PROBLEM}>
                    {reportProblem}
                  </span>
                ) : (
                  <span id={`${id}-report-hint`} className={HINT}>
                    A JUnit XML file. Left empty, AgentOS looks for junit*.xml
                    and test-results/**/*.xml.
                  </span>
                )}
              </label>
            </>
          )}
        </>
      )}
    </li>
  );
}
