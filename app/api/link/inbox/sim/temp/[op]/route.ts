import { NextResponse } from "next/server";
import { notFromHub } from "@/lib/jobs/inbox";
import { hubAgents } from "@/lib/link/machine";
import { chatsOn } from "@/lib/sim/chat-switch";
import {
  deleteChatSim,
  makeChatSim,
  type ChatTempDeps,
} from "@/lib/sim/chat-temp";
import { CHAT_SESSION_RE, DEVICE_TYPE_NAME_RE } from "@/lib/sim/chat-types";
import { hubSimWord } from "@/lib/sim/gate";
import { readBody } from "@/lib/sim/http";
import { simHome, simPlatform } from "@/lib/sim/platform";
import { UDID_RE } from "@/lib/sim/protocol";
import { stopDevice } from "@/lib/sim/sessions";
import { CHAT_SIM_NAME, forgetDeviceList, simctl } from "@/lib/sim/simctl";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ op: string }> };

const noStore = { "Cache-Control": "no-store" };
const answer = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: noStore });

function deps(): ChatTempDeps {
  return {
    dir: simHome(),
    simctl: simctl(),
    now: () => Date.now(),
    stop: (device) =>
      stopDevice(
        device,
        "desktop",
        `${device.name} was deleted: the chat's use of it ended.`
      ),
    forget: forgetDeviceList,
  };
}

// POST /api/link/inbox/sim/temp/<op> - the hub makes ("create") or deletes
// ("delete") a chat's temporary simulator on this Mac, after the owner
// chose "A temporary simulator" for that chat (lib/sim/chat-temp.ts). Only
// the hub's own call down the link. Create needs everything a chat's call
// needs (the hub's word, its sessions, this Mac's "Let chats use the
// simulator"); delete needs only the hub, and touches only a simulator
// this Mac's own record says it made for a chat
export async function POST(request: Request, { params }: Context) {
  const notHub = notFromHub(request);
  if (notHub) return notHub;
  if (!simPlatform()) return answer({ code: "no_sim" }, 404);
  const op = (await params).op;
  if (op !== "create" && op !== "delete")
    return answer({ code: "bad_request" }, 400);
  const read = await readBody(request, 2048);
  if ("no" in read) return answer({ code: "bad_request" }, 400);
  const b = read.body;
  if (op === "create") {
    if (hubSimWord()?.on !== true) return answer({ code: "sim_off" }, 404);
    if (hubAgents() !== true) return answer({ code: "agents_off" }, 403);
    if (!chatsOn(simHome())) return answer({ code: "chats_off" }, 403);
    if (
      Object.keys(b).some((k) => !["session", "type", "name"].includes(k)) ||
      typeof b.session !== "string" ||
      !CHAT_SESSION_RE.test(b.session) ||
      typeof b.type !== "string" ||
      !DEVICE_TYPE_NAME_RE.test(b.type) ||
      typeof b.name !== "string" ||
      !CHAT_SIM_NAME.test(b.name)
    )
      return answer({ code: "bad_request" }, 400);
    const r = await makeChatSim(
      { session: b.session, type: b.type, name: b.name },
      deps()
    );
    if (!r.ok)
      return answer({ code: r.code }, r.code === "create_failed" ? 502 : 409);
    return answer({
      ok: true,
      udid: r.rec.udid,
      name: r.rec.name,
      device: r.rec.device,
      runtime: r.rec.runtime,
    });
  }
  const udid = b.udid;
  const name = b.name;
  if (
    Object.keys(b).some((k) => k !== "udid" && k !== "name") ||
    (udid !== undefined && (typeof udid !== "string" || !UDID_RE.test(udid))) ||
    (name !== undefined &&
      (typeof name !== "string" || !CHAT_SIM_NAME.test(name))) ||
    (udid === undefined && name === undefined)
  )
    return answer({ code: "bad_request" }, 400);
  const gone = await deleteChatSim(
    {
      ...(typeof udid === "string" ? { udid } : {}),
      ...(typeof name === "string" ? { name } : {}),
    },
    deps()
  );
  return gone ? answer({ ok: true }) : answer({ code: "delete_failed" }, 502);
}
