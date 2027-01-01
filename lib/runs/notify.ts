/**
 * Telling the user a run ended: a command or a job sent to a machine (or
 * run on this server) that failed, or that finished after running a long
 * time, by the two switches under Settings, Notifications, Runs. Noticed
 * inside the tickers that already run while something is going (the
 * command runs' round and the jobs' tick); claimed once per run on its row,
 * so two tickers or two processes never tell it twice. Stored facts only,
 * never output text. Hub only. Server only.
 */

import fs from "fs";
import path from "path";
import { askStore } from "../asks/store";
import { answersText } from "../asks/compare";
import { sourcesText } from "../asks/prompt";
import type { AskRun } from "../asks/types";
import { here } from "../backup/peer";
import { agentosHome } from "../commands/exec";
import { HERE } from "../commands/types";
import { getDb } from "../db";
import { getFlag } from "../flags";
import type { JobRow } from "../jobs/store";
import { isMachineMode } from "../link/machine";
import { isWatching, readPushConfig } from "../push/config";
import { recordNotification, setDelivered } from "../push/history";
import { sendPush, type PushMessage } from "../push/send";
import { serverNameOr } from "../server-name";
import { durationText } from "./format";
import { commandHistoryRow, jobHistoryRow } from "./history";

export interface RunNotify {
  /** When a run fails */
  failed: boolean;
  /** When a run that took over 5 minutes finishes */
  long: boolean;
}

export const RUN_NOTIFY_DEFAULTS: RunNotify = { failed: true, long: false };
export const LONG_MS = 5 * 60_000;
/** Ends older than this aren't told: a burst after a restart, or the flag back on */
export const NOTICE_WINDOW_MS = 15 * 60_000;

export const runNotifyFile = () => path.join(agentosHome(), "run-notify.json");

export function readRunNotify(): RunNotify {
  try {
    const v = JSON.parse(fs.readFileSync(runNotifyFile(), "utf8")) as Partial<
      Record<keyof RunNotify, unknown>
    >;
    return {
      failed:
        typeof v.failed === "boolean" ? v.failed : RUN_NOTIFY_DEFAULTS.failed,
      long: typeof v.long === "boolean" ? v.long : RUN_NOTIFY_DEFAULTS.long,
    };
  } catch {
    return { ...RUN_NOTIFY_DEFAULTS };
  }
}

export function writeRunNotify(patch: Partial<RunNotify>): RunNotify {
  const next = { ...readRunNotify(), ...patch };
  const file = runNotifyFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
  fs.renameSync(tmp, file);
  return next;
}

/** The row facts a notice is made from */
export type NoticeRow = Pick<
  JobRow,
  | "id"
  | "kind"
  | "title"
  | "state"
  | "created_at"
  | "started_at"
  | "ended_at"
  | "end_reason"
  | "end_stage"
  | "machine_id"
  | "changed"
  | "origin_session"
>;

export interface RunNotice {
  kind: "finished";
  title: string;
  body: string;
  sessionId?: string;
  /** The run page's id, for ?run= */
  runId: string;
}

/** What to tell of one ended run, or null to say nothing */
export function runNotice(
  row: NoticeRow,
  machineName: string,
  settings: RunNotify
): RunNotice | null {
  if (row.state === "stopped") return null;
  const ran =
    row.started_at !== null && row.ended_at !== null
      ? Math.max(0, row.ended_at - row.started_at)
      : null;
  const long = ran !== null && ran >= LONG_MS;
  const command = row.kind === "command";
  const runId = `${command ? "command" : "job"}:${row.id}`;
  const title = (row.title || (command ? "Command" : "Job"))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  const base = {
    kind: "finished" as const,
    runId,
    ...(row.origin_session ? { sessionId: row.origin_session } : {}),
  };
  if (row.state === "failed") {
    if (!settings.failed && !(settings.long && long)) return null;
    const where = command
      ? commandHistoryRow(
          { ...row, end_stage: row.end_stage ?? null },
          machineName
        ).where
      : jobHistoryRow({ ...row, changed: row.changed }, machineName).where;
    const took = row.ended_at
      ? durationText(Math.max(0, row.ended_at - row.created_at))
      : null;
    return {
      ...base,
      title: `Failed: ${title} · ${machineName}`,
      body: took ? `${where} after ${took}` : where,
    };
  }
  if (row.state === "done") {
    if (!settings.long || !long || ran === null) return null;
    return {
      ...base,
      title: `Finished: ${title} · ${machineName}`,
      body: `Took ${durationText(ran)}`,
    };
  }
  return null;
}

function machineName(id: string): string {
  if (!id || id === HERE) {
    const name = here().name;
    return name === serverNameOr(null) ? "This server" : name;
  }
  const row = getDb()
    .prepare(`SELECT name FROM machines WHERE id = ?`)
    .get(id) as { name: string } | undefined;
  return row?.name || "A machine";
}

const logFinal = (raw: string | null): boolean => {
  try {
    return raw ? JSON.parse(raw)?.final === true : false;
  } catch {
    return false;
  }
};

/** Records a notice and sends it, as the push settings allow */
function deliver(
  notice: RunNotice,
  config: ReturnType<typeof readPushConfig>,
  send: (msg: PushMessage) => Promise<unknown>
): void {
  const { runId, ...msg } = notice;
  // The run's end, not its chat's turn: the chat isn't marked unread
  const entry = recordNotification({ ...msg, aboutRun: true });
  if (!config.ntfy.enabled && !config.apns.enabled) return;
  if (msg.sessionId && isWatching(msg.sessionId)) return;
  const push: PushMessage = { ...msg };
  const site = config.publicUrl.replace(/\/+$/, "");
  if (site) push.webUrl = `${site}/?run=${encodeURIComponent(runId)}`;
  void send(push)
    .then((report) =>
      setDelivered(entry.id, report as Parameters<typeof setDelivered>[1])
    )
    .catch((error) => console.error("[runs] notify:", error));
}

/**
 * Tells each run that ended in the last 15 minutes and wasn't told yet,
 * once. Never throws into its ticker
 */
export function noticeRunEnds(
  now = Date.now(),
  send: (msg: PushMessage) => Promise<unknown> = sendPush
): number {
  if (isMachineMode()) return 0;
  if (!getFlag("runs")) {
    // Jobs run with Runs off too: an end seen now is marked as passed by,
    // so turning Runs on later never tells of it
    try {
      getDb()
        .prepare(
          `UPDATE machine_jobs SET notified_at = ? WHERE role = 'sent'
             AND state IN ('done', 'failed', 'stopped')
             AND notified_at IS NULL AND ended_at > ?`
        )
        .run(now, now - NOTICE_WINDOW_MS);
    } catch (error) {
      console.error("[runs] notify:", error);
    }
    return 0;
  }
  let told = 0;
  try {
    const settings = readRunNotify();
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT * FROM machine_jobs WHERE role = 'sent'
           AND state IN ('done', 'failed', 'stopped')
           AND notified_at IS NULL AND ended_at > ?`
      )
      .all(now - NOTICE_WINDOW_MS) as (NoticeRow & {
      log_meta: string | null;
    })[];
    const claim = db.prepare(
      `UPDATE machine_jobs SET notified_at = ? WHERE id = ? AND role = 'sent' AND notified_at IS NULL`
    );
    let config: ReturnType<typeof readPushConfig> | null = null;
    for (const row of rows) {
      // A command's end is told once all of its output is here
      if (row.kind === "command" && !logFinal(row.log_meta)) continue;
      if (claim.run(now, row.id).changes === 0) continue;
      const notice = runNotice(row, machineName(row.machine_id), settings);
      if (!notice) continue;
      config ??= readPushConfig();
      deliver(notice, config, send);
      told++;
    }
  } catch (error) {
    console.error("[runs] notify:", error);
  }
  return told;
}

/**
 * What to tell of one ended research run (Labs' Research) or comparison
 * (Compare models), or null: a failed one when "a run fails" is on, a
 * finished one when either switch is on (the owner asked for it and is
 * waiting for it); never a stopped one. A comparison's notice names no model
 */
export function askNotice(
  run: Pick<AskRun, "id" | "kind" | "state" | "question" | "error" | "legs">,
  settings: RunNotify
): RunNotice | null {
  const question = run.question.replace(/\s+/g, " ").trim();
  const short =
    question.length > 100 ? `${question.slice(0, 99).trimEnd()}…` : question;
  const base = { kind: "finished" as const, runId: `ask:${run.id}` };
  if (run.kind === "compare") {
    if (run.state === "failed") {
      if (!settings.failed) return null;
      return {
        ...base,
        title: `Compare failed: ${short}`,
        body: run.error || "Fewer than two models answered.",
      };
    }
    if (run.state !== "done") return null;
    if (!settings.failed && !settings.long) return null;
    const answered = run.legs.filter((l) => l.state === "done").length;
    return {
      ...base,
      title: `Compare ready: ${short}`,
      body: `${answersText(answered)} are in. Pick the best one.`,
    };
  }
  if (run.kind !== "research") return null;
  if (run.state === "failed") {
    if (!settings.failed) return null;
    return {
      ...base,
      title: `Research failed: ${short}`,
      body: run.error || "It stopped before it wrote a report.",
    };
  }
  if (run.state === "done") {
    if (!settings.failed && !settings.long) return null;
    const sources = run.legs.reduce((n, l) => n + (l.sources || 0), 0);
    return {
      ...base,
      title: `Research finished: ${short}`,
      body: `The report is ready, with ${sourcesText(sources)}.`,
    };
  }
  return null;
}

/**
 * Tells each research run or comparison that ended in the last 15 minutes
 * and wasn't told yet, once (claimed on its notified_at). With its flag
 * off, an end seen now is marked as passed by. Never throws into its ticker
 */
export function noticeAskEnds(
  now = Date.now(),
  send: (msg: PushMessage) => Promise<unknown> = sendPush
): number {
  if (isMachineMode()) return 0;
  let told = 0;
  try {
    const store = askStore(getDb());
    const runs = store.untold(now - NOTICE_WINDOW_MS);
    if (runs.length === 0) return 0;
    const on = { research: getFlag("research"), compare: getFlag("compare") };
    const settings = readRunNotify();
    let config: ReturnType<typeof readPushConfig> | null = null;
    for (const run of runs) {
      if (!store.claimNotice(run.id, now) || !on[run.kind]) continue;
      const notice = askNotice(run, settings);
      if (!notice) continue;
      config ??= readPushConfig();
      deliver(notice, config, send);
      told++;
    }
  } catch (error) {
    console.error("[runs] notify research:", error);
  }
  return told;
}
