"use client";

import { useState } from "react";
import { AlertTriangle, Download, File, Folder } from "lucide-react";
import { toast } from "sonner";
import { confirmAction } from "@/components/ui/confirm";
import { keptDownload, removeKept } from "@/data/commands";
import { useIsNative } from "@/hooks/useIsNative";
import {
  isKeptFileView,
  keptStateText,
  sizeText,
  type KeptFileView,
  type KeptView,
} from "@/lib/commands/keep";
import { cn } from "@/lib/utils";
import { KeptShots, isShotFile } from "./KeptShots";

const untilText = (at: number) =>
  new Date(at).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });

/** Its size, and where it is while it is still kept */
function fileMeta(item: KeptFileView, machine: string, kept: boolean): string {
  const size = sizeText(item.size);
  const where = kept ? ` · on ${machine}` : "";
  if (item.kind === "folder")
    return `Folder, packed as ${item.name} · ${size}${where}`;
  return `${size}${where}`;
}

/**
 * What a command run kept on the machine that ran it: each file or folder
 * with its size and a download through this server (a desktop browser or
 * the Mac app), what wasn't kept and why, how long they stay, and removing
 * them now. The iOS app can't save a download: it says so instead
 */
export function KeptFiles({
  runId,
  kept,
  live,
  offline,
  touch,
  onChanged,
}: {
  /** The cmd_ id */
  runId: string;
  kept: KeptView;
  live: boolean;
  /** Its machine can't be reached right now */
  offline: boolean;
  touch: boolean;
  onChanged: () => void;
}) {
  const native = useIsNative();
  const [busy, setBusy] = useState<number | "remove" | null>(null);
  const m = kept.machineName;
  const files = kept.items.filter(isKeptFileView);
  const misses = kept.items.filter((i) => !isKeptFileView(i));
  const said = keptStateText(kept, live);
  const btn = touch
    ? "h-[38px] px-3.5 text-[14px]"
    : "h-[var(--nx-btn-sm)] px-3 text-[length:var(--nx-fs-sm)]";

  const download = async (item: KeptFileView) => {
    setBusy(item.n);
    try {
      const got = await keptDownload(runId, item.n);
      toast.success(
        `Downloading ${got.name}, ${sizeText(got.size)}. It comes from ${m} through this server, so a big one can take a few minutes.`
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "It didn't download.");
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    const ok = await confirmAction({
      title: "Remove the kept files?",
      message: `They are deleted from ${m} now. This can't be undone.`,
      confirmLabel: "Remove",
      cancelLabel: "Keep them",
      destructive: true,
    });
    if (!ok) return;
    setBusy("remove");
    try {
      await removeKept(runId);
      toast.success(`Removed from ${m}`);
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "They weren't removed.");
    } finally {
      setBusy(null);
    }
  };

  const asked =
    kept.state === "pending" && live && kept.asked.length > 0 ? (
      <ul className="flex flex-col gap-1">
        {kept.asked.map((p) => (
          <li
            key={p}
            className="bg-nx-b1 border-border rounded-[8px] border px-2.5 py-1.5 font-mono text-[13px] break-all"
          >
            {p}
          </li>
        ))}
      </ul>
    ) : null;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {said && (
        <p
          className={cn(
            "nx-desk:text-[length:var(--nx-fs)] text-[15px]",
            kept.state === "pending" && !live && "flex items-center gap-2"
          )}
          aria-live="polite"
        >
          {kept.state === "pending" && !live && (
            <span
              aria-hidden
              className="border-nx-run-bg border-t-nx-run inline-block h-3.5 w-3.5 flex-none rounded-full border-2 motion-safe:animate-spin"
            />
          )}
          {said}
        </p>
      )}
      {asked}
      {kept.state === "done" && !offline && (
        <KeptShots runId={runId} items={files.filter(isShotFile)} />
      )}
      {native && kept.state === "done" && files.length > 0 && (
        // Said once for the list: the iOS app can't save a download
        <p className="text-muted-foreground text-[13px]">
          {`To download ${files.length === 1 ? "it" : "them"}, open AgentOS on a computer, in a browser or the Mac app.`}
        </p>
      )}
      {(files.length > 0 || misses.length > 0) && (
        <ul aria-label="Kept from this run" className="flex flex-col gap-2">
          {files.map((item) => {
            const Icon = item.kind === "folder" ? Folder : File;
            const usable = kept.state === "done";
            return (
              <li
                key={`f${item.n}`}
                className={cn(
                  "bg-nx-b1 border-border flex min-w-0 flex-col gap-2 rounded-[10px] border px-3 py-2.5 min-[520px]:flex-row min-[520px]:items-center",
                  !usable && kept.state !== "pending" && "opacity-70"
                )}
              >
                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                  <Icon
                    aria-hidden
                    className="text-muted-foreground mt-0.5 h-4 w-4 flex-none"
                  />
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="font-mono text-[13px] break-all">
                      {item.path}
                    </span>
                    <span className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] text-[13px]">
                      {fileMeta(item, m, usable)}
                    </span>
                    {item.changed && (
                      <span className="text-nx-warn nx-desk:text-[length:var(--nx-fs-sm)] text-[13px]">
                        It was still changing when it was kept.
                      </span>
                    )}
                    {item.leftOut > 0 && (
                      <span className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] text-[13px]">
                        {`${item.leftOut} linked or special ${item.leftOut === 1 ? "file was" : "files were"} left out.`}
                      </span>
                    )}
                  </div>
                </div>
                {usable &&
                  !native &&
                  (offline ? (
                    <span className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] text-[13px] min-[520px]:max-w-[220px]">
                      {`${m} is offline. You can download it when it is back.`}
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void download(item)}
                      aria-label={`Download ${item.name}, ${sizeText(item.size)}`}
                      className={cn(
                        "pill pill-secondary focus-visible:ring-ring flex flex-none items-center gap-1.5 self-start focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50 min-[520px]:self-center",
                        btn
                      )}
                    >
                      <Download aria-hidden className="h-3.5 w-3.5" />
                      {busy === item.n ? "Starting…" : "Download"}
                    </button>
                  ))}
              </li>
            );
          })}
          {misses.map((item) => (
            <li
              key={`m${item.path}`}
              className="border-border flex min-w-0 items-start gap-2.5 rounded-[10px] border border-dashed px-3 py-2.5"
            >
              <AlertTriangle
                aria-hidden
                className="text-nx-warn mt-0.5 h-4 w-4 flex-none"
              />
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="font-mono text-[13px] break-all">
                  {item.path}
                </span>
                <span className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] text-[13px]">
                  {`Not kept: ${"text" in item ? item.text : ""}`}
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
      {kept.state === "done" && files.length > 0 && (
        <div className="flex flex-col items-start gap-2 min-[520px]:flex-row min-[520px]:items-center min-[520px]:justify-between">
          <p className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] text-[13px]">
            {kept.expiresAt
              ? `Kept on ${m} until ${untilText(kept.expiresAt)}. Nothing is copied to this server until you download it.`
              : `Kept on ${m}. Nothing is copied to this server until you download it.`}
          </p>
          <button
            type="button"
            disabled={busy !== null || offline}
            onClick={() => void remove()}
            title={offline ? `${m} is offline` : undefined}
            className={cn(
              "pill text-nx-bad hover:bg-nx-bad-bg focus-visible:ring-ring flex-none bg-transparent focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50",
              btn
            )}
          >
            {busy === "remove" ? "Removing…" : "Remove now"}
          </button>
        </div>
      )}
    </div>
  );
}
