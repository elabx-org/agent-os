/**
 * The simulators AgentOS started on this Mac (${AGENT_OS_HOME}/sim/started.json,
 * 0600), so it shuts down only those: {"<UDID>": {"at": <ms>}}. Anything
 * unreadable counts as empty: AgentOS then stops nothing.
 */
import fs from "node:fs";
import path from "node:path";
import { UDID_RE } from "./protocol";

export type Started = Record<string, { at: number }>;

const file = (dir: string) => path.join(dir, "started.json");

export function readStarted(dir: string): Started {
  try {
    const v = JSON.parse(fs.readFileSync(file(dir), "utf8"));
    const out: Started = {};
    if (!v || typeof v !== "object" || Array.isArray(v)) return out;
    for (const [udid, e] of Object.entries(v as Record<string, unknown>)) {
      if (!UDID_RE.test(udid)) continue;
      const at = (e as { at?: unknown })?.at;
      if (typeof at === "number" && Number.isFinite(at)) out[udid] = { at };
      if (Object.keys(out).length >= 50) break;
    }
    return out;
  } catch {
    return {};
  }
}

function write(dir: string, s: Started): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const f = file(dir);
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, f);
}

export function markStarted(dir: string, udid: string, at: number): void {
  if (!UDID_RE.test(udid)) return;
  write(dir, { ...readStarted(dir), [udid]: { at } });
}

export function forgetStarted(dir: string, udid: string): void {
  const s = readStarted(dir);
  if (!(udid in s)) return;
  delete s[udid];
  write(dir, s);
}

export function wasStarted(dir: string, udid: string): boolean {
  return udid in readStarted(dir);
}
