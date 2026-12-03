/**
 * "Let chats use the simulator", one switch per Mac, kept on the Mac that
 * owns the simulator: ${AGENT_OS_HOME}/sim/chats.json (0600), off when it is
 * missing, unreadable or anything but {"on": true}. Written only by the
 * owner's own page through POST /api/sim {op: "chats"} on that Mac (behind
 * simRouteGuard: never a session, never another machine). Unlike the
 * commands switch for a linked machine (kept on the hub, machines.commands),
 * no word from the hub carries it, so a hub can't turn it on by saying so.
 * Server only.
 */
import fs from "node:fs";
import path from "node:path";

const file = (dir: string) => path.join(dir, "chats.json");

export function chatsOn(dir: string): boolean {
  try {
    const st = fs.lstatSync(file(dir));
    if (!st.isFile() || st.size > 4096) return false;
    const v = JSON.parse(fs.readFileSync(file(dir), "utf8")) as {
      on?: unknown;
    };
    return v?.on === true;
  } catch {
    return false;
  }
}

export function setChatsOn(dir: string, on: boolean, at = Date.now()): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = file(dir);
  const tmp = `${target}.${process.pid}.tmp`;
  fs.rmSync(tmp, { force: true });
  fs.writeFileSync(tmp, JSON.stringify({ on, at }), { mode: 0o600 });
  fs.renameSync(tmp, target);
}
