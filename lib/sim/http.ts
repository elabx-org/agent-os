/**
 * What the /api/sim routes on a Mac share: the guards in their order, the
 * body reader and the answers. Server only.
 */
import { NextResponse } from "next/server";
import { isAgentOrigin } from "../agent-origin";
import { fromMachine } from "../link/from-machine";
import { ownerOnly } from "../owner-only";
import { simOnFor, viaLink } from "./gate";
import { simPlatform } from "./platform";
import { SIM_TEXT, UDID_RE, type SimRouteError } from "./protocol";
import { thisMacName } from "./sessions";
import { listDevices, type ListedDevice } from "./simctl";

export const noStore = { "Cache-Control": "no-store" };
export const BODY_MAX = 2048;

export const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: noStore });

export const refused = (error: SimRouteError, status: number, text?: string) =>
  json(text ? { error, text } : { error }, status);

/**
 * The Mac's simulator routes: a Mac (or the rig's fake), the owner's own
 * page (never a session, here or on another machine), and the simulator on
 * for this caller (the proven hub's word down the link, else the Mac's flag)
 */
export function simRouteGuard(request: Request): NextResponse | null {
  if (!simPlatform()) return refused("not_found", 404);
  if (fromMachine(request) || isAgentOrigin(request))
    return refused("user_only", 403);
  const owner = ownerOnly(request);
  if (owner) {
    owner.headers.set("Cache-Control", "no-store");
    return owner;
  }
  const link = viaLink(request.headers);
  if (!simOnFor(link))
    return refused(
      "sim_off",
      404,
      link ? SIM_TEXT.simOff(thisMacName()) : SIM_TEXT.offLabs
    );
  return null;
}

/** A JSON object body of at most max bytes, or the refusal */
export async function readBody(
  request: Request,
  max = BODY_MAX
): Promise<{ body: Record<string, unknown> } | { no: NextResponse }> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max)
    return { no: refused("bad_request", 413) };
  let text = "";
  try {
    text = await request.text();
  } catch {
    return { no: refused("bad_request", 400) };
  }
  if (Buffer.byteLength(text) > max) return { no: refused("bad_request", 413) };
  try {
    const v = JSON.parse(text);
    if (v && typeof v === "object" && !Array.isArray(v)) return { body: v };
  } catch {
    // below
  }
  return { no: refused("bad_request", 400) };
}

/** A device on this Mac's own list, by a checked UDID; else the 404 */
export async function listedDevice(
  udid: unknown,
  fresh = false
): Promise<{ device: ListedDevice } | { no: NextResponse }> {
  if (typeof udid !== "string" || !UDID_RE.test(udid))
    return { no: refused("no_device", 404, SIM_TEXT.noDevice) };
  const device = (await listDevices(fresh ? 0 : 2000)).find(
    (d) => d.udid === udid
  );
  return device
    ? { device }
    : { no: refused("no_device", 404, SIM_TEXT.noDevice) };
}

/** "iPhone 17 Pro 2026-12-02 at 14.22.05.png", ASCII only */
export function screenshotName(device: string, at: Date, ext: string): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const name =
    device
      .normalize("NFKD")
      .replace(/[^\x20-\x7e]/g, "")
      .replace(/["\\/:*?<>|;]/g, "")
      .trim()
      .slice(0, 60) || "Simulator";
  return `${name} ${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())} at ${p(at.getHours())}.${p(at.getMinutes())}.${p(at.getSeconds())}.${ext}`;
}
