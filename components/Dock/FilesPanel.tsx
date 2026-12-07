"use client";

import { useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { ChevronLeft, ExternalLink, RotateCw } from "lucide-react";
import type { Session } from "@/lib/db";
import { FileTree, fetchListing } from "@/components/FileExplorer/FileTree";
import { fetchAsUser } from "@/lib/client/user-fetch";
import { getLanguageFromExtension, type FileNode } from "@/lib/file-utils";
import { fileOpenActions } from "@/stores/fileOpen";
import { mobileNavActions } from "@/stores/mobileNav";
import { filePreviewKind } from "@/lib/dock";

// The Files view's own viewer (CodeMirror), read-only here; loaded once a
// file is opened
const FileEditor = dynamic(
  () =>
    import("@/components/FileExplorer/FileEditor").then((m) => m.FileEditor),
  { ssr: false }
);

type Preview =
  | { state: "loading" }
  | { state: "text"; content: string; language: string }
  | { state: "binary" }
  | { state: "image"; url: string }
  | { state: "error"; line: string };

const noop = () => {};

/** One file's preview: text in the Files view's viewer, a picture as it is */
function usePreview(path: string | null): Preview | null {
  const [preview, setPreview] = useState<Preview | null>(null);
  useEffect(() => {
    if (!path) {
      setPreview(null);
      return;
    }
    let gone = false;
    let url: string | null = null;
    setPreview({ state: "loading" });
    const kind = filePreviewKind(path);
    (async () => {
      try {
        if (kind === "image") {
          // The image route the composer's pictures use (home and uploads)
          const res = await fetchAsUser(
            `/api/files/image?path=${encodeURIComponent(path)}`
          );
          if (!res.ok) throw new Error("This picture can't be shown here.");
          const blob = await res.blob();
          if (gone) return;
          url = URL.createObjectURL(blob);
          setPreview({ state: "image", url });
          return;
        }
        const res = await fetchAsUser(
          `/api/files/content?path=${encodeURIComponent(path)}`
        );
        const data = (await res.json().catch(() => ({}))) as {
          content?: string;
          isBinary?: boolean;
          error?: string;
        };
        if (gone) return;
        if (!res.ok || data.error)
          return setPreview({
            state: "error",
            line: "This file couldn't be read.",
          });
        if (data.isBinary) return setPreview({ state: "binary" });
        setPreview({
          state: "text",
          content: data.content ?? "",
          language: getLanguageFromExtension(path.split(".").pop() || ""),
        });
      } catch (error) {
        if (!gone)
          setPreview({
            state: "error",
            line:
              error instanceof Error && kind === "image"
                ? error.message
                : "This file couldn't be read.",
          });
      }
    })();
    return () => {
      gone = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [path]);
  return preview;
}

/**
 * The chat's working folder as a tree (the Files view's tree and its
 * /api/files reads, with the owner's proof as there), read-only: a file
 * opens in a preview here, and "Open in Files" takes it to the Files view
 * to edit. The dock's Files tab
 */
export function FilesPanel({ session }: { session: Session }) {
  const root = session.working_directory ?? "";
  const [nodes, setNodes] = useState<FileNode[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const preview = usePreview(open);

  const load = useCallback(async () => {
    const files = await fetchListing(root);
    setFailed(!files);
    setNodes(files ?? []);
  }, [root]);

  useEffect(() => {
    if (root) void load();
  }, [root, load]);

  const refresh = () => {
    void load();
    setRefreshKey((k) => k + 1);
  };

  const name = open ? (open.split("/").pop() ?? open) : "";
  const iconBtn =
    "text-muted-foreground hover:text-foreground hover:bg-secondary flex h-[var(--nx-btn-sm)] w-[var(--nx-btn-sm)] flex-none items-center justify-center rounded-md";

  if (open)
    return (
      <div data-files-panel="preview" className="flex min-h-0 flex-1 flex-col">
        <div className="border-border flex h-10 flex-none items-center gap-1 border-b pr-2 pl-1.5">
          <button
            type="button"
            aria-label="Back to the files"
            title="Back to the files"
            onClick={() => setOpen(null)}
            className={iconBtn}
          >
            <ChevronLeft aria-hidden className="h-4 w-4" />
          </button>
          <span
            className="nx:font-sans min-w-0 flex-1 truncate font-mono text-[12px]"
            title={open}
          >
            {name}
          </span>
          <button
            type="button"
            onClick={() => fileOpenActions.requestOpen(open, 0)}
            className="text-muted-foreground hover:text-foreground flex h-[var(--nx-btn-sm)] flex-none items-center gap-1 rounded-md px-2 text-[length:var(--nx-fs-sm)]"
          >
            <ExternalLink aria-hidden className="h-3.5 w-3.5" />
            Open in Files
          </button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col">
          {!preview || preview.state === "loading" ? (
            <p className="text-muted-foreground px-[18px] py-4 text-[13px]">
              Reading…
            </p>
          ) : preview.state === "error" ? (
            <p className="text-muted-foreground px-[18px] py-4 text-[13px]">
              {preview.line}
            </p>
          ) : preview.state === "binary" ? (
            <p className="text-muted-foreground px-[18px] py-4 text-[13px]">
              This file isn&apos;t text, so it can&apos;t be shown here.
            </p>
          ) : preview.state === "image" ? (
            <div className="flex min-h-0 flex-1 items-start justify-center overflow-auto p-4">
              {/* A blob: URL of the file, read with the owner's proof */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={preview.url}
                alt={name}
                className="max-w-full rounded-md"
              />
            </div>
          ) : (
            <FileEditor
              content={preview.content}
              language={preview.language}
              isBinary={false}
              readOnly
              onChange={noop}
            />
          )}
        </div>
      </div>
    );

  return (
    <div data-files-panel="tree" className="flex min-h-0 flex-1 flex-col">
      <div className="border-border flex h-10 flex-none items-center gap-1 border-b pr-2 pl-[18px]">
        <span
          className="nx:font-sans text-muted-foreground min-w-0 flex-1 truncate font-mono text-[12px]"
          title={root}
        >
          {root.replace(/^\/config(?=\/|$)/, "~")}
        </span>
        <button
          type="button"
          aria-label="Refresh the files"
          title="Refresh"
          onClick={refresh}
          className={iconBtn}
        >
          <RotateCw aria-hidden className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => mobileNavActions.requestViewMode("files", session.id)}
          className="text-muted-foreground hover:text-foreground flex h-[var(--nx-btn-sm)] flex-none items-center gap-1 rounded-md px-2 text-[length:var(--nx-fs-sm)]"
        >
          <ExternalLink aria-hidden className="h-3.5 w-3.5" />
          Files view
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto py-1.5">
        {nodes === null ? (
          <p className="text-muted-foreground px-[18px] py-3 text-[13px]">
            Reading the folder…
          </p>
        ) : failed ? (
          <p className="text-muted-foreground px-[18px] py-3 text-[13px]">
            This folder couldn&apos;t be read.
          </p>
        ) : nodes.length === 0 ? (
          <p className="text-muted-foreground px-[18px] py-3 text-[13px]">
            This folder is empty.
          </p>
        ) : (
          <FileTree
            nodes={nodes}
            variant="wide"
            selectedPath={open}
            onFileClick={setOpen}
            refreshKey={refreshKey}
          />
        )}
      </div>
    </div>
  );
}
