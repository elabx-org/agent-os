#!/usr/bin/env node
/**
 * Runs one command run for AgentOS (lib/commands/exec.ts), detached from
 * it, so the command keeps going when AgentOS restarts or its link drops.
 *
 *   node agentos-command.mjs <run folder>/spec.json
 *
 * The spec is written by AgentOS alone (0600, in a 0700 folder). This runs
 * `<shell> -l -c <command>` in its own session and process group, with the
 * spec's environment, stdin closed, and stdout and stderr in one log. The
 * log keeps the first headMax bytes, then one cut line and the last
 * tailMax bytes; the bytes at an offset never change once written, so a
 * reader can follow it by offset. state.json says how it stands, written
 * whole each time. A time limit, or SIGTERM to this process (a cancel,
 * whose reason is in cancel.json), stops the whole group: TERM, then KILL
 * after graceMs. Only node:* here.
 */

import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";

const TAIL_SNAPSHOT = 64 * 1024;
/** After the command ends, how long what it left running may hold its output */
const DRAIN_MS = 2000;

const cutLine = (dropped) =>
  `\n[AgentOS] ${dropped} bytes of output were cut here. The start and the end are kept.\n`;

function readSpec(file) {
  const spec = JSON.parse(fs.readFileSync(file, "utf8"));
  const str = (v) => typeof v === "string" && v.length > 0;
  const int = (v) => Number.isInteger(v) && v > 0;
  if (
    spec?.v !== 1 ||
    !str(spec.shell) ||
    !Array.isArray(spec.args) ||
    !spec.args.every(str) ||
    !str(spec.command) ||
    !str(spec.cwd) ||
    !spec.env ||
    typeof spec.env !== "object" ||
    !int(spec.limitMs) ||
    !int(spec.graceMs) ||
    !int(spec.headMax) ||
    !int(spec.tailMax) ||
    ![spec.logPath, spec.tailPath, spec.statePath, spec.cancelPath].every(str)
  ) {
    throw new Error("The run's spec is not complete");
  }
  return spec;
}

/** When a process started, to tell it from a later one with the same pid */
function processStart(pid) {
  try {
    if (process.platform === "linux") {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      // Fields after the name, which can hold spaces: starttime is field 22
      return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? null;
    }
    // The same words as AgentOS reads them (lib/commands/exec.ts)
    return (
      execFileSync("ps", ["-ww", "-o", "lstart=", "-p", String(pid)], {
        encoding: "utf8",
        timeout: 5000,
        env: { ...process.env, LC_ALL: "C" },
      }).trim() || null
    );
  } catch {
    return null;
  }
}

function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function main() {
  const specPath = process.argv[2];
  const spec = readSpec(specPath);
  const startedAt = Date.now();
  const log = fs.openSync(spec.logPath, "a", 0o600);
  /** Where this run's output starts in the log (0 unless it was there) */
  const base = fs.fstatSync(log).size;
  let head = 0;
  /** The newest output past the head, at most tailMax bytes */
  const ring = [];
  let ringBytes = 0;
  let dropped = 0;
  let childStart = null;
  let reason = null;
  let errorText = null;
  let stopping = false;
  let child = null;
  let exitCode = null;
  let exitSignal = null;
  let finished = false;
  let snapshotTimer = null;
  const timers = [];

  const state = (extra = {}) =>
    writeAtomic(
      spec.statePath,
      JSON.stringify({
        v: 1,
        wrapperPid: process.pid,
        wrapperStart: processStart(process.pid),
        pid: child?.pid ?? null,
        pgid: child?.pid ?? null,
        pidStart: childStart,
        startedAt,
        final: false,
        bytes: base + head,
        dropped,
        cutAt: dropped > 0 ? base + head : null,
        ...extra,
      })
    );

  const snapshot = () => {
    snapshotTimer = null;
    try {
      const all = Buffer.concat(ring);
      writeAtomic(
        spec.tailPath,
        all.subarray(Math.max(0, all.length - TAIL_SNAPSHOT))
      );
      state();
    } catch {
      // The next one may work
    }
  };

  const take = (chunk) => {
    let data = chunk;
    if (head < spec.headMax) {
      const room = spec.headMax - head;
      const part = data.length <= room ? data : data.subarray(0, room);
      fs.writeSync(log, part);
      head += part.length;
      data = data.subarray(part.length);
    }
    if (data.length === 0) return;
    // Past the head: held back, and only the newest tailMax bytes of it
    ring.push(Buffer.from(data));
    ringBytes += data.length;
    while (ringBytes > spec.tailMax) {
      const over = ringBytes - spec.tailMax;
      if (ring[0].length <= over) {
        ringBytes -= ring[0].length;
        dropped += ring[0].length;
        ring.shift();
      } else {
        ring[0] = ring[0].subarray(over);
        ringBytes -= over;
        dropped += over;
      }
    }
    snapshotTimer ??= setTimeout(snapshot, 1000);
  };

  const group = (signal) => {
    if (!child?.pid) return;
    try {
      process.kill(-child.pid, signal);
    } catch {
      // Gone already
    }
  };

  const stop = (why) => {
    if (stopping || finished) return;
    stopping = true;
    reason = why;
    group("SIGTERM");
    timers.push(setTimeout(() => group("SIGKILL"), spec.graceMs));
  };

  const finish = () => {
    if (finished) return;
    finished = true;
    for (const t of timers) clearTimeout(t);
    if (snapshotTimer) clearTimeout(snapshotTimer);
    try {
      if (dropped > 0 || ringBytes > 0) {
        if (dropped > 0) fs.writeSync(log, cutLine(dropped));
        for (const part of ring) fs.writeSync(log, part);
      }
      fs.fsyncSync(log);
    } catch {
      // What is written stays; the state says how it ended
    }
    const bytes = fs.fstatSync(log).size;
    fs.closeSync(log);
    const why =
      reason ?? (errorText ? "error" : exitSignal ? "signal" : "exit");
    state({
      final: true,
      endedAt: Date.now(),
      exitCode: why === "error" ? null : exitCode,
      signal: exitSignal,
      reason: why,
      error: errorText,
      bytes,
      dropped,
      cutAt: dropped > 0 ? base + head : null,
    });
    fs.rmSync(spec.tailPath, { force: true });
    process.exit(0);
  };

  // Its own session: a terminal hanging up or AgentOS's group ending is not its end
  process.on("SIGHUP", () => {});
  process.on("SIGINT", () => {});
  const cancelReason = () => {
    try {
      const said = JSON.parse(fs.readFileSync(spec.cancelPath, "utf8"));
      return said?.reason === "switch_off" ? "switch_off" : "cancelled";
    } catch {
      // A cancel without a reason is a cancel
      return "cancelled";
    }
  };
  process.on("SIGTERM", () => stop(cancelReason()));

  try {
    child = spawn(spec.shell, [...spec.args, spec.command], {
      cwd: spec.cwd,
      env: spec.env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    errorText = String(error?.message ?? error).slice(0, 300);
    return finish();
  }
  child.on("error", (error) => {
    errorText = String(error?.message ?? error).slice(0, 300);
    // No process to wait for
    if (!child.pid) finish();
  });
  if (!child.pid) return;
  childStart = processStart(child.pid);
  state();
  // Cancelled before its state was written: the canceller found nothing to
  // signal, so it is seen here (it writes the cancel, then reads the state)
  if (fs.existsSync(spec.cancelPath)) stop(cancelReason());

  child.stdout.on("data", take);
  child.stderr.on("data", take);
  timers.push(setTimeout(() => stop("timeout"), spec.limitMs));

  child.on("exit", (code, signal) => {
    exitCode = typeof code === "number" ? code : null;
    exitSignal = signal ?? null;
    // What it left running in its group, still holding the output: it is
    // over too
    timers.push(
      setTimeout(() => {
        group("SIGTERM");
        timers.push(
          setTimeout(() => {
            group("SIGKILL");
            timers.push(
              setTimeout(() => {
                child.stdout.destroy();
                child.stderr.destroy();
                finish();
              }, 1000)
            );
          }, DRAIN_MS)
        );
      }, DRAIN_MS)
    );
  });
  child.on("close", () => finish());
}

try {
  main();
} catch (error) {
  // Nothing ran: the state says why, if it can be written
  try {
    const spec = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
    if (typeof spec?.statePath === "string") {
      writeAtomic(
        spec.statePath,
        JSON.stringify({
          v: 1,
          wrapperPid: process.pid,
          pid: null,
          pgid: null,
          pidStart: null,
          startedAt: Date.now(),
          final: true,
          endedAt: Date.now(),
          exitCode: null,
          reason: "error",
          error: String(error?.message ?? error).slice(0, 300),
          bytes: 0,
          dropped: 0,
          cutAt: null,
        })
      );
    }
  } catch {
    // Nowhere to say it
  }
  process.exit(1);
}
