/**
 * Coordinator chats, slice 2: the Work panel answers a waiting worker only
 * through the chat's own path (NeedsYouPage's AskCard → PermissionCard →
 * useAnswerPrompt → POST /api/sessions/[id]/prompt, and /ask for a
 * question screen). These tests hold that path to its rules: an agent is
 * refused a permission request (403, nothing typed), a stale fingerprint
 * or label is refused (409, nothing typed), the owner's fresh answer goes
 * in. No real tmux: a stand-in `tmux` on PATH draws the screen and logs
 * the keys it is sent.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-coord-answer-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = tmp;
process.env.AGENTOS_DISABLE_PUSH = "1";
delete process.env.AGENTOS_MACHINE_MODE;
delete process.env.OIDC_ISSUER;
delete process.env.AUTH_SECRET;
delete process.env.TMUX;
delete process.env.TMUX_PANE;

// The stand-in tmux, first on PATH: never a real tmux server
const bin = path.join(tmp, "bin");
const screen = path.join(tmp, "screen.txt");
const keys = path.join(tmp, "keys.log");
fs.mkdirSync(bin);
fs.writeFileSync(
  path.join(bin, "tmux"),
  `#!/bin/sh
case "$1" in
  capture-pane) cat "${screen}" ;;
  display-message) echo 120 ;;
  send-keys) shift; echo "$*" >> "${keys}" ;;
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

const HOST = "agent.example.com";
let prompt: typeof import("../../app/api/sessions/[id]/prompt/route");
let ask: typeof import("../../app/api/sessions/[id]/ask/route");
let perm: typeof import("../../lib/permission-prompt");
let proof: typeof import("../../lib/user-proof");

before(async () => {
  const log = console.log;
  console.log = () => {};
  try {
    const db = await import("../../lib/db");
    db.getDb()
      .prepare(
        `INSERT INTO sessions (id, name, tmux_name, working_directory, agent_type)
         VALUES ('w1', 'Check every pose', 'claude-w1', ?, 'claude'),
                ('s1', 'Coordinator', 'claude-s1', ?, 'claude')`
      )
      .run(tmp, tmp);
    prompt = await import("../../app/api/sessions/[id]/prompt/route");
    ask = await import("../../app/api/sessions/[id]/ask/route");
    perm = await import("../../lib/permission-prompt");
    proof = await import("../../lib/user-proof");
  } finally {
    console.log = log;
  }
});

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const owner = () => ({
  host: HOST,
  origin: `https://${HOST}`,
  "sec-fetch-site": "same-origin",
  cookie: `${proof.USER_PROOF_COOKIE}=${proof.userSecret()}`,
});
/** The coordinator chat, or a worker, through the MCP tools */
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

function show(text: string) {
  fs.writeFileSync(screen, text);
  fs.rmSync(keys, { force: true });
}

async function fingerprint(): Promise<string> {
  const res = await prompt.GET(
    new Request(
      `https://${HOST}/api/sessions/w1/prompt`
    ) as unknown as import("next/server").NextRequest,
    params("w1")
  );
  const body = (await res.json()) as { prompt: unknown; fingerprint: string };
  assert.ok(body.prompt, "the stand-in screen reads as a prompt");
  return body.fingerprint;
}

test("GET /prompt: the worker's permission request and its fingerprint", async () => {
  show(PERMISSION);
  const fp = await fingerprint();
  const parsed = perm.parsePermissionPrompt(PERMISSION.split("\n"), 120)!;
  assert.equal(fp, perm.promptFingerprint(parsed));
  assert.equal(parsed.options[0].kind, "allow");
});

test("an agent (the coordinator or a worker) can't allow a permission request: 403, nothing typed", async () => {
  show(PERMISSION);
  const fp = await fingerprint();
  for (const who of [
    agent("claude-s1"),
    agent("claude-w1"),
    // Agent markers win over the owner's cookie
    { ...owner(), ...agent("claude-s1") },
  ]) {
    const res = await prompt.POST(
      post("/api/sessions/w1/prompt", who, {
        index: 0,
        label: "Yes",
        fingerprint: fp,
      }),
      params("w1")
    );
    assert.equal(res.status, 403);
    const body = (await res.json()) as { permission?: boolean };
    assert.equal(body.permission, true);
  }
  // Without the owner's proof (a stale tab) it's refused the same way
  const stale = await prompt.POST(
    post(
      "/api/sessions/w1/prompt",
      { ...owner(), cookie: "" },
      { index: 2, label: PERMISSION.split("\n")[10].replace(/^\s*3\. /, "") }
    ),
    params("w1")
  );
  assert.ok(stale.status === 403 || stale.status === 409);
  assert.equal(typed(), "");
});

test("a stale button can't answer a different prompt: 409, nothing typed", async () => {
  show(PERMISSION);
  const fp = await fingerprint();
  // The prompt changed since the card drew it
  show(PERMISSION.replace("xcodebuild test", "rm -rf build"));
  const res = await prompt.POST(
    post("/api/sessions/w1/prompt", owner(), {
      index: 0,
      label: "Yes",
      fingerprint: fp,
    }),
    params("w1")
  );
  assert.equal(res.status, 409);
  const body = (await res.json()) as { fingerprint: string };
  assert.notEqual(body.fingerprint, fp);
  // A label that isn't the option there now
  const wrong = await prompt.POST(
    post("/api/sessions/w1/prompt", owner(), { index: 0, label: "No" }),
    params("w1")
  );
  assert.equal(wrong.status, 409);
  // No prompt on screen at all
  show("just output\n> ");
  const none = await prompt.POST(
    post("/api/sessions/w1/prompt", owner(), {
      index: 0,
      label: "Yes",
      fingerprint: fp,
    }),
    params("w1")
  );
  assert.equal(none.status, 409);
  assert.equal(typed(), "");
});

test("the owner's answer with the fresh fingerprint goes in", async () => {
  show(PERMISSION);
  const fp = await fingerprint();
  const res = await prompt.POST(
    post("/api/sessions/w1/prompt", owner(), {
      index: 2,
      label: "No, and tell Claude what to do differently (esc)",
      fingerprint: fp,
    }),
    params("w1")
  );
  assert.equal(res.status, 200, await res.clone().text());
  const sent = typed().trim().split("\n");
  // Down twice to Deny, then Enter, to the worker's own tmux
  assert.deepEqual(sent, ["-t claude-w1 Down Down", "-t claude-w1 Enter"]);
});

test("POST /ask (a question screen): agents and stale tabs are refused before anything is read", async () => {
  show(PERMISSION);
  const body = {
    questions: [{ question: "Which?", multiSelect: false, optionCount: 2 }],
    answers: [{ picks: [0] }],
  };
  for (const who of [
    agent("claude-s1"),
    agent("claude-w1"),
    { ...owner(), ...agent("claude-s1") },
    { ...owner(), cookie: "" },
  ]) {
    const res = await ask.POST(
      post("/api/sessions/w1/ask", who, body),
      params("w1")
    );
    assert.equal(res.status, 403);
  }
  assert.equal(typed(), "");
});

test("the Work panel answers only through the chat's own card, with the fingerprint", () => {
  const panel = fs.readFileSync(
    path.join(process.cwd(), "components/Coordinator/WorkPanel.tsx"),
    "utf8"
  );
  // No answer route of its own: the card from Needs you, strict
  assert.doesNotMatch(
    panel,
    /\/api\/sessions|send-keys|fetchAsUser|method: "POST"/
  );
  assert.match(
    panel,
    /import \{ AskCard \} from "@\/components\/Notifications\/NeedsYouPage"/
  );
  assert.match(panel, /<AskCard[\s\S]*?\bstrict\b[\s\S]*?\/>/);
  const card = fs.readFileSync(
    path.join(process.cwd(), "components/Notifications/NeedsYouPage.tsx"),
    "utf8"
  );
  assert.match(card, /answer\(option, fingerprint\)/);
  const permission = fs.readFileSync(
    path.join(process.cwd(), "components/Composer/PermissionCard.tsx"),
    "utf8"
  );
  assert.match(permission, /answer\(option, fingerprint\)/);
  const queries = fs.readFileSync(
    path.join(process.cwd(), "data/prompts/queries.ts"),
    "utf8"
  );
  assert.match(
    queries,
    /fetchAsUser\(`\/api\/sessions\/\$\{sessionId\}\/prompt`/
  );
  assert.match(queries, /\.\.\.\(fingerprint \? \{ fingerprint \} : \{\}\)/);
});
