import assert from "node:assert/strict";
import { test } from "node:test";
import {
  groupSessions,
  looseSessions,
  nextSidebarProjects,
} from "../../components/Sidebar/model";

const s = (
  id: string,
  over: Partial<{
    project_id: string | null;
    conductor_session_id: string | null;
    updated_at: string;
    agent_type: string;
  }> = {}
) => ({
  id,
  project_id: "uncategorized" as string | null,
  conductor_session_id: null as string | null,
  updated_at: "2026-11-23T10:00:00Z",
  agent_type: "claude",
  ...over,
});

const projects = [
  { id: "uncategorized", is_uncategorized: true },
  { id: "p1", is_uncategorized: false },
];

test("sidebar: quiet sessions outside any project are listed, newest first", () => {
  const sessions = [
    s("old", { updated_at: "2026-11-20T10:00:00Z" }),
    s("new", { updated_at: "2026-11-23T12:00:00Z" }),
    s("none", { project_id: null, updated_at: "2026-11-22T10:00:00Z" }),
    s("in-project", { project_id: "p1" }),
    s("worker", { conductor_session_id: "new" }),
    s("working"),
    s("dead-shell", { agent_type: "shell" }),
    s("live-shell", {
      agent_type: "shell",
      updated_at: "2026-11-19T10:00:00Z",
    }),
  ];
  const statuses = {
    "live-shell": { status: "idle" as const },
    "dead-shell": { status: "dead" as const },
  };
  const got = looseSessions(
    sessions as never,
    projects as never,
    statuses as never,
    new Set(["working"])
  ).map((x) => x.id);
  assert.deepEqual(got, ["new", "none", "old", "live-shell"]);
});

test("groupSessions: needs you, then working, then recent; capped", () => {
  const s = (
    id: string,
    updated_at: string,
    extra: Partial<{
      conductor_session_id: string;
      agent_type: "claude" | "shell";
    }> = {}
  ) => ({
    id,
    updated_at,
    conductor_session_id: null as string | null,
    agent_type: "claude" as "claude" | "shell",
    ...extra,
  });
  const sessions = [
    s("old", "2026-01-01"),
    s("new", "2026-03-01"),
    s("work", "2026-02-01"),
    s("needs", "2025-01-01"),
    s("worker", "2026-04-01", { conductor_session_id: "work" }),
    s("deadShell", "2026-05-01", { agent_type: "shell" }),
  ];
  const statuses = {
    work: { status: "running" as const },
    needs: { status: "waiting" as const },
  };
  const all = groupSessions(sessions, statuses, 10);
  assert.deepEqual(
    all.shown.map((x) => x.id),
    ["needs", "work", "new", "old"]
  );
  assert.equal(all.more, 0);
  const two = groupSessions(sessions, statuses, 2);
  assert.deepEqual(
    two.shown.map((x) => x.id),
    ["needs", "work"]
  );
  assert.equal(two.more, 2);
});

test("nextSidebarProjects: the first five, and any later one that's busy", () => {
  const listed = ["a", "b", "c", "d", "e", "f", "g"].map((id) => ({
    project: { id },
    live: 0,
  }));
  const ids = (r: { shown: { project: { id: string } }[] }) =>
    r.shown.map((p) => p.project.id).join("");
  assert.equal(ids(nextSidebarProjects(listed, new Set())), "abcde");
  assert.equal(nextSidebarProjects(listed, new Set()).more, 2);
  const busy = nextSidebarProjects(listed, new Set(["g", "a"]));
  assert.equal(ids(busy), "abcdeg");
  assert.equal(busy.more, 1);
});
