import { NextResponse } from "next/server";
import { notFromHub } from "@/lib/jobs/inbox";
import { hubAgents } from "@/lib/link/machine";
import { chatOp } from "@/lib/sim/chat-mac";
import {
  cleanName,
  cleanTitle,
  isChatOp,
  parseChatArgs,
} from "@/lib/sim/chat-rules";
import { chatsOn } from "@/lib/sim/chat-switch";
import {
  CHAT_SESSION_RE,
  SHOT_HEADERS,
  chatStatus,
  type ChatCode,
} from "@/lib/sim/chat-types";
import { hubSimWord } from "@/lib/sim/gate";
import { readBody } from "@/lib/sim/http";
import { simHome, simPlatform } from "@/lib/sim/platform";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ op: string }> };

const noStore = { "Cache-Control": "no-store" };
const no = (code: ChatCode) =>
  NextResponse.json({ code }, { status: chatStatus(code), headers: noStore });

// POST /api/link/inbox/sim/<op> - a chat on the hub uses this Mac's
// simulator (lib/sim/chat-mac.ts). Only the hub's own call down the link;
// then, in this order, before any device, session, helper or child process
// is touched: a simulator here, the hub's word on, the hub's sessions may
// use this Mac, and this Mac's own "Let chats use the simulator"
export async function POST(request: Request, { params }: Context) {
  const notHub = notFromHub(request);
  if (notHub) return notHub;
  if (!simPlatform()) return no("no_sim");
  if (hubSimWord()?.on !== true) return no("sim_off");
  if (hubAgents() !== true) return no("agents_off");
  if (!chatsOn(simHome())) return no("chats_off");
  const op = (await params).op;
  if (!isChatOp(op)) return no("bad_request");
  const read = await readBody(request, 8192);
  if ("no" in read) return no("bad_request");
  const { v, chat, hub, ...rest } = read.body as Record<string, unknown>;
  if (v !== 1 || !chat || typeof chat !== "object" || Array.isArray(chat))
    return no("bad_request");
  const c = chat as Record<string, unknown>;
  if (
    Object.keys(c).some((k) => k !== "session" && k !== "title") ||
    typeof c.session !== "string" ||
    !CHAT_SESSION_RE.test(c.session)
  )
    return no("bad_request");
  const args = parseChatArgs(op, rest, "mac");
  if ("code" in args) return no(args.code);
  const answer = await chatOp(
    op,
    {
      session: c.session,
      title: cleanTitle(c.title),
      hub: cleanName(hub, 60) || "the hub",
    },
    args.args
  );
  if ("shot" in answer) {
    const s = answer.shot;
    return new NextResponse(Buffer.from(s.data), {
      status: 200,
      headers: {
        ...noStore,
        "Content-Type": s.mime,
        "Content-Length": String(s.data.length),
        [SHOT_HEADERS.w]: String(s.width),
        [SHOT_HEADERS.h]: String(s.height),
        [SHOT_HEADERS.unit]: s.unit,
        [SHOT_HEADERS.scale]: String(s.scale),
        [SHOT_HEADERS.udid]: s.udid,
        [SHOT_HEADERS.name]: encodeURIComponent(s.name.slice(0, 120)),
      },
    });
  }
  return NextResponse.json(answer.json, {
    status: answer.status,
    headers: noStore,
  });
}
