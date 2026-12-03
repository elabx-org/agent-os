"use client";

import { useState } from "react";
import { ExternalLink, TriangleAlert } from "lucide-react";
import { useFoldStyle } from "@/components/Runs/PipelineConfirm";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { storeMethod, storedMethod } from "@/data/pulls";
import { useViewport } from "@/hooks/useViewport";
import {
  AUTO_DELETE_LINE,
  DELETE_LABEL,
  FORK_BRANCH_LINE,
  OPEN_ON_GITHUB,
  READ_AGAIN,
  READING_SHEET,
  SHOW_ALL,
  SHOW_LESS,
  STOP_DESCRIPTION,
  TITLE_FOLD,
  TITLE_ROW,
  actsAsLine,
  answeredDescription,
  branchChoice,
  branchesLine,
  commitLine,
  confirmVerb,
  defaultMethod,
  deleteHint,
  labelIsRisky,
  methodName,
  methodOptions,
  onlyMethodLine,
  riskLabel,
  runningLabel,
  sheetDescription,
  sheetTitle,
  sourceLine,
  statusHeading,
  statusItems,
  hasRisk,
  whatHappens,
} from "@/lib/pulls/sheet-words";
import type { SheetState } from "@/lib/pulls/sheet-state";
import type { MergeMethod, PullSheet } from "@/lib/pulls/types";
import { partLine, TRY_AGAIN_LABEL } from "@/lib/pulls/words";
import { cn } from "@/lib/utils";
import { Dot } from "./PullChecks";

/** What the sheet sends: every value from the sheet the owner is looking at */
export interface SheetChoice {
  method: MergeMethod | null;
  deleteBranch: boolean;
}

const BTN =
  "pill nx-desk:h-[var(--nx-btn-sm)] nx-desk:text-[length:var(--nx-fs-sm)] h-[44px] min-w-0 px-4 text-[15px] disabled:opacity-50";

function Facts({
  rows,
  tight = false,
}: {
  rows: [string, React.ReactNode][];
  /** A phone or the closed Duo: the sheet fits without scrolling */
  tight?: boolean;
}) {
  return (
    <dl
      className={cn(
        "nx-desk:text-[length:var(--nx-fs-sm)] grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 text-[14px]",
        tight ? "gap-y-0.5 leading-snug" : "gap-y-1"
      )}
    >
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted-foreground whitespace-nowrap">{k}</dt>
          <dd className="min-w-0 [overflow-wrap:anywhere]">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The pull request's own title: GitHub's words, not AgentOS's, so it is
 * quoted, muted and folded to two lines, and can't push the status away
 */
function GithubTitle({ title }: { title: string }) {
  const [all, setAll] = useState(false);
  const long = title.length > TITLE_FOLD;
  return (
    <span className="flex min-w-0 flex-col items-start">
      <q
        data-pull-sheet-title
        className={cn(
          "text-muted-foreground min-w-0 [overflow-wrap:anywhere] italic",
          long && !all && "line-clamp-2"
        )}
      >
        {title}
      </q>
      {long && (
        <button
          type="button"
          onClick={() => setAll(!all)}
          aria-expanded={all}
          className="text-nx-ac2 -my-1 min-h-[30px] font-medium hover:underline"
        >
          {all ? SHOW_LESS : SHOW_ALL}
        </button>
      )}
    </span>
  );
}

function Status({ sheet, tight }: { sheet: PullSheet; tight: boolean }) {
  const risk = hasRisk(sheet);
  const items = statusItems(sheet);
  return (
    <section
      aria-label={statusHeading(sheet)}
      data-pull-sheet-status={risk ? "risk" : "clear"}
      className={cn(
        "flex min-w-0 flex-col rounded-[12px] px-3",
        tight ? "gap-1 py-2" : "gap-1.5 py-2.5",
        risk ? "bg-nx-warn-bg border-nx-warn/50 border" : "bg-foreground/[0.04]"
      )}
    >
      <h3 className="nx-desk:text-[length:var(--nx-fs)] flex items-center gap-2 text-[15px] font-semibold">
        {risk && (
          <TriangleAlert
            aria-hidden
            className="text-nx-warn h-4 w-4 flex-none"
          />
        )}
        {statusHeading(sheet)}
      </h3>
      <ul className="flex min-w-0 flex-col gap-1">
        {items.map((i) => (
          <li
            key={i.key}
            className="nx-desk:text-[length:var(--nx-fs-sm)] flex min-w-0 items-start gap-2 text-[14px]"
          >
            <span className="mt-px flex-none">
              <Dot
                tone={i.tone}
                word={
                  i.tone === "bad"
                    ? "Problem:"
                    : i.tone === "warn"
                      ? "Check:"
                      : i.tone === "ok"
                        ? "Fine:"
                        : ""
                }
              />
            </span>
            <span
              className={cn(
                "min-w-0 [overflow-wrap:anywhere]",
                i.tone === "bad" && "font-medium"
              )}
            >
              {i.text}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function MethodPick({
  options,
  value,
  onPick,
  disabled,
  touch,
}: {
  options: MergeMethod[];
  value: MergeMethod;
  onPick: (m: MergeMethod) => void;
  disabled: boolean;
  touch: boolean;
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 gap-1.5",
        touch ? "items-center gap-3" : "flex-col"
      )}
    >
      <span
        id="pull-merge-method"
        className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] flex-none text-[14px]"
      >
        How to merge
      </span>
      <div
        role="radiogroup"
        aria-labelledby="pull-merge-method"
        className="bg-foreground/[0.06] grid min-w-0 flex-1 gap-0.5 rounded-[12px] p-[3px]"
        style={{
          gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))`,
        }}
      >
        {options.map((m) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={value === m}
            disabled={disabled}
            onClick={() => onPick(m)}
            className={cn(
              "text-muted-foreground aria-checked:bg-background aria-checked:text-foreground nx-desk:text-[length:var(--nx-fs-sm)] min-w-0 rounded-[9px] px-1 text-[14px] leading-tight font-medium [overflow-wrap:anywhere] aria-checked:shadow-sm",
              touch ? "h-[38px]" : "h-8"
            )}
          >
            {methodName(m)}
          </button>
        ))}
      </div>
    </div>
  );
}

function ReadyBody({
  sheet,
  hubName,
  sending,
  touch,
  choice,
  setChoice,
}: {
  sheet: PullSheet;
  hubName: string;
  sending: boolean;
  touch: boolean;
  choice: SheetChoice;
  setChoice: (c: SheetChoice) => void;
}) {
  const rows: [string, React.ReactNode][] = [
    ["Repository", `${sheet.repo} #${sheet.number}`],
    [TITLE_ROW, <GithubTitle key="title" title={sheet.title} />],
    ["Branches", branchesLine(sheet)],
    ["Commit", commitLine(sheet)],
    ["Opened by", sheet.author],
    ["Acts as", actsAsLine(sheet.viewer, hubName)],
  ];
  if (sheet.source) rows.push(["Listed because", sourceLine(sheet.source)]);
  const options = sheet.merge ? methodOptions(sheet.merge.methods) : [];
  const branch = branchChoice(sheet);
  return (
    <>
      <Facts rows={rows} tight={touch} />
      <Status sheet={sheet} tight={touch} />
      {sheet.action === "merge" && !sheet.stop && choice.method && (
        <div
          className={cn("flex min-w-0 flex-col", touch ? "gap-2.5" : "gap-3")}
        >
          {options.length > 1 ? (
            <MethodPick
              options={options}
              value={choice.method}
              disabled={sending}
              touch={touch}
              onPick={(m) => {
                storeMethod(sheet.repo, m);
                setChoice({ ...choice, method: m });
              }}
            />
          ) : (
            <Facts
              rows={[["Method", onlyMethodLine(choice.method)]]}
              tight={touch}
            />
          )}
          {branch === "fork" ? (
            <Facts rows={[["Branch", FORK_BRANCH_LINE]]} tight={touch} />
          ) : branch === "auto" ? (
            <Facts rows={[["Branch", AUTO_DELETE_LINE]]} tight={touch} />
          ) : (
            <label
              className={cn(
                "flex min-w-0 cursor-pointer items-start gap-2.5",
                touch && "min-h-[38px]"
              )}
            >
              <input
                type="checkbox"
                checked={choice.deleteBranch}
                disabled={sending}
                onChange={(e) =>
                  setChoice({ ...choice, deleteBranch: e.target.checked })
                }
                className="accent-primary mt-0.5 h-[18px] w-[18px] flex-none"
              />
              <span className="flex min-w-0 flex-col">
                <span className="nx-desk:text-[length:var(--nx-fs)] text-[15px]">
                  {DELETE_LABEL}
                </span>
                <span className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] text-[13px] [overflow-wrap:anywhere]">
                  {deleteHint(sheet.branch)}
                </span>
              </span>
            </label>
          )}
        </div>
      )}
    </>
  );
}

/** The choices a merge sheet starts with: the last method here, never a delete */
export function firstChoice(sheet: PullSheet): SheetChoice {
  return {
    method: sheet.merge
      ? defaultMethod(sheet.merge.methods, storedMethod(sheet.repo))
      : null,
    deleteBranch: false,
  };
}

/**
 * The confirm sheet for one approve or merge. It shows only what a fresh
 * read of GitHub said; the button names any risk, and nothing is sent until
 * it is pressed. While a write runs it can't be closed
 */
export function PullConfirm({
  state,
  listBase,
  hubName,
  choice,
  setChoice,
  onConfirm,
  onAgain,
  onClose,
}: {
  state: SheetState;
  /** The base the page showed, for the title while it reads */
  listBase: string;
  hubName: string;
  choice: SheetChoice;
  setChoice: (c: SheetChoice) => void;
  onConfirm: () => void;
  onAgain: () => void;
  onClose: () => void;
}) {
  const { isTouch } = useViewport();
  const foldStyle = useFoldStyle();
  if (state.phase === "closed") return null;
  const { target } = state;
  const sheet =
    state.phase === "ready" ||
    state.phase === "sending" ||
    state.phase === "answered"
      ? state.sheet
      : null;
  const sending = state.phase === "sending";
  const title = sheetTitle(
    target.action,
    target.number,
    sheet?.base ?? listBase
  );
  const verb = confirmVerb(target.action);
  const touch = isTouch;

  let body: React.ReactNode;
  let alert: string | null = null;
  if (state.phase === "reading") {
    body = (
      <p
        aria-busy
        className="text-muted-foreground nx-desk:text-[length:var(--nx-fs)] py-6 text-[15px]"
      >
        {READING_SHEET}
      </p>
    );
  } else if (state.phase === "unread") {
    alert =
      state.line ?? partLine(state.problem ?? "failed", "this pull request");
    body = null;
  } else {
    body = (
      <ReadyBody
        sheet={state.sheet}
        hubName={hubName}
        // After GitHub answered, the choices stay as they were sent
        sending={sending || state.phase === "answered"}
        touch={touch}
        choice={choice}
        setChoice={setChoice}
      />
    );
    if (state.phase === "ready" && state.sheet.stop)
      alert = state.sheet.stop.line;
    if (state.phase === "answered") alert = state.line;
  }

  const stop = sheet?.stop ?? null;
  const risky = sheet ? labelIsRisky(verb, sheet) : false;
  const showConfirm =
    (state.phase === "ready" || state.phase === "sending") && !stop;
  // On touch the buttons always stack, the confirm above a full-width
  // Cancel: an irreversible press is never where a resting thumb lies
  const stacked = touch;
  // What will happen, the method and that it is final: in the fixed
  // footer, so it is in view beside the button however long the sheet is
  const happens =
    showConfirm && sheet
      ? whatHappens(
          sheet,
          choice.method,
          choice.deleteBranch && branchChoice(sheet) === "tick"
        )
      : null;
  // A line that points at GitHub gets a way there
  const github =
    !!sheet?.url &&
    ((state.phase === "ready" && !!stop) || state.phase === "answered");
  const description =
    state.phase === "answered"
      ? answeredDescription(!!state.sent)
      : sheet?.stop
        ? STOP_DESCRIPTION
        : sheetDescription(target.action);
  const closeWord =
    state.phase === "answered" || stop || state.phase === "unread"
      ? "Close"
      : "Cancel";

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        showCloseButton={false}
        style={foldStyle}
        data-pull-sheet={state.phase}
        onEscapeKeyDown={(e) => sending && e.preventDefault()}
        onPointerDownOutside={(e) => sending && e.preventDefault()}
        onInteractOutside={(e) => sending && e.preventDefault()}
        className={cn(
          "nx-desk:max-w-[520px] flex max-h-[min(90vh,860px)] flex-col gap-0 overflow-hidden after:hidden sm:max-w-[520px]",
          !touch && "p-0"
        )}
      >
        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-contain",
            touch ? "gap-3" : "gap-3.5",
            touch ? "pb-3" : "px-6 pt-6 pb-4"
          )}
        >
          <DialogHeader className="gap-1 text-left">
            <DialogTitle className="[overflow-wrap:anywhere]">
              {title}
            </DialogTitle>
            <DialogDescription className="nx-desk:text-[length:var(--nx-fs-sm)] text-[14px]">
              {description}
            </DialogDescription>
          </DialogHeader>
          {body}
        </div>
        <div
          data-pull-sheet-foot
          className={cn(
            "border-border flex flex-none flex-col gap-2.5 border-t",
            touch ? "pt-3" : "px-6 py-4"
          )}
        >
          {/* GitHub's answer or the reason it can't be sent: in the fixed
              footer too, so it is never below the scroll */}
          {alert && (
            <p
              role="alert"
              className="text-nx-bad bg-nx-bad-bg nx-desk:text-[length:var(--nx-fs)] rounded-[10px] px-3 py-2 text-[15px] font-medium [overflow-wrap:anywhere]"
            >
              {alert}
            </p>
          )}
          {happens && (
            <p
              data-pull-sheet-happens
              className="nx-desk:text-[length:var(--nx-fs)] text-[15px] font-medium [overflow-wrap:anywhere]"
            >
              {happens}
            </p>
          )}
          <div
            className={cn(
              "flex gap-2",
              stacked ? "flex-col-reverse" : "justify-end"
            )}
          >
            <button
              type="button"
              onClick={onClose}
              disabled={sending}
              className={cn(
                BTN,
                "pill-secondary",
                stacked && "w-full flex-none"
              )}
            >
              {closeWord}
            </button>
            {github && sheet?.url && (
              <a
                href={sheet.url}
                target="_blank"
                rel="noopener noreferrer"
                className={cn(
                  BTN,
                  "pill-secondary gap-1.5",
                  stacked && "w-full flex-none"
                )}
              >
                {OPEN_ON_GITHUB}
                <ExternalLink aria-hidden className="h-3.5 w-3.5 flex-none" />
              </a>
            )}
            {(state.phase === "unread" ||
              (state.phase === "answered" && !state.unknown)) && (
              <button
                type="button"
                onClick={onAgain}
                className={cn(
                  BTN,
                  "pill-primary",
                  stacked && "w-full flex-none"
                )}
              >
                {state.phase === "unread" ? TRY_AGAIN_LABEL : READ_AGAIN}
              </button>
            )}
            {state.phase === "reading" && (
              <button
                type="button"
                disabled
                aria-disabled
                className={cn(
                  BTN,
                  "pill-primary",
                  stacked && "w-full flex-none"
                )}
              >
                {verb}
              </button>
            )}
            {showConfirm && sheet && (
              <button
                type="button"
                onClick={onConfirm}
                disabled={sending}
                data-pull-confirm={risky ? "risk" : "clear"}
                className={cn(
                  BTN,
                  "nx-desk:h-auto nx-desk:min-h-[var(--nx-btn-sm)] h-auto min-h-[44px] py-1.5 leading-tight [overflow-wrap:anywhere] whitespace-normal",
                  stacked && "w-full flex-none",
                  risky
                    ? "bg-nx-warn text-white dark:text-black"
                    : "pill-primary"
                )}
              >
                {risky && !sending && (
                  <TriangleAlert aria-hidden className="h-4 w-4 flex-none" />
                )}
                {sending ? runningLabel(target.action) : riskLabel(verb, sheet)}
              </button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
