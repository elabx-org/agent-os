/**
 * Labs' Research and Compare models: the engine. One pass follows every
 * run that has a chat
 * (the same look and settle rule as a pipeline's agent step,
 * lib/pipelines/agent-run.ts), stops those past their time, and starts
 * queued runs while fewer than RUNNING_MAX are going. A run has legs: one
 * chat each, with its own agent, model and folder; research has one, a
 * comparison one per model. Its state is its legs' (lib/asks/rules.ts
 * runStateOf, lib/asks/compare.ts compareStateOf). RUNNING_MAX counts
 * runs, of both kinds together, not chats. Everything outside
 * (the store, the chats, the folders, the clock) comes in through AskDeps,
 * so the tests drive it. Server only.
 */

import path from "path";
import { claudeFailure } from "../jobs/types";
import { LOOK_MS, SETTLE_MS, type AgentLook } from "../pipelines/agent-run";
import {
  clipAnswer,
  compareChatName,
  compareErrorOf,
  compareStateOf,
  pickOf,
  positionOf,
  randomOrder,
  revealRefusal,
} from "./compare";
import {
  askTitle,
  comparePrompt,
  countSources,
  researchPrompt,
} from "./prompt";
import { runErrorOf, runStateOf } from "./rules";
import { newAskId, type AskStore } from "./store";
import {
  ASK_WORDS,
  COMPARE_TIME_LIMIT_MS,
  COMPARE_WORDS,
  RUNNING_MAX,
  TIME_LIMIT_MS,
  isLiveAsk,
  type AskKind,
  type AskLeg,
  type AskRun,
  type NewAsk,
} from "./types";

export { LOOK_MS };

export interface AskDeps {
  store: AskStore;
  now(): number;
  /** The run's own folder, under the AgentOS data folder */
  folderFor(id: string): string;
  /**
   * Makes a leg's empty folder: research's with the chat's scoped
   * permissions in it, a comparison's with nothing at all
   */
  prepare(cwd: string, kind: AskKind): Promise<void>;
  /** 0..k-1, at random: a comparison's shown order */
  random(k: number): number;
  /**
   * Starts a leg's chat, on the leg's agent and model; `title` is its name
   * (a comparison's is neutral, "Compare A"). Answers its session id
   */
  start(input: {
    run: AskRun;
    leg: AskLeg;
    cwd: string;
    prompt: string;
    title: string;
  }): Promise<string>;
  look(session: string): Promise<AgentLook>;
  /** The leg's report file, at most REPORT_MAX; null when there is none */
  readReport(cwd: string): Promise<string | null>;
  end(session: string): Promise<void>;
  removeFolder(folder: string): Promise<void>;
  /** When each leg's turn was first seen over, for the settle rule */
  seen: Map<string, number>;
}

/** A leg's folder: the run's own for one leg, leg-<n> inside it for several */
export const legFolder = (run: Pick<AskRun, "folder" | "legs">, n: number) =>
  run.legs.length > 1 ? path.join(run.folder, `leg-${n}`) : run.folder;

const QUESTION_CLIP = 300;
const key = (leg: Pick<AskLeg, "runId" | "n">) => `${leg.runId}:${leg.n}`;

/**
 * A new run, queued; the next pass starts it. A comparison's legs are in
 * the order ticked, and shown in a random order kept with the run
 */
export function createAsk(input: NewAsk, deps: AskDeps): AskRun {
  const id = newAskId();
  const legs =
    input.kind === "compare"
      ? input.choices.map((c) => ({ agent: c.agent, model: c.model }))
      : [{ agent: "claude", model: null }];
  return deps.store.insert({
    id,
    kind: input.kind,
    question: input.question,
    depth: input.kind === "research" ? input.depth : "quick",
    folder: deps.folderFor(id),
    legs,
    shownOrder:
      input.kind === "compare"
        ? randomOrder(legs.length, (k) => deps.random(k))
        : null,
    now: deps.now(),
  });
}

const timeLimitOf = (run: Pick<AskRun, "kind">) =>
  run.kind === "compare" ? COMPARE_TIME_LIMIT_MS : TIME_LIMIT_MS;

/** The run's state from its legs, stored; true when it is over now */
function settleRun(id: string, deps: AskDeps): boolean {
  const run = deps.store.get(id);
  if (!run || !isLiveAsk(run.state)) return false;
  const compare = run.kind === "compare";
  const state = compare ? compareStateOf(run.legs) : runStateOf(run.legs);
  if (isLiveAsk(state)) {
    if (state !== run.state && state !== "queued")
      deps.store.updateRun(id, { state });
    return false;
  }
  deps.store.updateRun(id, {
    state,
    error:
      state === "done"
        ? null
        : compare
          ? compareErrorOf(run.legs)
          : runErrorOf(run.legs),
    ended_at: deps.now(),
  });
  for (const leg of run.legs) deps.seen.delete(key(leg));
  return true;
}

async function endQuietly(session: string | null, deps: AskDeps) {
  if (!session) return;
  await deps
    .end(session)
    .catch((error) => console.error("[asks] end", session, error));
}

/** A leg that is over, with its report (or its chat's last words) */
async function finishLeg(
  run: AskRun,
  leg: AskLeg,
  said: string | null,
  deps: AskDeps
): Promise<void> {
  const text = (said ?? "").trim();
  const failure = said === null ? null : claudeFailure(text);
  const now = deps.now();
  if (failure) {
    deps.store.updateLeg(run.id, leg.n, {
      state: "failed",
      error:
        run.kind === "compare"
          ? `It could not work: ${failure}`
          : `Claude could not work: ${failure}`,
      question: null,
      ended_at: now,
    });
  } else if (run.kind === "compare") {
    // Its answer is its last message; nothing is read from its folder
    const answer = text ? clipAnswer(text) : null;
    deps.store.updateLeg(
      run.id,
      leg.n,
      answer
        ? {
            state: "done",
            answer,
            question: null,
            error: null,
            ended_at: now,
          }
        : {
            state: "failed",
            error: said === null ? ASK_WORDS.gone : COMPARE_WORDS.noAnswer,
            question: null,
            ended_at: now,
          }
    );
  } else {
    const report = await deps
      .readReport(legFolder(run, leg.n))
      .catch(() => null);
    const answer = report?.trim() ? report : text || null;
    if (answer === null && said === null) {
      deps.store.updateLeg(run.id, leg.n, {
        state: "failed",
        error: ASK_WORDS.gone,
        question: null,
        ended_at: now,
      });
    } else {
      deps.store.updateLeg(run.id, leg.n, {
        state: "done",
        answer: answer ?? ASK_WORDS.noReport,
        sources: answer ? countSources(answer) : 0,
        question: null,
        error: null,
        ended_at: now,
      });
    }
  }
  deps.seen.delete(key(leg));
  await endQuietly(leg.sessionId, deps);
}

/** One look at a run that has chats; true when it ended */
async function followRun(run: AskRun, deps: AskDeps): Promise<boolean> {
  const now = deps.now();
  const since = run.startedAt ?? run.createdAt;
  if (now - since >= timeLimitOf(run)) {
    for (const leg of run.legs) {
      if (!isLiveAsk(leg.state)) continue;
      deps.store.updateLeg(run.id, leg.n, {
        state: "failed",
        error: ASK_WORDS.outOfTime,
        question: null,
        ended_at: now,
      });
      await endQuietly(leg.sessionId, deps);
    }
    return settleRun(run.id, deps);
  }
  for (const leg of run.legs) {
    if (!isLiveAsk(leg.state)) continue;
    if (!leg.sessionId) {
      deps.store.updateLeg(run.id, leg.n, {
        state: "failed",
        error: ASK_WORDS.startFailed,
        ended_at: now,
      });
      continue;
    }
    const look = await deps
      .look(leg.sessionId)
      .catch(() => ({ kind: "working" }) as AgentLook);
    if (look.kind === "gone") {
      // Closed once its report was written: that is the answer
      await finishLeg(run, leg, null, deps);
    } else if (look.kind === "waiting") {
      deps.seen.delete(key(leg));
      const question = (look.question ?? "It asks for permission").slice(
        0,
        QUESTION_CLIP
      );
      if (leg.state !== "waiting" || leg.question !== question)
        deps.store.updateLeg(run.id, leg.n, { state: "waiting", question });
    } else if (look.kind === "working") {
      deps.seen.delete(key(leg));
      if (leg.state !== "running" || leg.question !== null)
        deps.store.updateLeg(run.id, leg.n, {
          state: "running",
          question: null,
        });
    } else {
      const first = deps.seen.get(key(leg));
      if (first === undefined) {
        deps.seen.set(key(leg), now);
        if (leg.state !== "running" || leg.question !== null)
          deps.store.updateLeg(run.id, leg.n, {
            state: "running",
            question: null,
          });
      } else if (now - first >= SETTLE_MS) {
        await finishLeg(run, leg, look.text, deps);
      }
    }
  }
  return settleRun(run.id, deps);
}

/** Starts a claimed run's chats */
async function startRun(run: AskRun, deps: AskDeps): Promise<void> {
  const compare = run.kind === "compare";
  for (const leg of run.legs) {
    const cwd = legFolder(run, leg.n);
    try {
      await deps.prepare(cwd, run.kind);
      const session = await deps.start({
        run,
        leg,
        cwd,
        prompt: compare
          ? comparePrompt(run.question)
          : researchPrompt(run.question, run.depth),
        // A comparison's chats say nothing of their model in the sidebar
        title: compare
          ? compareChatName(positionOf(run, leg.n))
          : askTitle(run.question),
      });
      deps.store.updateLeg(run.id, leg.n, {
        session_id: session,
        state: "running",
        started_at: deps.now(),
      });
    } catch (error) {
      console.error("[asks] start", run.id, error);
      deps.store.updateLeg(run.id, leg.n, {
        state: "failed",
        error: ASK_WORDS.startFailed,
        ended_at: deps.now(),
      });
    }
  }
  settleRun(run.id, deps);
}

export interface PassResult {
  started: number;
  ended: number;
}

/** One pass: follow the going runs, then start queued ones while there is room */
export async function askPass(deps: AskDeps): Promise<PassResult> {
  const result: PassResult = { started: 0, ended: 0 };
  for (const run of deps.store.inStates(["running", "waiting"])) {
    try {
      if (await followRun(run, deps)) result.ended++;
    } catch (error) {
      console.error("[asks] follow", run.id, error);
    }
  }
  let going = deps.store.count(["running", "waiting"]);
  for (const run of deps.store.inStates(["queued"])) {
    if (going >= RUNNING_MAX) break;
    if (
      !deps.store.claim(run.id, "queued", {
        state: "running",
        started_at: deps.now(),
      })
    )
      continue;
    going++;
    result.started++;
    await startRun(deps.store.get(run.id) ?? run, deps);
  }
  return result;
}

export type AskActionResult =
  | { ok: true; run: AskRun | null }
  | { ok: false; status: number; error: string };

/** The owner's Stop: its chats end, and it is over */
export async function stopAsk(
  id: string,
  deps: AskDeps
): Promise<AskActionResult> {
  const run = deps.store.get(id);
  if (!run) return { ok: false, status: 404, error: ASK_WORDS.notFound };
  if (!isLiveAsk(run.state))
    return { ok: false, status: 409, error: ASK_WORDS.notGoing };
  const now = deps.now();
  if (
    run.state === "queued" &&
    deps.store.claim(id, "queued", { state: "stopped", ended_at: now })
  ) {
    for (const leg of run.legs)
      deps.store.updateLeg(id, leg.n, { state: "stopped", ended_at: now });
    return { ok: true, run: deps.store.get(id) };
  }
  for (const leg of run.legs) {
    if (!isLiveAsk(leg.state)) continue;
    deps.store.updateLeg(id, leg.n, {
      state: "stopped",
      error: ASK_WORDS.stopped,
      question: null,
      ended_at: now,
    });
    deps.seen.delete(key(leg));
    await endQuietly(leg.sessionId, deps);
  }
  deps.store.updateRun(id, {
    state: "stopped",
    error: ASK_WORDS.stopped,
    ended_at: now,
  });
  return { ok: true, run: deps.store.get(id) };
}

/**
 * The owner's pick of a comparison's answer, by the position it is shown
 * at; its names are shown from then on
 */
export function pickAnswer(
  id: string,
  position: unknown,
  deps: Pick<AskDeps, "store" | "now">
): AskActionResult {
  const run = deps.store.get(id);
  if (!run || run.kind !== "compare")
    return { ok: false, status: 404, error: ASK_WORDS.notFound };
  const pick = pickOf(run, position);
  if (!pick.ok) return pick;
  if (!deps.store.reveal(id, pick.n, deps.now()))
    return { ok: false, status: 409, error: COMPARE_WORDS.shown };
  return { ok: true, run: deps.store.get(id) };
}

/** The owner's "Show names without picking" */
export function revealNames(
  id: string,
  deps: Pick<AskDeps, "store" | "now">
): AskActionResult {
  const run = deps.store.get(id);
  if (!run || run.kind !== "compare")
    return { ok: false, status: 404, error: ASK_WORDS.notFound };
  const refusal = revealRefusal(run);
  if (refusal) return { ok: false, ...refusal };
  if (!deps.store.reveal(id, null, deps.now()))
    return { ok: false, status: 409, error: COMPARE_WORDS.shown };
  return { ok: true, run: deps.store.get(id) };
}

/** The owner's Delete, once it is over: its row and its folder go */
export async function deleteAsk(
  id: string,
  deps: AskDeps
): Promise<AskActionResult> {
  const run = deps.store.get(id);
  if (!run) return { ok: false, status: 404, error: ASK_WORDS.notFound };
  if (isLiveAsk(run.state))
    return { ok: false, status: 409, error: ASK_WORDS.stillGoing };
  await deps.removeFolder(run.folder);
  deps.store.remove(id);
  return { ok: true, run: null };
}

/**
 * At the server's start: a run whose chat is gone (or never started)
 * failed; one whose chat is still there is followed again by the next pass
 */
export async function recoverAsks(deps: AskDeps): Promise<number> {
  let failed = 0;
  const now = deps.now();
  for (const run of deps.store.inStates(["running", "waiting"])) {
    for (const leg of run.legs) {
      if (!isLiveAsk(leg.state)) continue;
      const look = leg.sessionId
        ? await deps.look(leg.sessionId).catch(() => null)
        : ({ kind: "gone" } as AgentLook);
      if (look?.kind !== "gone") continue;
      deps.store.updateLeg(run.id, leg.n, {
        state: "failed",
        error: ASK_WORDS.restarted,
        question: null,
        ended_at: now,
      });
    }
    if (settleRun(run.id, deps)) failed++;
  }
  return failed;
}

/** Every run still going (of one kind) stops: its Labs flag was turned off */
export async function stopAllAsks(
  deps: AskDeps,
  kind?: AskKind
): Promise<number> {
  let n = 0;
  for (const run of deps.store.inStates(["queued", "running", "waiting"])) {
    if (kind && run.kind !== kind) continue;
    const r = await stopAsk(run.id, deps);
    if (r.ok) n++;
  }
  return n;
}
