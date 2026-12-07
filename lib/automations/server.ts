/**
 * Labs' Automations' real world (lib/automations/runner.ts takes it as
 * deps): the linked machines, the chats' status, the owner's notices, and
 * a run's start through the same POST /api/sessions the page uses, asked
 * of this server over loopback (or of a linked machine through its link,
 * where the machine's own rules apply: a Claude chat that asks first).
 * Server only.
 */

import { getDb } from "@/lib/db";
import { getFlag } from "@/lib/flags";
import { linkHub } from "@/lib/link/server";
import { machineById } from "@/lib/link/store";
import { HUB_TARGET, MACHINE_HEADER } from "@/lib/machine-marker";
import { getProject } from "@/lib/projects";
import { recordNotification, setDelivered } from "@/lib/push/history";
import { isWatching, readPushConfig } from "@/lib/push/config";
import { sendPush, type PushMessage } from "@/lib/push/send";
import { latest } from "@/lib/session-watch";
import { promptToSend, pushAllowed } from "./notify";
import type { MachineCheck, RunnerDeps } from "./runner";
import { serverTimeZone } from "./rules";
import { automationStore } from "./store";
import { HERE, NAME_MAX, type Automation } from "./types";

/**
 * Records the notice; pushes it when the automation's choice says so and
 * the app's switches allow: a channel on, the chat not on screen, a finish
 * only while "Chat finished" is on. sendPush keeps "Title only" (no summary
 * text leaves) and a snooze. About a run, so no chat is marked unread
 */
export function tellOwner(
  notice: { title: string; body: string },
  sessionId: string | null,
  push = true,
  finish = false
): void {
  const msg: PushMessage = {
    kind: "finished",
    title: notice.title,
    body: notice.body,
    ...(sessionId ? { sessionId } : {}),
  };
  const entry = recordNotification({ ...msg, aboutRun: true });
  if (!push || process.env.AGENTOS_DISABLE_PUSH === "1") return;
  const config = readPushConfig();
  const allowed = pushAllowed(finish ? "done" : "failed", {
    channels: config.ntfy.enabled || config.apns.enabled,
    finished: config.events.finished,
    watching: !!sessionId && isWatching(sessionId),
  });
  if (!allowed) return;
  void sendPush(msg)
    .then((report) => setDelivered(entry.id, report))
    .catch((error) => console.error("[automations] notify:", error));
}

/** This server, or a linked machine that lets chats here use it and is online */
export function machineCheck(target: string): MachineCheck {
  if (target === HERE) return { ok: true };
  if (!getFlag("machines"))
    return { ok: false, wait: false, why: "Linked machines is off in Labs" };
  const row = machineById(target);
  if (!row || row.status !== "approved")
    return {
      ok: false,
      wait: false,
      why: "That machine isn't linked any more",
    };
  if (row.agents !== 1)
    return {
      ok: false,
      wait: false,
      why: `${row.name} doesn't let chats here start sessions there`,
    };
  let online = false;
  try {
    online = linkHub().presence(target) === "online";
  } catch {
    online = false;
  }
  if (!online) return { ok: false, wait: true, why: `${row.name} is offline` };
  return { ok: true };
}

const START_TIMEOUT_MS = 60_000;

/** POST /api/sessions, here over loopback or down the link to a machine */
async function startChat(
  a: Automation
): Promise<{ sessionId: string; name: string }> {
  const port = Number(process.env.PORT || "3011");
  const name = a.name.slice(0, Math.min(60, NAME_MAX));
  let body: Record<string, unknown>;
  let path: string;
  if (a.target === HERE) {
    const project = a.projectId ? getProject(a.projectId) : undefined;
    if (!project || project.is_uncategorized)
      throw new Error("its project isn't on this server any more");
    path = "/api/sessions";
    body = {
      name,
      projectId: project.id,
      workingDirectory: project.working_directory,
      agentType: "claude",
      // Never Full access: the rules refuse it, and so does this
      permissionMode: a.permission === "acceptEdits" ? "acceptEdits" : "manual",
      autoApprove: false,
      initialPrompt: promptToSend(a.prompt, a.notify),
      useWorktree: false,
      useTmux: true,
      launch: true,
    };
  } else {
    if (!/^m_[0-9a-f]{12}$/.test(a.target)) throw new Error("no such machine");
    // The machine makes it a Claude chat that asks first, in its project
    path = `/m/${a.target}/api/sessions`;
    body = {
      name,
      projectId: a.projectId,
      initialPrompt: promptToSend(a.prompt, a.notify),
      useWorktree: false,
      launch: true,
    };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), START_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // Not the owner's browser: AgentOS's own call, as a chat's would be
        "X-AgentOS-Origin": "agent",
        ...(a.target === HERE ? { [MACHINE_HEADER]: HUB_TARGET } : {}),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch {
    throw new Error(
      a.target === HERE
        ? "AgentOS couldn't be reached"
        : "the machine couldn't be reached"
    );
  } finally {
    clearTimeout(timer);
  }
  const data = (await res.json().catch(() => ({}))) as {
    session?: { id?: unknown; name?: unknown };
    error?: unknown;
  };
  const id = data.session?.id;
  if (typeof id !== "string" || !/^[\w-]{1,64}$/.test(id)) {
    const said =
      typeof data.error === "string" ? data.error.slice(0, 160) : null;
    throw new Error(said || `the chat couldn't be started (${res.status})`);
  }
  // Created but its agent didn't start: say so, it isn't a run
  if (!res.ok) {
    const said = typeof data.error === "string" ? data.error.slice(0, 160) : "";
    throw new Error(said || `the chat couldn't be started (${res.status})`);
  }
  return {
    sessionId: id,
    name: typeof data.session?.name === "string" ? data.session.name : name,
  };
}

export function liveRunnerDeps(): RunnerDeps {
  return {
    store: automationStore(getDb()),
    now: Date.now,
    timeZone: serverTimeZone,
    machine: machineCheck,
    lastRunWorking: (run) =>
      !!run?.sessionId &&
      run.target === HERE &&
      run.state === "started" &&
      latest(run.sessionId)?.status === "running",
    start: startChat,
    tell: (notice, sessionId, push, finish) =>
      tellOwner(notice, sessionId, push ?? true, finish ?? false),
  };
}

/**
 * The machine and project an automation names, checked against what is
 * here: a linked machine must be approved and let chats here use it; a
 * project on this server must exist (its name is taken from it). A linked
 * machine's project is kept by the id and name the page read from it
 */
export function checkWhere(fields: {
  target: string;
  projectId: string;
  projectName: string | null;
}):
  | { ok: true; projectName: string | null }
  | { ok: false; error: string; code: string } {
  if (fields.target !== HERE) {
    const row = machineById(fields.target);
    if (!row || row.status !== "approved" || row.agents !== 1)
      return {
        ok: false,
        code: "target",
        error: "Pick this server or a linked machine that lets chats use it.",
      };
    return { ok: true, projectName: fields.projectName };
  }
  const project = getProject(fields.projectId);
  if (!project || project.is_uncategorized)
    return {
      ok: false,
      code: "project",
      error: "There's no such project on this server.",
    };
  return { ok: true, projectName: project.name.slice(0, 120) };
}
