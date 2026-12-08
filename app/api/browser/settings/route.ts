import { getDb, queries } from "@/lib/db";
import { engineFor } from "@/lib/browser/engine";
import {
  browserBody,
  browserFailed,
  browserJson,
  ownerGuard,
} from "@/lib/browser/guard";
import { normalizeAllowHost } from "@/lib/browser/policy";
import { browserHub } from "@/lib/browser/server";
import {
  addAllowed,
  changeBrowserSettings,
  readBrowserSettings,
  removeAllowed,
} from "@/lib/browser/settings";
import { ALLOW_MAX } from "@/lib/browser/types";
import { tellMachineBrowser } from "@/lib/browser/machines";
import { withMachine } from "@/lib/browser/rules";
import { machineById } from "@/lib/link/store";
import { ownerApproved } from "@/lib/owner-approval/gate";

export const dynamic = "force-dynamic";

const MACHINE_ID = /^m_[0-9a-f]{12}$/;

const bad = (error = "That change isn't right.") =>
  browserJson({ error, code: "bad_request" }, 400);

function projectOf(
  v: unknown
): { ok: true; id: string | null } | { ok: false } {
  if (v === null || v === undefined) return { ok: true, id: null };
  if (typeof v !== "string" || !/^[\w-]{1,100}$/.test(v)) return { ok: false };
  return queries.getProject(getDb()).get(v)
    ? { ok: true, id: v }
    : { ok: false };
}

// POST /api/browser/settings - one change from Settings, Browser:
//   {chats: boolean}            Let chats use a browser (off closes them all)
//   {chromePath: string | null} which Chrome, checked before it is kept
//   {noSandbox: boolean}        Run without Chrome's sandbox
//   {allow: {host, projectId}}  add an allowed site (projectId null: all)
//   {disallow: {host, projectId}} remove one
//   {machine: {id, on}}         chats on that linked machine use its own
//                               browser (that machine is told at once)
// The owner's page with its fresh proof only: never a chat, never a linked
// machine. 404 with Labs' Browser for chats off
async function handlePost(request: Request) {
  const guard = ownerGuard(request, "owner");
  if (guard) return guard.refuse;
  const read = await browserBody(request);
  if ("refuse" in read) return read.refuse;
  const body = read.body;
  const keys = Object.keys(body);
  if (keys.length !== 1) return bad();
  try {
    if ("chats" in body) {
      if (typeof body.chats !== "boolean") return bad();
      const on = body.chats;
      const s = changeBrowserSettings((v) => ({ ...v, on }));
      if (!on) await browserHub().closeAll("You turned off chats' browser");
      return browserJson({ on: s.on });
    }
    if ("noSandbox" in body) {
      if (typeof body.noSandbox !== "boolean") return bad();
      const noSandbox = body.noSandbox;
      const s = changeBrowserSettings((v) => ({ ...v, noSandbox }));
      return browserJson({ noSandbox: s.noSandbox });
    }
    if ("chromePath" in body) {
      if (body.chromePath === null) {
        changeBrowserSettings((v) => ({ ...v, chromePath: null }));
        return browserJson({ engine: await engineFor(null) });
      }
      const engine = await engineFor(
        typeof body.chromePath === "string" ? body.chromePath : null,
        true
      );
      if (engine.state !== "ready")
        return browserJson(
          {
            error: engine.text ?? "That isn't Chrome.",
            code: "no_engine",
            engine,
          },
          400
        );
      changeBrowserSettings((v) => ({ ...v, chromePath: engine.path }));
      return browserJson({ engine });
    }
    if ("machine" in body) {
      const v = body.machine as Record<string, unknown>;
      if (
        !v ||
        typeof v !== "object" ||
        Array.isArray(v) ||
        Object.keys(v).length !== 2 ||
        typeof v.id !== "string" ||
        !MACHINE_ID.test(v.id) ||
        typeof v.on !== "boolean"
      )
        return bad();
      const id = v.id;
      const on = v.on;
      if (machineById(id)?.status !== "approved")
        return bad("That machine isn't linked.");
      const s = changeBrowserSettings((x) => ({
        ...x,
        machines: withMachine(x.machines, id, on),
      }));
      tellMachineBrowser(id);
      return browserJson({ machine: { id, on: s.machines.includes(id) } });
    }
    if ("allow" in body || "disallow" in body) {
      const add = "allow" in body;
      const v = (add ? body.allow : body.disallow) as Record<string, unknown>;
      if (!v || typeof v !== "object" || Array.isArray(v)) return bad();
      const host = normalizeAllowHost(v.host);
      if (!host.ok) return bad(host.error);
      const project = projectOf(v.projectId);
      if (!project.ok) return bad("That project isn't here.");
      if (add) {
        const was = readBrowserSettings().allow;
        if (
          was.length >= ALLOW_MAX &&
          !was.some((e) => e.host === host.host && e.projectId === project.id)
        )
          return bad(`At most ${ALLOW_MAX} sites. Remove one first.`);
        return browserJson({ allow: addAllowed(host.host, project.id).allow });
      }
      return browserJson({ allow: removeAllowed(host.host, project.id).allow });
    }
    return bad();
  } catch (error) {
    return browserFailed(error);
  }
}

export const POST = ownerApproved(handlePost);
