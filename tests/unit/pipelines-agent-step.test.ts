/**
 * A pipeline's agent step on its machine (lib/pipelines/agent-run.ts),
 * driven through its deps: Claude answers and the answer is the step's
 * output; Claude's session ends early, or Claude can't work, and the step
 * fails; the machine's switches are off and it never starts; a question
 * for the owner is waited for; a stop ends the session. And on the hub
 * (lib/pipelines/hub.ts agentWhyNot): a step only for a linked machine
 * whose "agents" switch is on, on an AgentOS that runs them.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ANSWER_LINE,
  answerOf,
  runAgentStep,
  type AgentLook,
  type AgentRunDeps,
} from "../../lib/pipelines/agent-run";
import { AGENT_WORDS, type AgentWire } from "../../lib/pipelines/extra-steps";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-plagent-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home", ".agent-os");
process.env.HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });

const wire: AgentWire = {
  v: 1,
  run: "pl_000000000001",
  idx: 1,
  chat: false,
  title: "Extras #1 · Fix",
  task: "Fix the failing tests.",
};

function rig(
  looks: AgentLook[],
  over: Partial<AgentRunDeps> = {}
): {
  deps: AgentRunDeps;
  said: string[];
  ended: string[];
  started: { cwd: string; prompt: string; title: string }[];
  stripped: string[];
} {
  let clock = 0;
  let at = 0;
  const said: string[] = [];
  const ended: string[] = [];
  const started: { cwd: string; prompt: string; title: string }[] = [];
  const stripped: string[] = [];
  const deps: AgentRunDeps = {
    allowed: () => true,
    machineName: () => "Mac Studio",
    from: () => "its server",
    strip: async (cwd) => (stripped.push(cwd), 1),
    start: async (input) => (started.push(input), "sess1"),
    look: async () => looks[Math.min(at++, looks.length - 1)],
    end: async (id) => void ended.push(id),
    sleep: async () => void (clock += 3000),
    now: () => clock,
    ...over,
  };
  return { deps, said, ended, started, stripped };
}

const run = (
  deps: AgentRunDeps,
  said: string[],
  signal = new AbortController().signal
) =>
  runAgentStep(
    {
      cmd: "cmd_000000000001",
      wire,
      cwd: "/work/copy",
      say: (l) => said.push(l),
      write: (t) => said.push(t),
      signal,
    },
    deps
  );

test("Claude answers: its answer is the step's output, its session ends", async () => {
  const r = rig([
    { kind: "working" },
    { kind: "waiting", question: "Allow npm test?" },
    { kind: "working" },
    { kind: "done", text: "Fixed 2 tests in login.test.ts.\nAll 40 pass." },
  ]);
  const result = await run(r.deps, r.said);
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(r.stripped, ["/work/copy"]);
  assert.equal(r.started[0].cwd, "/work/copy");
  assert.ok(r.started[0].prompt.includes("Fix the failing tests."));
  assert.equal(r.started[0].title, wire.title);
  assert.deepEqual(r.ended, ["sess1"]);
  assert.ok(
    r.said.includes(
      `AgentOS: ${AGENT_WORDS.waiting("Mac Studio", "Allow npm test?")}`
    )
  );
  const output = r.said.join("\n") + "\n";
  assert.equal(
    answerOf(output),
    "Fixed 2 tests in login.test.ts.\nAll 40 pass."
  );
  assert.ok(output.includes(`\n${ANSWER_LINE}\n`));
});

test("a done look must hold before it counts: a turn that goes on isn't the end", async () => {
  const r = rig([
    { kind: "done", text: "Half way" },
    { kind: "working" },
    { kind: "done", text: "All done" },
  ]);
  assert.deepEqual(await run(r.deps, r.said), { ok: true });
  assert.equal(answerOf(r.said.join("\n")), "All done");
});

test("its session ends before an answer: the step fails, plainly", async () => {
  const r = rig([{ kind: "working" }, { kind: "gone" }]);
  assert.deepEqual(await run(r.deps, r.said), {
    ok: false,
    error: AGENT_WORDS.gone,
  });
  assert.deepEqual(r.ended, ["sess1"]);
  assert.equal(answerOf(r.said.join("\n")), null);
});

test("Claude couldn't work (signed out): a failure, not an answer", async () => {
  const r = rig([{ kind: "done", text: "Not logged in · Please run /login" }]);
  const result = await run(r.deps, r.said);
  assert.equal(result.ok, false);
  assert.match((result as { error: string }).error, /Claude couldn't work/);
});

test("it can't start: the step fails with why", async () => {
  const r = rig([], {
    start: async () => {
      throw new Error("tmux");
    },
  });
  assert.deepEqual(await run(r.deps, r.said), {
    ok: false,
    error: AGENT_WORDS.start_failed,
  });
  assert.deepEqual(r.ended, []);
});

test("the machine's agents switch off: it never starts; turned off midway, it stops", async () => {
  const off = rig([{ kind: "working" }], { allowed: () => false });
  assert.deepEqual(await run(off.deps, off.said), {
    ok: false,
    error: AGENT_WORDS.off_here("Mac Studio"),
  });
  assert.equal(off.started.length, 0);
  let calls = 0;
  const mid = rig([{ kind: "working" }], { allowed: () => calls++ < 2 });
  assert.deepEqual(await run(mid.deps, mid.said), {
    ok: false,
    error: AGENT_WORDS.off_here("Mac Studio"),
  });
  assert.deepEqual(mid.ended, ["sess1"]);
});

test("stopped (its time limit, or Stop): the session ends", async () => {
  const ctrl = new AbortController();
  const r = rig([{ kind: "working" }], {
    sleep: async () => ctrl.abort(),
  });
  assert.deepEqual(await run(r.deps, r.said, ctrl.signal), {
    ok: false,
    error: AGENT_WORDS.stopped,
  });
  assert.deepEqual(r.ended, ["sess1"]);
});

test("the answer in an output: after the last AgentOS line, nothing when none", () => {
  assert.equal(answerOf(""), null);
  assert.equal(answerOf("AgentOS: Claude is working on Mac\n"), null);
  assert.equal(answerOf(`${ANSWER_LINE}\nOnly this\n`), "Only this");
  assert.equal(
    answerOf(`x\n${ANSWER_LINE}\nfirst\n${ANSWER_LINE}\nsecond\n\n`),
    "second"
  );
});

test("on the hub: only a linked machine with agents on, on an AgentOS that runs them", async () => {
  const caps = new Map<string, Set<string>>();
  (globalThis as unknown as Record<string, unknown>).__agentosLinkHub = {
    presence: () => "online",
    hasCap: (id: string, cap: string) => caps.get(id)?.has(cap) ?? false,
    tellAgents: () => {},
    tellUp: () => {},
  };
  const { agentWhyNot, extraWhyNot } = await import("../../lib/pipelines/hub");
  const { CAP_PIPE_AGENT, CAP_PIPELINES } =
    await import("../../lib/link/protocol");
  const target = (agents: number) =>
    ({
      id: "m_00000000000a",
      name: "Mac Studio",
      machine: { id: "m_00000000000a", name: "Mac Studio", agents },
    }) as unknown as Parameters<typeof agentWhyNot>[0];
  // This server itself: never
  assert.equal(
    agentWhyNot({ id: "here", name: "This server", machine: null } as never),
    AGENT_WORDS.not_linked
  );
  // The switch off
  assert.equal(agentWhyNot(target(0)), AGENT_WORDS.agents_off("Mac Studio"));
  // On, but an older AgentOS there: refused before anything is sent
  assert.equal(agentWhyNot(target(1)), AGENT_WORDS.old("Mac Studio"));
  caps.set("m_00000000000a", new Set([CAP_PIPELINES, CAP_PIPE_AGENT]));
  assert.equal(agentWhyNot(target(1)), null);
  const def = { steps: [{ name: "Fix", agent: "Do it." }] };
  assert.equal(extraWhyNot(def, target(1), false), null);
  assert.equal(
    extraWhyNot(def, target(0), true),
    AGENT_WORDS.agents_off("Mac Studio")
  );
  // A pipeline without agent steps doesn't ask
  assert.equal(
    extraWhyNot({ steps: [{ name: "B", run: "make" }] }, target(0), true),
    null
  );
});
