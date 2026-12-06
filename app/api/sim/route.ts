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
  chatUsing,
  endAllChats,
  sweepStarted,
  thisMacName,
  watching,
} from "@/lib/sim/sessions";
import { listDevices, simctl } from "@/lib/sim/simctl";
import { chatSimTypes } from "@/lib/sim/chat-temp";
import { ownStartedNow } from "@/lib/sim/started";
import { appendUsage, readUsage, usageViews } from "@/lib/sim/usage";
import { startDevice, stopDevice } from "@/lib/sim/device-ops";
import { chatsHere } from "@/lib/sim/here";
import { setChatsOn } from "@/lib/sim/chat-switch";

export const dynamic = "force-dynamic";

const OPS = [
  "here",
  "check",
  "devices",
  "start",
  "stop",
  "usage",
  "chats",
  "types",
];

// POST /api/sim {op, udid?, client?} - this Mac's iOS Simulator for the
// owner's own page: what it can do ("here"), its simulators ("devices"),
// start and stop (one AgentOS started, or any when the owner's page says
// `any` after asking them), "check" (build the helper again), "usage" and
// "types" (device types for a chat's temporary simulator). POST so the browser's Origin travels and requireUser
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
        devices: list.map((d) => {
          const chat = chatUsing(d.udid)?.title;
          return {
            udid: d.udid,
            name: d.name,
            runtime: d.runtime,
            state: d.state,
            startedByAgentOS: d.udid in started,
            used: d.used,
            live: watching(d.udid),
            ...(chat ? { chat } : {}),
          };
        }),
        most: settings.most,
        booted: list.filter(
          (d) => d.state !== "shutdown" && d.state !== "other"
        ).length,
      };
      return json(view);
    }
    case "usage":
      return json({ v: SIM_V, recent: usageViews(readUsage(dir), 20) });
    case "types":
      // The device types the owner may pick for a chat's temporary simulator
      return json({ v: SIM_V, types: await chatSimTypes(simctl()) });
    case "chats": {
      // "Let chats use the simulator": kept here on the Mac, written only
      // from the owner's own page (simRouteGuard above). Off ends every
      // chat's use at once
      if (typeof body.on !== "boolean" || Object.keys(body).length !== 2)
        return refused("bad_request", 400);
      setChatsOn(dir, body.on);
      if (!body.on) endAllChats();
      return json({ chats: chatsHere(dir) });
    }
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
    const r = await startDevice(device, settings, dir, () => usage("start"));
    if ("already" in r) return json({ state: r.already }, 200);
    if ("most" in r)
      return refused("most", 409, SIM_TEXT.mostRunning(mac, settings.most));
    if ("failed" in r)
      return json(
        {
          error: "internal",
          text: `${device.name} didn't start on ${mac}. Try again, or start it in Xcode.`,
        },
        500
      );
    return json({ state: "booting" }, 202);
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
