"use client";

import {
  useEffect,
  useId,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Check, GitMerge } from "lucide-react";
import { toast } from "sonner";
import {
  PullsError,
  readPullSheet,
  storedMethod,
  usePullWrite,
} from "@/data/pulls";
import {
  BRANCH_KEPT,
  FROM_AGENTOS,
  MERGE_MUTED_LINE,
  WHEN_YOU_MERGE,
  actionsState,
  actsAsLine,
  methodRow,
  recordLine,
  runningLabel,
  sendsDelete,
} from "@/lib/pulls/sheet-words";
import {
  CLOSED,
  sheetReducer,
  type SheetState,
  type SheetTarget,
} from "@/lib/pulls/sheet-state";
import type { MergeWait } from "@/lib/pulls/stacks";
import type { MergeBody, PullView, WriteAction } from "@/lib/pulls/types";
import { SERVER_ERROR_LINE, stackedLine } from "@/lib/pulls/words";
import { cn } from "@/lib/utils";
import { SectionHead } from "./PullChecks";
import { PullConfirm, firstChoice, type SheetChoice } from "./PullConfirm";

/** "2 minutes ago" moves on while a record is shown, and only then */
function useRecordClock(on: boolean, start: number): number {
  const [clock, setClock] = useState(() => Math.max(start, Date.now()));
  useEffect(() => {
    if (!on) return;
    setClock(Date.now());
    const timer = setInterval(() => setClock(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [on]);
  return clock;
}

/** The line after a write, kept while the pull request reads the same */
interface Outcome {
  line: string;
  ok: boolean;
  head: string;
  prState: PullView["prState"];
}

// One line per pull request, shared by every copy of the block (the aside
// and the narrow Overview both mount one; a fold or unfold swaps them), and
// kept while this tab is open
const outcomes = new Map<string, Outcome>();
const listeners = new Set<() => void>();
const outcomeKey = (repo: string, n: number) => `${repo.toLowerCase()}#${n}`;
function setOutcomeFor(key: string, o: Outcome) {
  outcomes.set(key, o);
  for (const l of listeners) l();
}
function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}
function useOutcome(key: string): Outcome | null {
  return useSyncExternalStore(
    subscribe,
    () => outcomes.get(key) ?? null,
    () => null
  );
}

const BTN =
  "pill pill-secondary nx-desk:h-[var(--nx-btn-sm)] nx-desk:text-[length:var(--nx-fs-sm)] h-[44px] min-w-0 flex-1 gap-1.5 px-3 text-[15px] disabled:opacity-50";

/**
 * "When you merge": how a merge would go, what was done from AgentOS, and
 * Approve and Merge. Each opens its confirm sheet, which reads GitHub
 * fresh; nothing here sends anything by itself
 */
export function PullActions({
  pv,
  hubName,
  viewer,
  now,
  waits = null,
  onOpenPull,
}: {
  pv: PullView;
  hubName: string;
  viewer: string | null;
  now: number;
  /** The open pull request it goes into (a stack): Merge waits for it */
  waits?: MergeWait | null;
  /** Opens the pull request Merge waits for */
  onOpenPull?: (repo: string, n: number) => void;
}) {
  const { pull } = pv;
  const [state, dispatch] = useReducer(sheetReducer, CLOSED as SheetState);
  const [choice, setChoice] = useState<SheetChoice>({
    method: null,
    deleteBranch: false,
  });
  const [lastPick, setLastPick] = useState(() => storedMethod(pull.repo));
  const key = outcomeKey(pull.repo, pull.number);
  const outcome = useOutcome(key);
  const setOutcome = (o: Outcome) => setOutcomeFor(key, o);
  const write = usePullWrite();
  // When the sheet closes, focus goes back to the button that opened it
  // (the sheet unmounts, so the dialog can't do it by itself)
  const approveRef = useRef<HTMLButtonElement>(null);
  const mergeRef = useRef<HTMLButtonElement>(null);
  const refocus = (action: WriteAction) => {
    const el = action === "approve" ? approveRef.current : mergeRef.current;
    requestAnimationFrame(() => {
      if (el?.isConnected && !el.disabled) el.focus({ preventScroll: true });
    });
  };
  const closeSheet = () => {
    if (state.phase === "closed" || state.phase === "sending") return;
    const { action } = state.target;
    dispatch({ type: "close" });
    refocus(action);
  };

  const read = async (target: SheetTarget, ask: number) => {
    try {
      const answer = await readPullSheet(
        target.repo,
        target.number,
        target.action
      );
      if (answer.state === "ok") setChoice(firstChoice(answer));
      dispatch({ type: "read", ask, answer });
    } catch (e) {
      dispatch({
        type: "readFailed",
        ask,
        line: e instanceof PullsError ? e.line : SERVER_ERROR_LINE,
      });
    }
  };

  // Only a press opens it: the sheet starts empty and reads GitHub
  const openSheet = (action: WriteAction) => {
    if (state.phase !== "closed") return;
    const target = { action, repo: pull.repo, number: pull.number };
    dispatch({ type: "open", target });
    void read(target, 1);
  };

  const again = () => {
    if (state.phase !== "unread" && state.phase !== "answered") return;
    if (state.phase === "answered" && state.unknown) return;
    dispatch({ type: "again" });
    void read(state.target, state.ask + 1);
  };

  const confirm = async () => {
    if (state.phase !== "ready" || state.sheet.stop) return;
    const s = state.sheet;
    if (s.action === "merge" && !choice.method) return;
    dispatch({ type: "send" });
    const base = {
      repo: s.repo,
      number: s.number,
      head: s.headSha,
      base: s.base,
    };
    let body: MergeBody | typeof base = base;
    if (s.action === "merge" && choice.method) {
      body = {
        ...base,
        method: choice.method,
        deleteBranch: sendsDelete(s, choice.deleteBranch),
        fork: s.cross,
        failing: s.checks.failed,
      };
      setLastPick(choice.method);
    }
    const answer = await write(s.action, body);
    if (answer.state === "error") {
      dispatch({ type: "sendFailed", line: answer.line });
      return;
    }
    if (answer.state === "done") {
      setOutcome({
        line: answer.line,
        ok: true,
        head: s.headSha,
        prState: "open",
      });
      toast.success(answer.line);
    } else if (answer.state === "failed" && answer.reason === "timeout") {
      setOutcome({
        line: answer.line,
        ok: false,
        head: s.headSha,
        prState: "open",
      });
    }
    dispatch({ type: "result", result: answer });
    if (answer.state === "done") refocus(s.action);
  };

  const st = actionsState({
    prState: pv.prState,
    isDraft: pull.isDraft,
    mineWhy: pull.mineWhy,
    conflicts: pv.blockers.some((b) => b.kind === "conflicts"),
    blockers: pv.blockers.length,
    base: pull.base,
    waits,
  });
  // The one to merge first: the stack's bottom, else the one it goes into
  const first = waits ? (waits.bottom ?? waits.below) : null;
  const running = state.phase === "sending" ? state.target.action : null;
  const shownOutcome =
    outcome &&
    outcome.head === pull.headSha &&
    (pv.prState ?? "open") === outcome.prState
      ? outcome
      : null;
  const records = (pv.fromAgentOS ?? []).slice(0, 3);
  const mutedId = useId();
  const clock = useRecordClock(records.length > 0, now);

  // Merged or closed: only what was done from AgentOS, and that it is
  const heading = st.gone ? FROM_AGENTOS : WHEN_YOU_MERGE;
  return (
    <section
      aria-label={heading}
      data-pull-actions
      className="flex min-w-0 flex-col gap-2.5"
    >
      {(!st.gone || records.length > 0) && <SectionHead>{heading}</SectionHead>}
      {shownOutcome && (
        <p
          role={shownOutcome.ok ? "status" : "alert"}
          className={cn(
            "nx-desk:text-[length:var(--nx-fs-sm)] mx-1 rounded-[10px] px-3 py-2 text-[14px] font-medium [overflow-wrap:anywhere]",
            shownOutcome.ok
              ? "bg-nx-ok-bg text-nx-ok"
              : "bg-nx-warn-bg text-nx-warn"
          )}
        >
          {shownOutcome.line}
        </p>
      )}
      {!st.gone && (
        <dl className="nx-desk:text-[length:var(--nx-fs-sm)] grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 px-1 text-[14px]">
          <dt className="text-muted-foreground">Method</dt>
          <dd className="min-w-0 [overflow-wrap:anywhere]">
            {methodRow(lastPick, pull.base)}
          </dd>
          <dt className="text-muted-foreground">Branch</dt>
          <dd className="min-w-0">{BRANCH_KEPT}</dd>
          <dt className="text-muted-foreground">Acts as</dt>
          <dd className="min-w-0 [overflow-wrap:anywhere]">
            {actsAsLine(viewer, hubName)}
          </dd>
        </dl>
      )}
      {records.length > 0 && (
        <ul className="flex flex-col gap-1 px-1" data-pull-records>
          {records.map((r) => (
            <li
              key={`${r.action}${r.at}`}
              className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-sm)] flex min-w-0 items-center gap-2 text-[14px]"
            >
              {r.action === "approve" ? (
                <Check aria-hidden className="text-nx-ok h-4 w-4 flex-none" />
              ) : (
                <GitMerge
                  aria-hidden
                  className="text-nx-ok h-4 w-4 flex-none"
                />
              )}
              <span className="min-w-0">{recordLine(r, clock)}</span>
            </li>
          ))}
        </ul>
      )}
      {st.gone ? (
        <p className="nx-desk:text-[length:var(--nx-fs-sm)] border-border border-t px-1 pt-2.5 text-[14px] font-medium">
          {st.gone}
        </p>
      ) : (
        <div className="border-border flex flex-col gap-2 border-t pt-2.5">
          <div className="flex min-w-0 gap-2">
            <button
              type="button"
              ref={approveRef}
              disabled={!st.approve || !!running}
              onClick={() => openSheet("approve")}
              className={BTN}
            >
              <Check aria-hidden className="h-4 w-4 flex-none" />
              <span className="truncate">
                {running === "approve" ? runningLabel("approve") : "Approve"}
              </span>
            </button>
            <button
              type="button"
              ref={mergeRef}
              disabled={!st.merge || !!running}
              onClick={() => openSheet("merge")}
              aria-describedby={st.mergeMuted && st.merge ? mutedId : undefined}
              className={BTN}
            >
              <GitMerge aria-hidden className="h-4 w-4 flex-none" />
              <span className="truncate">
                {running === "merge" ? runningLabel("merge") : "Merge"}
              </span>
            </button>
          </div>
          {st.mergeMuted && st.merge && (
            <p
              id={mutedId}
              className="text-nx-warn nx-desk:text-[length:var(--nx-fs-xs)] px-1 text-[13px]"
            >
              {MERGE_MUTED_LINE}
            </p>
          )}
          {st.lines.map((l) => (
            <p
              key={l}
              data-pull-stack-wait={
                waits && l === stackedLine(waits) ? "" : undefined
              }
              className="text-muted-foreground nx-desk:text-[length:var(--nx-fs-xs)] px-1 text-[13px]"
            >
              {l}
            </p>
          ))}
          {first !== null && onOpenPull && (
            <button
              type="button"
              data-pull-stack-first={`${pull.repo}#${first}`}
              onClick={() => onOpenPull(pull.repo, first)}
              className="text-nx-ac2 nx-desk:text-[length:var(--nx-fs-sm)] -my-1 inline-flex min-h-[38px] items-center self-start px-1 text-[14px] font-medium hover:underline"
            >
              {`Open #${first}`}
            </button>
          )}
        </div>
      )}
      <PullConfirm
        state={state}
        listBase={pull.base}
        hubName={hubName}
        choice={choice}
        setChoice={setChoice}
        onConfirm={() => void confirm()}
        onAgain={again}
        onClose={closeSheet}
      />
    </section>
  );
}
