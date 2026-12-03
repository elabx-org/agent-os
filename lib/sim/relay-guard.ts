/**
 * On the hub, before a request or socket goes down the link to a Mac: the
 * simulator's paths go only while it is on here, and only for the owner's
 * own page (the hub's requireUser). The Mac checks again. Pure but for the
 * flag.
 */
import { hubSimOn } from "./hub-word";

const SIM_PATH = /^\/(api\/sim|ws\/sim)(\/|\?|$)/;

export function isSimPath(path: string): boolean {
  return SIM_PATH.test(path);
}

export function simRelayRefusal(
  path: string,
  user: boolean,
  on: () => boolean = hubSimOn
): { status: 403 | 404; body: string } | null {
  if (!isSimPath(path)) return null;
  if (!on())
    return { status: 404, body: JSON.stringify({ error: "not_found" }) };
  if (!user)
    return { status: 403, body: JSON.stringify({ error: "user_only" }) };
  return null;
}
