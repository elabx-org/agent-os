"use client";

import { useId, useState, type MouseEvent, type ReactNode } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ChevronLeft,
  CornerDownLeft,
  Globe,
  Hand,
  Square,
} from "lucide-react";
import { toast } from "sonner";
import { PanelClose } from "@/components/ui/page-panel";
import { pagePad, useRunsLayout } from "@/components/Runs/layout";
import { useBrowserAct, useBrowserFrame, useBrowserView } from "@/data/browser";
import { useViewport } from "@/hooks/useViewport";
import type { Session } from "@/lib/db";
import { runNav } from "@/lib/nav-actions";
import { agentName } from "@/lib/permission-sheet";
import { shortUrl } from "@/lib/browser/rules";
import {
  VIEWPORTS,
  type BrowserActivity,
  type BrowserAsk,
  type BrowserView,
} from "@/lib/browser/types";
import { cn } from "@/lib/utils";

export type BrowserPanelVariant = "dock" | "beside" | "page";

const clock = (at: number) =>
  new Date(at).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });

function ago(at: number): string {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  return m === 1 ? "1 min ago" : `${m} min ago`;
}

/** A button the panel uses: 44 points tall on touch */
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

function statusText(v: BrowserView, agent: string): string {
  switch (v.state) {
    case "loading":
      return "Starting the browser";
    case "owner":
      return "You're driving";
    case "waiting":
      return `Waiting for you · paused before ${v.asks[0]?.host ?? "a new site"}`;
    case "driving":
      return `${agent} is driving`;
    default:
      return "No browser open";
  }
}

/** "Claude wants to open github.com", with the owner's three answers */
function AskCard({
  ask,
  agent,
  project,
  onAnswer,
}: {
  ask: BrowserAsk;
  agent: string;
  project: string | null;
  onAnswer: (choice: "once" | "always" | "no") => void;
}) {
  return (
    <div
      data-browser-ask={ask.host}
      className="bg-card border-border flex flex-col gap-2 rounded-xl border px-3.5 py-3"
    >
      <div className="min-w-0">
        <p className="text-[15px] font-semibold [overflow-wrap:anywhere]">
          {agent} wants to open {ask.host}
        </p>
        <p className="text-muted-foreground text-[13px] [overflow-wrap:anywhere]">
          {ask.from ? `From ${ask.from} · ` : ""}asked {ago(ask.at)}
        </p>
        <p className="text-muted-foreground mt-1 text-[13px] [overflow-wrap:anywhere]">
          {ask.url}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Btn tone="primary" onClick={() => onAnswer("once")}>
          Allow once
        </Btn>
        <Btn onClick={() => onAnswer("always")}>
          {project ? `Always for ${project}` : "Always"}
        </Btn>
        <Btn tone="quiet" onClick={() => onAnswer("no")}>
          No
        </Btn>
      </div>
      <p className="text-muted-foreground text-[12px]">
        A fresh profile: no saved sign-ins. Agents see the page, never your
        passwords.
      </p>
    </div>
  );
}

function ActivityList({ items }: { items: BrowserActivity[] }) {
  if (!items.length) return null;
  return (
    <section aria-label="What the browser did" className="flex flex-col">
      <h3 className="text-muted-foreground mb-1 text-[12px] font-medium">
        Activity
      </h3>
      <ol className="flex flex-col">
        {[...items].reverse().map((a, i) => (
          <li
            key={`${a.at}-${i}`}
            className="border-border/60 flex min-h-9 items-start gap-2 border-b py-1.5 last:border-b-0"
          >
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] [overflow-wrap:anywhere]">
                {a.text}
              </span>
              {a.detail && (
                <span className="text-muted-foreground block text-[12px] [overflow-wrap:anywhere]">
                  {a.detail}
                </span>
              )}
            </span>
            <span className="text-muted-foreground shrink-0 text-[12px] tabular-nums">
              {clock(a.at)}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Why there is no browser to show, in a sentence and what to do */
function Empty({ title, line }: { title: string; line?: string }) {
  return (
    <div className="flex flex-col items-center gap-1 px-4 py-8 text-center">
      <Globe aria-hidden className="text-muted-foreground mb-1 h-6 w-6" />
      <p className="text-[15px] font-medium">{title}</p>
      {line && <p className="text-muted-foreground text-[13px]">{line}</p>}
    </div>
  );
}

/**
 * One chat's browser for the owner (Labs' Browser for chats): where it is,
 * a live picture, what it asks, what it did, Take over, Stop. The dock's
 * tab (desktop and the Mac app), the open Duo's right page, and a page on
 * the phone and the closed Duo
 */
export function BrowserPanel({
  session,
  variant,
  onClose,
}: {
  session: Session;
  variant: BrowserPanelVariant;
  onClose?: () => void;
}) {
  const layout = useRunsLayout();
  const { isTouch } = useViewport();
  const { data: v, error } = useBrowserView(session.id);
  const owner = v?.state === "owner";
  const [tick, setTick] = useState(0);
  // A quicker picture while the owner drives
  const frame = useBrowserFrame(session.id, !!v?.open, tick, owner);
  const act = useBrowserAct(session.id);
  const [text, setText] = useState("");
  // The address field while driving: null follows the page's own address
  const [address, setAddress] = useState<string | null>(null);
  const [goError, setGoError] = useState<string | null>(null);
  const goErrorId = useId();
  const [busy, setBusy] = useState(false);
  const agent = agentName(session.agent_type);
  const page = variant === "page";

  const run = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      await act(body);
      if (body.op === "handback") {
        setAddress(null);
        setGoError(null);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "It didn't work");
    } finally {
      setBusy(false);
      // A fresh picture right after
      setTick((t) => t + 1);
    }
  };

  const here = v?.url && v.url !== "about:blank" ? v.url : "";
  const go = async () => {
    const url = (address ?? here).trim();
    if (!url || busy) return;
    setBusy(true);
    setGoError(null);
    try {
      await act({ op: "open", url });
      setAddress(null);
    } catch (e) {
      setGoError(e instanceof Error ? e.message : "It didn't open");
    } finally {
      setBusy(false);
      setTick((t) => t + 1);
    }
  };

  const vp = VIEWPORTS[v?.viewport ?? "phone"];

  const onPicture = (e: MouseEvent<HTMLImageElement>) => {
    if (!owner || busy) return;
    const r = e.currentTarget.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const x = ((e.clientX - r.left) * vp.w) / r.width;
    const y = ((e.clientY - r.top) * vp.h) / r.height;
    void run({ op: "click", x: Math.round(x), y: Math.round(y) });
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

  const driving = !!v?.open && owner;
  const header = (
    <header className="flex min-h-11 min-w-0 flex-none items-center gap-2">
      {back}
      {driving ? (
        <form
          data-browser-go=""
          className="flex min-w-0 flex-1 items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void go();
          }}
        >
          <div className="bg-secondary nx-touch:min-h-11 flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5 pointer-coarse:min-h-11">
            <Globe
              aria-hidden
              className="text-muted-foreground h-4 w-4 shrink-0"
            />
            <input
              data-browser-url=""
              value={address ?? here}
              onChange={(e) => {
                setAddress(e.target.value);
                setGoError(null);
              }}
              onFocus={(e) => e.currentTarget.select()}
              type="text"
              inputMode="url"
              enterKeyHint="go"
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              maxLength={2048}
              aria-label="Address"
              aria-invalid={goError ? true : undefined}
              aria-describedby={goError ? goErrorId : undefined}
              placeholder="localhost:5173 or an allowed site"
              className="nx-touch:min-h-11 nx-touch:text-[16px] min-h-9 w-full min-w-0 flex-1 truncate bg-transparent text-[13px] outline-none pointer-coarse:min-h-11 pointer-coarse:text-[16px]"
            />
          </div>
          <button
            type="submit"
            disabled={busy || !(address ?? here).trim()}
            className="bg-primary text-primary-foreground nx-touch:min-h-11 min-h-9 shrink-0 rounded-lg px-3 text-[13px] font-medium disabled:opacity-50 pointer-coarse:min-h-11"
          >
            Go
          </button>
        </form>
      ) : (
        <div className="bg-secondary flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5">
          <Globe
            aria-hidden
            className="text-muted-foreground h-4 w-4 shrink-0"
          />
          <span
            data-browser-url=""
            className="min-w-0 flex-1 truncate text-[13px]"
            title={v?.url ?? undefined}
          >
            {v?.open ? shortUrl(v.url) || "Blank page" : "Browser"}
          </span>
          {v?.open && (
            <span className="text-muted-foreground shrink-0 text-[12px]">
              {vp.label}
            </span>
          )}
        </div>
      )}
      {onClose && (
        <PanelClose
          label="Browser"
          onClose={onClose}
          className="nx-touch:h-[40px] nx-touch:w-[40px] pointer-coarse:h-[40px] pointer-coarse:w-[40px]"
        />
      )}
    </header>
  );

  let body: ReactNode;
  if (error)
    body = <Empty title="The browser isn't available" line={error.message} />;
  else if (!v) body = <Empty title="Loading" />;
  else if (!v.open)
    body = (
      <>
        {v.switchOn === false ? (
          <Empty
            title="Chats can't use a browser yet"
            line="Turn on Let chats use a browser in Settings, Browser."
          />
        ) : v.engine === "none" || v.engine === "bad" ? (
          <Empty
            title="No browser is set up on this machine"
            line={
              v.where
                ? `Install Chrome, Edge or Chromium on ${v.where}.`
                : "Choose Chrome or Chromium in Settings, Browser."
            }
          />
        ) : (
          <Empty
            title="No browser open in this chat"
            line={
              v.ended
                ? `It closed: ${v.ended}.`
                : v.where
                  ? `When ${agent} opens a page on ${v.where}, you watch it here.`
                  : `When ${agent} opens a page, you watch it here.`
            }
          />
        )}
        <ActivityList items={v.activity} />
      </>
    );
  else
    body = (
      <>
        <div className="flex min-h-11 flex-none items-center gap-2">
          <span
            aria-hidden
            className={cn(
              "h-2 w-2 shrink-0 rounded-full",
              v.state === "waiting"
                ? "bg-amber-500"
                : owner
                  ? "bg-sky-500"
                  : "bg-emerald-500"
            )}
          />
          <p
            data-browser-state={v.state}
            className="min-w-0 flex-1 text-[13px]"
          >
            {statusText(v, agent)}
          </p>
          <Btn
            disabled={busy}
            onClick={() => void run({ op: owner ? "handback" : "takeover" })}
          >
            <Hand aria-hidden className="h-4 w-4" />
            {owner ? "Hand back" : "Take over"}
          </Btn>
        </div>
        {v.asks.map((a) => (
          <AskCard
            key={a.id}
            ask={a}
            agent={agent}
            project={v.projectName ?? null}
            onAnswer={(choice) => void run({ op: "answer", ask: a.id, choice })}
          />
        ))}
        <div className="flex min-h-0 flex-none justify-center">
          {frame ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={frame}
              alt={`What the browser shows: ${shortUrl(v.url) || "a blank page"}`}
              onClick={onPicture}
              draggable={false}
              className={cn(
                "border-border max-h-[60vh] max-w-full rounded-lg border object-contain",
                owner ? "cursor-crosshair" : "cursor-default"
              )}
              style={{ aspectRatio: `${vp.w} / ${vp.h}` }}
            />
          ) : (
            <div
              className="bg-secondary max-h-[60vh] w-full max-w-[320px] rounded-lg"
              style={{ aspectRatio: `${vp.w} / ${vp.h}` }}
            />
          )}
        </div>
        {owner ? (
          <div className="flex flex-col gap-2">
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!text) return;
                const t = text;
                setText("");
                void run({ op: "type", text: t });
              }}
            >
              <input
                value={text}
                onChange={(e) => setText(e.target.value)}
                maxLength={500}
                autoComplete="off"
                aria-label="Type into the page"
                placeholder="Type into the page"
                className="bg-secondary nx-touch:min-h-11 min-h-8 min-w-0 flex-1 rounded-lg px-3 text-[14px] outline-none pointer-coarse:min-h-11"
              />
              <button
                type="submit"
                disabled={!text || busy}
                className="bg-secondary nx-touch:min-h-11 min-h-8 rounded-lg px-3 text-[13px] font-medium disabled:opacity-50 pointer-coarse:min-h-11"
              >
                Type
              </button>
            </form>
            <div className="flex flex-wrap gap-2">
              <Btn
                label="Press Enter"
                disabled={busy}
                onClick={() => void run({ op: "key", key: "Enter" })}
              >
                <CornerDownLeft aria-hidden className="h-4 w-4" />
                Enter
              </Btn>
              <Btn
                disabled={busy}
                onClick={() => void run({ op: "key", key: "Tab" })}
              >
                Tab
              </Btn>
              <Btn
                label="Scroll up"
                disabled={busy}
                onClick={() => void run({ op: "scroll", direction: "up" })}
              >
                <ArrowUp aria-hidden className="h-4 w-4" />
              </Btn>
              <Btn
                label="Scroll down"
                disabled={busy}
                onClick={() => void run({ op: "scroll", direction: "down" })}
              >
                <ArrowDown aria-hidden className="h-4 w-4" />
              </Btn>
              <Btn
                label="Go back"
                disabled={busy}
                onClick={() => void run({ op: "back" })}
              >
                <ArrowLeft aria-hidden className="h-4 w-4" />
              </Btn>
            </div>
            <p className="text-muted-foreground text-[12px]">
              {isTouch ? "Tap" : "Click"} the picture to click the page. What
              you type isn&apos;t kept.
            </p>
          </div>
        ) : null}
        <div className="flex flex-none items-center gap-2">
          <Btn
            tone="quiet"
            disabled={busy}
            onClick={() => void run({ op: "stop" })}
          >
            <Square aria-hidden className="h-3.5 w-3.5" />
            Stop
          </Btn>
          <span
            data-browser-where={v.where ? "machine" : "server"}
            className="text-muted-foreground ml-auto truncate text-[12px]"
          >
            {v.where ? `Running on ${v.where}` : "Running on this server"}
          </span>
        </div>
        {v.blocked.length > 0 && (
          <p className="text-muted-foreground text-[12px] [overflow-wrap:anywhere]">
            Stopped requests to{" "}
            {v.blocked
              .slice(0, 5)
              .map((b) => (b.count > 1 ? `${b.host} (${b.count})` : b.host))
              .join(", ")}
            {v.blocked.length > 5 ? ` and ${v.blocked.length - 5} more` : ""}
          </p>
        )}
        <ActivityList items={v.activity} />
      </>
    );

  return (
    <div
      data-browser-panel={variant}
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
      {driving && goError && (
        <p
          id={goErrorId}
          role="alert"
          data-browser-go-error=""
          className="text-destructive -mt-2 flex-none text-[12px] [overflow-wrap:anywhere]"
        >
          {goError}
        </p>
      )}
      {body}
    </div>
  );
}
