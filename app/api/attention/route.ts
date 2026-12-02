import {
  bad,
  json,
  offResponse,
  readGuard,
  readJson,
  sessionKey,
  writeGuard,
} from "@/lib/attention/http";
import {
  getMark,
  getTimes,
  listMarks,
  localPinned,
  markRead,
  markUnread,
  pinSession,
  prune,
  setTimes,
  snooze,
  sweepLocal,
  unsnooze,
} from "@/lib/attention/store";
import {
  BODY_MAX,
  PRUNE_MAX,
  SNOOZE_MAX_MS,
  SNOOZE_MIN_MS,
  checkedTimes,
  isMarkId,
} from "@/lib/attention/types";
import { forgetSeen } from "@/lib/push/config";
import { tellMachineSnoozes } from "@/lib/link/server";

// The owner's marks on sessions (lib/attention): unread, snooze, pins.
// Only the owner's own page: a session's agent can't mark itself read,
// snooze itself or pin. Answered by the server whose page this is (the
// page sends the "hub" machine marker), never forwarded to a machine.
// 404 {error:"off"} while the new look is off here.

// GET /api/attention - {now, times, marks}. Note text is never in it
export async function GET(request: Request) {
  const off = offResponse();
  if (off) return off;
  const refused = readGuard(request);
  if (refused) return refused;
  try {
    // A deleted session's rows, if a delete missed them
    sweepLocal();
    return json({ now: Date.now(), times: getTimes(), marks: listMarks() });
  } catch (error) {
    console.error("[attention] list:", error);
    return bad("Couldn't read the marks", 500);
  }
}

const OPS = new Set([
  "read",
  "unread",
  "snooze",
  "unsnooze",
  "pin",
  "unpin",
  "prune",
  "times",
]);

// POST /api/attention - {op, machine, id, ...}
//   read | unread | unsnooze | pin | unpin
//   snooze {until: ms} or {forever: true}
//   prune {machine (not ""), present: ids}: forget that machine's others
//   times {evening: "HH:MM", morning: "HH:MM"}
export async function POST(request: Request) {
  const off = offResponse();
  if (off) return off;
  const refused = writeGuard(request);
  if (refused) return refused;
  const read = await readJson(request, BODY_MAX);
  if ("refused" in read) return read.refused;
  const { body } = read;
  const op = body.op;
  if (typeof op !== "string" || !OPS.has(op)) return bad("Unknown op");

  try {
    if (op === "times") {
      const times = checkedTimes(body);
      if (!times)
        return bad(
          "Evening must be between 15:00 and 23:00, morning between 05:00 and 11:00"
        );
      return json({ times: setTimes(times) });
    }

    if (op === "prune") {
      const machine = body.machine;
      if (typeof machine !== "string" || machine === "")
        return bad("Bad machine");
      const key = sessionKey(machine, "x");
      if ("error" in key) return bad(key.error);
      const present = body.present;
      if (
        !Array.isArray(present) ||
        present.length > PRUNE_MAX ||
        !present.every(isMarkId)
      )
        return bad("Bad list");
      const removed = prune(machine, present as string[]);
      // A forgotten session's snooze ends on that machine too
      if (removed > 0) tellMachineSnoozes(machine);
      return json({ removed });
    }

    const key = sessionKey(body.machine, body.id);
    if ("error" in key) return bad(key.error);
    const { machine, id } = key;
    const now = Date.now();

    switch (op) {
      case "read":
        markRead(machine, id, now);
        break;
      case "unread":
        markUnread(machine, id, now);
        // Not stamped seen again as it leaves the screen
        forgetSeen(machine, id);
        break;
      case "snooze": {
        let until: number | null;
        if (body.forever === true) until = null;
        else if (
          typeof body.until === "number" &&
          Number.isFinite(body.until) &&
          body.until >= now + SNOOZE_MIN_MS - 5_000 &&
          body.until <= now + SNOOZE_MAX_MS
        )
          until = Math.round(body.until);
        else return bad("Bad snooze end");
        snooze(machine, id, until, now);
        // A machine's session: that machine goes quiet too (CAP_MARKS)
        tellMachineSnoozes(machine);
        break;
      }
      case "unsnooze":
        unsnooze(machine, id, now);
        tellMachineSnoozes(machine);
        break;
      case "pin":
      case "unpin":
        if (!pinSession(machine, id, op === "pin", now))
          return bad("Session not found", 404);
        return json({
          mark: getMark(machine, id),
          pinned: machine === "" ? localPinned(id) === true : op === "pin",
        });
    }
    return json({ mark: getMark(machine, id) });
  } catch (error) {
    console.error("[attention] change:", error);
    return bad("Couldn't save it", 500);
  }
}
