import { NextResponse } from "next/server";
import {
  listedDevice,
  readBody,
  refused,
  screenshotName,
  simRouteGuard,
} from "@/lib/sim/http";
import { viaLink } from "@/lib/sim/gate";
import { simHome } from "@/lib/sim/platform";
import { existingSession, simctlStill } from "@/lib/sim/sessions";
import { appendUsage } from "@/lib/sim/usage";

export const dynamic = "force-dynamic";

const MAX = 20 * 1024 * 1024;

const shared = globalThis as typeof globalThis & {
  __agentosSimShots?: { busy: Set<string>; times: number[] };
};

// POST /api/sim/screenshot {udid, format:"png"} - the simulator's screen at
// full size, for the owner's own page. One at a time per device, at most 2
// a second. Over HTTP, so the link's own backpressure applies
export async function POST(request: Request): Promise<NextResponse> {
  const no = simRouteGuard(request);
  if (no) return no;
  const read = await readBody(request);
  if ("no" in read) return read.no;
  if (read.body.format !== undefined && read.body.format !== "png")
    return refused("bad_request", 400);
  const found = await listedDevice(read.body.udid);
  if ("no" in found) return found.no;
  const { device } = found;
  const s = (shared.__agentosSimShots ??= { busy: new Set(), times: [] });
  const now = Date.now();
  s.times = s.times.filter((t) => now - t < 1000);
  if (s.busy.has(device.udid) || s.times.length >= 2)
    return refused("busy", 429, "One screenshot at a time. Try again.");
  s.busy.add(device.udid);
  s.times.push(now);
  try {
    let data: Uint8Array | null = null;
    let type = "image/png";
    const live = await existingSession(device.udid)?.still("png");
    if (live) {
      data = live.data;
      if (live.format === "jpeg") type = "image/jpeg";
    } else {
      data = await simctlStill(device.udid, "png");
    }
    if (!data || data.length > MAX)
      return refused(
        "busy",
        503,
        `${device.name} didn't give a screenshot. Try again.`
      );
    appendUsage(simHome(), {
      at: Date.now(),
      device: device.udid,
      name: device.name,
      who: "owner",
      client: null,
      via: viaLink(request.headers) ? "link" : "local",
      kind: "screenshot",
      n: 1,
    });
    const name = screenshotName(
      device.name,
      new Date(),
      type === "image/png" ? "png" : "jpg"
    );
    return new NextResponse(Buffer.from(data), {
      status: 200,
      headers: {
        "Content-Type": type,
        "Content-Disposition": `attachment; filename="${name}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } finally {
    s.busy.delete(device.udid);
  }
}
