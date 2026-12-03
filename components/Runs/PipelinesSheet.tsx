"use client";

import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Workflow } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ShimmeringLoader } from "@/components/ui/skeleton";
import { useCommandTargets, type CommandTarget } from "@/data/commands";
import {
  PipelineError,
  approvePipeline,
  pipelineKeys,
  startPipeline,
  usePipeline,
  usePipelines,
} from "@/data/pipelines";
import { useViewport } from "@/hooks/useViewport";
import { changesSince } from "@/lib/pipelines/changes";
import { hasCommandSteps, parsePipeline } from "@/lib/pipelines/format";
import {
  approvalWords,
  canRun,
  confirmText,
  machineLine,
  machineName,
  ownerProblem,
  rowLine,
  sameLooking,
} from "@/lib/pipelines/screen";
import type {
  PipelineFull,
  PipelineList,
  PipelineListItem,
} from "@/lib/pipelines/types";
import { cn } from "@/lib/utils";
import { openSettings } from "@/stores/settingsPage";
import { EarlierRuns } from "./EarlierRuns";
import {
  PILL,
  PipelineConfirmBody,
  isChanged,
  useFoldStyle,
  useTouchSizes,
} from "./PipelineConfirm";
import { PipelineEditor } from "./PipelineEditor";
import { PipelineSteps } from "./PipelineSteps";
import { ChangeList, DiffText, Disclosure, FileText } from "./PipelineText";

const LABEL =
  "text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] text-[13px] font-semibold";
const TEXT = "nx-desk:text-[length:var(--nx-fs)] text-[15px]";
const MUTED =
  "text-muted-foreground nx-desk:text-[length:var(--nx-fs)] text-[14px]";

/** Where the sheet opens: a project, and a pipeline in it */
export interface PipelinesAt {
  project: string | null;
  file: string | null;
}

type View =
  | { kind: "list" }
  | { kind: "one"; file: string }
  | { kind: "confirm"; item: PipelineListItem; from: "list" | "one" }
  | { kind: "edit"; file: string | null };

/**
 * Pipelines (Runs, Labs' Pipelines): a project's saved pipelines, one
 * pipeline with every step's exact command and whether its version is
 * approved (and what changed since), the confirmation before it runs, and
 * the editor. A bottom sheet on touch, a dialog with a mouse. Asks for
 * anything only while open
 */
export function PipelinesSheet({
  open,
  onClose,
  at,
  defaultSession,
}: {
  open: boolean;
  onClose: () => void;
  at: PipelinesAt | null;
  /** The chat in view: its project is the default */
  defaultSession: string | null;
}) {
  const { isTouch } = useViewport();
  const foldStyle = useFoldStyle();
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        showCloseButton={!isTouch}
        style={foldStyle}
        className="nx-desk:max-w-[600px] max-h-[min(88vh,880px)] gap-4 overflow-x-hidden overflow-y-auto after:hidden sm:max-w-[600px]"
      >
        {open && (
          <Sheet onClose={onClose} at={at} defaultSession={defaultSession} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function Sheet({
  onClose,
  at,
  defaultSession,
}: {
  onClose: () => void;
  at: PipelinesAt | null;
  defaultSession: string | null;
}) {
  const isTouch = useTouchSizes();
  const client = useQueryClient();
  const targets = useCommandTargets(true);
  const projects = targets.data?.code.projects ?? [];
  const sessions = targets.data?.code.sessions ?? [];
  const fromChat =
    sessions.find((s) => s.id === defaultSession)?.projectId ?? null;
  const fallback =
    (at?.project && projects.some((p) => p.id === at.project)
      ? at.project
      : null) ??
    (fromChat && projects.some((p) => p.id === fromChat) ? fromChat : null) ??
    projects[0]?.id ??
    null;
  const [chosen, setChosen] = useState<string | null>(null);
  const project = chosen ?? fallback;
  const projectName = projects.find((p) => p.id === project)?.name ?? "";
  const [view, setView] = useState<View>(
    at?.file ? { kind: "one", file: at.file } : { kind: "list" }
  );
  const list = usePipelines(project, true);
  // Each view starts at its top, with its Back in sight
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = top.current?.closest("[role=dialog]");
    if (box) box.scrollTop = 0;
  }, [view]);
  // The pipeline in view, for the title (the same read its view makes)
  const viewFile =
    view.kind === "one" || view.kind === "edit" ? view.file : null;
  const current = usePipeline(project, viewFile, !!viewFile);
  const shownName =
    current.data?.item.name ??
    list.data?.pipelines.find((p) => p.file === viewFile)?.name ??
    null;

  const refresh = () =>
    void client.invalidateQueries({ queryKey: pipelineKeys.all });
  const toSettings = () => {
    onClose();
    openSettings("machines");
  };

  let title = "Pipelines";
  let body: React.ReactNode;
  let back: { label: string; to: View } | null = null;

  if (targets.isPending) body = <Rows />;
  else if (!targets.data)
    body = (
      <Problem
        text={
          targets.error instanceof Error
            ? targets.error.message
            : "Couldn't read this server's projects."
        }
        retry={() => void targets.refetch()}
      />
    );
  else if (!project)
    body = (
      <p className={MUTED}>
        This server has no projects yet. Pipelines are saved in a project.
      </p>
    );
  else if (view.kind === "list")
    body = (
      <ListView
        list={list.data ?? null}
        pending={list.isPending}
        error={list.isError}
        retry={() => void list.refetch()}
        projectName={projectName}
        projects={projects}
        project={project}
        onProject={(id) => {
          setChosen(id);
          setView({ kind: "list" });
        }}
        onOpen={(file) => setView({ kind: "one", file })}
        onRun={(item) => setView({ kind: "confirm", item, from: "list" })}
        onNew={() => setView({ kind: "edit", file: null })}
        touch={isTouch}
      />
    );
  else if (view.kind === "one") {
    back = { label: "Pipelines", to: { kind: "list" } };
    body = (
      <OneView
        project={project}
        file={view.file}
        touch={isTouch}
        onRun={(item) => setView({ kind: "confirm", item, from: "one" })}
        onEdit={() => setView({ kind: "edit", file: view.file })}
        onSettings={toSettings}
        onOpenRun={onClose}
        onChanged={refresh}
      />
    );
    title = shownName ?? `${view.file}.json`;
  } else if (view.kind === "confirm") {
    const item = view.item;
    const to: View =
      view.from === "one" ? { kind: "one", file: item.file } : { kind: "list" };
    back = {
      label: view.from === "one" ? (item.name ?? "Pipelines") : "Pipelines",
      to,
    };
    title = confirmText(confirmInput(item, projectName)).title;
    body = (
      <ConfirmView
        project={project}
        projectName={projectName}
        listed={item}
        onCancel={() => setView(to)}
        onDone={() => {
          refresh();
          onClose();
        }}
        onShowNew={() => {
          refresh();
          setView({ kind: "one", file: item.file });
        }}
      />
    );
  } else {
    const file = view.file;
    back = file
      ? { label: shownName ?? "Back", to: { kind: "one", file } }
      : { label: "Pipelines", to: { kind: "list" } };
    body = (
      <EditView
        project={{ id: project, name: projectName }}
        file={file}
        list={list.data ?? null}
        targets={targets.data.targets}
        onSaved={(item) => {
          refresh();
          toast.success(`Saved ${item.name ?? item.file}`);
          setView({ kind: "one", file: item.file });
        }}
        onCancel={() => setView(back!.to)}
        onShowNew={
          file
            ? () => {
                refresh();
                setView({ kind: "one", file });
              }
            : null
        }
      />
    );
    title = file ? `Edit ${shownName ?? file}` : "New pipeline";
  }

  return (
    <>
      <div ref={top} aria-hidden className="hidden" />
      <DialogHeader className="min-w-0 gap-1.5 text-left">
        {back && (
          <button
            type="button"
            onClick={() => setView(back!.to)}
            className={cn(
              "text-nx-ac2 focus-visible:ring-ring -ml-1 inline-flex max-w-full items-center gap-0.5 self-start rounded font-medium hover:underline focus-visible:ring-2 focus-visible:outline-none",
              isTouch
                ? "min-h-[38px] text-[15px]"
                : "min-h-[26px] text-[length:var(--nx-fs-sm)]"
            )}
          >
            <ChevronLeft aria-hidden className="h-4 w-4 flex-none" />
            <span className="truncate">{back.label}</span>
          </button>
        )}
        <DialogTitle className="pr-8 leading-snug [overflow-wrap:anywhere]">
          {title || "Pipeline"}
        </DialogTitle>
        <DialogDescription className={cn(view.kind !== "list" && "sr-only")}>
          Named steps saved in a project. They run one after another on one
          machine.
        </DialogDescription>
      </DialogHeader>
      {body}
    </>
  );
}

/** Three rows that stand in while it loads */
function Rows() {
  return (
    <div aria-busy aria-label="Loading" className="flex flex-col gap-2">
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex flex-col gap-1.5 py-1.5">
          <ShimmeringLoader className="h-4 w-2/5" delayIndex={i} />
          <ShimmeringLoader className="h-3 w-3/5" delayIndex={i} />
        </div>
      ))}
    </div>
  );
}

function Problem({ text, retry }: { text: string; retry: () => void }) {
  return (
    <div className="flex flex-col items-start gap-3">
      <p className={TEXT}>{text}</p>
      <button
        type="button"
        onClick={retry}
        className={cn(PILL, "pill-secondary")}
      >
        Try again
      </button>
    </div>
  );
}

function NewButton({ onNew }: { onNew: () => void }) {
  return (
    <button
      type="button"
      onClick={onNew}
      className={cn(PILL, "pill-secondary self-start")}
    >
      New pipeline
    </button>
  );
}

function ListView({
  list,
  pending,
  error,
  retry,
  projectName,
  projects,
  project,
  onProject,
  onOpen,
  onRun,
  onNew,
  touch,
}: {
  list: PipelineList | null;
  pending: boolean;
  error: boolean;
  retry: () => void;
  projectName: string;
  projects: { id: string; name: string }[];
  project: string;
  onProject: (id: string) => void;
  onOpen: (file: string) => void;
  onRun: (item: PipelineListItem) => void;
  onNew: () => void;
  touch: boolean;
}) {
  let body: React.ReactNode;
  if (pending) body = <Rows />;
  else if (!list || error)
    body = (
      <Problem text="Couldn't read this project's pipelines." retry={retry} />
    );
  else if (list.folder === "missing")
    body = (
      <p className={MUTED}>
        This project&apos;s folder isn&apos;t on this server.
      </p>
    );
  else if (list.folder === "refused")
    body = (
      <p className={MUTED}>
        This project&apos;s folder can&apos;t hold pipelines.
      </p>
    );
  else if (list.pipelines.length === 0)
    body = (
      <div className="flex flex-col items-start gap-3">
        <p className={MUTED}>{`No pipelines in ${projectName} yet.`}</p>
        <NewButton onNew={onNew} />
      </div>
    );
  else
    body = (
      <div className="flex min-w-0 flex-col gap-3">
        <ul aria-label="Pipelines" className="flex min-w-0 flex-col">
          {list.pipelines.map((item) => {
            const twin = sameLooking(item, list.pipelines);
            return (
              <li
                key={item.file}
                className="border-border flex min-w-0 items-center gap-2 border-b last:border-b-0"
              >
                <button
                  type="button"
                  onClick={() => onOpen(item.file)}
                  className={cn(
                    "hover:bg-accent active:bg-accent focus-visible:ring-ring -mx-1.5 flex min-w-0 flex-1 items-center gap-2.5 rounded-[10px] px-1.5 text-left focus-visible:ring-2 focus-visible:outline-none",
                    touch ? "min-h-[60px] py-2" : "min-h-[48px] py-1.5"
                  )}
                >
                  <Workflow
                    aria-hidden
                    className="text-muted-foreground h-4 w-4 flex-none"
                  />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="nx-desk:text-[length:var(--nx-fs)] truncate text-[15px] font-medium">
                      {item.name ?? `${item.file}.json`}
                      {twin && (
                        <span className="text-muted-foreground font-normal">
                          {` (${item.file}.json)`}
                        </span>
                      )}
                    </span>
                    <span
                      className={cn(
                        "nx-desk:text-[length:var(--nx-fs-sm)] text-[13px] [overflow-wrap:anywhere]",
                        item.error || item.approval === "changed"
                          ? "text-nx-warn"
                          : "text-muted-foreground"
                      )}
                    >
                      {rowLine(item)}
                    </span>
                  </span>
                  <ChevronRight
                    aria-hidden
                    className="text-muted-foreground h-4 w-4 flex-none"
                  />
                </button>
                <button
                  type="button"
                  onClick={() => onRun(item)}
                  disabled={!canRun(item)}
                  title={item.machine.why ?? undefined}
                  aria-label={`Run ${item.name ?? item.file}`}
                  className={cn(PILL, "pill-secondary flex-none")}
                >
                  Run
                </button>
              </li>
            );
          })}
        </ul>
        {list.more && (
          <p className={MUTED}>Only the first 20 pipelines are shown.</p>
        )}
        <NewButton onNew={onNew} />
      </div>
    );
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {projects.length > 0 && (
        <label className="flex min-w-0 flex-col gap-1.5">
          <span className={LABEL}>Project</span>
          <select
            value={project}
            onChange={(e) => onProject(e.target.value)}
            className={cn(
              "bg-nx-b1 border-border nx-desk:h-[32px] nx-desk:text-[length:var(--nx-fs)] focus-visible:ring-ring nx-desk:rounded-[8px] h-[44px] w-full min-w-0 rounded-xl border px-3 focus-visible:ring-2 focus-visible:outline-none",
              touch ? "text-[16px]" : "text-[15px]"
            )}
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {body}
    </div>
  );
}

/** One pipeline: where it runs, its version, its steps, what changed, its runs */
function OneView({
  project,
  file,
  touch,
  onRun,
  onEdit,
  onSettings,
  onOpenRun,
  onChanged,
}: {
  project: string;
  file: string;
  touch: boolean;
  onRun: (item: PipelineListItem) => void;
  onEdit: () => void;
  onSettings: () => void;
  onOpenRun: () => void;
  onChanged: () => void;
}) {
  const one = usePipeline(project, file, true);
  const [approving, setApproving] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  if (one.isPending) return <Rows />;
  if (!one.data) {
    const gone = one.error instanceof PipelineError && one.error.status === 404;
    return gone ? (
      <p className={MUTED}>This pipeline is no longer in the project.</p>
    ) : (
      <Problem
        text={
          one.error instanceof Error
            ? one.error.message
            : "Couldn't read this pipeline."
        }
        retry={() => void one.refetch()}
      />
    );
  }
  const full: PipelineFull = one.data;
  const { item } = full;

  const approve = async () => {
    setApproving(true);
    setRefused(null);
    try {
      await approvePipeline(project, item.file, item.hash);
      toast.success("Approved this version");
      onChanged();
      await one.refetch();
    } catch (e) {
      if (isChanged(e)) {
        setRefused(
          "This pipeline changed since you opened it. Look at it again."
        );
        void one.refetch();
      } else
        setRefused(
          e instanceof Error ? ownerProblem(e.message) : "It wasn't approved."
        );
    } finally {
      setApproving(false);
    }
  };

  if (item.error || !item.steps)
    return (
      <div className="flex min-w-0 flex-col gap-3">
        <p className={cn(TEXT, "text-nx-warn [overflow-wrap:anywhere]")}>
          {approvalWords(item)}
        </p>
        <p className={MUTED}>
          Fix the file in the project, or ask the chat that wrote it.
        </p>
        <Disclosure label="See the file" touch={touch} startOpen>
          <FileText text={full.text} />
        </Disclosure>
      </div>
    );

  const approved = item.approval === "approved";
  const runnable = hasCommandSteps({ steps: item.steps });
  const changes =
    item.approval === "changed"
      ? changesSince(full.approvedText, full.text)
      : null;
  const why = item.machine.why;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <p className={TEXT}>{machineLine(item.machine)}</p>
        {why && (
          <div className="bg-nx-warn-bg flex min-w-0 flex-col items-start gap-2 rounded-[10px] px-3 py-2.5">
            <p className="nx-desk:text-[length:var(--nx-fs)] text-[14px] [overflow-wrap:anywhere]">
              {why}
            </p>
            <button
              type="button"
              onClick={onSettings}
              className={cn(PILL, "pill-secondary")}
            >
              Open Settings
            </button>
          </div>
        )}
        <p
          className={cn(
            "nx-desk:text-[length:var(--nx-fs-sm)] text-[13px]",
            item.approval === "changed"
              ? "text-nx-warn"
              : "text-muted-foreground"
          )}
        >
          {`Version ${item.version} · ${approvalWords(item)}`}
        </p>
      </div>

      {item.approval === "changed" && (
        <section
          aria-label="Changed since you approved it"
          className="bg-nx-warn-bg flex min-w-0 flex-col gap-2.5 rounded-[10px] px-3 py-2.5"
        >
          <h3 className="nx-desk:text-[length:var(--nx-fs)] text-[15px] font-semibold">
            Changed since you approved it
          </h3>
          {changes && <ChangeList changes={changes.changes} />}
        </section>
      )}

      <PipelineSteps steps={item.steps} marks={changes?.marks ?? null} />
      {!runnable && (
        <p className={MUTED}>This pipeline has no command steps yet.</p>
      )}

      {item.approval === "changed" && full.diff && (
        <Disclosure label="See the changed lines in the file" touch={touch}>
          <DiffText diff={full.diff} />
        </Disclosure>
      )}
      <Disclosure label="See the file" touch={touch}>
        <FileText text={full.text} />
      </Disclosure>

      {full.earlier.length > 0 && (
        <EarlierRuns
          earlier={full.earlier.slice(0, 5)}
          usual={null}
          now={Date.now()}
          touch={touch}
          onOpened={onOpenRun}
        />
      )}

      {refused && (
        <p
          role="alert"
          className="text-nx-bad nx-desk:text-[length:var(--nx-fs)] text-[14px]"
        >
          {refused}
        </p>
      )}
      <div className="flex flex-col-reverse gap-2 min-[440px]:flex-row min-[440px]:flex-wrap min-[440px]:justify-end">
        {!approved && (
          <button
            type="button"
            onClick={() => void approve()}
            disabled={approving}
            className={cn(PILL, "pill-secondary")}
          >
            {approving ? "Approving…" : "Approve this version"}
          </button>
        )}
        <button
          type="button"
          onClick={onEdit}
          className={cn(PILL, "pill-secondary")}
        >
          Edit
        </button>
        <button
          type="button"
          onClick={() => onRun(item)}
          disabled={!runnable || !!why}
          title={why ?? undefined}
          className={cn(PILL, "pill-primary px-5")}
        >
          {approved ? "Run" : "Approve and run"}
        </button>
      </div>
    </div>
  );
}

/** What the confirmation says about a listed pipeline */
function confirmInput(item: PipelineListItem, projectName: string) {
  return {
    name: item.name ?? item.file,
    machine: machineName(item.machine),
    codeName: projectName,
    approved: item.approval === "approved",
    again: null,
    state: item.approval,
    savedBy: item.savedBy?.name ?? null,
  };
}

/**
 * Before a pipeline runs from the sheet: a version changed since the owner
 * approved it is read in full first, so the confirmation says what changed
 * and marks the steps, and runs exactly the version it shows
 */
function ConfirmView({
  project,
  projectName,
  listed,
  onCancel,
  onDone,
  onShowNew,
}: {
  project: string;
  projectName: string;
  listed: PipelineListItem;
  onCancel: () => void;
  onDone: () => void;
  onShowNew: () => void;
}) {
  const changed = listed.approval === "changed";
  const one = usePipeline(project, listed.file, changed);
  if (changed && one.isPending) return <Rows />;
  if (changed && !one.data)
    return (
      <Problem
        text="Couldn't read this pipeline."
        retry={() => void one.refetch()}
      />
    );
  // What runs is what is shown: the version read here, by its hash
  const item = changed && one.data ? one.data.item : listed;
  const changes =
    changed && one.data
      ? changesSince(one.data.approvedText, one.data.text)
      : null;
  if (item.error || !item.steps || !canRun(item))
    return (
      <div className="flex min-w-0 flex-col items-start gap-3">
        <p className={TEXT}>
          {item.error
            ? approvalWords(item)
            : (item.machine.why ?? "This pipeline has no command steps yet.")}
        </p>
        <button
          type="button"
          onClick={onShowNew}
          className={cn(PILL, "pill-secondary")}
        >
          Show the pipeline
        </button>
      </div>
    );
  return (
    <PipelineConfirmBody
      input={confirmInput(item, projectName)}
      steps={item.steps}
      changes={changes}
      run={() => startPipeline(project, item.file, item.hash)}
      onCancel={onCancel}
      onDone={onDone}
      onShowNew={onShowNew}
    />
  );
}

function EditView({
  project,
  file,
  list,
  targets,
  onSaved,
  onCancel,
  onShowNew,
}: {
  project: { id: string; name: string };
  file: string | null;
  list: PipelineList | null;
  targets: CommandTarget[];
  onSaved: (item: PipelineListItem) => void;
  onCancel: () => void;
  onShowNew: (() => void) | null;
}) {
  const one = usePipeline(project.id, file, !!file);
  if (file) {
    if (one.isPending) return <Rows />;
    if (!one.data)
      return (
        <Problem
          text="Couldn't read this pipeline."
          retry={() => void one.refetch()}
        />
      );
  }
  const item = file ? (one.data?.item ?? null) : null;
  // The form starts from the file's own definition, as it was read
  const parsed = file && one.data ? parsePipeline(one.data.text) : null;
  const def = parsed?.ok ? parsed.def : null;
  return (
    <PipelineEditor
      // A new version read from the file starts the form again
      key={item?.hash ?? "new"}
      project={project}
      item={item}
      def={def}
      taken={list?.pipelines.map((p) => p.file) ?? []}
      targets={targets}
      onSaved={onSaved}
      onCancel={onCancel}
      onShowNew={onShowNew}
    />
  );
}
