import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AGENT_LIMITED,
  AGENT_ROUTES,
  agentRoute,
  markAgent,
} from "../../lib/link/agent-routes";
import { forwardedAs } from "../../lib/link/client";

const SID = "0123abcd-0000-4000-8000-0123456789ab";
const ok = (method: string, path: string) => {
  const got = agentRoute(method, path);
  assert.ok(got.ok, `${method} ${path} should be allowed`);
  return got.path;
};
const no = (method: string, path: string) =>
  assert.deepEqual(
    agentRoute(method, path),
    { ok: false },
    `${method} ${path} should be refused`
  );

test("the session tools' calls are on the list", () => {
  assert.equal(ok("GET", "/api/projects"), "/api/projects");
  assert.equal(ok("GET", "/api/sessions"), "/api/sessions");
  assert.equal(ok("POST", "/api/sessions"), "/api/sessions");
  assert.equal(ok("GET", "/api/tmux-sessions"), "/api/tmux-sessions");
  for (const rest of ["reply-context", "prompt", "preview"]) {
    ok("GET", `/api/sessions/${SID}/${rest}`);
  }
  for (const rest of ["send-keys", "prompt", "interrupt", "stop"]) {
    ok("POST", `/api/sessions/${SID}/${rest}`);
  }
  assert.equal(ok("GET", "/api/abilities"), "/api/abilities");
  assert.equal(AGENT_ROUTES.length, 12);
});

test("terminals, files, settings, sign-in, link, push and updates are not", () => {
  for (const [method, path] of [
    ["GET", "/ws/terminal"],
    ["GET", "/ws/terminal?sessionId=1"],
    ["GET", "/api/files/image?path=~/x.png"],
    ["GET", "/api/files/content?path=/etc/passwd"],
    ["POST", "/api/files/content"],
    ["DELETE", "/api/files"],
    ["POST", "/api/files/upload"],
    ["GET", "/api/files"],
    ["PUT", "/api/abilities"],
    ["GET", "/api/preferences"],
    ["PUT", "/api/preferences"],
    ["POST", "/api/claude-setup/receive"],
    ["GET", "/api/claude-setup"],
    ["GET", "/api/user-proof"],
    ["POST", "/api/auth/login"],
    ["GET", "/api/link/agents"],
    ["PUT", "/api/link/agents"],
    ["POST", "/api/link/inbox/job/x"],
    ["GET", "/api/machines"],
    ["PATCH", "/api/machines/m_000000000001"],
    ["POST", "/api/push/subscribe"],
    ["POST", "/api/build"],
    ["POST", "/api/cli-install"],
    ["POST", "/api/script-runs"],
    ["POST", "/api/session-moves/plan"],
    ["POST", `/api/sessions/${SID}/restart`],
    ["POST", `/api/sessions/${SID}/launch`],
    ["DELETE", `/api/sessions/${SID}`],
    ["PATCH", `/api/sessions/${SID}`],
    ["POST", `/api/sessions/${SID}/permission-mode`],
    ["GET", `/api/sessions/${SID}/screen`],
    ["POST", "/api/projects"],
    ["DELETE", "/api/running/123"],
    ["POST", "/api/git/commit"],
    ["GET", "/api/hub"],
  ]) {
    no(method, path);
  }
});

test("a method must match exactly", () => {
  no("get", "/api/sessions");
  no("Get", "/api/sessions");
  no("HEAD", "/api/sessions");
  no("PUT", "/api/sessions");
  no("DELETE", `/api/sessions/${SID}/stop`);
  no("GET", `/api/sessions/${SID}/send-keys`);
  no("POST", "/api/projects");
  no("POST", "/api/abilities");
  assert.deepEqual(agentRoute(undefined, "/api/sessions"), { ok: false });
  assert.deepEqual(agentRoute("GET", undefined), { ok: false });
});

test("crafted paths can't slip through", () => {
  for (const path of [
    // Case
    "/API/sessions",
    "/api/Sessions",
    `/api/sessions/${SID.toUpperCase()}/preview`,
    // Encoding
    "/api/%73essions",
    "/api/sessions%2f..%2ffiles",
    `/api/sessions/${SID}/%70review`,
    "/api/sessions/%2e%2e/files/image",
    `/api/sessions/${SID}%2Fpreview`,
    // Dot segments
    "/api/sessions/../files/image",
    `/api/sessions/${SID}/../../files/image`,
    "/api/./sessions",
    "/api/sessions/.",
    // Double and trailing slashes, backslashes
    "//api/sessions",
    "/api//sessions",
    "/api/sessions/",
    "/api\\sessions",
    `/api/sessions/${SID}//preview`,
    // Not a path at all
    "api/sessions",
    "http://evil/api/sessions",
    "/api/sessions#x",
    "/api/sessions;x=1",
    "/api/sessions ",
    " /api/sessions",
    "/api/sessions\n",
    "/api/sessions\u0000",
    // A session id that isn't one
    "/api/sessions/x/preview",
    `/api/sessions/${SID}x/preview`,
    `/api/sessions/${SID}/preview/extra`,
    `/api/sessions/${SID}/files`,
    // Prefix tricks
    "/api/sessionsx",
    "/api/projects-x",
    "/api/abilities/notes",
    "/ws/sessions",
    "",
    "/",
    "x".repeat(3000),
  ]) {
    no("GET", path);
    no("POST", path);
  }
});

test("only the route's query keys are kept, the rest dropped", () => {
  assert.equal(
    ok("GET", "/api/sessions?settled=1&path=/etc"),
    "/api/sessions?settled=1"
  );
  assert.equal(ok("GET", "/api/sessions?x=1"), "/api/sessions");
  // A value that isn't plain is dropped, not passed on
  assert.equal(ok("GET", "/api/sessions?settled=../x%00"), "/api/sessions");
  // Repeated: only the first
  assert.equal(
    ok("GET", "/api/sessions?settled=1&settled=2"),
    "/api/sessions?settled=1"
  );
  // A query never changes which route it is
  assert.equal(
    ok("GET", "/api/abilities?fresh=1&path=/api/files"),
    "/api/abilities"
  );
  assert.equal(ok("GET", "/api/projects?/../files/image"), "/api/projects");
  no("GET", "/api/files/image?/api/sessions");
});

test("a limited call is marked as an agent's from another machine", () => {
  assert.deepEqual(markAgent({ "content-type": "application/json" }), {
    "content-type": "application/json",
    "x-agentos-origin": "agent",
    "x-agentos-from-machine": "hub",
  });
  // A relay from another machine keeps its id; anything else becomes "hub"
  assert.equal(
    markAgent({ "x-agentos-from-machine": "m_abcdefabcdef" })[
      "x-agentos-from-machine"
    ],
    "m_abcdefabcdef"
  );
  for (const bad of ["", "x", "HUB", "m_ABC", ["hub", "hub"]]) {
    assert.equal(
      markAgent({ "X-AgentOS-From-Machine": bad })["x-agentos-from-machine"],
      "hub"
    );
  }
  // An origin the caller set can't unset it
  assert.equal(
    markAgent({ "X-AgentOS-Origin": "user" })["x-agentos-origin"],
    "agent"
  );
});

test("the refusal says which switch would allow it", () => {
  assert.equal(AGENT_LIMITED.code, "machine_agent_limited");
  assert.match(
    AGENT_LIMITED.error,
    /Also let sessions open a terminal and read files there/
  );
  assert.match(AGENT_LIMITED.error, /Settings, Machines/);
});

test("the machine holds the same line whatever the hub sends", () => {
  const on = { agents: true, raw: false, hubLists: true };
  const req = (path: string, extra: Record<string, unknown> = {}) => ({
    method: "GET",
    path,
    ...extra,
  });
  // The user's own browser: as it came
  assert.deepEqual(forwardedAs(req("/api/files/image", { user: true }), on), {
    kind: "as-is",
    path: "/api/files/image",
  });
  assert.equal(
    forwardedAs(req("/ws/terminal", { user: true }), on, true).kind,
    "as-is"
  );
  // A session's: the short list only, never a socket
  assert.deepEqual(forwardedAs(req("/api/sessions?settled=1&x=2"), on), {
    kind: "limited",
    path: "/api/sessions?settled=1",
  });
  assert.deepEqual(forwardedAs(req("/api/files/image"), on), {
    kind: "refused",
    code: "machine_agent_limited",
  });
  assert.equal(forwardedAs(req("/ws/terminal"), on, true).kind, "refused");
  // "user" must be exactly true
  assert.equal(
    forwardedAs(req("/api/files/image", { user: "true" }), on).kind,
    "refused"
  );
  // The hub's own inbox and "keep matching" calls, on their paths only
  assert.equal(
    forwardedAs(
      { method: "POST", path: "/api/link/inbox/job/x", own: true },
      on
    ).kind,
    "as-is"
  );
  assert.equal(
    forwardedAs(req("/api/files/image", { own: true }), on).kind,
    "refused"
  );
  assert.equal(
    forwardedAs(req("/api/claude-setup", { setup: true }), on).kind,
    "as-is"
  );
  assert.equal(
    forwardedAs(req("/api/files", { setup: true }), on).kind,
    "refused"
  );
  // From a hub that marks them, an unmarked setup call is a session's
  assert.equal(forwardedAs(req("/api/claude-setup"), on).kind, "refused");
  // The owner said no: nothing at all
  assert.deepEqual(
    forwardedAs(req("/api/sessions"), {
      agents: false,
      raw: false,
      hubLists: true,
    }),
    { kind: "refused", code: "machine_agents_off" }
  );
  assert.equal(
    forwardedAs(req("/api/sessions"), {
      agents: false,
      raw: true,
      hubLists: true,
    }).kind,
    "refused"
  );
  // The second switch on: as it came, sockets too
  const raw = { agents: true, raw: true, hubLists: true };
  assert.equal(forwardedAs(req("/api/files/image"), raw).kind, "as-is");
  assert.equal(forwardedAs(req("/ws/terminal"), raw, true).kind, "as-is");
});

test("the owner's browser: what the hub let through as theirs goes as it came", () => {
  // A same-origin GET, an image or a socket carries no Origin, so the
  // hub's `user` is false for it; `browser` is the hub's own check
  for (const agents of [false, true, null]) {
    const allowed = { agents, raw: false, hubLists: true };
    for (const path of ["/api/files/image?path=x", "/api/sessions"]) {
      assert.deepEqual(
        forwardedAs(
          { method: "GET", path, user: false, browser: true },
          allowed
        ),
        { kind: "as-is", path }
      );
    }
    assert.equal(
      forwardedAs(
        { path: "/ws/terminal", user: false, browser: true },
        allowed,
        true
      ).kind,
      "as-is"
    );
  }
  // Exactly true
  assert.equal(
    forwardedAs(
      { method: "GET", path: "/api/files", browser: "true" },
      { agents: true, raw: false, hubLists: true }
    ).kind,
    "refused"
  );
});

test("an older hub: only a call that says it is an agent's is held", () => {
  const old = (agents: boolean | null, raw = false) => ({
    agents,
    raw,
    hubLists: false,
  });
  const agent = { "X-AgentOS-Origin": "agent" };
  // The owner's GET through an older hub: no `user`, no `browser`
  assert.equal(
    forwardedAs({ method: "GET", path: "/api/files", user: false }, old(false))
      .kind,
    "as-is"
  );
  assert.equal(
    forwardedAs({ path: "/ws/terminal", user: false }, old(false), true).kind,
    "as-is"
  );
  // Its "keep matching" calls carry no flag and no agent marker
  assert.equal(
    forwardedAs(
      { method: "PATCH", path: "/api/claude-setup", user: false },
      old(true)
    ).kind,
    "as-is"
  );
  // A session's, marked as an agent's: the same line as a newer hub's
  assert.deepEqual(
    forwardedAs(
      { method: "GET", path: "/api/sessions", headers: agent },
      old(false)
    ),
    { kind: "refused", code: "machine_agents_off" }
  );
  assert.deepEqual(
    forwardedAs(
      { method: "GET", path: "/api/files", headers: agent },
      old(true)
    ),
    { kind: "refused", code: "machine_agent_limited" }
  );
  assert.equal(
    forwardedAs(
      { path: "/ws/terminal", headers: { "x-agentos-origin": "Agent" } },
      old(true),
      true
    ).kind,
    "refused"
  );
  assert.deepEqual(
    forwardedAs(
      { method: "GET", path: "/api/sessions?x=1", headers: agent },
      old(true)
    ),
    { kind: "limited", path: "/api/sessions" }
  );
  assert.equal(
    forwardedAs(
      { method: "GET", path: "/api/files", headers: agent },
      old(true, true)
    ).kind,
    "as-is"
  );
});

test("the hub's own inbox call can't step out of the inbox", () => {
  const on = { agents: true, raw: false, hubLists: true };
  for (const path of [
    "/api/link/inbox/job/../../files/x",
    "/api/link/inbox/job/..",
    "/api/link/inbox/job/./x",
    "/api/link/inbox/job/%2e%2e/files",
    "/api/link/inbox/job//x",
    "/api/link/inbox/job/",
    "/api/link/inbox/job",
    "/api/link/inbox/job/a\\..\\b",
  ]) {
    assert.equal(
      forwardedAs({ method: "POST", path, own: true }, on).kind,
      "refused",
      path
    );
  }
  for (const path of [
    "/api/link/inbox/job/job_1/bundle",
    "/api/link/inbox/job/space?cache=a%20b",
    "/api/link/inbox/backup/sessions",
    "/api/link/inbox/peer/abilities",
    "/api/link/inbox/job/a.b",
  ]) {
    assert.equal(
      forwardedAs({ method: "POST", path, own: true }, on).kind,
      "as-is",
      path
    );
  }
});
