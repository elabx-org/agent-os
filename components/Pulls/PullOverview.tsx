"use client";

import { MessageSquare } from "lucide-react";
import type { PullView } from "@/lib/pulls/types";
import {
  NO_CHAT,
  NO_DESCRIPTION,
  commitsLeftLine,
  filesLeftLine,
  filesLine,
} from "@/lib/pulls/words";
import { ageText, sha7 } from "./filters";
import { LongText } from "./LongText";
import { PlainLine } from "./PullList";
import { SectionHead } from "./PullChecks";

/** The chat behind it, as the page draws it */
export interface ChatCard {
  name: string;
  /** "Unraid · Claude · idle" */
  meta: string;
  open: (() => void) | null;
}

function ChatBehind({ chat }: { chat: ChatCard | null }) {
  return (
    <section
      aria-label="The chat behind it"
      data-pull-chat={chat ? "yes" : "none"}
      className="flex min-w-0 flex-col gap-1.5"
    >
      <SectionHead>The chat behind it</SectionHead>
      {chat ? (
        <div className="bg-card flex min-h-[56px] min-w-0 items-center gap-3 rounded-2xl px-3.5 py-2">
          <MessageSquare
            aria-hidden
            className="text-muted-foreground h-4 w-4 flex-none"
          />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="nx-desk:text-[length:var(--nx-fs)] truncate text-[15px] font-medium">
              {chat.name}
            </span>
            <span className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] truncate text-[12px]">
              {chat.meta}
            </span>
          </div>
          {chat.open && (
            <button
              type="button"
              onClick={chat.open}
              aria-label={`Open chat ${chat.name}`}
              className="pill pill-secondary nx-desk:h-[var(--nx-btn-sm)] nx-desk:text-[length:var(--nx-fs-sm)] h-[38px] flex-none px-3.5 text-[14px] whitespace-nowrap"
            >
              Open chat
            </button>
          )}
        </div>
      ) : (
        <PlainLine className="px-1">{NO_CHAT}</PlainLine>
      )}
    </section>
  );
}

/** Overview: the description, files, commits and the chat behind it */
export function OverviewTab({
  view,
  chat,
  now,
  side,
}: {
  view: PullView;
  chat: ChatCard | null;
  now: number;
  /** Drawn here where there's no column beside (Not ready, the checks) */
  side: { top: React.ReactNode; bottom: React.ReactNode };
}) {
  const row = "flex min-w-0 items-center gap-3 px-1 min-h-[34px]";
  return (
    <div className="flex min-w-0 flex-col gap-5" data-pull-tab="overview">
      {side.top}
      <ChatBehind chat={chat} />
      <section
        aria-label="Description"
        className="flex min-w-0 flex-col gap-1.5"
      >
        <SectionHead>Description</SectionHead>
        {view.body.trim() ? (
          <div data-pull-body className="px-1">
            <LongText
              text={`${view.body.replace(/\n{3,}/g, "\n\n")}${view.bodyCut ? "…" : ""}`}
              limit={1500}
              className="nx-desk:text-[length:var(--nx-fs)] text-[15px] leading-relaxed"
            />
          </div>
        ) : (
          <PlainLine className="px-1">{NO_DESCRIPTION}</PlainLine>
        )}
      </section>
      <section
        aria-label="Files changed"
        className="flex min-w-0 flex-col gap-1"
      >
        <SectionHead>
          {filesLine(view.changedFiles, view.additions, view.deletions)}
        </SectionHead>
        <ul className="flex flex-col">
          {view.files.map((f) => (
            <li key={f.path} className={row}>
              <span
                className="nx-desk:text-[length:var(--nx-fs-sm)] min-w-0 flex-1 truncate text-[14px] [direction:ltr]"
                title={f.path}
              >
                {f.path}
              </span>
              <span className="nx-desk:text-[length:var(--nx-fs-xs)] flex flex-none gap-2 text-[12px] tabular-nums">
                <span className="text-nx-ok">+{f.additions}</span>
                <span className="text-nx-bad">−{f.deletions}</span>
              </span>
            </li>
          ))}
        </ul>
        {view.filesLeftOut > 0 && (
          <PlainLine className="px-1">
            {filesLeftLine(view.filesLeftOut)}
          </PlainLine>
        )}
      </section>
      <section aria-label="Commits" className="flex min-w-0 flex-col gap-1">
        <SectionHead right={view.commits.length + view.commitsLeftOut}>
          Commits
        </SectionHead>
        <ul className="flex flex-col">
          {view.commits.map((c) => (
            <li key={c.sha} className={row}>
              <span className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] w-[60px] flex-none text-[12px] tabular-nums">
                {sha7(c.sha)}
              </span>
              <span className="nx-desk:text-[length:var(--nx-fs-sm)] min-w-0 flex-1 truncate text-[14px]">
                {c.headline}
              </span>
              <span className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] hidden max-w-[120px] flex-none truncate text-[12px] @min-[480px]:inline">
                {c.author}
              </span>
              <span className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] w-[32px] flex-none text-right text-[12px] tabular-nums">
                {ageText(c.at, now)}
              </span>
            </li>
          ))}
        </ul>
        {view.commitsLeftOut > 0 && (
          <PlainLine className="px-1">
            {commitsLeftLine(view.commitsLeftOut)}
          </PlainLine>
        )}
      </section>
      {side.bottom}
    </div>
  );
}
