/**
 * Labs' Compare models: one prompt, answered by two to four models, each
 * in a chat of its own; the owner sees the answers as A, B, C… with the
 * names hidden, picks the best, and the names are then shown.
 *
 * The blinding is here: compareView is the only shape a comparison leaves
 * the server in (its API routes and the Runs page), and until the owner
 * picked or chose to see the names it carries nothing that tells the legs
 * apart but their answers: no agent, model, session or chat name, and the
 * legs in the run's random shown order, keyed by letter. Pure.
 */

import { CLAUDE_MODEL_ALIASES, type ClaudeModelAlias } from "../handoff-types";
import {
  ANSWER_MAX,
  COMPARE_MAX,
  COMPARE_MIN,
  COMPARE_PROMPT_MAX,
  COMPARE_WORDS,
  RUNNING_MAX,
  isLiveAsk,
  type AskLeg,
  type AskRun,
  type AskState,
  type CompareChoice,
  type LegState,
} from "./types";
import { parseNewAsk, workingText, type AskRefusal } from "./rules";

const FAMILY: Record<ClaudeModelAlias, string> = {
  fable: "Fable",
  opus: "Opus",
  sonnet: "Sonnet",
  haiku: "Haiku",
};

/** Claude on each of its aliases */
export const CLAUDE_CHOICES: CompareChoice[] = CLAUDE_MODEL_ALIASES.map(
  (alias) => ({
    id: `claude:${alias}`,
    agent: "claude",
    model: alias,
    name: `Claude ${FAMILY[alias]}`,
  })
);

/**
 * What can be ticked: Claude's models. Codex and Gemini are left out on
 * purpose: AgentOS tells a chat's turn is over, and reads its last
 * message, from Claude's transcript alone (lib/session-reply-context.ts
 * answers null for any other agent, so lib/pipelines/agent-session.ts
 * lookAtSession says "working" for ever). A Codex or Gemini leg would
 * never finish; each would be { id: "codex", agent: "codex", model: null }
 * once that can be told
 */
export function compareChoices(): CompareChoice[] {
  return CLAUDE_CHOICES;
}

/** A leg's choice id: "claude:sonnet", "codex" */
export const choiceIdOf = (leg: Pick<AskLeg, "agent" | "model">) =>
  leg.agent === "claude" && leg.model ? `claude:${leg.model}` : leg.agent;

/** A leg's display name: "Claude Sonnet", "Codex" */
export function choiceNameOf(leg: Pick<AskLeg, "agent" | "model">): string {
  const id = choiceIdOf(leg);
  const known = CLAUDE_CHOICES.find((c) => c.id === id);
  if (known) return known.name;
  const agent = leg.agent.charAt(0).toUpperCase() + leg.agent.slice(1);
  return leg.model ? `${agent} ${leg.model}` : agent;
}

/** The ticked models from POST /api/asks's `models`, or what is wrong */
export function parseCompareModels(
  models: unknown,
  choices: CompareChoice[]
): { ok: true; choices: CompareChoice[] } | { ok: false; error: string } {
  if (!Array.isArray(models) || models.some((m) => typeof m !== "string"))
    return { ok: false, error: COMPARE_WORDS.models };
  if (models.length < COMPARE_MIN || models.length > COMPARE_MAX)
    return { ok: false, error: COMPARE_WORDS.models };
  if (new Set(models).size !== models.length)
    return { ok: false, error: COMPARE_WORDS.twice };
  const picked: CompareChoice[] = [];
  for (const id of models as string[]) {
    const choice = choices.find((c) => c.id === id);
    if (!choice) return { ok: false, error: COMPARE_WORDS.unknownModel };
    picked.push(choice);
  }
  return { ok: true, choices: picked };
}

/** A new run from POST /api/asks's body: research, or a comparison of these choices */
export function parseAskBody(
  body: unknown,
  choices: () => CompareChoice[]
): ReturnType<typeof parseNewAsk> {
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b !== "object" || Array.isArray(b) || b.kind !== "compare")
    return parseNewAsk(body);
  const bad = (code: string, error: string): AskRefusal => ({
    status: 400,
    code,
    error,
  });
  if (typeof b.question !== "string")
    return { ok: false, refusal: bad("question", COMPARE_WORDS.prompt) };
  const problem = comparePromptProblem(b.question);
  if (problem)
    return {
      ok: false,
      refusal: bad(
        problem === COMPARE_WORDS.prompt ? "question" : "too_long",
        problem
      ),
    };
  const models = parseCompareModels(b.models, choices());
  if (!models.ok) return { ok: false, refusal: bad("models", models.error) };
  return {
    ok: true,
    ask: {
      kind: "compare",
      question: b.question.trim(),
      choices: models.choices,
    },
  };
}

/** A prompt's trouble, or null: typed, and not too long */
export function comparePromptProblem(text: string): string | null {
  if (!text.trim()) return COMPARE_WORDS.prompt;
  if (text.trim().length > COMPARE_PROMPT_MAX) return COMPARE_WORDS.tooLong;
  return null;
}

/** A random order of 0..n-1 (Fisher-Yates); `rand(k)` is 0..k-1 */
export function randomOrder(n: number, rand: (k: number) => number): number[] {
  const order = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = rand(i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

/** The stored shown order, when it is a whole order of the legs; else 0..n-1 */
export function shownOrderOf(text: string | null, n: number): number[] {
  const plain = Array.from({ length: n }, (_, i) => i);
  if (!text) return plain;
  try {
    const order = JSON.parse(text) as unknown;
    if (
      Array.isArray(order) &&
      order.length === n &&
      order.every((v) => Number.isInteger(v) && v >= 0 && v < n) &&
      new Set(order).size === n
    )
      return order as number[];
  } catch {}
  return plain;
}

/** "A", "B"… by shown position */
export const letterOf = (position: number) =>
  String.fromCharCode(65 + position);

/** A leg's chat's name in the sidebar: nothing of its model */
export const compareChatName = (position: number) =>
  `Compare ${letterOf(position)}`;

/** The leg shown at each position */
export function legsInShownOrder(run: Pick<AskRun, "legs" | "shownOrder">) {
  const order = shownOrderOf(run.shownOrder, run.legs.length);
  return order
    .map((n) => run.legs.find((l) => l.n === n))
    .filter((l): l is AskLeg => !!l);
}

/** Where a leg is shown, 0-based; -1 when it isn't one of the run's */
export function positionOf(
  run: Pick<AskRun, "legs" | "shownOrder">,
  n: number
): number {
  return legsInShownOrder(run).findIndex((l) => l.n === n);
}

/** The words that give an agent away, whole words, any case */
const NAME_WORDS: Record<string, string[]> = {
  claude: ["claude", "anthropic"],
  codex: ["codex", "gpt", "chatgpt", "openai"],
  gemini: ["gemini", "bard", "google", "deepmind"],
};

const wordsOf = (leg: Pick<AskLeg, "agent" | "model">) => [
  ...(NAME_WORDS[leg.agent] ?? [leg.agent.toLowerCase()]),
  ...(leg.model ? [leg.model.toLowerCase()] : []),
];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const hasWord = (text: string, words: string[]) =>
  words.length > 0 &&
  new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${words.map(escape).join("|")})(?![\\p{L}\\p{N}])`,
    "iu"
  ).test(text);

/** The answer names its own model or maker ("Claude", "Sonnet", "Anthropic") */
export function namesItself(
  answer: string | null,
  leg: Pick<AskLeg, "agent" | "model">
): boolean {
  return !!answer && hasWord(answer, wordsOf(leg));
}

/** Any model's or maker's name, or a model id: for words shown before the reveal */
const ANY_NAME = [...Object.values(NAME_WORDS).flat(), ...CLAUDE_MODEL_ALIASES];
const mentionsAnyName = (text: string) =>
  hasWord(text, ANY_NAME) || /claude-|gpt-|gemini-/i.test(text);

/** The answer text kept for a leg: at most ANSWER_MAX bytes, whole characters */
export function clipAnswer(text: string): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= ANSWER_MAX) return text;
  return buf.subarray(0, ANSWER_MAX).toString("utf8").replace(/�$/, "");
}

/**
 * A comparison's state from its legs': as research's while one goes, then
 * done when at least two answered, stopped when the owner stopped them
 * all, else failed
 */
export function compareStateOf(legs: Pick<AskLeg, "state">[]): AskState {
  if (legs.length === 0) return "failed";
  if (legs.some((l) => l.state === "waiting")) return "waiting";
  if (legs.some((l) => l.state === "running")) return "running";
  if (legs.some((l) => l.state === "queued")) return "queued";
  if (legs.filter((l) => l.state === "done").length >= COMPARE_MIN)
    return "done";
  if (legs.every((l) => l.state === "stopped")) return "stopped";
  return "failed";
}

/** A comparison's error once it failed */
export function compareErrorOf(legs: Pick<AskLeg, "state">[]): string | null {
  return compareStateOf(legs) === "failed" ? COMPARE_WORDS.tooFew : null;
}

/** One answer as the owner sees it */
export interface CompareAnswer {
  /** 0-based, in the shown order */
  position: number;
  /** "A" */
  letter: string;
  state: LegState;
  /** The chat's last message (Markdown), once it answered */
  answer: string | null;
  /** The permission question its chat waits on */
  asking: string | null;
  error: string | null;
  /** From its start to its end, once it is over */
  durationMs: number | null;
  /** The answer's text names its own model or maker */
  mayNameModel: boolean;
  /** Only once the names are shown: */
  picked?: boolean;
  /** "Claude Sonnet" */
  name?: string;
  /** Its chat, while AgentOS still lists it */
  sessionId?: string | null;
}

/** A comparison as it leaves the server, blinded until the reveal */
export interface CompareView {
  id: string;
  kind: "compare";
  question: string;
  state: AskState;
  error: string | null;
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
  /** The names are shown (the owner picked, or asked to see them) */
  revealed: boolean;
  revealedAt: number | null;
  /** The shown position the owner picked; null before or without a pick */
  picked: number | null;
  answers: CompareAnswer[];
  /** "Working, 2 min"; "Waiting for a free place…"; null once over */
  progress: string | null;
}

/**
 * The only shape a comparison is sent in. Before the reveal, words that
 * could carry a name (a failure's text, a permission question) give way
 * to plain ones when they name any model
 */
export function compareView(
  run: AskRun,
  exists: (sessionId: string) => boolean,
  now: number
): CompareView {
  const revealed = run.revealedAt !== null;
  const blind = (text: string | null, plain: string | null) =>
    text && !revealed && mentionsAnyName(text) ? plain : text;
  const answers = legsInShownOrder(run).map((leg, position): CompareAnswer => {
    const over = !isLiveAsk(leg.state);
    const base: CompareAnswer = {
      position,
      letter: letterOf(position),
      state: leg.state,
      answer: leg.state === "done" ? leg.answer : null,
      asking:
        leg.state === "waiting"
          ? blind(leg.question, "It asks for permission")
          : null,
      error: blind(leg.error, COMPARE_WORDS.couldNot),
      durationMs:
        over && leg.startedAt !== null && leg.endedAt !== null
          ? Math.max(0, leg.endedAt - leg.startedAt)
          : null,
      mayNameModel: leg.state === "done" && namesItself(leg.answer, leg),
    };
    if (!revealed) return base;
    return {
      ...base,
      picked: run.pick === leg.n,
      name: choiceNameOf(leg),
      sessionId: leg.sessionId && exists(leg.sessionId) ? leg.sessionId : null,
    };
  });
  const live = isLiveAsk(run.state);
  return {
    id: run.id,
    kind: "compare",
    question: run.question,
    state: run.state,
    error: run.error,
    createdAt: run.createdAt,
    startedAt: run.startedAt,
    endedAt: live ? null : run.endedAt,
    revealed,
    revealedAt: run.revealedAt,
    picked: revealed && run.pick !== null ? positionOf(run, run.pick) : null,
    answers,
    progress:
      run.state === "queued"
        ? `Waiting for a free place. At most ${RUNNING_MAX} run at once.`
        : live
          ? workingText(now - (run.startedAt ?? run.createdAt))
          : null,
  };
}

/** The pick's leg, by the position it is shown at, or why it can't be */
export function pickOf(
  run: AskRun,
  position: unknown
): { ok: true; n: number } | { ok: false; status: number; error: string } {
  if (isLiveAsk(run.state))
    return { ok: false, status: 409, error: COMPARE_WORDS.notOver };
  if (run.revealedAt !== null)
    return { ok: false, status: 409, error: COMPARE_WORDS.shown };
  const legs = legsInShownOrder(run);
  if (
    typeof position !== "number" ||
    !Number.isInteger(position) ||
    position < 0 ||
    position >= legs.length
  )
    return { ok: false, status: 400, error: COMPARE_WORDS.noSuchAnswer };
  const leg = legs[position];
  if (leg.state !== "done" || !leg.answer)
    return { ok: false, status: 409, error: COMPARE_WORDS.notAnswered };
  return { ok: true, n: leg.n };
}

/** Whether the names may be shown without a pick now, or why not */
export function revealRefusal(
  run: AskRun
): { status: number; error: string } | null {
  if (isLiveAsk(run.state))
    return { status: 409, error: COMPARE_WORDS.notOver };
  if (run.revealedAt !== null)
    return { status: 409, error: COMPARE_WORDS.shown };
  return null;
}

export interface TallyLine {
  id: string;
  /** Comparisons with a pick it was in */
  compared: number;
  /** Of those, how many it was picked in */
  picked: number;
}

/**
 * For each choice: the comparisons with a pick it was in, and how often
 * it was picked. A comparison without a pick counts for none, so a blind
 * one still going never shows here
 */
export function compareTally(
  runs: AskRun[],
  choices: Pick<CompareChoice, "id">[]
): TallyLine[] {
  const lines = new Map(
    choices.map((c) => [c.id, { id: c.id, compared: 0, picked: 0 }])
  );
  for (const run of runs) {
    if (run.kind !== "compare" || run.pick === null) continue;
    const ids = new Set(run.legs.map(choiceIdOf));
    for (const id of ids) {
      const line = lines.get(id);
      if (line) line.compared++;
    }
    const pickedLeg = run.legs.find((l) => l.n === run.pick);
    const line = pickedLeg ? lines.get(choiceIdOf(pickedLeg)) : undefined;
    if (line) line.picked++;
  }
  return [...lines.values()];
}

/** "Picked 3 of 5"; "No picks yet" */
export function tallyText(line: Pick<TallyLine, "compared" | "picked">) {
  return line.compared === 0
    ? "No picks yet"
    : `Picked ${line.picked} of ${line.compared}`;
}

/** "3 answers" */
export const answersText = (n: number) =>
  `${n} ${n === 1 ? "answer" : "answers"}`;

/** "You picked B. A was Claude Opus, B was Claude Sonnet." */
export function revealLine(view: Pick<CompareView, "answers" | "picked">) {
  const names = view.answers
    .filter((a) => a.name)
    .map((a) => `${a.letter} was ${a.name}`)
    .join(", ");
  const pick =
    view.picked !== null ? `You picked ${letterOf(view.picked)}. ` : "";
  return names ? `${pick}${names}.` : pick.trim();
}

/** A run as the owner's page gets it: a comparison only ever blinded */
export function ownerAsk(
  run: AskRun,
  exists: (sessionId: string) => boolean,
  now: number
): AskRun | CompareView {
  return run.kind === "compare" ? compareView(run, exists, now) : run;
}
