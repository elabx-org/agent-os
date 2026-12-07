"use client";

import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, Loader2, Search } from "lucide-react";
import { useSnapshot } from "valtio";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PILL, useFoldStyle } from "@/components/Runs/PipelineConfirm";
import { useHereName, useTabMachineId } from "@/data/machines";
import { useFlag } from "@/hooks/useFlags";
import { useViewport } from "@/hooks/useViewport";
import { timeAgo } from "@/lib/agent-state";
import { fetchAsUser, refusalText } from "@/lib/client/user-fetch";
import {
  messageWords,
  sizeWords,
  type OutsideChat,
  type OutsideList,
  type OutsidePreview,
  type OutsidePreviewItem,
} from "@/lib/outside-chats-types";
import type { ProjectWithDevServers } from "@/lib/projects";
import { cn } from "@/lib/utils";
import { bringInStore, closeBringIn, openBringIn } from "@/stores/bringIn";

const ROUTE = "/api/sessions/outside";

/** Labs' bringIn, in the new look */
export function useBringInOn(): boolean {
  const newLook = useFlag("newLook");
  const bringIn = useFlag("bringIn");
  return newLook && bringIn;
}

/** New's and All sessions' way in: a quiet link */
export function BringInLink({ className }: { className?: string }) {
  if (!useBringInOn()) return null;
  return (
    <button
      type="button"
      onClick={openBringIn}
      data-bring-in-link
      className={cn(
        "text-nx-t3 hover:text-foreground self-start text-[14px] underline-offset-4 hover:underline",
        className
      )}
    >
      Bring in a chat from the terminal
    </button>
  );
}

/** The sheet as stores/bringIn.ts opens it, mounted once per view */
export function BringInHost({
  projects,
  onCreated,
}: {
  projects: ProjectWithDevServers[];
  onCreated: (sessionId: string) => void | Promise<void>;
}) {
  const { open } = useSnapshot(bringInStore);
  const on = useBringInOn();
  if (!on) return null;
  return (
    <BringInSheet
      open={open}
      onClose={closeBringIn}
      projects={projects}
      onCreated={onCreated}
    />
  );
}

async function readJson<T>(res: Response): Promise<T & { error?: string }> {
  return (await res.json().catch(() => ({}))) as T & { error?: string };
}

function BringInSheet({
  open,
  onClose,
  projects,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  projects: ProjectWithDevServers[];
  onCreated: (sessionId: string) => void | Promise<void>;
}) {
  const foldStyle = useFoldStyle();
  const { isTouch } = useViewport();
  const machine = useTabMachineId();
  const hereName = useHereName() ?? "this server";
  const [picked, setPicked] = useState<OutsideChat | null>(null);
  const [query, setQuery] = useState("");

  const list = useQuery({
    queryKey: ["outside-chats", machine ?? ""],
    queryFn: async () => {
      const res = await fetchAsUser(ROUTE, { cache: "no-store" });
      const body = await readJson<OutsideList>(res);
      if (!res.ok) throw new Error(refusalText(body));
      return body;
    },
    enabled: open,
    staleTime: 15_000,
  });

  const close = () => {
    setPicked(null);
    setQuery("");
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent
        showCloseButton={!isTouch}
        style={foldStyle}
        className="nx-desk:max-w-[560px] max-h-[min(88vh,860px)] min-w-0 gap-4 overflow-x-hidden overflow-y-auto after:hidden sm:max-w-[560px]"
        data-bring-in-sheet
      >
        <DialogHeader className="min-w-0 text-left">
          <DialogTitle className="[overflow-wrap:anywhere]">
            Bring in a chat
          </DialogTitle>
          <DialogDescription className="text-nx-t3 text-[14px]">
            Claude Code chats started in a terminal on {hereName}. Bringing one
            in carries it on here; its file stays where it is.
          </DialogDescription>
        </DialogHeader>
        {picked ? (
          <ChatPreview
            chat={picked}
            projects={projects}
            onBack={() => setPicked(null)}
            onOpened={async (sessionId) => {
              close();
              await onCreated(sessionId);
            }}
          />
        ) : (
          <ChatList
            list={list.data}
            loading={list.isLoading}
            error={list.error instanceof Error ? list.error.message : null}
            query={query}
            onQuery={setQuery}
            onPick={setPicked}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function ChatList({
  list,
  loading,
  error,
  query,
  onQuery,
  onPick,
}: {
  list: OutsideList | undefined;
  loading: boolean;
  error: string | null;
  query: string;
  onQuery: (q: string) => void;
  onPick: (chat: OutsideChat) => void;
}) {
  const shown = useMemo(() => {
    const chats = list?.chats ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return chats;
    return chats.filter(
      (c) =>
        c.title.toLowerCase().includes(q) || c.cwd.toLowerCase().includes(q)
    );
  }, [list, query]);

  if (loading) {
    return (
      <Loader2
        aria-label="Loading"
        className="text-nx-t3 mx-auto my-6 h-5 w-5 animate-spin"
      />
    );
  }
  if (error) {
    return (
      <p className="text-nx-bad text-[14px] [overflow-wrap:anywhere]">
        {error}
      </p>
    );
  }
  if (!list || list.chats.length === 0) {
    return (
      <p
        data-bring-in-empty
        className="text-nx-t3 py-6 text-center text-[15px] leading-relaxed"
      >
        Nothing outside AgentOS. Chats you start with{" "}
        <code className="text-foreground font-mono text-[14px]">claude</code> in
        a terminal on this server show here.
      </p>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <label className="bg-nx-b2 border-nx-ln nx-desk:h-[32px] flex h-[44px] min-w-0 items-center gap-2 rounded-[10px] border px-2.5">
        <Search aria-hidden className="text-nx-t3 h-4 w-4 flex-none" />
        <span className="sr-only">Search by title or folder</span>
        <input
          type="search"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          placeholder="Search by title or folder"
          data-bring-in-search
          className="nx-desk:text-[length:var(--nx-fs)] min-w-0 flex-1 bg-transparent text-[16px] outline-none"
        />
      </label>
      {shown.length === 0 ? (
        <p className="text-nx-t3 py-4 text-center text-[14px]">
          No chat matches that.
        </p>
      ) : (
        <ul className="flex min-w-0 flex-col gap-2" aria-label="Chats">
          {shown.map((chat) => (
            <li key={chat.claudeSessionId} className="min-w-0">
              <ChatRow chat={chat} onPick={() => onPick(chat)} />
            </li>
          ))}
        </ul>
      )}
      {list.capped && (
        <p className="text-nx-t3 text-[13px]">
          Showing the newest {list.cap} chats only.
        </p>
      )}
    </div>
  );
}

function ChatRow({ chat, onPick }: { chat: OutsideChat; onPick: () => void }) {
  return (
    <div
      data-bring-in-row={chat.claudeSessionId}
      className="bg-nx-b2 flex min-w-0 items-center gap-3 rounded-[14px] px-3.5 py-3"
    >
      <button
        type="button"
        onClick={onPick}
        className="flex min-w-0 flex-1 flex-col gap-0.5 text-left"
      >
        <span className="nx-desk:text-[length:var(--nx-fs)] line-clamp-2 text-[15px] font-medium [overflow-wrap:anywhere]">
          {chat.title}
        </span>
        <span className="text-nx-t3 truncate text-[13px]" title={chat.cwd}>
          {chat.cwd}
        </span>
        <span className="text-nx-t3 text-[12px]">
          {[
            timeAgo(chat.lastActivity),
            sizeWords(chat.size),
            chat.projectName,
            chat.openInTerminal ? "open in a terminal" : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </button>
      <button
        type="button"
        onClick={onPick}
        data-bring-in-open={chat.claudeSessionId}
        className="pill pill-secondary pill-sm nx-desk:min-h-0 min-h-[44px] flex-none"
      >
        Bring in
      </button>
    </div>
  );
}

const NO_PROJECT = "";

function ChatPreview({
  chat,
  projects,
  onBack,
  onOpened,
}: {
  chat: OutsideChat;
  projects: ProjectWithDevServers[];
  onBack: () => void;
  onOpened: (sessionId: string) => void | Promise<void>;
}) {
  const queryClient = useQueryClient();
  const machine = useTabMachineId();
  const choices = projects.filter((p) => !p.is_uncategorized);
  const [projectId, setProjectId] = useState(
    chat.projectId && choices.some((p) => p.id === chat.projectId)
      ? chat.projectId
      : NO_PROJECT
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [owner, setOwner] = useState<string | null>(null);

  const preview = useQuery({
    queryKey: ["outside-chats", machine ?? "", "preview", chat.claudeSessionId],
    queryFn: async () => {
      const res = await fetchAsUser(
        `${ROUTE}?preview=${encodeURIComponent(chat.claudeSessionId)}`,
        { cache: "no-store" }
      );
      const body = await readJson<OutsidePreview>(res);
      if (!res.ok) throw new Error(refusalText(body));
      return body;
    },
    staleTime: 15_000,
  });

  const blocked = !chat.folderExists
    ? "The folder it ran in no longer exists."
    : chat.openInTerminal
      ? "It's still open in a terminal. Quit it there first, then bring it in."
      : null;

  const bringIn = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetchAsUser(ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          claudeSessionId: chat.claudeSessionId,
          ...(projectId ? { projectId } : {}),
        }),
      });
      const body = await readJson<{
        session?: { id: string };
        code?: string;
        sessionId?: string;
      }>(res);
      if (res.ok && body.session) {
        void queryClient.invalidateQueries({ queryKey: ["outside-chats"] });
        await onOpened(body.session.id);
        return;
      }
      if (body.code === "owned" && body.sessionId) setOwner(body.sessionId);
      setError(refusalText(body));
    } catch {
      setError("Couldn't reach AgentOS. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-4" data-bring-in-preview>
      <button
        type="button"
        onClick={onBack}
        className="text-nx-t3 hover:text-foreground -my-1 -ml-1 flex h-[36px] items-center gap-1 self-start text-[14px]"
      >
        <ChevronLeft aria-hidden className="h-4 w-4" />
        All chats
      </button>
      <div className="flex min-w-0 flex-col gap-1">
        <p className="nx-desk:text-[length:var(--nx-fs)] text-[16px] font-semibold [overflow-wrap:anywhere]">
          {chat.title}
        </p>
        <p className="text-nx-t3 text-[13px] [overflow-wrap:anywhere]">
          {chat.cwd}
        </p>
        <p className="text-nx-t3 text-[13px]">
          {[
            timeAgo(chat.lastActivity),
            messageWords(chat),
            sizeWords(chat.size),
          ].join(" · ")}
        </p>
      </div>

      <div
        aria-label="Start and end of the chat"
        className="bg-nx-b1 border-nx-ln flex max-h-[300px] min-w-0 flex-col gap-2.5 overflow-y-auto rounded-[12px] border px-3 py-2.5"
      >
        {preview.isLoading ? (
          <Loader2
            aria-label="Loading"
            className="text-nx-t3 mx-auto my-3 h-5 w-5 animate-spin"
          />
        ) : preview.error ? (
          <p className="text-nx-bad text-[14px]">
            {preview.error instanceof Error
              ? preview.error.message
              : "Couldn't read it"}
          </p>
        ) : (
          <>
            <PreviewItems items={preview.data?.first ?? []} />
            {(preview.data?.last.length ?? 0) > 0 && (
              <>
                <p className="text-nx-t3 text-center text-[12px]">…</p>
                <PreviewItems items={preview.data?.last ?? []} />
              </>
            )}
          </>
        )}
      </div>

      <label className="flex min-w-0 flex-col gap-1.5">
        <span className="text-nx-t3 text-[13px] font-medium">Project</span>
        <select
          value={projectId}
          onChange={(e) => setProjectId(e.target.value)}
          data-bring-in-project
          className="bg-nx-b2 border-nx-ln nx-desk:h-[32px] nx-desk:text-[length:var(--nx-fs)] h-[44px] min-w-0 rounded-[10px] border px-2.5 text-[15px]"
        >
          <option value={NO_PROJECT}>No project</option>
          {choices.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>

      {(blocked || error) && (
        <p className="text-nx-bad text-[14px] [overflow-wrap:anywhere]">
          {error ?? blocked}
        </p>
      )}
      <div className="flex flex-col-reverse gap-2 min-[440px]:flex-row min-[440px]:justify-end">
        {owner ? (
          <button
            type="button"
            onClick={() => void onOpened(owner)}
            className={cn(PILL, "pill-primary px-5")}
          >
            Open it
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void bringIn()}
            disabled={busy || !!blocked}
            data-bring-in-confirm
            className={cn(PILL, "pill-primary px-5")}
          >
            {busy ? "Bringing in…" : "Bring in"}
          </button>
        )}
      </div>
    </div>
  );
}

function PreviewItems({ items }: { items: OutsidePreviewItem[] }) {
  return (
    <ul className="flex min-w-0 flex-col gap-2.5">
      {items.map((item) => (
        <li
          key={item.id}
          className={cn(
            "min-w-0 text-[14px] leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap",
            item.kind === "user" &&
              "bg-nx-b2 max-w-[85%] self-end rounded-[12px] px-3 py-2"
          )}
        >
          {item.text}
        </li>
      ))}
    </ul>
  );
}
