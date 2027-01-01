/**
 * Background tickers, started once from server.ts. Each one checks its flag
 * (lib/flags.ts) and AGENTOS_DISABLE_TICKERS.
 */

import { startJobs } from "./jobs/hub";
import { sweepJobs } from "./jobs/runner";
import { resumeCommands, sweepCommandRuns } from "./commands/machine";
import { startCommands, sweepCommandsHere } from "./commands/hub";
import { startSetupFollow } from "./claude-setup/hub";
import { getDb, queries, type Session } from "./db";
import {
  getFlagSessions,
  getFlags,
  tickersDisabled,
  type SessionFlagName,
} from "./flags";
import { startLimitWatch } from "./limits/watch";
import { startResumeTicker } from "./limits/resume";
import { startModeApplier } from "./permission-apply";
import { startPrPoller } from "./pr-poller";
import { startSearchIndexer } from "./search/indexer";
import { startDispatcher } from "./queue/dispatcher";
import { onEdge, startSessionWatch, wantWatch } from "./session-watch";
import { reconcileSettled } from "./settle";
import { onIdleEdge, pruneSettled } from "./turns";
import { isMachineMode } from "./link/machine";
import { startMachineBackup } from "./backup/machine";
import { startHubSend } from "./backup/hub-send";
import { gcRepos } from "./backup/store";
import { recoverTakes } from "./backup/takeover";
import { abilities } from "./abilities";
import { startPipelines } from "./pipelines/hub";
import { startAutomationsLoop } from "./automations/loop";
import { startTriggersLoop } from "./pipelines/triggers-loop";
import { startCoordinatorLoop } from "./coordinator/loop";
import { startUsageLoop } from "./usage/loop";
import { startResetLoop } from "./owner-approval/reset-notice";
import { startSimGrants } from "./sim/chat-grants-real";
import { startTodoWatch } from "./todos/watch";
import { startAsksLoop } from "./asks/server";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Settled sessions keep their turn snapshots this long (M8) */
const KEEP_SETTLED_TURNS_MS = 14 * DAY_MS;

/** On everywhere, or for at least one session */
function onSomewhere(name: SessionFlagName): boolean {
  return getFlags()[name] || !!getFlagSessions()[name]?.length;
}

export function startTickers(): void {
  if (tickersDisabled()) return;

  // What this machine can do, ready before the first session asks
  void abilities().catch(() => {});

  // The poll runs for the queue, snapshots and modes picked mid-turn even
  // with push turned off
  wantWatch(
    () =>
      onSomewhere("queue") ||
      onSomewhere("snapshots") ||
      getFlags().modeAtIdle ||
      getFlags().todos
  );
  startSessionWatch();
  // Labs' To-dos: a started to-do's chat asking a question, in its timeline
  startTodoWatch();
  startDispatcher();
  // Usage limits (M6): detection registers its own wantWatch; the resume
  // pass checks flag autoResume
  startLimitWatch();
  startResumeTicker();
  startModeApplier();
  // PR checks and auto-settle (M8): checks flags prPoller and autoSettle
  startPrPoller();
  // A settled session whose tmux runs (opened on an older build): running
  setTimeout(() => {
    reconcileSettled().catch((error) =>
      console.error("[tickers] reconcile settled:", error)
    );
  }, 10 * 1000).unref();
  // Daily, and once soon after a restart: drop the turn snapshots of
  // sessions settled two weeks ago (flag snapshots is its kill switch)
  const prune = () => {
    if (!onSomewhere("snapshots")) return;
    pruneSettled(KEEP_SETTLED_TURNS_MS).catch((error) =>
      console.error("[tickers] prune settled:", error)
    );
  };
  setTimeout(prune, 10 * 60 * 1000).unref();
  setInterval(prune, DAY_MS).unref();
  // Transcript search index (M11): checks flag searchIndex
  startSearchIndexer();
  // Labs' Usage (lib/usage/loop.ts): this server's own transcripts into
  // hourly totals, on the hub and on a linked machine; no timer while off
  startUsageLoop();
  // Phone approval's lost-phone reset (lib/owner-approval/reset.ts): its
  // notices, and completing it at its time; nothing while the flag is off
  startResetLoop();

  // Copies of sessions (lib/backup): a machine sends them once its hub
  // allows it; the hub settles take-overs a restart cut off and packs
  // the copied repositories daily
  if (isMachineMode()) {
    startMachineBackup();
    // Jobs its hub's chats handed it (lib/jobs/runner.ts): each is followed
    // to its end, and what it made is cleared afterwards
    setInterval(() => {
      sweepJobs().catch((error) => console.error("[tickers] jobs:", error));
      // Command runs its hub's chats started here (lib/commands): folders of
      // ended ones, and their logs once old. Nothing when none ever ran
      sweepCommandRuns().catch((error) =>
        console.error("[tickers] commands:", error)
      );
    }, 20 * 1000).unref();
    // Command runs still going carry on under their supervisor
    resumeCommands().catch((error) =>
      console.error("[tickers] commands:", error)
    );
    try {
      recoverTakes();
    } catch (error) {
      console.error("[tickers] take-overs:", error);
    }
    // The copies of its hub's sessions kept here are packed daily too
    setInterval(() => {
      gcRepos().catch((error) => console.error("[tickers] copies gc:", error));
    }, DAY_MS).unref();
  } else {
    try {
      recoverTakes();
    } catch (error) {
      console.error("[tickers] take-overs:", error);
    }
    setInterval(() => {
      gcRepos().catch((error) => console.error("[tickers] copies gc:", error));
    }, DAY_MS).unref();
    // Machines whose owner turned on "keep matching" get this server's
    // new and changed skills and plugins (lib/claude-setup)
    startSetupFollow();
    // Machines the user shares sessions with get copies of them
    // (lib/backup/hub-send.ts)
    startHubSend();
    // Jobs chats here hand to linked machines (lib/jobs/hub.ts)
    startJobs();
    // Command runs (lib/commands): those cut off by a restart are settled
    // and those still going followed; no ticker unless one is
    startCommands().catch((error) =>
      console.error("[tickers] commands:", error)
    );
    // Saved pipelines (lib/pipelines): live runs are followed again; nothing
    // at all with Labs' Pipelines off
    startPipelines().catch((error) =>
      console.error("[tickers] pipelines:", error)
    );
    // Pipeline triggers (lib/pipelines/triggers-loop.ts): no timer while
    // Labs' Pipeline triggers is off
    startTriggersLoop();
    // Labs' Automations and goals (lib/automations/loop.ts): no timer at
    // all while the flag is off; a Labs save starts or stops it
    startAutomationsLoop();
    // Labs' Coordinator chats (lib/coordinator/loop.ts): the same, for its
    // own flag
    startCoordinatorLoop();
    // Labs' Research (lib/asks/server.ts): research chats here followed,
    // queued ones started; no timer at all while the flag is off
    startAsksLoop();
    // Which simulator each chat may use (lib/sim/chat-grants.ts): chats'
    // temporary simulators a restart left are deleted, idle ones and those
    // of ended chats too
    startSimGrants();
    // The throwaway folders of ended runs on this server itself, at their
    // time (nothing when no command ever ran here)
    setInterval(() => {
      sweepCommandsHere().catch((error) =>
        console.error("[tickers] commands:", error)
      );
    }, 20 * 1000).unref();
  }

  // The end of a turn: Codex/Gemini post snapshots, Claude's turn journal
  onEdge((edge) => {
    if (edge.from !== "running" || edge.to === "running") return;
    if (edge.to === "gone") return;
    let session: Session | undefined;
    try {
      session = queries.getSession(getDb()).get(edge.sessionId) as
        | Session
        | undefined;
    } catch (error) {
      console.error("[tickers] session lookup:", error);
    }
    if (!session) return;
    onIdleEdge(session).catch((error) =>
      console.error("[tickers] turn end:", error)
    );
  });
}
