/**
 * The clips routes' guard (app/api/sim/clips): on the server that serves
 * the owner's page, never a chat, a hook or another machine (403), and
 * only while Labs' iOS Simulator is on there (404). Server only.
 */
import path from "node:path";
import type { NextResponse } from "next/server";
import { isAgentOrigin } from "../agent-origin";
import { getFlag } from "../flags";
import { fromMachine } from "../link/from-machine";
import { isMachineMode } from "../link/machine";
import { ownerOnly } from "../owner-only";
import { ClipStore } from "./clips";
import { hubSimOn } from "./hub-word";
import { refused } from "./http";
import { simHome } from "./platform";

export function clipsGuard(request: Request): NextResponse | null {
  if (fromMachine(request) || isAgentOrigin(request))
    return refused("user_only", 403);
  const owner = ownerOnly(request);
  if (owner) {
    owner.headers.set("Cache-Control", "no-store");
    return owner;
  }
  let on = false;
  try {
    on = isMachineMode() ? getFlag("simulator") : hubSimOn();
  } catch {
    on = false;
  }
  return on ? null : refused("not_found", 404);
}

export const clipStore = () => new ClipStore(path.join(simHome(), "clips"));
