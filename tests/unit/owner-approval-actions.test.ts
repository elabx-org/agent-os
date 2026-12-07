/**
 * Phone approval's Tier A table (lib/owner-approval/actions.ts): every
 * kind from its real route and body, turning off or lowering never Tier A,
 * unknown routes and hostile bodies null, parameters bounded.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  ACTION_KINDS,
  ACTION_NAMES,
  ACTION_TEMPLATES,
  PARAM_MAX,
  cleanParam,
  deriveAction,
  copyFullAccessAction,
  cycleAction,
  fullAccessAction,
  hooksAction,
  jobRuleAction,
  matchTierARoute,
  newFullAccessAction,
  raiseAction,
  shareAction,
  takeSettingsAction,
  triggerAction,
  renderAction,
  type ActionContext,
  type ActionKind,
  type PushBefore,
} from "../../lib/owner-approval/actions";
import { FLAG_DEFAULTS, FLAG_NAMES } from "../../lib/flag-names";

const NAMES: Record<string, string> = {
  "machine:m_0123456789ab": "Mac Studio",
  "session:s1": "Fix the login",
  "project:p1": "AgentOS",
  "todo:todo_0123456789ab": "Write the docs",
  "account:work": "Work",
};
const names: ActionContext["name"] = (what, id) =>
  NAMES[`${what}:${id}`] ?? null;

const ctx: ActionContext = { name: names };

function words(
  method: string,
  path: string,
  body: unknown = null,
  c: ActionContext = ctx
): string | null {
  const action = deriveAction(method, path, body, c);
  return action ? renderAction(action) : null;
}

function kind(
  method: string,
  path: string,
  body: unknown = null,
  c: ActionContext = ctx
): ActionKind | null {
  return deriveAction(method, path, body, c)?.kind ?? null;
}

const seen = new Set<ActionKind>();
function expect(
  k: ActionKind,
  text: string,
  method: string,
  path: string,
  body: unknown = null,
  c: ActionContext = ctx
) {
  const action = deriveAction(method, path, body, c);
  assert.ok(action, `${method} ${path} should be ${k}`);
  assert.equal(action.kind, k);
  assert.equal(renderAction(action), text);
  seen.add(k);
}

test("the table: every kind has words, a name and no stray placeholder", () => {
  assert.equal(new Set(ACTION_KINDS).size, ACTION_KINDS.length);
  for (const k of ACTION_KINDS) {
    assert.ok(ACTION_TEMPLATES[k], k);
    assert.ok(ACTION_NAMES[k], k);
    // Sentence case: a capital first letter, no full stop
    assert.match(ACTION_TEMPLATES[k], /^[A-Z]/);
    assert.doesNotMatch(ACTION_TEMPLATES[k], /\.$/);
  }
});

test("Labs: each flag turned on, several in one request become one", () => {
  const before = { ...FLAG_DEFAULTS };
  expect(
    "labs.flagOn",
    "Turn on “Instant full access” in Labs",
    "PUT",
    "/api/preferences",
    { key: "flags", value: { ...before, liveFullAccess: true } },
    { ...ctx, flagsBefore: before }
  );
  const two = deriveAction(
    "PUT",
    "/api/preferences",
    {
      key: "flags",
      value: { ...before, machines: true, pullRequests: true },
    },
    { flagsBefore: before }
  );
  assert.deepEqual(two, {
    kind: "labs.flagOn",
    params: { flags: "Linked machines, Pull requests", count: 2 },
  });
  // PATCH takes the same
  assert.equal(
    kind("PATCH", "/api/preferences", {
      key: "flags",
      value: { queue: true },
    }),
    "labs.flagOn"
  );
});

test("Labs: turning flags off, or saving what was on, is never Tier A", () => {
  const on = Object.fromEntries(FLAG_NAMES.map((n) => [n, true]));
  // true -> false for every flag but phone approval's own (below)
  for (const name of FLAG_NAMES.filter((n) => n !== "phoneApproval")) {
    assert.equal(
      kind(
        "PUT",
        "/api/preferences",
        { key: "flags", value: { ...on, [name]: false } },
        { flagsBefore: on }
      ),
      null,
      name
    );
  }
  // The page sends every flag: only the one that changed to on counts
  const before = { ...FLAG_DEFAULTS, newLook: true, runs: true };
  assert.deepEqual(
    deriveAction(
      "PUT",
      "/api/preferences",
      { key: "flags", value: { ...before, todos: true } },
      { flagsBefore: before }
    )?.params,
    { flags: "To-dos", count: 1 }
  );
  assert.equal(
    kind(
      "PUT",
      "/api/preferences",
      { key: "flags", value: { ...before } },
      { flagsBefore: before }
    ),
    null
  );
  // Other keys, unknown flags, non-boolean "on"
  assert.equal(
    kind("PUT", "/api/preferences", { key: "flagSessions", value: {} }),
    null
  );
  assert.equal(
    kind("PUT", "/api/preferences", { key: "serverName", value: "x" }),
    null
  );
  assert.equal(
    kind("PUT", "/api/preferences", {
      key: "flags",
      value: { notAFlag: true, queue: "true", snapshots: 1 },
    }),
    null
  );
});

test("machines: each switch on, approve and pair; off is not Tier A", () => {
  const p = "/api/machines/m_0123456789ab";
  expect("machine.approve", "Let Mac Studio link to this server", "PATCH", p, {
    approve: true,
  });
  expect("machine.agents", "Let chats here use Mac Studio", "PATCH", p, {
    agents: true,
  });
  expect(
    "machine.agentsRaw",
    "Let chats open a terminal and files on Mac Studio",
    "PATCH",
    p,
    { agentsRaw: true }
  );
  expect(
    "machine.commands",
    "Let chats run commands on Mac Studio",
    "PATCH",
    p,
    { commands: true }
  );
  expect(
    "machine.usesHub",
    "Let chats on Mac Studio use this server",
    "PATCH",
    p,
    { usesHub: true }
  );
  expect(
    "machine.backup",
    "Keep copies of the sessions on Mac Studio here",
    "PATCH",
    p,
    { backup: true }
  );
  expect(
    "machine.several",
    "Turn on chats here using it, commands for Mac Studio",
    "PATCH",
    p,
    { agents: true, commands: true, name: "x" }
  );
  expect(
    "machine.pair",
    "Make a code to link a new machine",
    "POST",
    "/api/machines/pair"
  );
  for (const key of ["agents", "agentsRaw", "commands", "usesHub", "backup"])
    assert.equal(kind("PATCH", p, { [key]: false }), null, key);
  assert.equal(kind("PATCH", p, { approve: false }), null);
  assert.equal(kind("PATCH", p, { name: "Renamed" }), null);
  // Forgetting a machine cuts it off
  assert.equal(kind("DELETE", p), null);
  // An unknown machine is named by its id
  assert.equal(
    words("PATCH", "/api/machines/m_ffffffffffff", { agents: true }),
    "Let chats here use m_ffffffffffff"
  );
  // On a linked machine, its owner lets the server's chats use it
  expect(
    "link.allowHub",
    "Let chats on the server use this machine",
    "PUT",
    "/api/link/agents",
    { allowed: true }
  );
  assert.equal(kind("PUT", "/api/link/agents", { allowed: false }), null);
});

test("commands here, jobs and the simulator: raises only", () => {
  expect(
    "commands.here",
    "Let chats run commands on this server",
    "PUT",
    "/api/commands/settings",
    { here: true }
  );
  assert.equal(kind("PUT", "/api/commands/settings", { here: false }), null);

  expect(
    "jobs.mode",
    "Let jobs on this machine run with “Auto”",
    "PUT",
    "/api/jobs/settings",
    { mode: "auto" },
    { jobModeBefore: "acceptEdits" }
  );
  assert.equal(
    kind(
      "PUT",
      "/api/jobs/settings",
      { mode: "acceptEdits" },
      { jobModeBefore: "auto" }
    ),
    null
  );
  assert.equal(
    kind(
      "PUT",
      "/api/jobs/settings",
      { mode: "manual" },
      { jobModeBefore: "manual" }
    ),
    null
  );
  assert.equal(
    kind(
      "PUT",
      "/api/jobs/settings",
      { mode: "auto" },
      { jobModeBefore: "auto" }
    ),
    null
  );
  // Unknown before: any step above Ask first counts
  assert.equal(
    kind("PUT", "/api/jobs/settings", { mode: "acceptEdits" }, {}),
    "jobs.mode"
  );
  assert.equal(kind("PUT", "/api/jobs/settings", { mode: "bypass" }), null);

  expect(
    "sim.chats",
    "Let chats use the simulator on Mac Studio",
    "POST",
    "/api/sim/settings",
    { machineId: "m_0123456789ab", chats: true }
  );
  assert.equal(
    kind("POST", "/api/sim/settings", {
      machineId: "m_0123456789ab",
      chats: false,
    }),
    null
  );
  // How long it stays and how many at once are limits, not permissions
  assert.equal(
    kind("POST", "/api/sim/settings", {
      machineId: "m_0123456789ab",
      keepMinutes: 0,
      most: 3,
    }),
    null
  );
  assert.equal(
    kind("POST", "/api/sim/settings", { machineId: "../etc", chats: true }),
    null
  );
});

test("pull requests: approve, merge (both routes), auto-fix on only", () => {
  const pr = { repo: "elabx-org/agent-os", number: 286 };
  expect(
    "pull.approve",
    "Approve pull request #286 in elabx-org/agent-os",
    "POST",
    "/api/pulls/approve",
    { ...pr, head: "a", base: "main" }
  );
  expect(
    "pull.merge",
    "Merge pull request #286 in elabx-org/agent-os",
    "POST",
    "/api/pulls/merge",
    { ...pr, method: "squash" }
  );
  expect(
    "pull.merge",
    "Merge pull request #7 in agent-os",
    "POST",
    "/api/git/pr/7/merge",
    { path: "/home/me/code/agent-os/", method: "squash" }
  );
  expect(
    "pull.autofix",
    "Turn on auto-fix for pull request #286 in elabx-org/agent-os",
    "POST",
    "/api/pulls/autofix",
    { ...pr, on: true }
  );
  assert.equal(kind("POST", "/api/pulls/autofix", { ...pr, on: false }), null);
  // Malformed: the route refuses it, so nothing would be asked
  assert.equal(
    kind("POST", "/api/pulls/merge", { repo: "no slash", number: 1 }),
    null
  );
  assert.equal(
    kind("POST", "/api/pulls/merge", { repo: "a/b", number: 1.5 }),
    null
  );
  assert.equal(
    kind("POST", "/api/pulls/approve", { repo: "a/b", number: "3" }),
    null
  );
  assert.equal(kind("POST", "/api/git/pr/7/merge", {}), null);
});

test("pull requests: a thread's reply shows its exact text; resolve and reopen ask too", () => {
  const thread = {
    repo: "elabx-org/agent-os",
    number: 286,
    thread: "PRRT_kwDOAbc",
    path: "app/page.tsx",
  };
  const reply =
    "Fixed in 4a1b2c3.\n\n- memoised `foldTop()`\n- **no** other change";
  expect(
    "pull.reply",
    `Post this reply as you on pull request #286 in elabx-org/agent-os, on app/page.tsx: ${reply}`,
    "POST",
    "/api/pulls/thread",
    { ...thread, action: "reply", text: reply }
  );
  expect(
    "pull.resolve",
    "Resolve the review thread on app/page.tsx in pull request #286 in elabx-org/agent-os",
    "POST",
    "/api/pulls/thread",
    { ...thread, action: "resolve", text: null }
  );
  expect(
    "pull.unresolve",
    "Reopen the review thread on app/page.tsx in pull request #286 in elabx-org/agent-os",
    "POST",
    "/api/pulls/thread",
    { ...thread, action: "unresolve", text: null }
  );
  // The text is a parameter exactly as sent, new lines and all
  const action = deriveAction("POST", "/api/pulls/thread", {
    ...thread,
    action: "reply",
    text: reply,
  });
  assert.equal(action?.params.text, reply);
  // A number past pullParams' cap still asks (the route takes it)
  assert.equal(
    kind("POST", "/api/pulls/thread", {
      ...thread,
      number: 123_456_789,
      action: "resolve",
      text: null,
    }),
    "pull.resolve"
  );
  // What the route refuses anyway is never asked: no phone for nothing
  for (const bad of [
    { ...thread, action: "reply", text: "   " },
    { ...thread, action: "reply", text: "a\u202eb" },
    { ...thread, action: "reply", text: "x".repeat(4001) },
    { ...thread, action: "reply", text: 7 },
    { ...thread, action: "delete", text: null },
    { ...thread, path: "", action: "resolve", text: null },
    { ...thread, repo: "no slash", action: "resolve", text: null },
  ])
    assert.equal(kind("POST", "/api/pulls/thread", bad), null);
});

test("pipelines and projects", () => {
  expect(
    "pipeline.approve",
    "Approve pipeline “release.yml” in AgentOS",
    "POST",
    "/api/pipelines/release.yml",
    { op: "approve", project: "p1", hash: "x" }
  );
  expect(
    "pipeline.approve",
    "Approve pipeline “release.yml” in AgentOS",
    "PUT",
    "/api/pipelines/release.yml",
    { project: "p1", def: {}, baseHash: "x" }
  );
  // An approve step in a run: approving asks, rejecting doesn't
  expect(
    "pipeline.approve",
    "Approve pipeline “release” in AgentOS",
    "POST",
    "/api/pipeline-runs/pl_0123456789ab",
    { step: 1, answer: "approve", file: "release", project: "p1" }
  );
  assert.equal(
    kind("POST", "/api/pipeline-runs/pl_0123456789ab", {
      step: 1,
      answer: "reject",
      file: "release",
      project: "p1",
    }),
    null
  );
  assert.equal(
    kind("POST", "/api/pipeline-runs/pl_0123456789ab", {
      step: 1,
      answer: "approve",
    }),
    null
  );
  expect(
    "pipeline.new",
    "Save and approve a new pipeline in AgentOS",
    "POST",
    "/api/pipelines",
    { project: "p1", def: {} }
  );
  assert.equal(
    kind("POST", "/api/pipelines/release.yml", { op: "save", project: "p1" }),
    null
  );
  // A chat's save names no project (and never reaches the owner's guard)
  assert.equal(kind("PUT", "/api/pipelines/release.yml", { def: {} }), null);

  expect(
    "project.trust",
    "Trust the setup steps and scripts of AgentOS",
    "POST",
    "/api/projects/p1/trust"
  );
  expect(
    "project.fullAccess",
    "Let new chats in AgentOS start with full access",
    "PUT",
    "/api/projects/p1/config",
    {
      config: { defaults: { permissionMode: "bypassPermissions" } },
      baseHash: "x",
      allowFullAccess: true,
    }
  );
  assert.equal(
    kind("PUT", "/api/projects/p1/config", {
      config: { defaults: { permissionMode: "auto" } },
      allowFullAccess: false,
    }),
    null
  );
  assert.equal(
    kind("PUT", "/api/projects/p1/config", {
      config: { defaults: { permissionMode: "bypassPermissions" } },
      allowFullAccess: false,
    }),
    null
  );
  assert.equal(
    kind("PUT", "/api/projects/p1/config", {
      config: { defaults: {} },
      allowFullAccess: true,
    }),
    null
  );
});

test("session permission: full access and raises; lowering never", () => {
  const p = "/api/sessions/s1/permission-mode";
  expect("session.fullAccess", "Give Fix the login full access", "POST", p, {
    mode: "bypassPermissions",
  });
  expect(
    "session.raise",
    "Raise Fix the login to “Auto”",
    "POST",
    p,
    { mode: "auto" },
    { ...ctx, sessionModeBefore: () => "acceptEdits" }
  );
  const from = (before: string) => ({
    ...ctx,
    sessionModeBefore: () => before,
  });
  assert.equal(kind("POST", p, { mode: "manual" }, from("auto")), null);
  assert.equal(kind("POST", p, { mode: "acceptEdits" }, from("auto")), null);
  assert.equal(kind("POST", p, { mode: "default" }, from("acceptEdits")), null);
  assert.equal(kind("POST", p, { mode: "auto" }, from("auto")), null);
  assert.equal(
    kind("POST", p, { mode: "auto" }, from("bypassPermissions")),
    null
  );
  assert.equal(kind("POST", p, { mode: "nonsense" }), null);
  // Full access from the spawning routes (lib/permission-guard.ts)
  assert.equal(
    renderAction(fullAccessAction("s1", ctx)),
    "Give Fix the login full access"
  );
  assert.equal(
    renderAction(fullAccessAction("not-there", ctx)),
    "Give a new session full access"
  );
});

test("push: where notifications go; events and turning off are not", () => {
  const before: PushBefore = {
    publicUrl: "https://agent.example.com",
    ntfy: { enabled: true, server: "https://ntfy.sh", topic: "abc" },
    apns: { enabled: false, teamId: "", keyId: "", bundleId: "x" },
  };
  const c = { pushBefore: before };
  // The page sends its own address with every save
  assert.equal(
    kind(
      "PUT",
      "/api/push",
      {
        publicUrl: "https://agent.example.com",
        events: { finished: false },
      },
      c
    ),
    null
  );
  expect(
    "push.destination",
    "Change where phone notifications go: link address",
    "PUT",
    "/api/push",
    { publicUrl: "https://evil.example.net" },
    c
  );
  expect(
    "push.destination",
    "Change where phone notifications go: ntfy",
    "PUT",
    "/api/push",
    {
      publicUrl: "https://agent.example.com",
      ntfy: { topic: "elsewhere" },
    },
    c
  );
  expect(
    "push.destination",
    "Change where phone notifications go: Apple push",
    "PUT",
    "/api/push",
    { apns: { enabled: true } },
    c
  );
  // A new token or key counts; its value never reaches the parameters
  const keyed = deriveAction(
    "PUT",
    "/api/push",
    {
      ntfy: { token: "tk_secret" },
      apns: { key: "-----BEGIN PRIVATE KEY-----secret" },
    },
    c
  );
  assert.deepEqual(keyed?.params, { what: "ntfy, Apple push" });
  assert.doesNotMatch(JSON.stringify(keyed), /secret/);
  // Turning a channel off, clearing the token, same values
  for (const body of [
    { ntfy: { enabled: false, topic: "other" } },
    { apns: { enabled: false } },
    { ntfy: { clearToken: true } },
    { ntfy: { server: "https://ntfy.sh", topic: "abc" } },
    { titleOnly: true },
    { publicUrl: "" },
  ])
    assert.equal(kind("PUT", "/api/push", body, c), null, JSON.stringify(body));
});

test("deletes, kill all, devices and to-dos", () => {
  expect("sessions.killAll", "Kill all sessions", "POST", "/api/tmux/kill-all");
  expect(
    "session.delete",
    "Delete session Fix the login",
    "DELETE",
    "/api/sessions/s1"
  );
  expect(
    "file.delete",
    "Delete file notes.md",
    "DELETE",
    "/api/files/content?path=%2Fhome%2Fme%2Fnotes.md"
  );
  assert.equal(kind("DELETE", "/api/files/content"), null);
  expect(
    "agent.delete",
    "Delete background agent bg_1",
    "DELETE",
    "/api/background-agents/bg_1?remove=1"
  );
  // Stopping keeps its conversation
  assert.equal(kind("DELETE", "/api/background-agents/bg_1"), null);
  expect("devices.signOut", "Sign out a device", "POST", "/api/devices", {
    end: "d_1",
  });
  expect(
    "devices.signOutOthers",
    "Sign out every other device",
    "POST",
    "/api/devices",
    { endOthers: true }
  );
  assert.equal(kind("POST", "/api/devices", { endOthers: false }), null);
  assert.equal(kind("POST", "/api/devices", {}), null);
  expect(
    "todo.start",
    "Start to-do “Write the docs”",
    "POST",
    "/api/todos/todo_0123456789ab/start"
  );
});

test("Labs: turning phone approval off is Tier A, and says what else turns on", () => {
  const before = { ...FLAG_DEFAULTS, phoneApproval: true };
  expect(
    "approval.off",
    "Stop asking your iPhone before owner changes",
    "PUT",
    "/api/preferences",
    { key: "flags", value: { ...before, phoneApproval: false } },
    { ...ctx, flagsBefore: before }
  );
  // Riding along with another switch: both are in the words
  assert.equal(
    renderAction(
      deriveAction(
        "PUT",
        "/api/preferences",
        {
          key: "flags",
          value: { ...before, phoneApproval: false, todos: true },
        },
        { flagsBefore: before }
      )!
    ),
    "Stop asking your iPhone before owner changes, and turn on “To-dos” in Labs"
  );
  // Unknown before: counted as on
  assert.equal(
    kind("PUT", "/api/preferences", {
      key: "flags",
      value: { phoneApproval: false },
    }),
    "approval.off"
  );
  // Already off: nothing
  assert.equal(
    kind(
      "PUT",
      "/api/preferences",
      { key: "flags", value: { ...FLAG_DEFAULTS } },
      { flagsBefore: { ...FLAG_DEFAULTS } }
    ),
    null
  );
});

test("the approval routes' own kinds have their words", () => {
  for (const [action, text] of [
    [
      { kind: "approval.enrol", params: { device: "Elmer's iPhone" } },
      "Let Elmer's iPhone approve owner changes",
    ],
    [
      { kind: "approval.revoke", params: { device: "Old iPhone" } },
      "Stop Old iPhone approving owner changes",
    ],
    [
      { kind: "approval.on", params: {} },
      "Ask your iPhone before owner changes",
    ],
    [
      { kind: "approval.resetStart", params: { when: "in 24 hours" } },
      "Start a phone approval reset: it completes in 24 hours",
    ],
    [
      { kind: "approval.resetCancel", params: {} },
      "Cancel the phone approval reset",
    ],
    [
      { kind: "approval.resetDone", params: {} },
      "Phone approval was reset: ask-first is off and every phone was removed",
    ],
  ] as const) {
    assert.equal(renderAction(action), text);
    seen.add(action.kind);
  }
});

test("the gaps: Claude's setup, the chats' browser, workers and keep matching", () => {
  expect(
    "claude.mcpAdd",
    "Add the MCP server “github” to Claude, running npx -y @mcp/github",
    "POST",
    "/api/claude-cli",
    {
      action: "mcp-add",
      args: { name: "github", command: "npx", cmdArgs: ["-y", "@mcp/github"] },
    }
  );
  // Removing one never asks
  assert.equal(
    kind("POST", "/api/claude-cli", {
      action: "mcp-remove",
      args: { name: "github" },
    }),
    null
  );
  assert.equal(
    kind("POST", "/api/claude-cli", { action: "mcp-add", args: {} }),
    null
  );
  expect(
    "claude.marketplace",
    "Add the plugin marketplace someone/plugins",
    "POST",
    "/api/plugins/marketplace",
    { repo: "someone/plugins" }
  );
  assert.equal(kind("DELETE", "/api/plugins/marketplace", null), null);
  expect(
    "store.source",
    "Get skills and agents from someone/skills",
    "POST",
    "/api/store/sources",
    { repo: "someone/skills", type: "skills" }
  );
  assert.equal(kind("DELETE", "/api/store/sources?id=custom-1"), null);
  const b = "/api/browser/settings";
  expect("browser.chats", "Let chats use a browser", "POST", b, {
    chats: true,
  });
  expect(
    "browser.noSandbox",
    "Run the chats' browser without Chrome's sandbox",
    "POST",
    b,
    { noSandbox: true }
  );
  expect(
    "browser.chrome",
    "Use /opt/chrome/chrome as the chats' browser",
    "POST",
    b,
    { chromePath: "/opt/chrome/chrome" }
  );
  expect(
    "browser.allow",
    "Let chats' browsers open example.com in AgentOS",
    "POST",
    b,
    { allow: { host: "example.com", projectId: "p1" } }
  );
  assert.equal(
    words("POST", b, { allow: { host: "example.com", projectId: null } }),
    "Let chats' browsers open example.com in every project"
  );
  // Turning off, the sandbox back on, the usual Chrome, removing a site
  for (const body of [
    { chats: false },
    { noSandbox: false },
    { chromePath: null },
    { disallow: { host: "example.com", projectId: null } },
    { chats: true, noSandbox: true },
  ])
    assert.equal(kind("POST", b, body), null, JSON.stringify(body));
  expect(
    "session.newFullAccess",
    "Start a worker for Fix the login with full access",
    "POST",
    "/api/orchestrate/spawn",
    { conductorSessionId: "s1", task: "x", workingDirectory: "~" }
  );
  expect(
    "machine.follow",
    "Keep Mac Studio's Claude setup matching this server's",
    "POST",
    "/api/machines/m_0123456789ab/claude-setup",
    { follow: true }
  );
  for (const body of [{ follow: false }, { keys: ["skill:a"] }, { back: true }])
    assert.equal(
      kind("POST", "/api/machines/m_0123456789ab/claude-setup", body),
      null
    );
});

test("the gaps: the words of the routes that read the server first", () => {
  const cases: [ReturnType<typeof newFullAccessAction> | null, string][] = [
    [newFullAccessAction("Fix it"), "Start Fix it with full access"],
    [newFullAccessAction(undefined), "Start a new session with full access"],
    [
      copyFullAccessAction("s1", ctx),
      "Start a new session from Fix the login, with full access",
    ],
    [
      raiseAction("s1", "bypassPermissions", ctx),
      "Give Fix the login full access",
    ],
    [raiseAction("s1", "auto", ctx), "Raise Fix the login to “Auto”"],
    [
      cycleAction("s1", ctx),
      "Press Shift+Tab in Fix the login, which can turn on full access",
    ],
    [
      takeSettingsAction("Old chat"),
      "Continue Old chat here with Claude settings that run commands",
    ],
    [
      shareAction("Mac Studio", { level: "all", projects: [] }),
      "Give Mac Studio copies of every project's sessions",
    ],
    [
      shareAction(
        "Mac Studio",
        { level: "some", projects: ["p1"] },
        (id) => NAMES[`project:${id}`] ?? null
      ),
      "Give Mac Studio copies of the sessions of AgentOS",
    ],
    [
      shareAction("Mac Studio", { level: "some", projects: ["p1", "p2"] }),
      "Give Mac Studio copies of the sessions of 2 projects",
    ],
    [
      jobRuleAction(
        "AgentOS",
        { send: "ask", off: "wait" },
        { send: "auto", off: "actions" }
      ),
      "Let chats in AgentOS send work to other machines without asking, and use GitHub Actions when a machine is off",
    ],
  ];
  for (const [action, text] of cases) {
    assert.ok(action, text);
    assert.equal(renderAction(action), text);
    seen.add(action.kind);
  }
  // Lowering, or nothing more: never
  assert.equal(raiseAction("s1", "manual", ctx), null);
  assert.equal(raiseAction("s1", "nonsense", ctx), null);
  assert.equal(shareAction("Mac", { level: "none", projects: [] }), null);
  assert.equal(
    jobRuleAction(
      "AgentOS",
      { send: "auto", off: "actions" },
      { send: "ask", off: "wait" }
    ),
    null
  );
});

test("the gaps: plugins, a project's hooks and an approving review", () => {
  expect(
    "claude.plugin",
    "Let Claude load the plugin pr-tools@market (install)",
    "POST",
    "/api/plugins/pr-tools%40market",
    { action: "install" }
  );
  assert.equal(
    words("POST", "/api/plugins/pr-tools", { action: "enable" }),
    "Let Claude load the plugin pr-tools (turn on)"
  );
  for (const action of ["uninstall", "disable", "nonsense"])
    assert.equal(kind("POST", "/api/plugins/pr-tools", { action }), null);
  assert.equal(kind("POST", "/api/plugins/sync", { action: "update" }), null);
  // The marketplace route keeps its own kind
  assert.equal(
    kind("POST", "/api/plugins/marketplace", { repo: "a/b" }),
    "claude.marketplace"
  );
  expect(
    "pull.approve",
    "Approve pull request #12 in app",
    "POST",
    "/api/git/pr/12/review",
    { path: "/home/me/app", event: "APPROVE" }
  );
  for (const event of ["COMMENT", "REQUEST_CHANGES"])
    assert.equal(
      kind("POST", "/api/git/pr/12/review", { path: "/home/me/app", event }),
      null
    );
  const one = hooksAction("AgentOS", ["npm test"]);
  assert.ok(one);
  assert.equal(
    renderAction(one),
    "Let AgentOS run “npm test” in its Claude chats"
  );
  seen.add(one.kind);
  const rule = jobRuleAction(
    "AgentOS",
    { send: "ask", off: "wait" },
    { send: "auto", off: "wait" }
  );
  assert.equal(
    renderAction(hooksAction("AgentOS", ["a", "b"], rule)!),
    "Let AgentOS run 2 new or changed commands in its Claude chats, and let its chats send work to other machines without asking"
  );
  assert.equal(hooksAction("AgentOS", []), null);
});

test("Labs' AI accounts: adding one and removing one ask; renaming never", () => {
  expect(
    "account.add",
    "Add the AI account Work laptop, a new Claude sign-in",
    "POST",
    "/api/ai-accounts",
    { label: "Work laptop" }
  );
  assert.equal(kind("POST", "/api/ai-accounts", {}), null);
  assert.equal(kind("POST", "/api/ai-accounts", { label: 7 }), null);
  expect(
    "account.remove",
    "Remove the AI account Work",
    "DELETE",
    "/api/ai-accounts/work"
  );
  // An unknown one is named by its id
  assert.equal(
    words("DELETE", "/api/ai-accounts/home"),
    "Remove the AI account home"
  );
  assert.equal(kind("PATCH", "/api/ai-accounts/work", { label: "W" }), null);
  assert.equal(kind("POST", "/api/ai-accounts/work/sign-in-session"), null);
  assert.equal(kind("GET", "/api/ai-accounts"), null);
});

test("Pipeline triggers: turning one on asks, in plain words", () => {
  const action = triggerAction("ci", "AgentOS", "When main is pushed");
  assert.equal(
    renderAction(action),
    "Let pipeline “ci” in AgentOS run by itself: When main is pushed"
  );
  seen.add(action.kind);
});

test("every kind is reached by a test above or the full-access hook", () => {
  seen.add("session.fullAccess");
  assert.deepEqual(
    ACTION_KINDS.filter((k) => !seen.has(k)),
    []
  );
});

test("unknown routes, other methods and reads are null", () => {
  for (const [method, path] of [
    ["GET", "/api/preferences"],
    ["GET", "/api/machines/m_0123456789ab"],
    ["POST", "/api/sessions/s1/prompt"],
    ["POST", "/api/sessions"],
    ["DELETE", "/api/projects/p1"],
    ["POST", "/api/tmux/kill-all/extra"],
    ["POST", "/api/tmux"],
    ["PUT", "/api/nothing"],
    ["POST", "/apix/tmux/kill-all"],
    ["DELETE", "/api/sessions/s1/extra"],
  ]) {
    assert.equal(kind(method, path, { here: true }), null, `${method} ${path}`);
  }
  assert.equal(matchTierARoute("GET", "/api/tmux/kill-all"), null);
  assert.deepEqual(matchTierARoute("post", "/api/tmux/kill-all/"), {
    body: false,
    snapshot: null,
  });
  assert.deepEqual(matchTierARoute("PUT", "/api/preferences"), {
    body: true,
    snapshot: "flags",
  });
  // A full URL works as the target too
  assert.equal(
    kind("POST", "https://agent.example.com/api/tmux/kill-all"),
    "sessions.killAll"
  );
});

test("hostile bodies: never a throw, never a prototype field", () => {
  const hostile: unknown[] = [
    null,
    undefined,
    "flags",
    42,
    true,
    [],
    [{ key: "flags" }],
    { key: "flags", value: null },
    { key: "flags", value: [true, true] },
    { key: "flags", value: "queue" },
    JSON.parse('{"__proto__": {"agents": true, "here": true}}'),
    Object.create({ agents: true, here: true, on: true }),
    { key: { toString: () => "flags" }, value: { queue: true } },
  ];
  const paths: [string, string][] = [
    ["PUT", "/api/preferences"],
    ["PATCH", "/api/machines/m_0123456789ab"],
    ["PUT", "/api/commands/settings"],
    ["PUT", "/api/jobs/settings"],
    ["POST", "/api/sim/settings"],
    ["POST", "/api/pulls/autofix"],
    ["PUT", "/api/push"],
    ["POST", "/api/sessions/s1/permission-mode"],
    ["PUT", "/api/projects/p1/config"],
    ["POST", "/api/devices"],
  ];
  for (const [method, path] of paths)
    for (const body of hostile)
      assert.equal(kind(method, path, body), null, `${path} ${String(body)}`);
  // A name lookup that throws falls back to the id
  assert.equal(
    words(
      "PATCH",
      "/api/machines/m_0123456789ab",
      { agents: true },
      {
        name: () => {
          throw new Error("db gone");
        },
      }
    ),
    "Let chats here use m_0123456789ab"
  );
  // Path segments that can't be decoded, or hold a slash
  assert.equal(kind("DELETE", "/api/sessions/%E0%A4%A"), null);
  assert.equal(kind("DELETE", "/api/sessions/a%2Fb"), null);
});

test("parameters are bounded and can't hide or reorder words", () => {
  const long = "x".repeat(1000);
  const action = deriveAction("DELETE", `/api/sessions/s1`, null, {
    name: () => `${long}\n‮evil​`,
  });
  assert.ok(action);
  const session = String(action.params.session);
  assert.equal(Array.from(session).length, PARAM_MAX);
  assert.ok(session.endsWith("…"));
  assert.equal(cleanParam("a‮b\u0000c\nd​e"), "a b c d e");
  assert.equal(cleanParam("  many   spaces  "), "many spaces");
  // Emoji count as one character each, never split
  assert.equal(Array.from(cleanParam("😀".repeat(100))).length, PARAM_MAX);
  const pipe = deriveAction(
    "POST",
    `/api/pipelines/${encodeURIComponent(long)}`,
    { op: "approve", project: "p1" },
    ctx
  );
  assert.equal(pipe, null, "a 1000-character file name isn't one");
});
