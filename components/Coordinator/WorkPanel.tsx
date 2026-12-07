"use client";

import { useEffect, useState, type ReactNode } from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Download,
  ExternalLink,
  File as FileIcon,
  FileText,
  GitBranch,
  Image as ImageIcon,
  Layers,
  Library,
  Loader,
  Minus,
  Pause,
  Play,
  Plus,
  Square,
} from "lucide-react";
import { toast } from "sonner";
import { ImageViewer } from "@/components/ImageViewer";
import { PanelClose } from "@/components/ui/page-panel";
import { pagePad, useRunsLayout } from "@/components/Runs/layout";
import { openOnMachine } from "@/components/Machines/useOtherMachinesNow";
import { AskCard } from "@/components/Notifications/NeedsYouPage";
import { AskCard as QuestionCard } from "@/components/ReplyContext/AskCard";
import {
  deliveredFile,
  downloadDelivered,
  useKeptWorktrees,
  usePlan,
  usePlanAct,
  usePlanById,
  usePlanOf,
  useRemoveDelivered,
  useRemoveWorktree,
} from "@/data/coordinator";
import { useMachines, useTabMachineId } from "@/data/machines";
import { PROMPT_POLL_SLOW_MS } from "@/data/prompts/queries";
import { useSessionsQuery } from "@/data/sessions/queries";
import { useReplyContextState } from "@/hooks/useReplyContext";
import { useViewport } from "@/hooks/useViewport";
import { requestOpenSession } from "@/lib/bg-send";
import { sizeText } from "@/lib/commands/keep";
import { countTasks, countsLine, sizeLine } from "@/lib/coordinator/rules";
import {
  SLOTS_MAX,
  SLOTS_MIN,
  type Answered,
  type Delivered,
  type DeliveredFile,
  type DeliveredVersion,
  type KeptWorktree,
  type Plan,
  type PlanTask,
  type TaskState,
} from "@/lib/coordinator/types";
import type { Session } from "@/lib/db";
import { HUB_TARGET } from "@/lib/machine-marker";
import { runNav } from "@/lib/nav-actions";
import { serverNameOr } from "@/lib/server-name";
import { cn } from "@/lib/utils";
import { mobileNavActions } from "@/stores/mobileNav";
import { openPage } from "@/stores/workspacePage";

export type WorkPanelVariant = "dock" | "beside" | "page";

/** "now", "6m", "2h", "3d" since `at` */
function ago(at: number | null): string {
  if (!at) return "";
  const m = Math.max(0, Math.round((Date.now() - at) / 60_000));
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h}h` : `${Math.round(h / 24)}d`;
}

/** A small button: 44 points tall on touch */
function Btn({
  children,
  onClick,
  tone = "plain",
  disabled,
  label,
  className,
}: {
  children: ReactNode;
  onClick: () => void;
  tone?: "plain" | "primary" | "quiet";
  disabled?: boolean;
  label?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "nx-touch:min-h-11 inline-flex min-h-8 items-center justify-center gap-1.5 rounded-lg px-3 text-[13px] font-medium disabled:opacity-50 pointer-coarse:min-h-11",
        tone === "primary" && "bg-primary text-primary-foreground",
        tone === "plain" &&
          "bg-secondary text-foreground hover:bg-secondary/80",
        tone === "quiet" && "text-muted-foreground hover:bg-secondary",
        className
      )}
    >
      {children}
    </button>
  );
}

/** The task's state as a small round mark */
function StateMark({ state }: { state: TaskState }) {
  const base =
    "grid h-[18px] w-[18px] flex-none place-items-center rounded-full";
  if (state === "queued")
    return (
      <span
        aria-hidden
        className={cn(base, "border-nx-t3 border-[1.5px] border-dashed")}
      />
    );
  if (state === "working")
    return (
      <span aria-hidden className={cn(base, "bg-nx-run-bg text-nx-run")}>
        <Loader className="h-3 w-3" />
      </span>
    );
  if (state === "needs_you")
    return (
      <span aria-hidden className={cn(base, "bg-nx-warn-bg text-nx-warn")}>
        <CircleAlert className="h-3 w-3" />
      </span>
    );
  if (state === "done")
    return (
      <span aria-hidden className={cn(base, "bg-nx-ok-bg text-nx-ok")}>
        <Check className="h-3 w-3" />
      </span>
    );
  return (
    <span aria-hidden className={cn(base, "bg-secondary text-nx-t3")}>
      <Square className="h-2.5 w-2.5" />
    </span>
  );
}

const GROUP_LABEL: Record<TaskState, string> = {
  needs_you: "Needs you",
  working: "Working",
  queued: "Queued",
  done: "Done",
  stopped: "Stopped",
};

function GroupHead({ label, count }: { label: string; count: number }) {
  return (
    <h3 className="text-muted-foreground mt-1 flex items-center gap-2 text-[12px] font-semibold">
      {label}
      <span className="font-normal">{count}</span>
    </h3>
  );
}

/** Opens a worker's chat: here, or on the machine it runs on */
function useOpenWorker() {
  const tab = useTabMachineId();
  const { data } = useSessionsQuery();
  const { data: machines } = useMachines();
  return (task: PlanTask): (() => void) | null => {
    const worker = task.worker;
    if (!worker) return null;
    if (task.machine) {
      const name =
        machines?.machines.find((m) => m.id === task.machine)?.name ??
        "A machine";
      if (task.machine === tab) {
        const s = data?.sessions.find((x) => x.id === worker.sessionId);
        return s ? () => requestOpenSession(s) : null;
      }
      return () =>
        openOnMachine(
          { target: task.machine!, name, kind: "mac" },
          { session: worker.sessionId }
        );
    }
    if (tab)
      return () =>
        openOnMachine(
          {
            target: HUB_TARGET,
            name: serverNameOr(machines?.serverName, "Server"),
            kind: "server",
          },
          { session: worker.sessionId }
        );
    const s = data?.sessions.find((x) => x.id === worker.sessionId);
    return s ? () => requestOpenSession(s) : null;
  };
}

/**
 * Opens a worker's Changes (the session's own view of its folder, here its
 * worktree): only for a worker on this server with the tab here
 */
function useOpenChanges() {
  const tab = useTabMachineId();
  const { data } = useSessionsQuery();
  return (task: PlanTask): (() => void) | null => {
    if (!task.worktree || !task.worker || task.machine || tab) return null;
    const s = data?.sessions.find((x) => x.id === task.worker!.sessionId);
    if (!s) return null;
    return () => {
      requestOpenSession(s);
      mobileNavActions.requestViewMode("git", s.id);
    };
  };
}

/** The task's branch, when its worker has its own worktree */
function BranchLine({ branch }: { branch: string }) {
  return (
    <span
      data-work-branch={branch}
      className="text-muted-foreground flex min-w-0 items-center gap-1 text-[12px]"
    >
      <GitBranch aria-hidden className="h-3 w-3 flex-none" />
      <span className="min-w-0 truncate" title={branch}>
        {branch}
      </span>
    </span>
  );
}

/** One task: its title, where and who, and when */
function TaskRow({
  task,
  meta,
  open,
  changes,
}: {
  task: PlanTask;
  meta: string;
  open: (() => void) | null;
  /** Opens its worker's Changes (a done task with its own worktree) */
  changes?: (() => void) | null;
}) {
  const when =
    task.state === "queued"
      ? ""
      : ago(task.state === "done" ? task.endedAt : task.stateAt);
  const body = (
    <>
      <StateMark state={task.state} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[14px]">{task.title}</span>
        <span className="text-muted-foreground truncate text-[12px]">
          {meta}
        </span>
      </span>
      {when && (
        <span className="text-muted-foreground flex-none text-[12px]">
          {when}
        </span>
      )}
      {open && (
        <ChevronRight
          aria-hidden
          className="text-muted-foreground h-4 w-4 flex-none"
        />
      )}
    </>
  );
  const row =
    "nx-touch:min-h-11 flex min-h-10 w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left";
  const main = open ? (
    <button
      type="button"
      data-work-task={task.state}
      onClick={open}
      aria-label={`Open the chat for ${task.title}`}
      className={cn(row, "hover:bg-secondary")}
    >
      {body}
    </button>
  ) : (
    <div data-work-task={task.state} className={row}>
      {body}
    </div>
  );
  if (!task.worktree) return main;
  return (
    <div className="flex min-w-0 flex-col">
      {main}
      <div className="flex min-w-0 items-center gap-2 pr-2 pl-[38px]">
        <span className="min-w-0 flex-1">
          <BranchLine branch={task.worktree.branch} />
        </span>
        {changes && (
          <Btn tone="quiet" onClick={changes} className="flex-none px-2">
            Open changes
          </Btn>
        )}
      </div>
    </div>
  );
}

/**
 * Where a waiting worker can be answered: in this tab when its chat is
 * one of the tab's own (this server's worker on this server's page, or a
 * linked machine's worker with the tab on that machine), as the chat's own
 * prompt card does; else only in its chat, named by where it runs
 */
function useAnswerHere() {
  const tab = useTabMachineId();
  const { data } = useSessionsQuery();
  return (task: PlanTask): Session | null => {
    if (!task.worker) return null;
    if ((task.machine ?? null) !== (tab ?? null)) return null;
    return data?.sessions.find((x) => x.id === task.worker!.sessionId) ?? null;
  };
}

/**
 * A worker waiting for the owner: what it wants, and its answers through
 * the same card (and route) as Needs you, or its chat
 */
function NeedsCard({
  task,
  where,
  open,
  session,
  elsewhere,
  pollMs,
}: {
  task: PlanTask;
  where: string;
  open: (() => void) | null;
  /** Its chat, when it can be answered here */
  session: Session | null;
  /** Where it is answered instead, when not here */
  elsewhere: string | null;
  pollMs?: number;
}) {
  // Claude's question screen (AskUserQuestion, one or several questions):
  // the chat's own question card, which answers through POST /ask
  const { context } = useReplyContextState(session?.id, !!session);
  const questions =
    session &&
    context?.kind === "ask" &&
    context.toolName === "AskUserQuestion" &&
    context.questions?.length
      ? context.questions
      : null;
  return (
    <div
      data-work-needs={task.id}
      className="bg-card border-border flex flex-col gap-2 rounded-xl border px-3.5 py-3"
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <StateMark state="needs_you" />
        <div className="min-w-0 flex-1">
          <p className="text-[14px] font-semibold [overflow-wrap:anywhere]">
            {task.title}
          </p>
          <p className="text-muted-foreground text-[12px]">
            {where}
            {task.stateAt ? ` · ${ago(task.stateAt)}` : ""}
          </p>
          {task.worktree && <BranchLine branch={task.worktree.branch} />}
          {/* Answered here, the card below says what it asks */}
          {task.line && !session && (
            <p className="mt-1 text-[13px] [overflow-wrap:anywhere]">
              {task.line}
            </p>
          )}
        </div>
      </div>
      {session && questions && (
        <div data-work-question={task.id} className="-mx-1 min-w-0">
          <QuestionCard
            sessionId={session.id}
            questions={questions}
            maxHeight={480}
            via="work"
          />
        </div>
      )}
      {session && !questions && (
        <div data-work-answer={task.id}>
          <AskCard
            session={session}
            title={task.title}
            pollMs={pollMs}
            detail
            bare
            strict
            noOpen
            via="work"
            onOpen={open ?? (() => {})}
          />
        </div>
      )}
      {!session && elsewhere && (
        <p className="text-muted-foreground text-[12px]">
          Answer it in its chat on {elsewhere}.
        </p>
      )}
      {open && (
        <div className="flex">
          <Btn onClick={open}>Open chat</Btn>
        </div>
      )}
    </div>
  );
}

/** A file's icon by how it is shown */
function FileMark({ file }: { file: DeliveredFile }) {
  const Icon =
    file.show === "image"
      ? ImageIcon
      : file.show === "text"
        ? FileText
        : FileIcon;
  return (
    <Icon aria-hidden className="text-muted-foreground h-4 w-4 flex-none" />
  );
}

/** "Report.pdf · 48.2 MB", or that its copy went */
function fileLine(file: DeliveredFile): string {
  return file.gone
    ? `${file.name} · removed after 14 days`
    : `${file.name} · ${sizeText(file.size)}`;
}

/**
 * Opens one delivered file's version: a picture in the image viewer, text
 * under it, anything else downloads
 */
function useFileOpen(planId: string) {
  const [picture, setPicture] = useState<{
    url: string;
    name: string;
    size: number;
  } | null>(null);
  const [text, setText] = useState<{ id: string; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(
    () => () => {
      if (picture) URL.revokeObjectURL(picture.url);
    },
    [picture]
  );
  const download = async (id: string) => {
    setBusy(id);
    try {
      await downloadDelivered(planId, id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "It didn't download.");
    } finally {
      setBusy(null);
    }
  };
  const open = async (id: string, file: DeliveredFile) => {
    if (file.gone) return;
    if (file.show === "other") return download(id);
    if (file.show === "text" && text?.id === id) return setText(null);
    setBusy(id);
    try {
      const blob = await deliveredFile(planId, id);
      if (file.show === "image") {
        if (!blob.type.startsWith("image/")) throw new Error("Not a picture");
        setPicture({
          url: URL.createObjectURL(blob),
          name: file.name,
          size: file.size,
        });
      } else setText({ id, text: await blob.text() });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "It didn't open.");
    } finally {
      setBusy(null);
    }
  };
  const viewer = picture && (
    <ImageViewer
      path={picture.name}
      src={picture.url}
      name={picture.name}
      size={picture.size}
      onClose={() => setPicture(null)}
    />
  );
  return { open, download, text, busy, viewer };
}

/** A page's link, a note's text or a file, one version */
function VersionLine({
  label,
  version,
  files,
}: {
  label: string;
  version: DeliveredVersion;
  files: ReturnType<typeof useFileOpen>;
}) {
  const { url, note, file } = version;
  const line =
    "nx-touch:min-h-11 hover:bg-secondary flex min-h-9 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left text-[13px] pointer-coarse:min-h-11";
  if (url)
    return (
      <a href={url} target="_blank" rel="noopener noreferrer" className={line}>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <ExternalLink
          aria-hidden
          className="text-muted-foreground h-3.5 w-3.5 flex-none"
        />
      </a>
    );
  if (file)
    return (
      <div className="flex min-w-0 flex-col">
        <button
          type="button"
          disabled={file.gone || files.busy === version.id}
          onClick={() => void files.open(version.id, file)}
          className={cn(line, "disabled:opacity-60")}
        >
          <span className="min-w-0 flex-1 truncate">
            {label} · {fileLine(file)}
          </span>
        </button>
        {files.text?.id === version.id && <TextBox text={files.text.text} />}
      </div>
    );
  return (
    <div className="px-2 py-1 text-[13px]">
      <p className="text-muted-foreground text-[12px]">{label}</p>
      {note && (
        <p className="[overflow-wrap:anywhere] whitespace-pre-wrap">{note}</p>
      )}
    </div>
  );
}

/** A delivered text file, in place: scrolls, never wider than the panel */
function TextBox({ text }: { text: string }) {
  return (
    <pre
      data-work-text=""
      className="bg-secondary text-foreground/90 mx-2 mb-1 max-h-72 overflow-auto rounded-lg px-2.5 py-2 text-[12px] [overflow-wrap:anywhere] whitespace-pre-wrap"
    >
      {text}
    </pre>
  );
}

/**
 * One delivered item: a page opens in a new tab, a note opens in place, a
 * file shows (a picture or text) or downloads. Earlier versions and Remove
 * (the owner's, for what a worker sent) sit under it
 */
function DeliveredRow({
  item,
  task,
  onRemove,
  files,
}: {
  item: Delivered;
  task?: PlanTask;
  onRemove: ((itemId: string) => Promise<void>) | null;
  files: ReturnType<typeof useFileOpen>;
}) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const from = task ? `From ${task.title}` : "From a worker";
  const file = item.file;
  const meta = [file ? fileLine(file) : null, from, ago(item.updatedAt)]
    .filter(Boolean)
    .join(" · ");
  const page = !!item.url;
  const head = (
    <>
      {file ? (
        <FileMark file={file} />
      ) : page ? null : (
        <FileText
          aria-hidden
          className="text-muted-foreground h-4 w-4 flex-none"
        />
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[14px]">
          {item.title}{" "}
          <span className="text-muted-foreground font-normal">
            v{item.versions}
          </span>
        </span>
        <span className="text-muted-foreground truncate text-[12px]">
          {meta}
        </span>
      </span>
      {page ? (
        <ExternalLink
          aria-hidden
          className="text-muted-foreground h-4 w-4 flex-none"
        />
      ) : file ? (
        file.show === "other" && !file.gone ? (
          <Download
            aria-hidden
            className="text-muted-foreground h-4 w-4 flex-none"
          />
        ) : null
      ) : (
        <ChevronRight
          aria-hidden
          className={cn(
            "text-muted-foreground h-4 w-4 flex-none transition-transform",
            open && "rotate-90"
          )}
        />
      )}
    </>
  );
  const row =
    "nx-touch:min-h-11 hover:bg-secondary flex min-h-10 w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left pointer-coarse:min-h-11 disabled:opacity-60";
  const more =
    item.earlier.length > 0 ||
    !!onRemove ||
    (!!file && file.show !== "other" && !file.gone);
  return (
    <div data-work-delivered={item.kind} className="flex min-w-0 flex-col">
      {page ? (
        <a
          href={item.url!}
          target="_blank"
          rel="noopener noreferrer"
          className={row}
        >
          {head}
        </a>
      ) : file && item.itemId ? (
        <button
          type="button"
          disabled={file.gone || files.busy === item.itemId}
          aria-label={
            file.show === "other"
              ? `Download ${file.name}`
              : `Open ${file.name}`
          }
          onClick={() => void files.open(item.itemId!, file)}
          className={row}
        >
          {head}
        </button>
      ) : (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className={row}
        >
          {head}
        </button>
      )}
      {!page && !file && open && item.note && (
        <p className="text-foreground/90 px-2 pb-1 text-[13px] [overflow-wrap:anywhere] whitespace-pre-wrap">
          {item.note}
        </p>
      )}
      {file && item.itemId && files.text?.id === item.itemId && (
        <TextBox text={files.text.text} />
      )}
      {more && (
        <div className="flex flex-wrap items-center gap-1 pl-2">
          {file && item.itemId && file.show !== "other" && !file.gone && (
            <Btn
              tone="quiet"
              disabled={files.busy === item.itemId}
              onClick={() => void files.download(item.itemId!)}
            >
              Download
            </Btn>
          )}
          {item.earlier.length > 0 && (
            <Btn tone="quiet" onClick={() => setOpen((v) => !v)}>
              {open
                ? "Hide earlier versions"
                : item.earlier.length === 1
                  ? "1 earlier version"
                  : `${item.earlier.length} earlier versions`}
            </Btn>
          )}
          {onRemove && item.itemId && !confirm && (
            <Btn tone="quiet" onClick={() => setConfirm(true)}>
              Remove
            </Btn>
          )}
          {onRemove && item.itemId && confirm && (
            <>
              <Btn
                tone="primary"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  void onRemove(item.itemId!).finally(() => {
                    setBusy(false);
                    setConfirm(false);
                  });
                }}
              >
                {item.versions > 1
                  ? `Remove all ${item.versions} versions`
                  : "Remove it"}
              </Btn>
              <Btn tone="quiet" onClick={() => setConfirm(false)}>
                Cancel
              </Btn>
            </>
          )}
        </div>
      )}
      {open && item.earlier.length > 0 && (
        <div className="flex min-w-0 flex-col gap-0.5 pl-4">
          {item.earlier.map((v: DeliveredVersion) => (
            <VersionLine
              key={v.id}
              label={`v${v.version} · ${ago(v.createdAt)}`}
              version={v}
              files={files}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** "14:09" today, else "Tue 14:09" */
function clock(at: number): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString()
    ? time
    : `${d.toLocaleDateString([], { weekday: "short" })} ${time}`;
}

/**
 * The last day's answers from this panel, collapsed: what was chosen, for
 * which question and task, and when
 */
function AnsweredGroup({
  answered,
  titleOf,
}: {
  answered: Answered[];
  titleOf: (taskId: string) => string;
}) {
  const [open, setOpen] = useState(false);
  if (answered.length === 0) return null;
  return (
    <div data-work-answered={answered.length} className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="nx-touch:min-h-11 hover:bg-secondary text-muted-foreground flex min-h-9 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left text-[12px] font-semibold pointer-coarse:min-h-11"
      >
        <span className="flex-1">Answered · {answered.length}</span>
        <ChevronRight
          aria-hidden
          className={cn(
            "h-4 w-4 flex-none transition-transform",
            open && "rotate-90"
          )}
        />
      </button>
      {open &&
        answered.map((a) => (
          <div
            key={a.id}
            data-work-answer-row=""
            className="flex min-w-0 flex-col px-2 py-1.5"
          >
            <p className="min-w-0 truncate text-[13px]" title={a.question}>
              <span className="font-medium">{a.choice}</span>{" "}
              <span className="text-muted-foreground">{a.question}</span>
            </p>
            <p className="text-muted-foreground truncate text-[12px]">
              {titleOf(a.taskId)} · {clock(a.at)}
            </p>
          </div>
        ))}
    </div>
  );
}

/**
 * Worktrees kept after this chat's plans were deleted, because they held
 * work: each with Remove, the owner's alone
 */
function KeptWorktrees({ sessionId }: { sessionId: string }) {
  const { data } = useKeptWorktrees(sessionId);
  const remove = useRemoveWorktree();
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const list = data?.worktrees ?? [];
  if (list.length === 0) return null;
  return (
    <section data-work-kept="" className="flex min-w-0 flex-col gap-0.5">
      <GroupHead label="Kept worktrees" count={list.length} />
      <p className="text-muted-foreground px-2 text-[12px]">
        Their plans were deleted, but these held work, so they stay until you
        remove them.
      </p>
      {list.map((w: KeptWorktree) => (
        <div key={w.id} className="flex min-w-0 flex-col px-2 py-1.5">
          <BranchLine branch={w.branch} />
          <p className="text-muted-foreground truncate text-[12px]">
            {[w.taskTitle, w.why].filter(Boolean).join(" · ")}
          </p>
          {confirm === w.id ? (
            <div className="mt-1 flex flex-col gap-1">
              <p className="text-muted-foreground text-[12px]">
                Its folder goes, with any changes that aren&apos;t committed.
                Its branch stays if it has commits.
              </p>
              <div className="flex flex-wrap gap-1">
                <Btn
                  tone="primary"
                  disabled={busy}
                  onClick={() => {
                    setBusy(true);
                    void remove(w.id)
                      .then((line) => {
                        if (line) toast.error(line);
                      })
                      .finally(() => {
                        setBusy(false);
                        setConfirm(null);
                      });
                  }}
                >
                  Remove the folder
                </Btn>
                <Btn tone="quiet" onClick={() => setConfirm(null)}>
                  Cancel
                </Btn>
              </div>
            </div>
          ) : (
            <div className="mt-0.5 flex">
              <Btn tone="quiet" onClick={() => setConfirm(w.id)}>
                Remove
              </Btn>
            </div>
          )}
        </div>
      ))}
    </section>
  );
}

/** The Delivered group's way to the Library, filtered to this plan */
function LibraryLink({ planId }: { planId: string }) {
  return (
    <button
      type="button"
      data-work-library={planId}
      onClick={() => openPage({ kind: "library", planId })}
      className="text-muted-foreground hover:bg-secondary nx-touch:min-h-11 inline-flex min-h-8 items-center gap-1.5 self-start rounded-lg px-2 text-[12px] font-medium pointer-coarse:min-h-11"
    >
      <Library aria-hidden className="h-3.5 w-3.5" />
      All its files in the Library
    </button>
  );
}

function Empty({ title, line }: { title: string; line?: string }) {
  return (
    <div className="flex flex-col items-center gap-1 px-4 py-8 text-center">
      <Layers aria-hidden className="text-muted-foreground mb-1 h-6 w-6" />
      <p className="text-[15px] font-medium">{title}</p>
      {line && <p className="text-muted-foreground text-[13px]">{line}</p>}
    </div>
  );
}

/** "Both slots are waiting on you." when every slot waits on the owner */
function allWaitingLine(slots: number): string {
  if (slots === 1) return "The slot is waiting on you.";
  if (slots === 2) return "Both slots are waiting on you.";
  return "Every slot is waiting on you.";
}

function planStatus(plan: Plan): string | null {
  if (plan.state === "done") return "Done. Every task is done.";
  if (plan.state === "stopped")
    return plan.why ? `Stopped: ${plan.why}.` : "Stopped.";
  if (plan.paused)
    return "Paused. Workers already started keep going; nothing new starts.";
  return null;
}

/**
 * A coordinator's Work (Labs' Coordinator chats): its plan grouped Needs
 * you, Working, Queued and Done, the slots, Pause all, and what its
 * workers delivered. Every waiting question links to its worker's chat,
 * where the owner answers it: no one else can. The dock's tab (desktop
 * and the Mac app), the open Duo's right page, and a page on the phone and
 * the closed Duo. planId: that plan's board (the Library's "Open board"),
 * else the chat's running or newest plan
 */
export function WorkPanel({
  session,
  variant,
  onClose,
  planId,
}: {
  session: Session;
  variant: WorkPanelVariant;
  onClose?: () => void;
  planId?: string;
}) {
  const layout = useRunsLayout();
  const { isTouch } = useViewport();
  const latest = usePlanOf(session.id);
  const asked = usePlanById(planId);
  // The plan asked for, only when it is this chat's
  const summary = planId
    ? asked && asked.sessionId === session.id
      ? asked
      : null
    : latest;
  const { data, error } = usePlan(summary?.id ?? null);
  const act = usePlanAct();
  const removeDelivered = useRemoveDelivered();
  const openWorker = useOpenWorker();
  const openChanges = useOpenChanges();
  const answerHere = useAnswerHere();
  const files = useFileOpen(summary?.id ?? "");
  const { data: machines } = useMachines();
  const tab = useTabMachineId();
  const [busy, setBusy] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const page = variant === "page";
  const plan = data?.plan ?? summary;

  const machineName = (id: string | null) =>
    id
      ? (machines?.machines.find((m) => m.id === id)?.name ?? "A machine")
      : serverNameOr(machines?.serverName, "This server");
  const where = (t: PlanTask) =>
    [machineName(t.machine), t.worker?.name].filter(Boolean).join(" · ");

  const run = async (body: Record<string, unknown>) => {
    if (!plan) return;
    setBusy(true);
    try {
      const line = await act(plan.id, body);
      if (line) toast.error(line);
    } finally {
      setBusy(false);
    }
  };

  const back = page && layout.listBack && (
    <button
      type="button"
      onClick={() => runNav("back")}
      aria-label="Back"
      className="text-muted-foreground active:bg-accent -ml-2 flex h-11 w-11 flex-none items-center justify-center rounded-full"
    >
      <ChevronLeft className="h-5 w-5" />
    </button>
  );

  const header = (
    <header className="flex min-h-11 min-w-0 flex-none items-center gap-2">
      {back}
      <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold">
        Work
      </h2>
      {plan && (
        <span className="text-muted-foreground flex-none text-[12px]">
          {plan.slots} at a time
        </span>
      )}
      {onClose && (
        <PanelClose
          label="Work"
          onClose={onClose}
          className="nx-touch:h-[40px] nx-touch:w-[40px] pointer-coarse:h-[40px] pointer-coarse:w-[40px]"
        />
      )}
    </header>
  );

  let body: ReactNode;
  if (!plan && error)
    body = <Empty title="Work isn't available" line={error.message} />;
  else if (!plan)
    body = (
      <Empty
        title="No plan yet"
        line="When this chat plans work, its tasks and their worker chats show here."
      />
    );
  else {
    const counts = countTasks(plan.tasks);
    const byState = (s: TaskState) => plan.tasks.filter((t) => t.state === s);
    const needs = byState("needs_you");
    const working = byState("working");
    const queued = byState("queued");
    const done = byState("done");
    const stopped = byState("stopped");
    const titleOf = (id: string) =>
      plan.tasks.find((t) => t.id === id)?.title ?? "another task";
    const queuedMeta = (t: PlanTask) => {
      const waits = t.dependsOn.filter(
        (id) => plan.tasks.find((x) => x.id === id)?.state !== "done"
      );
      const after =
        waits.length === 0
          ? null
          : waits.length === 1
            ? `after ${titleOf(waits[0])}`
            : `after ${waits.length} tasks`;
      return [machineName(t.machine), after].filter(Boolean).join(" · ");
    };
    const inFlight = [...needs, ...working].sort(
      (a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0)
    );
    const running = plan.state === "running";
    const status = planStatus(plan);
    const delivered = data?.delivered ?? [];
    const answered = data?.answered ?? [];

    body = (
      <>
        <div className="flex flex-col gap-0.5">
          <p
            data-work-plan={plan.state}
            className="text-[15px] font-semibold [overflow-wrap:anywhere]"
          >
            {plan.title}
          </p>
          <p className="text-muted-foreground text-[12px]">
            {sizeLine(plan)}
            {plan.tasks.length ? ` · ${countsLine(plan.tasks)}` : ""}
          </p>
          {status && (
            <p data-work-status="" className="text-nx-t2 text-[13px]">
              {status}
            </p>
          )}
        </div>

        {needs.length > 0 && (
          <section className="flex flex-col gap-2">
            <GroupHead label={GROUP_LABEL.needs_you} count={needs.length} />
            <p className="text-muted-foreground text-[12px]">
              Only you can answer. Workers and the coordinator can&apos;t.
            </p>
            {needs.map((t, i) => {
              const session = answerHere(t);
              return (
                <NeedsCard
                  key={t.id}
                  task={t}
                  where={where(t)}
                  open={openWorker(t)}
                  session={session}
                  elsewhere={
                    session || (t.machine ?? null) === (tab ?? null)
                      ? null
                      : machineName(t.machine)
                  }
                  // The first is read every 2 s, the rest less often: each
                  // read is a look at the worker's screen
                  pollMs={i === 0 ? undefined : PROMPT_POLL_SLOW_MS}
                />
              );
            })}
            <AnsweredGroup answered={answered} titleOf={titleOf} />
          </section>
        )}
        {needs.length === 0 && answered.length > 0 && (
          <section className="flex flex-col">
            <AnsweredGroup answered={answered} titleOf={titleOf} />
          </section>
        )}

        {(working.length > 0 || (needs.length > 0 && running)) && (
          <section className="flex flex-col gap-0.5">
            <GroupHead label={GROUP_LABEL.working} count={counts.working} />
            {working.length === 0 && needs.length >= plan.slots && running ? (
              <p className="text-muted-foreground px-2 py-1 text-[13px]">
                {allWaitingLine(plan.slots)}
              </p>
            ) : null}
            {working.map((t) => (
              <TaskRow
                key={t.id}
                task={t}
                meta={[where(t), t.line].filter(Boolean).join(" · ")}
                open={openWorker(t)}
              />
            ))}
          </section>
        )}

        {queued.length > 0 && (
          <section className="flex flex-col gap-0.5">
            <GroupHead label={GROUP_LABEL.queued} count={queued.length} />
            {queued.map((t) => (
              <TaskRow key={t.id} task={t} meta={queuedMeta(t)} open={null} />
            ))}
          </section>
        )}

        {done.length > 0 && (
          <section className="flex flex-col gap-0.5">
            <GroupHead label={GROUP_LABEL.done} count={done.length} />
            {done.map((t) => (
              <TaskRow
                key={t.id}
                task={t}
                meta={[where(t), t.result].filter(Boolean).join(" · ")}
                open={openWorker(t)}
                changes={openChanges(t)}
              />
            ))}
          </section>
        )}

        {stopped.length > 0 && (
          <section className="flex flex-col gap-0.5">
            <GroupHead label={GROUP_LABEL.stopped} count={stopped.length} />
            {stopped.map((t) => (
              <TaskRow
                key={t.id}
                task={t}
                meta={[machineName(t.machine), t.line]
                  .filter(Boolean)
                  .join(" · ")}
                open={openWorker(t)}
              />
            ))}
          </section>
        )}

        {running && (
          <section className="flex flex-col gap-1">
            <div className="mt-1 flex items-center gap-2">
              <h3 className="text-muted-foreground flex-1 text-[12px] font-semibold">
                Slots
              </h3>
              <Btn
                tone="quiet"
                label="One fewer at a time"
                disabled={busy || plan.slots <= SLOTS_MIN}
                onClick={() => void run({ slots: plan.slots - 1 })}
                className="px-2"
              >
                <Minus aria-hidden className="h-4 w-4" />
              </Btn>
              <Btn
                tone="quiet"
                label="One more at a time"
                disabled={busy || plan.slots >= SLOTS_MAX}
                onClick={() => void run({ slots: plan.slots + 1 })}
                className="px-2"
              >
                <Plus aria-hidden className="h-4 w-4" />
              </Btn>
            </div>
            {Array.from({ length: plan.slots }, (_, i) => {
              const t = inFlight[i];
              return (
                <p
                  key={i}
                  data-work-slot={i + 1}
                  className="flex min-w-0 gap-2 px-2 text-[13px]"
                >
                  <span className="text-muted-foreground flex-none">
                    Slot {i + 1}
                  </span>
                  <span className="min-w-0 truncate">
                    {t
                      ? `${t.worker?.name || t.title}, ${t.state === "needs_you" ? "waiting for you" : "working"}`
                      : "Free"}
                  </span>
                </p>
              );
            })}
            {inFlight.length > plan.slots && (
              <p className="text-muted-foreground px-2 text-[12px]">
                {inFlight.length - plan.slots} more still going from before
              </p>
            )}
            {queued.length > 0 && (
              <p className="text-muted-foreground px-2 text-[12px]">
                {plan.why && plan.why !== "Paused"
                  ? plan.why
                  : "The next task starts when a slot frees up."}
              </p>
            )}
          </section>
        )}

        {delivered.length > 0 && (
          <section className="flex flex-col gap-0.5">
            <GroupHead label="Delivered" count={delivered.length} />
            {delivered.some((d) => d.file) && <LibraryLink planId={plan.id} />}
            {delivered.map((d) => (
              <DeliveredRow
                key={d.key}
                item={d}
                task={plan.tasks.find((t) => t.id === d.taskId)}
                files={files}
                onRemove={
                  d.itemId
                    ? async (itemId) => {
                        const line = await removeDelivered(plan.id, itemId);
                        if (line) toast.error(line);
                      }
                    : null
                }
              />
            ))}
          </section>
        )}

        {running && (
          <div className="mt-1 flex flex-wrap items-center gap-2">
            {plan.paused ? (
              <Btn
                tone="primary"
                disabled={busy}
                onClick={() => void run({ action: "resume" })}
              >
                <Play aria-hidden className="h-4 w-4" />
                Resume
              </Btn>
            ) : (
              <Btn
                disabled={busy}
                onClick={() => void run({ action: "pause" })}
              >
                <Pause aria-hidden className="h-4 w-4" />
                Pause all
              </Btn>
            )}
            {confirmStop ? (
              <>
                <Btn
                  tone="primary"
                  disabled={busy}
                  onClick={() => {
                    setConfirmStop(false);
                    void run({ action: "stop" });
                  }}
                >
                  Stop the plan
                </Btn>
                <Btn tone="quiet" onClick={() => setConfirmStop(false)}>
                  Cancel
                </Btn>
              </>
            ) : (
              <Btn tone="quiet" onClick={() => setConfirmStop(true)}>
                <Square aria-hidden className="h-3.5 w-3.5" />
                Stop
              </Btn>
            )}
          </div>
        )}
        {running && confirmStop && (
          <p className="text-muted-foreground text-[12px]">
            Nothing new starts. Workers already started keep their chats.
          </p>
        )}
      </>
    );
  }

  return (
    <div
      data-work-panel={variant}
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-x-hidden overflow-y-auto",
        page
          ? cn(
              isTouch
                ? "pb-[calc(0.5rem+env(safe-area-inset-bottom))]"
                : "pb-[calc(0.75rem+env(safe-area-inset-bottom))]",
              pagePad(layout.mode)
            )
          : variant === "beside"
            ? "pt-3 pr-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pl-6"
            : "px-3.5 pt-2.5 pb-3"
      )}
    >
      {header}
      {body}
      <KeptWorktrees sessionId={session.id} />
      {files.viewer}
    </div>
  );
}
