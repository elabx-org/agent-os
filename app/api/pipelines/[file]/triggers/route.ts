import { getDb } from "@/lib/db";
import { ownerApproved } from "@/lib/owner-approval/gate";
import { triggerAction, type TierAAction } from "@/lib/owner-approval/actions";
import {
  answer,
  pipelineCaller,
  readBody,
  refusedAnswer,
} from "@/lib/pipelines/guard";
import { dropTriggerRef } from "@/lib/pipelines/triggers-git";
import {
  addTrigger,
  changeTrigger,
  removeTrigger,
  setPerHour,
  triggersFor,
  triggersOn,
} from "@/lib/pipelines/triggers-hub";
import { triggerAsk } from "@/lib/pipelines/triggers-ask";
import { BODY_MAX } from "@/lib/pipelines/types";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ file: string }> };

const off = () => answer({ error: "not_found" }, 404);

/**
 * The owner's page only (pipelineCaller's userOnly): a chat, a linked
 * machine or anything without the owner's proof is refused before a body
 * is read, whatever it asks. 404 unless Runs, Pipelines and Pipeline
 * triggers are on
 */
function caller(request: Request, write: boolean) {
  const who = pipelineCaller(request, { write, userOnly: true });
  if ("no" in who) return who.no;
  if (!triggersOn()) return off();
  return null;
}

// GET /api/pipelines/[file]/triggers?project=<id> - the pipeline's
// triggers, its runs an hour, and whether the file is approved now
export async function GET(request: Request, { params }: Context) {
  const no = caller(request, false);
  if (no) return no;
  const { file } = await params;
  try {
    return answer(
      triggersFor(new URL(request.url).searchParams.get("project"), file)
    );
  } catch (error) {
    return refusedAnswer(error);
  }
}

// POST /api/pipelines/[file]/triggers { project, trigger, on? } - a new
// trigger; on unless `on` is false. trigger: { kind: "schedule", when:
// { kind, time, day? }, timezone? } | { kind: "push", branch? } |
// { kind: "pull_request", base? }
async function handlePost(request: Request, { params }: Context) {
  const no = caller(request, true);
  if (no) return no;
  const { file } = await params;
  const read = await readBody(request, BODY_MAX);
  if ("no" in read) return read.no;
  const { body } = read;
  try {
    return answer({
      trigger: addTrigger(body.project, file, {
        trigger: body.trigger,
        on: body.on,
      }),
    });
  } catch (error) {
    return refusedAnswer(error);
  }
}

// PATCH /api/pipelines/[file]/triggers { project, id, on?, trigger? } -
// turned on or off, or changed; or { project, perHour } - the pipeline's
// triggered runs an hour (1 to 60)
async function handlePatch(request: Request, { params }: Context) {
  const no = caller(request, true);
  if (no) return no;
  const { file } = await params;
  const read = await readBody(request, BODY_MAX);
  if ("no" in read) return read.no;
  const { body } = read;
  try {
    if ("perHour" in body) {
      if ("id" in body || "on" in body || "trigger" in body)
        return answer({ error: "One change at a time" }, 400);
      return answer({ perHour: setPerHour(body.project, file, body.perHour) });
    }
    return answer({
      trigger: changeTrigger(body.project, file, {
        id: body.id,
        on: body.on,
        trigger: body.trigger,
      }),
    });
  } catch (error) {
    return refusedAnswer(error);
  }
}

// DELETE /api/pipelines/[file]/triggers?project=<id>&id=<trigger> - the
// trigger goes. Never asks the phone
export async function DELETE(request: Request, { params }: Context) {
  const no = caller(request, true);
  if (no) return no;
  const { file } = await params;
  const q = new URL(request.url).searchParams;
  try {
    await removeTrigger(q.get("project"), file, q.get("id"), dropTriggerRef);
    return answer({ ok: true });
  } catch (error) {
    return refusedAnswer(error);
  }
}

export const POST = ownerApproved(handlePost, { action: triggerAsk });
export const PATCH = ownerApproved(handlePatch, { action: triggerAsk });
