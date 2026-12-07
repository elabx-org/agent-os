"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import {
  ChevronDown,
  ChevronLeft,
  CirclePlay,
  Code,
  Database,
  Download,
  File as FileIcon,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  Library,
  RotateCw,
  Search,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { ImageViewer } from "@/components/ImageViewer";
import { pagePad, useRunsLayout } from "@/components/Runs/layout";
import type { PageProps } from "@/components/WorkspacePage/pages";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { keptImage } from "@/data/commands";
import {
  deliveredFile,
  downloadDelivered,
  useCoordinatorOn,
  useLibrary,
} from "@/data/coordinator";
import { useTabMachineId } from "@/data/machines";
import { useSessionsQuery } from "@/data/sessions/queries";
import { useViewport } from "@/hooks/useViewport";
import { requestOpenSession } from "@/lib/bg-send";
import { sizeText } from "@/lib/commands/keep";
import {
  KIND_LABEL,
  LIBRARY_KINDS,
  extOf,
  filterLibrary,
  libraryCountLine,
  type LibraryItem,
  type LibraryKind,
  type LibraryPlan,
  type LibrarySort,
} from "@/lib/coordinator/library";
import type { Session } from "@/lib/db";
import { getLanguageFromExtension } from "@/lib/file-utils";
import { registerPageBack, runNav } from "@/lib/nav-actions";
import { cn } from "@/lib/utils";
import { fileOpenActions } from "@/stores/fileOpen";
import { closePage, openPage } from "@/stores/workspacePage";

// The Files view's own viewer (CodeMirror), read-only; loaded once a text
// file is opened
const FileEditor = dynamic(
  () =>
    import("@/components/FileExplorer/FileEditor").then((m) => m.FileEditor),
  { ssr: false }
);

const noop = () => {};

/** "now", "6m ago", "2h ago", "3d ago" */
function ago(at: number): string {
  const m = Math.max(0, Math.round((Date.now() - at) / 60_000));
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}

const KIND_ICON: Record<LibraryKind, typeof FileIcon> = {
  document: FileText,
  picture: ImageIcon,
  code: Code,
  data: Database,
  other: FileIcon,
  run: CirclePlay,
};

/** "Check every pose · Worker 1", who delivered it */
function whoLine(item: LibraryItem): string {
  // A worker is usually named after its task: say it once
  const worker = item.workerName === item.taskTitle ? null : item.workerName;
  return [item.taskTitle, worker].filter(Boolean).join(" · ");
}

/** A small button: 44 points tall on touch */
function Btn({
  children,
  onClick,
  tone = "plain",
  disabled,
  data,
}: {
  children: ReactNode;
  onClick: () => void;
  tone?: "plain" | "primary" | "quiet";
  disabled?: boolean;
  data?: Record<string, string>;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      {...data}
      className={cn(
        "nx-touch:min-h-11 inline-flex min-h-8 max-w-full min-w-0 items-center justify-center gap-1.5 rounded-lg px-3 text-[13px] font-medium disabled:opacity-50 pointer-coarse:min-h-11",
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

/** A filter as a button with its menu: "Plan: All plans" */
function Pick<T extends string>({
  label,
  value,
  options,
  onChange,
  name,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  name: string;
}) {
  const shown = options.find((o) => o.value === value)?.label ?? "";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-library-pick={name}
          aria-label={`${label}: ${shown}`}
          className="bg-secondary text-foreground hover:bg-secondary/80 nx-touch:h-11 inline-flex h-8 max-w-full min-w-0 items-center gap-1 rounded-full px-3 text-[13px] font-medium pointer-coarse:h-11"
        >
          <span className="text-muted-foreground flex-none">{label}</span>
          <span className="min-w-0 truncate">{shown}</span>
          <ChevronDown aria-hidden className="h-3.5 w-3.5 flex-none" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-w-[min(20rem,90vw)]">
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(v) => onChange(v as T)}
        >
          {options.map((o) => (
            <DropdownMenuRadioItem
              key={o.value}
              value={o.value}
              data-library-option={o.value}
            >
              <span className="min-w-0 truncate">{o.label}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Empty({
  title,
  line,
  action,
  state,
}: {
  title: string;
  line?: string;
  action?: ReactNode;
  state: string;
}) {
  return (
    <div
      data-library-state={state}
      className="flex flex-col items-center gap-1 px-4 py-10 text-center"
    >
      <Library aria-hidden className="text-muted-foreground mb-1 h-6 w-6" />
      <p className="text-[15px] font-medium">{title}</p>
      {line && (
        <p className="text-muted-foreground max-w-sm text-[13px]">{line}</p>
      )}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

/** Opens a plan's board: the coordinator's Work, on that plan */
function openBoard(plan: Pick<LibraryPlan, "id" | "sessionId">) {
  openPage({ kind: "work", sessionId: plan.sessionId, planId: plan.id });
}

/**
 * Where a delivered file is in its worker's folder, to open in Files: only
 * for a worker on this server whose chat is here, with the tab here
 */
function useFilesTarget() {
  const tab = useTabMachineId();
  const { data } = useSessionsQuery();
  return (item: LibraryItem): { session: Session; path: string } | null => {
    if (item.source !== "delivered" || !item.here || tab) return null;
    const s = data?.sessions.find((x) => x.id === item.workerSessionId);
    if (!s || s.moved_to || !s.working_directory) return null;
    // The path is relative to its folder, never out of it (the server
    // proved it so when it was delivered)
    if (item.path.startsWith("/") || item.path.split("/").includes(".."))
      return null;
    return {
      session: s,
      path: `${s.working_directory.replace(/\/+$/, "")}/${item.path}`,
    };
  };
}

type Preview =
  | { state: "loading" }
  | { state: "text"; text: string }
  | { state: "image"; url: string }
  | { state: "none" }
  | { state: "error"; line: string };

/** One file's preview: text or a picture, through the guarded routes */
function usePreview(item: LibraryItem | null): Preview | null {
  const [preview, setPreview] = useState<Preview | null>(null);
  useEffect(() => {
    if (!item) {
      setPreview(null);
      return;
    }
    if (item.gone || item.show === "other") {
      setPreview({ state: "none" });
      return;
    }
    let gone = false;
    let url: string | null = null;
    setPreview({ state: "loading" });
    (async () => {
      try {
        const blob =
          item.source === "run"
            ? await keptImage(item.runId!, item.n!)
            : await deliveredFile(item.planId, item.itemId!);
        if (gone) return;
        if (item.show === "image") {
          if (!blob.type.startsWith("image/"))
            throw new Error("This picture can't be shown here.");
          url = URL.createObjectURL(blob);
          setPreview({ state: "image", url });
        } else setPreview({ state: "text", text: await blob.text() });
      } catch (e) {
        if (!gone)
          setPreview({
            state: "error",
            line:
              e instanceof Error ? e.message : "This file couldn't be read.",
          });
      }
    })();
    return () => {
      gone = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [item]);
  return preview;
}

/** One file, read-only: its preview and where to go from it */
function ItemPreview({
  item,
  plan,
  onBack,
}: {
  item: LibraryItem;
  plan: LibraryPlan | undefined;
  onBack: () => void;
}) {
  const preview = usePreview(item);
  const filesTarget = useFilesTarget()(item);
  const [full, setFull] = useState(false);
  const [busy, setBusy] = useState(false);

  const download = async () => {
    if (!item.itemId) return;
    setBusy(true);
    try {
      await downloadDelivered(item.planId, item.itemId);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "It didn't download.");
    } finally {
      setBusy(false);
    }
  };
  const openInFiles = () => {
    if (!filesTarget) return;
    closePage();
    requestOpenSession(filesTarget.session);
    // Once its pane is the focused one
    window.setTimeout(
      () => fileOpenActions.requestOpen(filesTarget.path, 0),
      400
    );
  };

  const facts = [
    KIND_LABEL[item.kind],
    item.gone ? "removed after 14 days" : sizeText(item.size),
    ago(item.at),
    item.versions > 1 ? `version ${item.versions}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  let body: ReactNode;
  if (!preview || preview.state === "loading")
    body = (
      <p className="text-muted-foreground px-1 py-4 text-[13px]">Reading…</p>
    );
  else if (preview.state === "error")
    body = (
      <p className="text-muted-foreground px-1 py-4 text-[13px]">
        {preview.line}
      </p>
    );
  else if (preview.state === "image")
    body = (
      <button
        type="button"
        aria-label={`Show ${item.name} full screen`}
        onClick={() => setFull(true)}
        className="bg-secondary flex min-w-0 justify-center overflow-hidden rounded-xl p-3"
      >
        {/* A blob: URL of the picture, read with the owner's proof */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={preview.url}
          alt={item.name}
          className="max-h-[60vh] max-w-full rounded-md object-contain"
        />
      </button>
    );
  else if (preview.state === "text")
    body = (
      <div
        data-library-text=""
        className="border-nx-ln flex h-[60vh] min-h-48 min-w-0 flex-col overflow-hidden rounded-xl border"
      >
        <FileEditor
          content={preview.text}
          language={getLanguageFromExtension(extOf(item.name))}
          isBinary={false}
          readOnly
          onChange={noop}
        />
      </div>
    );
  else
    body = (
      <p className="text-muted-foreground px-1 py-4 text-[13px]">
        {item.gone
          ? item.source === "run"
            ? "This run's kept files were removed."
            : "This file's copy was removed after 14 days."
          : item.source === "run"
            ? "This file can't be shown here. Open the run to download it."
            : filesTarget
              ? "This file can't be shown here. Open it in Files, or download it."
              : "This file can't be shown here. Download it to open it."}
      </p>
    );

  return (
    <div
      data-library-preview={item.source}
      className="flex min-w-0 flex-col gap-3"
    >
      <div className="flex min-h-11 min-w-0 items-center gap-1">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to the Library"
          data-library-back=""
          className="text-muted-foreground active:bg-accent hover:bg-secondary -ml-2 flex h-11 w-11 flex-none items-center justify-center rounded-full"
        >
          <ChevronLeft aria-hidden className="h-5 w-5" />
        </button>
        <h3
          className="min-w-0 flex-1 truncate font-mono text-[14px] font-semibold"
          title={item.name}
        >
          {item.name}
        </h3>
      </div>
      <div className="flex min-w-0 flex-col gap-0.5 text-[13px]">
        <p className="[overflow-wrap:anywhere]">
          <span className="text-muted-foreground">Plan </span>
          {item.planTitle}
        </p>
        {whoLine(item) && (
          <p className="[overflow-wrap:anywhere]">
            <span className="text-muted-foreground">From </span>
            {whoLine(item)}
          </p>
        )}
        {item.runTitle && (
          <p className="[overflow-wrap:anywhere]">
            <span className="text-muted-foreground">Run </span>
            {item.runTitle}
          </p>
        )}
        <p className="text-muted-foreground">{facts}</p>
        {item.path && item.path !== item.name && (
          <p
            className="text-muted-foreground font-mono text-[12px] [overflow-wrap:anywhere]"
            title={item.path}
          >
            {item.path}
          </p>
        )}
      </div>
      <div className="flex min-w-0 flex-wrap gap-2">
        {plan && (
          <Btn
            data={{ "data-library-open-plan": plan.id }}
            onClick={() => openBoard(plan)}
          >
            <Layers aria-hidden className="h-4 w-4" />
            Open its plan
          </Btn>
        )}
        {item.source === "run" && item.runId && (
          <Btn
            data={{ "data-library-open-run": item.runId }}
            onClick={() => openPage({ kind: "runs", runId: item.runId! })}
          >
            <CirclePlay aria-hidden className="h-4 w-4" />
            Open the run
          </Btn>
        )}
        {filesTarget && (
          <Btn data={{ "data-library-open-files": "" }} onClick={openInFiles}>
            <FolderOpen aria-hidden className="h-4 w-4" />
            Open in Files
          </Btn>
        )}
        {item.source === "delivered" && !item.gone && (
          <Btn
            tone="quiet"
            disabled={busy}
            data={{ "data-library-download": "" }}
            onClick={() => void download()}
          >
            <Download aria-hidden className="h-4 w-4" />
            Download
          </Btn>
        )}
      </div>
      {body}
      {full && preview?.state === "image" && (
        <ImageViewer
          path={item.name}
          src={preview.url}
          name={item.name}
          size={item.size}
          onClose={() => setFull(false)}
        />
      )}
    </div>
  );
}

/** One row: its kind, name, where it came from and when */
function Row({ item, onOpen }: { item: LibraryItem; onOpen: () => void }) {
  const Icon = KIND_ICON[item.kind];
  const meta = [
    item.planTitle,
    whoLine(item),
    ago(item.at),
    item.gone ? "removed" : sizeText(item.size),
    KIND_LABEL[item.kind],
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <button
      type="button"
      onClick={onOpen}
      data-library-item={item.kind}
      data-library-source={item.source}
      data-library-key={item.key}
      aria-label={`${item.name}, ${meta}`}
      className={cn(
        "nx-touch:min-h-14 hover:bg-secondary flex min-h-12 w-full min-w-0 items-center gap-3 rounded-lg px-2 py-2 text-left pointer-coarse:min-h-14",
        item.gone && "opacity-60"
      )}
    >
      <span className="bg-secondary grid h-8 w-8 flex-none place-items-center rounded-lg">
        <Icon aria-hidden className="text-muted-foreground h-4 w-4" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-mono text-[13px]">{item.name}</span>
        <span className="text-muted-foreground truncate text-[12px]">
          {meta}
        </span>
      </span>
    </button>
  );
}

type KindPick = LibraryKind | "all";

/**
 * Labs' Coordinator chats: the Library, every file the plans' workers
 * delivered and what their runs kept, newest first, across plans. Search
 * by name, a plan and a kind to filter by, by date or by name; a file
 * opens read-only. A page in every layout
 */
export function LibraryPage({ page }: PageProps<"library">) {
  const on = useCoordinatorOn();
  if (!on)
    return (
      <p className="text-muted-foreground px-5 pt-5 text-[15px]">
        The Library is part of Coordinator chats. Turn them on in Settings,
        Labs.
      </p>
    );
  return <LibraryOn planId={page.planId} />;
}

function LibraryOn({ planId }: { planId?: string }) {
  const layout = useRunsLayout();
  const { isTouch } = useViewport();
  const { data, error, isPending, refetch, isFetching } = useLibrary();
  const [q, setQ] = useState("");
  const [plan, setPlan] = useState<string>(planId ?? "all");
  const [kind, setKind] = useState<KindPick>("all");
  const [sort, setSort] = useState<LibrarySort>("date");
  // The file open, as it was when tapped: a later read doesn't reload it
  const [open, setOpen] = useState<LibraryItem | null>(null);

  // Another plan asked for while the page is open
  useEffect(() => setPlan(planId ?? "all"), [planId]);

  const items = useMemo(() => data?.items ?? [], [data]);
  const plans = useMemo(() => data?.plans ?? [], [data]);
  const shown = useMemo(
    () => filterLibrary(items, { q, plan, kind, sort }),
    [items, q, plan, kind, sort]
  );
  const planOf = (id: string) => plans.find((p) => p.id === id);
  const picked = plan !== "all" ? planOf(plan) : undefined;

  // The column's Back, and the system's, close the preview first
  useEffect(() => {
    if (!open) return;
    return registerPageBack("Back to the Library", () => setOpen(null));
  }, [open]);

  const filtered = q.trim() !== "" || plan !== "all" || kind !== "all";
  const clear = () => {
    setQ("");
    setPlan("all");
    setKind("all");
  };

  const back = layout.listBack && (
    <button
      type="button"
      onClick={() => runNav("back")}
      aria-label="Back"
      className="text-muted-foreground active:bg-accent -ml-2 flex h-11 w-11 flex-none items-center justify-center rounded-full"
    >
      <ChevronLeft className="h-5 w-5" />
    </button>
  );

  const kinds = LIBRARY_KINDS.filter((k) => k !== "run" || data?.runs);

  let body: ReactNode;
  if (open)
    body = (
      <ItemPreview
        key={open.key}
        item={open}
        plan={planOf(open.planId)}
        onBack={() => setOpen(null)}
      />
    );
  else if (isPending)
    body = (
      <p
        data-library-state="loading"
        className="text-muted-foreground px-1 py-6 text-[13px]"
      >
        Reading the Library…
      </p>
    );
  else if (error && !data)
    body = (
      <Empty
        state="error"
        title="The Library didn't load"
        line={error.message}
        action={
          <Btn onClick={() => void refetch()} disabled={isFetching}>
            <RotateCw aria-hidden className="h-4 w-4" />
            Try again
          </Btn>
        }
      />
    );
  else if (items.length === 0)
    body = (
      <Empty
        state="empty"
        title="Nothing delivered yet"
        line="When a plan's workers deliver files, they show here, newest first."
      />
    );
  else
    body = (
      <>
        <div className="flex min-w-0 flex-col gap-2">
          <label className="bg-secondary nx-touch:h-11 flex h-9 min-w-0 items-center gap-2 rounded-lg px-3 pointer-coarse:h-11">
            <Search
              aria-hidden
              className="text-muted-foreground h-4 w-4 flex-none"
            />
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search by name"
              aria-label="Search by name"
              data-library-search=""
              className="placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent text-[14px] outline-none"
            />
            {q && (
              <button
                type="button"
                aria-label="Clear the search"
                onClick={() => setQ("")}
                className="text-muted-foreground -mr-1 grid h-7 w-7 flex-none place-items-center rounded-full"
              >
                <X aria-hidden className="h-3.5 w-3.5" />
              </button>
            )}
          </label>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Pick
              name="plan"
              label="Plan"
              value={plan}
              onChange={setPlan}
              options={[
                { value: "all", label: "All plans" },
                ...plans.map((p) => ({ value: p.id, label: p.title })),
                // A plan asked for that has no files (yet)
                ...(plan !== "all" && !picked
                  ? [{ value: plan, label: "This plan" }]
                  : []),
              ]}
            />
            <Pick
              name="kind"
              label="Kind"
              value={kind}
              onChange={setKind}
              options={[
                { value: "all" as KindPick, label: "All kinds" },
                ...kinds.map((k) => ({
                  value: k as KindPick,
                  label: KIND_LABEL[k],
                })),
              ]}
            />
            <Pick
              name="sort"
              label="Sort"
              value={sort}
              onChange={setSort}
              options={[
                { value: "date" as LibrarySort, label: "Newest first" },
                { value: "name" as LibrarySort, label: "Name" },
              ]}
            />
          </div>
        </div>
        {picked && (
          <div
            data-library-plan={picked.id}
            className="bg-secondary flex min-w-0 flex-wrap items-center gap-2 rounded-xl px-3 py-2"
          >
            <span className="min-w-0 flex-1 text-[13px] [overflow-wrap:anywhere]">
              <span className="text-muted-foreground">Plan </span>
              {picked.title}
            </span>
            <Btn
              data={{ "data-library-open-board": picked.id }}
              onClick={() => openBoard(picked)}
            >
              <Layers aria-hidden className="h-4 w-4" />
              Open board
            </Btn>
          </div>
        )}
        {shown.length === 0 ? (
          <Empty
            state="no-match"
            title="No files match"
            line="Try another name, plan or kind."
            action={<Btn onClick={clear}>Clear the search and filters</Btn>}
          />
        ) : (
          <div
            data-library-list={shown.length}
            className="flex min-w-0 flex-col"
          >
            {filtered && (
              <p className="text-muted-foreground px-2 pb-1 text-[12px]">
                Showing {shown.length} of {items.length}
              </p>
            )}
            {shown.map((item) => (
              <Row key={item.key} item={item} onOpen={() => setOpen(item)} />
            ))}
          </div>
        )}
        {data && !data.runs && (
          <p className="text-muted-foreground px-2 text-[12px]">
            Turn on Runs in Settings, Labs, to see files the workers&apos; runs
            kept here too.
          </p>
        )}
      </>
    );

  return (
    <div
      data-library-page=""
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-x-hidden overflow-y-auto",
        isTouch
          ? "pb-[calc(0.5rem+env(safe-area-inset-bottom))]"
          : "pb-[calc(0.75rem+env(safe-area-inset-bottom))]",
        pagePad(layout.mode)
      )}
    >
      <header className="flex min-h-11 min-w-0 flex-none items-center gap-2">
        {back}
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 className="truncate text-[17px] font-semibold">Library</h2>
          {data && items.length > 0 && (
            <p
              data-library-count=""
              className="text-muted-foreground truncate text-[12px]"
            >
              {libraryCountLine(items)}
            </p>
          )}
        </div>
        {data && (
          <button
            type="button"
            aria-label="Read the Library again"
            title="Read the Library again"
            disabled={isFetching}
            onClick={() => void refetch()}
            className="text-muted-foreground hover:bg-secondary nx-touch:h-11 nx-touch:w-11 grid h-8 w-8 flex-none place-items-center rounded-full disabled:opacity-50 pointer-coarse:h-11 pointer-coarse:w-11"
          >
            <RotateCw
              aria-hidden
              className={cn("h-4 w-4", isFetching && "animate-spin")}
            />
          </button>
        )}
      </header>
      {body}
    </div>
  );
}
