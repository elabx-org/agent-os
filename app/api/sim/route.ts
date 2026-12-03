import { NextResponse } from "next/server";
import { simSettingsHere, viaLink } from "@/lib/sim/gate";
import { simHere } from "@/lib/sim/here";
import {
  json,
  listedDevice,
  readBody,
  refused,
  simRouteGuard,
} from "@/lib/sim/http";
import { SIM_ROTATIONS, rotateDevice } from "@/lib/sim/orient";
import { simHome } from "@/lib/sim/platform";
import {
  SIM_CLIENTS,
  SIM_TEXT,
  SIM_V,
  type SimClient,
  type SimDevicesView,
} from "@/lib/sim/protocol";
import {
  buildHelper,
  liveCount,
  stopDevice,
  sweepStarted,
  thisMacName,
  watching,
} from "@/lib/sim/sessions";
import { forgetDeviceList, listDevices, simctl } from "@/lib/sim/simctl";
import { markStarted, ownStartedNow } from "@/lib/sim/started";
import { appendUsage, readUsage, usageViews } from "@/lib/sim/usage";

export const dynamic = "force-dynamic";

const OPS = ["here", "check", "devices", "start", "stop", "rotate", "usage"];

// POST /api/sim {op, udid?, client?} - this Mac's iOS Simulator for the
// owner's own page: what it can do ("here"), its simulators ("devices"),
// start and stop (one AgentOS started, or any when the owner's page says
// `any` after asking them), "rotate" (the simulator itself, a quarter turn),
// "check" (build the helper again) and "usage". POST so the browser's Origin travels and requireUser
// holds here and on the hub. Never a session's: refused to any agent and to
// another machine's session (lib/sim/http.ts simRouteGuard)
export async function POST(request: Request): Promise<NextResponse> {
  const no = simRouteGuard(request);
  if (no) return no;
  const read = await readBody(request);
  if ("no" in read) return read.no;
  const { body } = read;
  if (typeof body.op !== "string" || !OPS.includes(body.op))
    return refused("bad_request", 400);
  const dir = simHome();
  const settings = simSettingsHere();
  const mac = thisMacName();
  sweepStarted();

  switch (body.op) {
    case "here":
      return json(await simHere(settings, dir));
    case "check":
      void buildHelper(true).catch(() => {});
      return json(await simHere(settings, dir, true));
    case "devices": {
      const list = await listDevices(0);
      const started = ownStartedNow(dir, list);
      const view: SimDevicesView = {
        v: SIM_V,
        devices: list.map((d) => ({
          udid: d.udid,
          name: d.name,
          runtime: d.runtime,
          state: d.state,
          startedByAgentOS: d.udid in started,
          live: watching(d.udid),
        })),
        most: settings.most,
        booted: list.filter(
          (d) => d.state !== "shutdown" && d.state !== "other"
        ).length,
      };
      return json(view);
    }
    case "usage":
      return json({ v: SIM_V, recent: usageViews(readUsage(dir), 20) });
  }

  const found = await listedDevice(body.udid, true);
  if ("no" in found) return found.no;
  const { device } = found;
  const client: SimClient = SIM_CLIENTS.includes(body.client as SimClient)
    ? (body.client as SimClient)
    : "desktop";
  const usage = (kind: "start" | "stop") =>
    appendUsage(dir, {
      at: Date.now(),
      device: device.udid,
      name: device.name,
      who: "owner",
      client,
      via: viaLink(request.headers) ? "link" : "local",
      kind,
      n: 1,
    });

  if (body.op === "start") {
    if (device.state === "booted" || device.state === "booting")
      return json({ state: device.state }, 200);
    const list = await listDevices(0);
    const booted = list.filter(
      (d) => d.state === "booted" || d.state === "booting"
    ).length;
    if (booted >= settings.most || liveCount() >= settings.most)
      return refused("most", 409, SIM_TEXT.mostRunning(mac, settings.most));
    const r = await simctl().boot(device.udid);
    forgetDeviceList();
    if (r.code !== 0)
      return json(
        {
          error: "internal",
          text: `${device.name} didn't start on ${mac}. Try again, or start it in Xcode.`,
        },
        500
      );
    markStarted(dir, device.udid, Date.now());
    usage("start");
    void simctl()
      .bootstatus(device.udid)
      .catch(() => null)
      .finally(() => forgetDeviceList());
    return json({ state: "booting" }, 202);
  }

  if (body.op === "rotate") {
    const direction = SIM_ROTATIONS.find((d) => d === body.direction);
    if (!direction) return refused("bad_request", 400);
    if (device.state !== "booted")
      return refused("not_running", 409, SIM_TEXT.notRunning(device.name));
    if (!(await rotateDevice(device.udid, direction)))
      return json(
        { error: "internal", text: SIM_TEXT.rotateFailed(device.name, mac) },
        500
      );
    return json({ ok: true });
  }

  // stop: one AgentOS started, or any once the owner's page has asked them
  if (
    body.any !== true &&
    !(device.udid in ownStartedNow(dir, await listDevices(0)))
  )
    return refused("not_ours", 409, SIM_TEXT.notOurs(mac));
  await stopDevice(device, client);
  usage("stop");
  return json({ state: "shutdown" });
}
