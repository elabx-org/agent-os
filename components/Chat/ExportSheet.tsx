"use client";

import { useEffect, useMemo, useState } from "react";
import { Copy, Download, Loader2, Share } from "lucide-react";
import { toast } from "sonner";
import type { Session } from "@/lib/db";
import { ADialog } from "@/components/a/ADialog";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useNote } from "@/data/attention";
import { useTabMachine } from "@/data/machines";
import { normalizeServerName } from "@/lib/server-name";
import { useMacApp } from "@/hooks/useMacHost";
import { useLayoutMode } from "@/hooks/useLayoutMode";
import { isNative } from "@/lib/native-bridge";
import { cn } from "@/lib/utils";
import { deviceZone } from "@/components/Attention/RowMarks";
import {
  COPY_ONLY_LINE,
  exportFileName,
  exportMarkdown,
  saveMethod,
  type SaveMethod,
} from "./export-md";
import { buildRows, messageCount } from "./rows";
import { LOAD_ALL_PAGES, useTranscript } from "./useTranscript";

/** Whether the system's share sheet takes a file here */
function canShareFiles(): boolean {
  try {
    if (typeof navigator === "undefined" || !navigator.canShare) return false;
    const probe = new File(["x"], "chat.md", { type: "text/markdown" });
    return navigator.canShare({ files: [probe] });
  } catch {
    return false;
  }
}

/** Copy, with the old way when the clipboard call is refused */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.cssText = "position:fixed;top:0;left:0;opacity:0";
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

/** A link with `download`: the browser saves it; the Mac app to Downloads */
function download(text: string, name: string) {
  const url = URL.createObjectURL(
    new Blob([text], { type: "text/markdown;charset=utf-8" })
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.rel = "noopener";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/**
 * Export chat: the conversation as a Markdown file built on this device
 * from the rows the chat shows. Copy, and Save as a file where the device
 * can save one (a desktop browser, the Mac app; the share sheet on a
 * phone). Nothing is sent anywhere.
 */
export function ExportSheet({
  session,
  title,
  project,
  markKey,
  open,
  onOpenChange,
}: {
  session: Session;
  title: string;
  project: string | null;
  markKey: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const desktop = useLayoutMode() === "desktop";
  const body = open ? (
    <ExportBody
      session={session}
      title={title}
      project={project}
      markKey={markKey}
      touch={!desktop}
      onDone={() => onOpenChange(false)}
    />
  ) : null;
  if (desktop)
    return (
      <ADialog
        open={open}
        onOpenChange={onOpenChange}
        title="Export chat"
        description="The conversation as a Markdown file you can keep."
        maxWidth="sm:max-w-md"
        contentClassName="py-2"
      >
        {body}
      </ADialog>
    );
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="sheet-surface bg-[var(--sheet)]">
        <SheetHeader>
          <SheetTitle>Export chat</SheetTitle>
          <SheetDescription>
            The conversation as a Markdown file you can keep.
          </SheetDescription>
        </SheetHeader>
        {body}
      </SheetContent>
    </Sheet>
  );
}

function ExportBody({
  session,
  title,
  project,
  markKey,
  touch,
  onDone,
}: {
  session: Session;
  title: string;
  project: string | null;
  markKey: string;
  touch: boolean;
  onDone: () => void;
}) {
  const { items, state, loadAll, all } = useTranscript(
    `/api/sessions/${session.id}`,
    true
  );
  const [raw, setRaw] = useState(false);
  const [withNote, setWithNote] = useState(false);
  const note = useNote(markKey, withNote);
  // The machine's own name, or the name this server was given; none, no line
  const tab = useTabMachine();
  const machine = tab.id
    ? (tab.machine?.name ?? null)
    : normalizeServerName(tab.data?.serverName);
  const mac = useMacApp();
  const [shareFiles] = useState(canShareFiles);
  const method: SaveMethod = saveMethod({
    native: isNative(),
    mac,
    canShareFiles: shareFiles,
    touch,
  });

  // The whole conversation first, page by page
  const ready = state === "ready" || state === "missing";
  useEffect(() => {
    if (state === "ready") void loadAll({ maxPages: LOAD_ALL_PAGES });
  }, [state, loadAll]);
  // Ticked "Include my note": wait for it, so it is never left out unseen
  const noteLoading = withNote && !note.data && !note.isError;
  const loading = !ready || all.running || noteLoading;

  const { rows, results } = useMemo(() => buildRows(items), [items]);
  const build = () =>
    exportMarkdown({
      title,
      project,
      machine,
      rows,
      results,
      includeRaw: raw,
      note: withNote ? (note.data?.text ?? null) : null,
      now: Date.now(),
      tz: deviceZone(),
    });
  const name = exportFileName(title, new Date());

  const onCopy = async () => {
    if (await copyText(build())) {
      toast.success("Copied the chat");
      onDone();
    } else toast.error("Couldn't copy it. Try Save as a file.");
  };
  const onSave = async () => {
    const text = build();
    if (method === "share") {
      try {
        const file = new File([text], name, { type: "text/markdown" });
        await navigator.share({ files: [file], title });
        onDone();
      } catch (e) {
        if ((e as Error)?.name !== "AbortError")
          toast.error("Couldn't share it. Try Copy.");
      }
      return;
    }
    download(text, name);
    toast.success(mac ? `Saved ${name} to Downloads` : `Downloading ${name}`);
    onDone();
  };

  // Messages from you and Claude, not every step and result
  const count = messageCount(rows);
  const progress = !ready
    ? "Loading the conversation…"
    : all.running
      ? `Loading the whole conversation… ${count.toLocaleString("en")} messages`
      : noteLoading
        ? "Loading your note…"
        : note.isError && withNote
          ? "Couldn't load your note. It is left out."
          : all.capped
            ? `The latest ${count.toLocaleString("en")} messages. Earlier ones are left out.`
            : `${count.toLocaleString("en")} ${count === 1 ? "message" : "messages"}`;

  const check =
    "border-nx-ln accent-[var(--nx-ac2)] mt-0.5 h-4 w-4 flex-none rounded";
  const row = cn(
    "flex items-start gap-3 rounded-[var(--nx-row-radius)] px-1 py-1.5",
    touch && "min-h-[44px] items-center"
  );
  const button = cn(
    "inline-flex items-center justify-center gap-2 rounded-full px-4 font-medium disabled:opacity-50",
    touch ? "min-h-[44px] py-2 text-[15px]" : "h-8 text-[13px]"
  );
  const content = (
    <div className="flex flex-col gap-2">
      <label className={row}>
        <input
          type="checkbox"
          checked={raw}
          onChange={(e) => setRaw(e.target.checked)}
          className={check}
        />
        <span className="flex min-w-0 flex-col">
          <span className="text-[14px]">Include raw output</span>
          <span className="text-muted-foreground text-[12.5px]">
            The chat keeps the first 400 characters of each result. Only those
            are included.
          </span>
        </span>
      </label>
      <label className={row}>
        <input
          type="checkbox"
          checked={withNote}
          onChange={(e) => setWithNote(e.target.checked)}
          className={check}
        />
        <span className="text-[14px]">Include my note</span>
      </label>
      <p
        role="status"
        aria-live="polite"
        className="text-muted-foreground flex items-center gap-2 text-[13px]"
      >
        {loading && (
          <Loader2
            aria-hidden
            className="h-3.5 w-3.5 motion-safe:animate-spin"
          />
        )}
        {progress}
      </p>
      {method === "copy" && (
        <p className="text-muted-foreground text-[13px]">{COPY_ONLY_LINE}</p>
      )}
    </div>
  );
  const actions = (
    <div
      className={cn(
        "flex gap-2",
        touch ? "flex-col-reverse" : "flex-row justify-end"
      )}
    >
      <button
        type="button"
        onClick={onCopy}
        disabled={loading}
        className={cn(button, "bg-secondary text-foreground hover:bg-accent")}
      >
        <Copy aria-hidden className="h-4 w-4" />
        Copy
      </button>
      {method !== "copy" && (
        <button
          type="button"
          onClick={onSave}
          disabled={loading}
          className={cn(
            button,
            "bg-primary text-primary-foreground hover:opacity-90"
          )}
        >
          {method === "share" ? (
            <Share aria-hidden className="h-4 w-4" />
          ) : (
            <Download aria-hidden className="h-4 w-4" />
          )}
          {method === "share" ? "Share or save" : "Save as a file"}
        </button>
      )}
    </div>
  );
  if (!touch)
    return (
      <div className="flex flex-col gap-4">
        {content}
        {actions}
      </div>
    );
  return (
    <>
      <SheetBody>{content}</SheetBody>
      <SheetFooter>{actions}</SheetFooter>
    </>
  );
}
