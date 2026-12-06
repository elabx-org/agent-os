/**
 * Coordinator chats, slice 3: "Answered today". An answer the owner gives a
 * worker from the Work panel (via: "work") is recorded with its task, the
 * question's one line, the label chosen and when, and shown for a day; a
 * question screen with several questions (AskUserQuestion) is answered from
 * the panel end to end through POST /ask, its labels read from the
 * worker's own transcript. Nothing is recorded for an agent, a refused
 * answer, an answer from elsewhere, or with the flag off; typed words are
 * never kept. No real tmux: a stand-in draws the screen and logs the keys.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "agentos-coord-answered-"))
);
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, "claude");
process.env.AGENTOS_DISABLE_PUSH = "1";
delete process.env.AGENTOS_MACHINE_MODE;
delete process.env.OIDC_ISSUER;
delete process.env.AUTH_SECRET;
delete process.env.TMUX;
delete process.env.TMUX_PANE;

const bin = path.join(tmp, "bin");
const screen = path.join(tmp, "screen.txt");
const keys = path.join(tmp, "keys.log");
const steps = path.join(tmp, "steps");
fs.mkdirSync(bin);
fs.mkdirSync(steps);
// The stand-in tmux: the screen, a width, the pane's pid, and the keys.
// With step files (steps/1.txt, 2.txt, ...) each key shows the next one,
// as Claude's question screen moves on
fs.writeFileSync(
  path.join(bin, "tmux"),
  `#!/bin/sh
case "$1" in
  capture-pane) cat "${screen}" ;;
  display-message)
    case "$*" in
      *pane_pid*) echo 4242 ;;
      *) echo 120 ;;
    esac ;;
  send-keys)
    shift; echo "$*" >> "${keys}"
    n=$(cat "${steps}/at" 2>/dev/null || echo 0); n=$((n + 1))
    echo "$n" > "${steps}/at"
    if [ -f "${steps}/$n.txt" ]; then cp "${steps}/$n.txt" "${screen}"; fi ;;
  *) exit 0 ;;
esac
`,
  { mode: 0o755 }
);
process.env.PATH = `${bin}:${process.env.PATH}`;

const PERMISSION = [
  "some output",
  "────────────────────────────────────────",
  " Bash command",
  "",
  "   xcodebuild test -scheme FeatherBuilder",
  "   Run the unit tests",
  "",
  " Do you want to proceed?",
  " ❯ 1. Yes",
  "   2. Yes, and don't ask again for xcodebuild commands in /work",
  "   3. No, and tell Claude what to do differently (esc)",
  "",
  " Esc to cancel · Tab to amend",
].join("\n");

const fixture = (name: string) =>
  fs.readFileSync(
    path.join(__dirname, "fixtures", "ask-screen", `${name}.txt`),
    "utf8"
  );

const QUESTIONS = [
  {
    question: "Where should the cache live?",
    header: "Storage",
    multiSelect: false,
    options: [
      { label: "SQLite table", description: "A table" },
      { label: "In memory", description: "Fast" },
      { label: "JSON file", description: "Simple" },
    ],
  },
  {
    question: "Which checks should I run?",
    header: "Checks",
    multiSelect: true,
    options: [
      { label: "Unit tests" },
      { label: "Typecheck" },
      { label: "Mirror e2e" },
      { label: "iOS compile" },
    ],
  },
];

const HOST = "agent.example.com";
type Handler = (r: Request, ctx?: unknown) => Promise<Response>;
let prompt: typeof import("../../app/api/sessions/[id]/prompt/route");
let ask: typeof import("../../app/api/sessions/[id]/ask/route");
let one: { GET: Handler };
let proof: typeof import("../../lib/user-proof");
let flags: typeof import("../../lib/flags");
let dbm: typeof import("../../lib/db");
let storeMod: typeof import("../../lib/coordinator/store");
let types: typeof import("../../lib/coordinator/types");
let planId = "";

before(async () => {
  const log = console.log;
  console.log = () => {};
  try {
    dbm = await import("../../lib/db");
    dbm
      .getDb()
      .prepare(
        `INSERT INTO sessions (id, name, tmux_name, working_directory, agent_type)
         VALUES ('w1', 'Check every pose', 'claude-w1', ?, 'claude'),
                ('s1', 'Coordinator', 'claude-s1', ?, 'claude')`
      )
      .run(tmp, tmp);
    prompt = await import("../../app/api/sessions/[id]/prompt/route");
    ask = await import("../../app/api/sessions/[id]/ask/route");
    one = (await import("../../app/api/coordinator/[id]/route")) as never;
    proof = await import("../../lib/user-proof");
    flags = await import("../../lib/flags");
    storeMod = await import("../../lib/coordinator/store");
    types = await import("../../lib/coordinator/types");
  } finally {
    console.log = log;
  }
  flags.setFlags({ coordinator: true });
  // A plan whose first task's worker is w1, waiting for the owner
  const store = storeMod.coordStore();
  const plan = store.insert(
    {
      sessionId: "s1",
      title: "Ship the closed layout fix",
      slots: 2,
      tasks: [
        {
          title: "Check every pose",
          text: "Check every pose",
          machine: null,
          dependsOnIds: [],
          dependsOnNew: [],
          isolate: false,
        },
      ],
    },
    null
  );
  planId = plan.id;
  assert.ok(store.claimStart(plan.tasks[0]));
  store.setWorker(plan.tasks[0].id, "w1", "Check every pose");
  // The worker's transcript, where its question's labels are read
  const sid = "11111111-2222-3333-4444-555555555555";
  const dir = path.join(
    process.env.CLAUDE_CONFIG_DIR!,
    "projects",
    tmp.replace(/[^a-zA-Z0-9]/g, "-")
  );
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(process.env.CLAUDE_CONFIG_DIR!, "sessions"), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(process.env.CLAUDE_CONFIG_DIR!, "sessions", "4242.json"),
    JSON.stringify({ sessionId: sid, cwd: tmp, pid: 4242 })
  );
  const at = new Date().toISOString();
  fs.writeFileSync(
    path.join(dir, `${sid}.jsonl`),
    [
      {
        type: "user",
        uuid: "u1",
        timestamp: at,
        sessionId: sid,
        message: { role: "user", content: "Ask me two things" },
      },
      {
        type: "assistant",
        uuid: "a1",
        timestamp: at,
        sessionId: sid,
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "toolu_1",
              name: "AskUserQuestion",
              input: { questions: QUESTIONS },
            },
          ],
        },
      },
    ]
      .map((l) => JSON.stringify(l))
      .join("\n") + "\n"
  );
});

after(() => {
  try {
    flags.setFlags({ coordinator: false });
  } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
});

const owner = () => ({
  host: HOST,
  origin: `https://${HOST}`,
  "sec-fetch-site": "same-origin",
  cookie: `${proof.USER_PROOF_COOKIE}=${proof.userSecret()}`,
});
const agent = (tmux = "claude-s1") => ({
  host: "127.0.0.1:3011",
  "x-agentos-origin": "agent",
  "x-agentos-actor": tmux,
});
const params = (id: string) => ({ params: Promise.resolve({ id }) });

function post(url: string, headers: Record<string, string>, body: unknown) {
  return new Request(`https://${HOST}${url}`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(body),
  }) as unknown as import("next/server").NextRequest;
}

const typed = () => (fs.existsSync(keys) ? fs.readFileSync(keys, "utf8") : "");
function show(text: string, next: string[] = []) {
  fs.writeFileSync(screen, text);
  fs.rmSync(keys, { force: true });
  for (const f of fs.readdirSync(steps)) fs.rmSync(path.join(steps, f));
  next.forEach((t, i) => fs.writeFileSync(path.join(steps, `${i + 1}.txt`), t));
}
const clear = () => dbm.getDb().exec(`DELETE FROM coordinator_answers`);
const rows = () =>
  dbm
    .getDb()
    .prepare(`SELECT * FROM coordinator_answers ORDER BY at, rowid`)
    .all() as Record<string, unknown>[];

async function answered() {
  const res = await one.GET(
    new Request(`https://${HOST}/api/coordinator/${planId}`, {
      headers: owner(),
    }),
    params(planId)
  );
  assert.equal(res.status, 200);
  return ((await res.json()) as { answered: Record<string, unknown>[] })
    .answered;
}

async function fingerprint(): Promise<string> {
  const res = await prompt.GET(
    new Request(
      `https://${HOST}/api/sessions/w1/prompt`
    ) as unknown as import("next/server").NextRequest,
    params("w1")
  );
  return ((await res.json()) as { fingerprint: string }).fingerprint;
}

test("a permission answer from the Work panel: its task, the question's line, the label and when", async () => {
  clear();
  show(PERMISSION);
  const fp = await fingerprint();
  const before = Date.now();
  const res = await prompt.POST(
    post("/api/sessions/w1/prompt", owner(), {
      index: 0,
      label: "Yes",
      fingerprint: fp,
      via: "work",
    }),
    params("w1")
  );
  assert.equal(res.status, 200, await res.clone().text());
  assert.deepEqual(typed().trim().split("\n"), ["-t claude-w1 Enter"]);
  const list = await answered();
  assert.equal(list.length, 1);
  const plan = storeMod.coordStore().get(planId)!;
  assert.equal(list[0].taskId, plan.tasks[0].id);
  assert.equal(
    list[0].question,
    "Bash command: xcodebuild test -scheme FeatherBuilder"
  );
  assert.equal(list[0].choice, "Yes");
  assert.ok((list[0].at as number) >= before);
  // Only those columns are kept: no screen, no description
  assert.deepEqual(Object.keys(rows()[0]).sort(), [
    "at",
    "choice",
    "id",
    "plan_id",
    "question",
    "task_id",
  ]);
});

test("nothing is recorded for an answer from elsewhere, an agent's, a stale one, or with the flag off", async () => {
  clear();
  show(PERMISSION);
  // From the chat itself (no via)
  let fp = await fingerprint();
  const here = await prompt.POST(
    post("/api/sessions/w1/prompt", owner(), {
      index: 2,
      label: "No, and tell Claude what to do differently (esc)",
      fingerprint: fp,
    }),
    params("w1")
  );
  assert.equal(here.status, 200);
  // An agent claiming the panel: refused, nothing typed or kept
  show(PERMISSION);
  fp = await fingerprint();
  const bot = await prompt.POST(
    post("/api/sessions/w1/prompt", agent(), {
      index: 0,
      label: "Yes",
      fingerprint: fp,
      via: "work",
    }),
    params("w1")
  );
  assert.equal(bot.status, 403);
  assert.equal(typed(), "");
  // A stale tap: refused
  const stale = await prompt.POST(
    post("/api/sessions/w1/prompt", owner(), {
      index: 0,
      label: "No",
      via: "work",
    }),
    params("w1")
  );
  assert.equal(stale.status, 409);
  // The flag off: answered, not recorded
  flags.setFlags({ coordinator: false });
  try {
    const off = await prompt.POST(
      post("/api/sessions/w1/prompt", owner(), {
        index: 0,
        label: "Yes",
        fingerprint: fp,
        via: "work",
      }),
      params("w1")
    );
    assert.equal(off.status, 200);
  } finally {
    flags.setFlags({ coordinator: true });
  }
  assert.equal(rows().length, 0);
});

/** Q2 with rows 1 and 3 ticked, the cursor on `at` */
function ticked(at: number | "submit"): string {
  let t = fixture("03-multi-1-3").replace(
    "❯ 1. [✔] Unit tests",
    "  1. [✔] Unit tests"
  );
  if (at === "submit") return t.replace("     Submit", "❯    Submit");
  const rows: Record<number, string> = {
    1: "1. [✔] Unit tests",
    2: "2. [ ] Typecheck",
    3: "3. [✔] Mirror e2e",
    4: "4. [ ] iOS compile",
    5: "5. [ ] Type something",
  };
  t = t.replace(`  ${rows[at]}`, `❯ ${rows[at]}`);
  return t;
}

test("a question screen with two questions, answered from the panel end to end", async () => {
  clear();
  // Claude's screen as each key lands: the first question's pick moves to
  // the second; ticks; down to Submit; the review; submitted
  show(fixture("01-q1"), [
    fixture("07-q2"),
    ticked(1),
    ticked(2),
    ticked(3),
    ticked(4),
    ticked(5),
    ticked("submit"),
    fixture("13-review2"),
    "All done\n\n> ",
  ]);
  const body = {
    questions: QUESTIONS.map((q) => ({
      question: q.question,
      multiSelect: q.multiSelect,
      optionCount: q.options.length,
    })),
    answers: [{ picks: [1] }, { picks: [0, 2] }],
    via: "work",
  };
  // Only the owner: an agent or a stale tab is refused, nothing typed
  for (const who of [agent(), agent("claude-w1"), { ...owner(), cookie: "" }]) {
    const r = await ask.POST(
      post("/api/sessions/w1/ask", who, body),
      params("w1")
    );
    assert.equal(r.status, 403);
  }
  assert.equal(typed(), "");
  const res = await ask.POST(
    post("/api/sessions/w1/ask", owner(), body),
    params("w1")
  );
  assert.equal(res.status, 200, await res.clone().text());
  // Into the worker's own tmux: 2, tick 1, down to Submit, Enter, submit
  assert.deepEqual(typed().trim().split("\n"), [
    "-t claude-w1 2",
    "-t claude-w1 1",
    "-t claude-w1 Down",
    "-t claude-w1 Down",
    "-t claude-w1 Down",
    "-t claude-w1 Down",
    "-t claude-w1 Down",
    "-t claude-w1 Enter",
    "-t claude-w1 1",
  ]);
  // Each question in Answered, its labels from the worker's transcript
  assert.deepEqual(
    (await answered()).map((a) => [a.question, a.choice]).sort(),
    [
      ["Where should the cache live?", "In memory"],
      ["Which checks should I run?", "Unit tests, Mirror e2e"],
    ]
  );
});

test("your own words on a question: only 'Your own answer' is kept, never the words", async () => {
  clear();
  const server = await import("../../lib/coordinator/server");
  const session = dbm.queries.getSession(dbm.getDb()).get("w1") as never;
  const lines = await server.workAskLines(
    session,
    QUESTIONS.map((q) => ({
      question: q.question,
      multiSelect: q.multiSelect,
      optionCount: q.options.length,
    })),
    [
      { picks: [], other: "Redis, please" },
      { picks: [3], other: "and lint" },
    ]
  );
  assert.deepEqual(lines, [
    { question: "Where should the cache live?", choice: "Your own answer" },
    {
      question: "Which checks should I run?",
      choice: "iOS compile, Your own answer",
    },
  ]);
  assert.ok(server.recordWorkLines("w1", lines!));
  const kept = JSON.stringify(rows());
  assert.ok(!kept.includes("Redis") && !kept.includes("lint"), kept);
  // Not a plan's worker: nothing
  const other = { ...(session as object), id: "s1" } as never;
  assert.equal(await server.workAskLines(other, [], []), null);
});

test("only the last day shows; a week's answers are kept, older ones pruned", async () => {
  clear();
  const store = storeMod.coordStore();
  const plan = store.get(planId)!;
  const now = Date.now();
  const add = (at: number, choice: string) =>
    store.addAnswer(
      { planId, taskId: plan.tasks[0].id, question: "Q", choice },
      at
    );
  add(now - 1000, "Recent");
  add(now - types.ANSWERED_MS - 1000, "Yesterday");
  add(now - types.ANSWERS_KEEP_MS - 1000, "Old");
  assert.deepEqual(
    (await answered()).map((a) => a.choice),
    ["Recent"]
  );
  store.pruneAnswers(now - types.ANSWERS_KEEP_MS);
  assert.deepEqual(
    rows().map((r) => r.choice),
    ["Yesterday", "Recent"]
  );
});
