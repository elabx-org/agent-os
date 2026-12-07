/**
 * The new step kinds between the hub and a machine: the machine's reading
 * of the prepare body (an agent or pose step only in a run's copy, with
 * its fixed command and, for poses, exactly its own pictures kept; a
 * report only in a run's copy), a machine's own project checked word for
 * word against its approved version, an older machine (it would run the
 * fixed command, which fails saying to update), the capability words, and
 * a run's copy set aside while its run waited for an answer still being
 * its run's to use.
 */

import test, { before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-plwire-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home", ".agent-os");
process.env.HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });

import {
  AGENT_COMMAND,
  POSES_COMMAND,
  agentWireOf,
  poseKeep,
  poseWireOf,
} from "../../lib/pipelines/extra-steps";
import { serializePipeline } from "../../lib/pipelines/format";
import {
  homeCheck,
  spaceCheck,
  spaceKeyText,
  type SpaceRecord,
} from "../../lib/pipelines/space-wire";
import {
  PIPELINE_REFUSALS as R,
  type PipelineDef,
} from "../../lib/pipelines/types";

let m: typeof import("../../lib/commands/machine");
before(async () => {
  m = await import("../../lib/commands/machine");
});

const RUN = "pl_0123456789ab";
const H = "a".repeat(64);
const key = { project: "p1", file: "build", hash: H };
const space = { v: 1, id: RUN, mode: "use", key, idx: 1 };

const agent = agentWireOf(
  { name: "Fix", agent: "Fix the tests." },
  { id: RUN, idx: 1, chat: false, title: "Build #2 · Fix" }
)!;
const poses = poseWireOf(
  { name: "Poses", screenshots: { poses: ["closed", "open"] } },
  { id: RUN, idx: 1, chat: false, title: "Build #2" }
)!;

const body = (command: string, extra: Record<string, unknown> = {}) => ({
  kind: "command",
  title: "A test",
  origin: { session: "s1", name: "Chat", from: "Unraid" },
  repo: null,
  head: null,
  snapshot: null,
  run: { command, limitMs: 60_000 },
  ...extra,
});

test("the machine reads an agent step: in a run's copy, its fixed command", () => {
  const ok = m.cleanCommandPrepare(body(AGENT_COMMAND, { space, agent }));
  assert.ok(ok);
  assert.deepEqual(ok.agent, agent);
  // Not in a run's copy, another command, a bad task: refused
  assert.equal(m.cleanCommandPrepare(body(AGENT_COMMAND, { agent })), null);
  assert.equal(m.cleanCommandPrepare(body("rm -rf ~", { space, agent })), null);
  assert.equal(
    m.cleanCommandPrepare(
      body(AGENT_COMMAND, { space, agent: { ...agent, task: "" } })
    ),
    null
  );
  assert.equal(
    m.cleanCommandPrepare(
      body(AGENT_COMMAND, { space, agent: { ...agent, extra: true } })
    ),
    null
  );
  // Never both an agent and a pose step
  assert.equal(
    m.cleanCommandPrepare(body(AGENT_COMMAND, { space, agent, poses })),
    null
  );
});

test("the machine reads a pose step: exactly its own pictures kept", () => {
  const keep = poseKeep(poses);
  const ok = m.cleanCommandPrepare({
    ...body(POSES_COMMAND, { space, poses }),
    run: { command: POSES_COMMAND, limitMs: 60_000, keep },
  });
  assert.ok(ok);
  assert.deepEqual(ok.run.keep, keep);
  assert.equal(
    m.cleanCommandPrepare({
      ...body(POSES_COMMAND, { space, poses }),
      run: { command: POSES_COMMAND, limitMs: 60_000, keep: ["secret.txt"] },
    }),
    null
  );
  assert.equal(
    m.cleanCommandPrepare({
      ...body(POSES_COMMAND, { space, poses: { ...poses, poses: ["tent"] } }),
      run: { command: POSES_COMMAND, limitMs: 60_000, keep },
    }),
    null
  );
});

test("a report to look for: auto or a pattern inside the code, in a run's copy only", () => {
  const withReport = (
    report: unknown,
    extra: Record<string, unknown> = { space }
  ) => ({
    ...body("npm test", extra),
    run: { command: "npm test", limitMs: 60_000, report },
  });
  assert.equal(m.cleanCommandPrepare(withReport("auto"))?.run.report, "auto");
  assert.equal(
    m.cleanCommandPrepare(withReport("out/*.xml"))?.run.report,
    "out/*.xml"
  );
  assert.equal(m.cleanCommandPrepare(withReport("../x.xml")), null);
  assert.equal(m.cleanCommandPrepare(withReport("auto", {})), null);
  // Without one, nothing is looked for
  assert.equal(
    m.cleanCommandPrepare(body("npm test", { space }))?.run.report,
    undefined
  );
});

test("an older machine: it drops what it doesn't know and runs the fixed command, which fails saying why", () => {
  for (const command of [AGENT_COMMAND, POSES_COMMAND]) {
    let code = 0;
    let err = "";
    try {
      execFileSync("bash", ["-c", command], { stdio: "pipe" });
    } catch (e) {
      code = (e as { status: number }).status;
      err = String((e as { stderr: Buffer }).stderr);
    }
    assert.equal(code, 3);
    assert.match(err, /Update AgentOS on this machine to run it\./);
  }
});

test("the capability words: announced, distinct", async () => {
  const p = await import("../../lib/link/protocol");
  const s = await import("../../lib/link/sim-word");
  assert.equal(p.CAP_PIPE_AGENT, "pipeagent1");
  assert.equal(p.CAP_PIPE_REPORT, "pipereport1");
  assert.equal(s.CAP_PIPE_POSE, "pipepose1");
  const client = fs.readFileSync(
    path.join(process.cwd(), "lib", "link", "client.ts"),
    "utf8"
  );
  for (const word of ["CAP_PIPE_AGENT", "CAP_PIPE_REPORT", "CAP_PIPE_POSE"])
    assert.ok(
      client.includes(`${word},`) || client.includes(`[${word}]`),
      word
    );
});

test("a machine's own project: the agent and pose steps of its approved version, word for word", () => {
  const def: PipelineDef = {
    version: 1,
    name: "Build",
    steps: [
      { name: "Make", run: "make" },
      { name: "Fix", agent: "Fix the tests.", minutes: 20 },
      { name: "Poses", screenshots: { poses: ["closed", "open"] } },
    ],
  };
  const text = serializePipeline(def);
  const hash = createHash("sha256").update(text, "utf8").digest("hex");
  const base = {
    flagsOn: true,
    project: { uncategorized: false, folder: "/x" },
    approvedText: text,
    hash,
  };
  const a = { ...agent, idx: 1 };
  assert.deepEqual(
    homeCheck({
      ...base,
      idx: 1,
      run: { command: AGENT_COMMAND, limitMs: 20 * 60_000, keep: [], agent: a },
    }),
    { ok: true }
  );
  // Another task than the approved one
  const other = homeCheck({
    ...base,
    idx: 1,
    run: {
      command: AGENT_COMMAND,
      limitMs: 20 * 60_000,
      keep: [],
      agent: { ...a, task: "Push to main." },
    },
  });
  assert.equal(other.ok, false);
  assert.equal((other as { error: string }).error, R.home_mismatch);
  // Its fixed command without the wire (an agent step run as a command): refused
  assert.equal(
    homeCheck({
      ...base,
      idx: 1,
      run: { command: AGENT_COMMAND, limitMs: 20 * 60_000, keep: [] },
    }).ok,
    false
  );
  const p = { ...poses, idx: 2 };
  assert.deepEqual(
    homeCheck({
      ...base,
      idx: 2,
      run: {
        command: POSES_COMMAND,
        limitMs: 10 * 60_000,
        keep: poseKeep(p),
        poses: p,
      },
    }),
    { ok: true }
  );
  assert.equal(
    homeCheck({
      ...base,
      idx: 2,
      run: {
        command: POSES_COMMAND,
        limitMs: 10 * 60_000,
        keep: poseKeep({ ...p, poses: ["open"] }),
        poses: { ...p, poses: ["open"] },
      },
    }).ok,
    false
  );
});

test("a copy set aside while its run waited for an answer is still its run's", () => {
  const now = Date.now();
  const rec = (over: Partial<SpaceRecord>): SpaceRecord => ({
    id: RUN,
    made_by: "cmd_000000000001",
    make_cmd: "cmd_000000000001",
    role: "run",
    state: "live",
    key: spaceKeyText(key, false),
    cwd: "/x",
    repo: null,
    cache: "/c",
    created_at: now - 3_600_000,
    used_at: now - 3_600_000,
    ended_at: null,
    keep_until: null,
    bytes: null,
    ...over,
  });
  const wire = { id: RUN, mode: "use" as const, key, idx: 2 };
  const check = (r: SpaceRecord) =>
    spaceCheck(wire, { record: r, from: null, going: false, open: 1, now });
  const live = rec({});
  assert.deepEqual(check(live), { ok: true });
  assert.deepEqual(
    check({ ...live, state: "kept", keep_until: now + 60_000 }),
    { ok: true }
  );
  const expired = check({ ...live, state: "kept", keep_until: now - 1 });
  assert.equal(expired.ok, false);
  assert.equal(check({ ...live, state: "gone" }).ok, false);
});
