/**
 * Who may call the pipeline routes (app/api/pipelines/*,
 * app/api/pipeline-runs/*): only with Labs' Runs and Pipelines on, only on
 * the hub, never a session on a linked machine (nor on the link's lists,
 * lib/link/agent-routes.ts). A chat here names itself by its tmux actor and
 * works in its own folder only; the owner's page reads with its page proof
 * and writes (approvals, starts, saves) with its fresh proof. Server only.
 */

import { NextResponse } from "next/server";
import { agentActorSessionId } from "../agent-actions";
import { isAgentOrigin } from "../agent-origin";
import { CommandRefused } from "../commands/hub";
import { getFlag } from "../flags";
import { fromMachine } from "../link/from-machine";
import { isMachineMode } from "../link/machine";
import { isUserPageRequest, requireUser } from "../user-proof";

export const noStore = { "Cache-Control": "no-store" };

export type Caller = { session: string } | { user: true };

export class PipelineRefused extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly extra: Record<string, unknown> = {}
  ) {
    super(message);
  }
}

/** Runs and Pipelines on, and this is the hub */
export const pipelinesOn = () =>
  getFlag("runs") && getFlag("pipelines") && !isMachineMode();

export const answer = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: noStore });

/**
 * The caller, or the answer refusing it, checked in this order: the flags
 * (404), a session on a linked machine, a chat (never for `userOnly`), and
 * the owner's page (`write`: its fresh proof)
 */
export function pipelineCaller(
  request: Request,
  { write = false, userOnly = false } = {}
): Caller | { no: NextResponse } {
  if (!pipelinesOn()) return { no: answer({ error: "not_found" }, 404) };
  if (fromMachine(request)) {
    return {
      no: answer(
        { error: "Sessions on other machines can't use pipelines here." },
        403
      ),
    };
  }
  if (isAgentOrigin(request)) {
    if (userOnly) return { no: answer({ error: "user_only" }, 403) };
    const session = agentActorSessionId(request);
    return session
      ? { session }
      : { no: answer({ error: "Which session?" }, 403) };
  }
  if (write) {
    const proof = requireUser(request);
    return proof.ok
      ? { user: true }
      : { no: answer({ error: "user_only", reason: proof.reason }, 403) };
  }
  return isUserPageRequest(request)
    ? { user: true }
    : { no: answer({ error: "user_only", reason: "no_proof" }, 403) };
}

export function refusedAnswer(error: unknown): NextResponse {
  if (error instanceof PipelineRefused) {
    return answer({ error: error.message, ...error.extra }, error.status);
  }
  if (error instanceof CommandRefused) {
    return answer({ error: error.message }, error.status);
  }
  console.error("[pipelines]", error);
  return answer({ error: "It didn't work." }, 500);
}

/** The body as a JSON object, refused past `max` bytes before it is parsed */
export async function readBody(
  request: Request,
  max: number
): Promise<{ body: Record<string, unknown> } | { no: NextResponse }> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max)
    return { no: answer({ error: "Too large" }, 413) };
  let text: string;
  try {
    text = await request.text();
  } catch {
    return { no: answer({ error: "Couldn't read the request" }, 400) };
  }
  if (Buffer.byteLength(text, "utf8") > max)
    return { no: answer({ error: "Too large" }, 413) };
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { no: answer({ error: "Expected JSON" }, 400) };
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    return { no: answer({ error: "Expected an object" }, 400) };
  return { body: body as Record<string, unknown> };
}
