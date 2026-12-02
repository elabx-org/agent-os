/**
 * Who may call the command run routes (app/api/commands/*): only with the
 * Labs flag "runs" on, only on the hub, never a session on a linked machine
 * (not on the link's lists either, lib/link/agent-routes.ts). A chat here
 * names itself by its tmux actor and sees only the runs it started; the
 * user's page sees and controls all of them. Server only.
 */

import { NextResponse } from "next/server";
import { agentActorSessionId } from "../agent-actions";
import { isAgentOrigin } from "../agent-origin";
import { getFlag } from "../flags";
import { fromMachine } from "../link/from-machine";
import { isMachineMode } from "../link/machine";
import { isUserPageRequest, requireUser } from "../user-proof";
import { CommandRefused } from "./hub";

export const noStore = { "Cache-Control": "no-store" };

export type Caller = { session: string } | { user: true };

const off = () =>
  NextResponse.json({ error: "not_found" }, { status: 404, headers: noStore });

/** The flag and where: a 404 as if the routes weren't there */
export function commandsOff(): NextResponse | null {
  return !getFlag("runs") || isMachineMode() ? off() : null;
}

/**
 * The caller, or the answer refusing it. `write`: the user's page needs its
 * fresh proof; `userOnly`: chats are refused
 */
export function commandCaller(
  request: Request,
  { write = false, userOnly = false } = {}
): Caller | { no: NextResponse } {
  const flag = commandsOff();
  if (flag) return { no: flag };
  if (fromMachine(request)) {
    return {
      no: NextResponse.json(
        { error: "Sessions on other machines can't run commands here." },
        { status: 403, headers: noStore }
      ),
    };
  }
  if (isAgentOrigin(request)) {
    if (userOnly) {
      return {
        no: NextResponse.json(
          { error: "user_only" },
          { status: 403, headers: noStore }
        ),
      };
    }
    const session = agentActorSessionId(request);
    return session
      ? { session }
      : {
          no: NextResponse.json(
            { error: "Which session?" },
            { status: 403, headers: noStore }
          ),
        };
  }
  if (write) {
    const proof = requireUser(request);
    return proof.ok
      ? { user: true }
      : {
          no: NextResponse.json(
            { error: "user_only", reason: proof.reason },
            { status: 403, headers: noStore }
          ),
        };
  }
  return isUserPageRequest(request)
    ? { user: true }
    : {
        no: NextResponse.json(
          { error: "user_only", reason: "no_proof" },
          { status: 403, headers: noStore }
        ),
      };
}

export function refusedAnswer(error: unknown): NextResponse {
  if (error instanceof CommandRefused) {
    return NextResponse.json(
      { error: error.message },
      { status: error.status, headers: noStore }
    );
  }
  console.error("[commands]", error);
  return NextResponse.json(
    { error: "It didn't work." },
    { status: 500, headers: noStore }
  );
}
