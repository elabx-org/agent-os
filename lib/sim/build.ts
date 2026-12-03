/**
 * Builds the simulator helper (scripts/sim-helper) on the Mac that runs it,
 * the way scripts/agentos-machine.sh builds the host app: plain clang from
 * that Mac's Xcode, no signing step, no package manager.
 *
 * It is built on first use and on "Check again", and cached in
 * ${AGENT_OS_HOME}/sim-helper by the source hash plus the Xcode build, so a
 * new AgentOS or a new Xcode makes a new helper. Every outcome is a value
 * the UI shows word for word. All file and process access goes through
 * BuildDeps, so the Linux tests can drive every path.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  FrameReader,
  SIM_MAX_OUT_BODY,
  SIM_T_HELLO,
  SIM_T_START_FAILED,
  decodeJson,
  parseHello,
  parseStartFailed,
} from "./wire";

export interface XcodeInfo {
  developerDir: string;
  version: string;
  build: string;
}

export type HelperBuild =
  | {
      state: "ready";
      bin: string;
      hash: string;
      xcode: XcodeInfo;
      built: boolean;
    }
  | { state: "no_xcode"; text: string }
  | { state: "license"; text: string }
  | { state: "failed"; text: string; logTail: string }
  | { state: "unsupported"; text: string; missing: string[]; xcode: XcodeInfo }
  | { state: "not_mac"; text: string };

export interface HelperState {
  hash: string;
  xcode: string;
  state: HelperBuild["state"];
  at: number;
  bin?: string;
  missing?: string[];
  text?: string;
}

export interface ExecResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
  /** The signal that ended it, if one did. */
  signal?: string | null;
  /** True when it was ended because it ran past its timeout. */
  timedOut?: boolean;
}

export interface BuildDeps {
  platform: string;
  /** Runs a program without a shell. Never throws. */
  exec(
    file: string,
    args: string[],
    opts: { env: Record<string, string>; timeoutMs: number }
  ): Promise<ExecResult>;
  /** ${AGENT_OS_HOME} */
  home: string;
  srcDir: string;
  machineName: string;
  now(): number;
  pid: number;
  pidAlive(pid: number): boolean;
  sleep(ms: number): Promise<void>;
}

const BUILD_TIMEOUT_MS = 180_000;
const CHECK_TIMEOUT_MS = 5_000;
const LOCK_STALE_MS = 10 * 60_000;
const LOCK_WAIT_MS = 4 * 60_000;
const LOG_CAP = 64 * 1024;
/** A failed or licence-blocked build is not tried again for this long,
 * unless the owner asks ("Check again" passes force). */
export const RETRY_AFTER_MS = 10 * 60_000;

export function helperSourceDir(cwd = process.cwd()): string {
  return path.join(cwd, "scripts", "sim-helper");
}

export function helperDir(home: string): string {
  return path.join(home, "sim-helper");
}

/** sha256 over the sorted file names and contents, cut to 16 hex. */
export function sourceHash(
  files: { name: string; bytes: Uint8Array }[]
): string {
  const h = createHash("sha256");
  for (const f of [...files].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  )) {
    h.update(f.name);
    h.update("\0");
    h.update(String(f.bytes.length));
    h.update("\0");
    h.update(f.bytes);
  }
  return h.digest("hex").slice(0, 16);
}

/** The helper's sources: every regular file in the folder except the
 * Node dev scripts (*.mjs). */
export function readSources(srcDir: string): { name: string; bytes: Buffer }[] {
  return fs
    .readdirSync(srcDir, { withFileTypes: true })
    .filter((e) => e.isFile() && !e.name.endsWith(".mjs"))
    .map((e) => ({
      name: e.name,
      bytes: fs.readFileSync(path.join(srcDir, e.name)),
    }))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
}

export const FRAMEWORKS = [
  "Foundation",
  "IOSurface",
  "VideoToolbox",
  "CoreVideo",
  "CoreMedia",
  "ImageIO",
  "CoreGraphics",
];

/** The arguments to xcrun, exactly; run with DEVELOPER_DIR set. */
export function buildArgs(o: {
  srcFiles: string[];
  out: string;
  hash: string;
}): string[] {
  if (!/^[0-9a-f]{16}$/.test(o.hash))
    throw new RangeError("hash must be 16 hex characters");
  const args = [
    "--sdk",
    "macosx",
    "clang",
    "-std=gnu17",
    "-O2",
    "-fobjc-arc",
    "-Wall",
    "-Wextra",
    "-Werror=implicit-function-declaration",
    "-Wno-deprecated-declarations",
    "-Wno-unused-parameter",
    "-fstack-protector-strong",
    "-D_FORTIFY_SOURCE=2",
    "-mmacosx-version-min=13.0",
    `-DSIMHELPER_SOURCE="${o.hash}"`,
  ];
  for (const f of FRAMEWORKS) args.push("-framework", f);
  args.push("-o", o.out, ...o.srcFiles.filter((f) => f.endsWith(".m")).sort());
  return args;
}

/** The file name of the program that runs inside a simulator */
export const INJECT_SOURCE = "inject.c";

/**
 * The arguments to xcrun for the small program that runs INSIDE a
 * simulator (scripts/sim-helper/inject.c), built for the simulator's
 * system and this Mac's processor; run with DEVELOPER_DIR set.
 */
export function injectArgs(o: {
  src: string;
  out: string;
  arch: string;
}): string[] {
  const cpu = o.arch === "arm64" ? "arm64" : "x86_64";
  return [
    "--sdk",
    "iphonesimulator",
    "clang",
    "-std=gnu17",
    "-O2",
    "-Wall",
    "-Werror=implicit-function-declaration",
    "-fstack-protector-strong",
    "-target",
    `${cpu}-apple-ios15.0-simulator`,
    "-framework",
    "CoreFoundation",
    "-framework",
    "IOKit",
    "-o",
    o.out,
    o.src,
  ];
}

function plistString(xml: string, key: string): string | null {
  const m = xml.match(
    new RegExp(`<key>${key}</key>\\s*<string>([^<]{1,64})</string>`)
  );
  return m ? m[1].trim() : null;
}

/** The Xcode that xcode-select points at, or what is missing. */
export async function findXcode(
  deps: Pick<BuildDeps, "exec">
): Promise<XcodeInfo | { missing: string }> {
  const r = await deps.exec("xcode-select", ["-p"], {
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
    timeoutMs: 10_000,
  });
  const dev = r.stdout.toString("utf8").trim();
  if (r.code !== 0 || !dev) return { missing: "Xcode" };
  if (
    !path.isAbsolute(dev) ||
    !dev.endsWith("/Contents/Developer") ||
    dev.includes("/../")
  ) {
    return { missing: "Xcode (only the command line tools are selected)" };
  }
  const contents = path.dirname(dev);
  if (
    !fs.existsSync(
      path.join(
        contents,
        "SharedFrameworks",
        "SimulatorKit.framework",
        "SimulatorKit"
      )
    )
  ) {
    return { missing: "Xcode's simulator support" };
  }
  let xml = "";
  try {
    xml = fs.readFileSync(path.join(contents, "version.plist"), "utf8");
  } catch {
    return { missing: "Xcode's version file" };
  }
  const build = plistString(xml, "ProductBuildVersion");
  const version = plistString(xml, "CFBundleShortVersionString");
  if (!build || !/^[A-Za-z0-9.]+$/.test(build))
    return { missing: "Xcode's build number" };
  return { developerDir: dev, version: version ?? "unknown", build };
}

export function readState(home: string): HelperState | null {
  try {
    const s = JSON.parse(
      fs.readFileSync(path.join(helperDir(home), "state.json"), "utf8")
    );
    if (
      s &&
      typeof s.hash === "string" &&
      typeof s.xcode === "string" &&
      typeof s.state === "string"
    ) {
      return s as HelperState;
    }
  } catch {
    // none yet
  }
  return null;
}

/** The last build's state, for Settings. */
export function helperState(home: string): HelperState | null {
  return readState(home);
}

function writeState(home: string, s: HelperState): void {
  const file = path.join(helperDir(home), "state.json");
  fs.writeFileSync(file + ".tmp", JSON.stringify(s) + "\n", { mode: 0o600 });
  fs.renameSync(file + ".tmp", file);
}

function texts(machine: string) {
  return {
    no_xcode: `The simulator needs Xcode on ${machine}. Install Xcode from the App Store and open it once, then check again.`,
    license: `Open Xcode once on ${machine} and accept its license, then check again.`,
    failed: `AgentOS couldn't build its simulator helper on ${machine}. The build log is in Settings, Machines.`,
    unsupported: (version: string, missing: string[]) =>
      `This Xcode (${version}) has changed what the live picture needs: ${missing.join(", ")}. AgentOS shows a still picture instead.`,
    not_mac: "The simulator needs a Mac.",
  };
}

/** Reads the one framed reply of `--check`. */
export function readCheckReply(
  stdout: Uint8Array
):
  | { kind: "hello" }
  | { kind: "unsupported"; missing: string[] }
  | { kind: "other"; text: string } {
  const r = new FrameReader(SIM_MAX_OUT_BODY);
  const frames = r.push(stdout);
  const f = frames[0];
  if (!f) return { kind: "other", text: "the helper printed nothing" };
  if (f.type === SIM_T_HELLO && parseHello(decodeJson(f))?.proto === 1)
    return { kind: "hello" };
  if (f.type === SIM_T_START_FAILED) {
    const s = parseStartFailed(decodeJson(f));
    if (s?.reason === "unsupported")
      return { kind: "unsupported", missing: s.missing };
    return { kind: "other", text: s ? s.text : "unreadable start failure" };
  }
  return {
    kind: "other",
    text: `unexpected first message 0x${f.type.toString(16)}`,
  };
}

async function takeLock(dir: string, deps: BuildDeps): Promise<boolean> {
  const lock = path.join(dir, "build.lock");
  const until = deps.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      fs.mkdirSync(lock, { mode: 0o700 });
      fs.writeFileSync(path.join(lock, "pid"), String(deps.pid));
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    let holder = NaN;
    let age = 0;
    try {
      holder = Number(fs.readFileSync(path.join(lock, "pid"), "utf8").trim());
    } catch {
      // being written, or left empty
    }
    try {
      age = deps.now() - fs.statSync(lock).mtimeMs;
    } catch {
      continue;
    }
    const gone =
      Number.isInteger(holder) && holder > 0
        ? !deps.pidAlive(holder)
        : age > 5_000;
    if (gone || age > LOCK_STALE_MS) {
      fs.rmSync(lock, { recursive: true, force: true });
      continue;
    }
    if (deps.now() > until) return false;
    await deps.sleep(500);
  }
}

function releaseLock(dir: string): void {
  fs.rmSync(path.join(dir, "build.lock"), { recursive: true, force: true });
}

function readLogTail(dir: string): string {
  try {
    return fs.readFileSync(path.join(dir, "build.log"), "utf8").slice(-2000);
  } catch {
    return "";
  }
}

function capLog(s: string): string {
  return s.length > LOG_CAP ? s.slice(s.length - LOG_CAP) : s;
}

/**
 * Remembers that a helper of this source and this Xcode build found, when it
 * started on a device, that something it needs is missing (START_FAILED
 * unsupported from a real start, not from --check). ensureHelper then
 * answers unsupported until the source or the Xcode build changes.
 */
export function rememberUnsupported(
  home: string,
  o: { hash: string; xcodeBuild: string; missing: string[]; now?: number }
): void {
  const prev = readState(home);
  if (!prev || prev.hash !== o.hash || prev.xcode !== o.xcodeBuild) return;
  writeState(home, {
    hash: o.hash,
    xcode: o.xcodeBuild,
    state: "unsupported",
    at: o.now ?? Date.now(),
    missing: o.missing.slice(0, 20),
  });
}

/** What --check said, as a build outcome. */
export function checkOutcome(
  check: ExecResult
):
  | { kind: "hello" }
  | { kind: "unsupported"; missing: string[] }
  | { kind: "failed"; text: string } {
  const reply = readCheckReply(check.stdout);
  if (reply.kind === "unsupported") return reply;
  if (reply.kind === "hello" && check.code === 0) return { kind: "hello" };
  // A check that ran past its time may only mean a busy Mac: that is a
  // failure, tried again later, not remembered as unsupported.
  if (check.timedOut)
    return { kind: "failed", text: "the helper's check didn't finish in time" };
  // The self-check calls into this Xcode's private parts. If it crashed
  // before it could answer, this Xcode changed them: that is "unsupported"
  // (stills instead), not a failed build.
  if (check.signal || (check.code === null && reply.kind === "other"))
    return {
      kind: "unsupported",
      missing: ["the simulator parts the helper checks (its check crashed)"],
    };
  return {
    kind: "failed",
    text: reply.kind === "other" ? reply.text : `exit ${check.code}`,
  };
}

/** Makes sure a working helper exists for this source and this Xcode.
 * force: the owner's "Check again", which retries a failed build at once. */
export async function ensureHelper(
  deps: BuildDeps = realDeps(),
  opts: { force?: boolean } = {}
): Promise<HelperBuild> {
  const t = texts(deps.machineName);
  if (deps.platform !== "darwin") return { state: "not_mac", text: t.not_mac };
  const xc = await findXcode(deps);
  if ("missing" in xc) return { state: "no_xcode", text: t.no_xcode };

  const sources = readSources(deps.srcDir);
  const hash = sourceHash(sources);
  const dir = helperDir(deps.home);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  const bin = path.join(dir, `agentos-simhelper-${hash}-${xc.build}`);

  const cached = (): HelperBuild | null => {
    const s = readState(deps.home);
    if (!s || s.hash !== hash || s.xcode !== xc.build) return null;
    if (s.state === "unsupported") {
      const missing = s.missing ?? [];
      return {
        state: "unsupported",
        text: t.unsupported(xc.version, missing),
        missing,
        xcode: xc,
      };
    }
    if (s.state === "ready" && fs.existsSync(bin))
      return { state: "ready", bin, hash, xcode: xc, built: false };
    // A failed build is not repeated on every viewer: only after a while,
    // or when the owner asks.
    const recent = !opts.force && deps.now() - s.at < RETRY_AFTER_MS;
    if (s.state === "license" && recent)
      return { state: "license", text: t.license };
    if (s.state === "failed" && recent)
      return { state: "failed", text: t.failed, logTail: readLogTail(dir) };
    return null;
  };
  const hit = cached();
  if (hit) return hit;

  if (!(await takeLock(dir, deps))) {
    return {
      state: "failed",
      text: t.failed,
      logTail: "Another build of the simulator helper didn't finish.",
    };
  }
  const work = path.join(dir, `build.${deps.pid}`);
  try {
    const again = cached(); // another process may have built it while we waited
    if (again) return again;
    const prev = readState(deps.home);
    fs.rmSync(work, { recursive: true, force: true });
    fs.mkdirSync(work, { mode: 0o700 });
    const out = path.join(work, "agentos-simhelper");
    const srcFiles = sources.map((s) => path.join(deps.srcDir, s.name));
    const env = {
      DEVELOPER_DIR: xc.developerDir,
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      HOME: os.homedir(),
    };
    const r = await deps.exec("xcrun", buildArgs({ srcFiles, out, hash }), {
      env,
      timeoutMs: BUILD_TIMEOUT_MS,
    });
    const log = capLog(
      `$ xcrun ${buildArgs({ srcFiles, out, hash }).join(" ")}\n${r.stdout.toString("utf8")}${r.stderr}`
    );
    fs.writeFileSync(path.join(dir, "build.log"), log, { mode: 0o600 });
    const now = deps.now();
    if (r.code !== 0 || !fs.existsSync(out)) {
      if (/licen[sc]e/i.test(r.stderr)) {
        writeState(deps.home, {
          hash,
          xcode: xc.build,
          state: "license",
          at: now,
        });
        return { state: "license", text: t.license };
      }
      writeState(deps.home, {
        hash,
        xcode: xc.build,
        state: "failed",
        at: now,
      });
      return { state: "failed", text: t.failed, logTail: log.slice(-2000) };
    }
    // clang's linker signs ad hoc on Apple Silicon; sign only if that didn't happen.
    const verify = await deps.exec("codesign", ["--verify", out], {
      env,
      timeoutMs: 20_000,
    });
    if (verify.code !== 0)
      await deps.exec("codesign", ["--force", "--sign", "-", out], {
        env,
        timeoutMs: 20_000,
      });
    fs.chmodSync(out, 0o700);

    const check = await deps.exec(
      out,
      ["--check", "--developer-dir", xc.developerDir],
      {
        env: { PATH: env.PATH, HOME: env.HOME },
        timeoutMs: CHECK_TIMEOUT_MS,
      }
    );
    const reply = checkOutcome(check);
    if (reply.kind === "unsupported") {
      writeState(deps.home, {
        hash,
        xcode: xc.build,
        state: "unsupported",
        at: now,
        missing: reply.missing,
      });
      return {
        state: "unsupported",
        text: t.unsupported(xc.version, reply.missing),
        missing: reply.missing,
        xcode: xc,
      };
    }
    if (reply.kind !== "hello") {
      const text = reply.text;
      const tail = capLog(
        `${log}\n$ ${out} --check\nexit ${check.code}: ${text}\n${check.stderr}`
      );
      fs.writeFileSync(path.join(dir, "build.log"), tail, { mode: 0o600 });
      writeState(deps.home, {
        hash,
        xcode: xc.build,
        state: "failed",
        at: now,
      });
      return { state: "failed", text: t.failed, logTail: tail.slice(-2000) };
    }
    // The program for simulators that only take input from inside. Without
    // it (no iOS simulator SDK, say) the helper keeps to its classic route.
    const injectSrc = srcFiles.find((f) => path.basename(f) === INJECT_SOURCE);
    if (injectSrc) {
      const injectOut = `${out}-inject`;
      const ri = await deps.exec(
        "xcrun",
        injectArgs({ src: injectSrc, out: injectOut, arch: os.arch() }),
        { env, timeoutMs: BUILD_TIMEOUT_MS }
      );
      if (ri.code === 0 && fs.existsSync(injectOut)) {
        fs.chmodSync(injectOut, 0o700);
        fs.renameSync(injectOut, `${bin}-inject`);
      } else {
        fs.appendFileSync(
          path.join(dir, "build.log"),
          capLog(
            `\n$ xcrun (inject)\n${ri.stdout.toString("utf8")}${ri.stderr}`
          ),
          { mode: 0o600 }
        );
      }
    }
    fs.renameSync(out, bin);
    writeState(deps.home, {
      hash,
      xcode: xc.build,
      state: "ready",
      at: now,
      bin,
    });
    // Keep this binary and the previous one; remove older ones.
    const keep = new Set([
      path.basename(bin),
      prev?.bin ? path.basename(prev.bin) : "",
    ]);
    for (const name of fs.readdirSync(dir)) {
      if (
        name.startsWith("agentos-simhelper-") &&
        !keep.has(name.replace(/-inject$/, ""))
      )
        fs.rmSync(path.join(dir, name), { force: true });
    }
    return { state: "ready", bin, hash, xcode: xc, built: true };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
    releaseLock(dir);
  }
}

export function realDeps(machineName = os.hostname()): BuildDeps {
  return {
    platform: process.platform,
    exec: (file, args, opts) =>
      new Promise((resolve) => {
        execFile(
          file,
          args,
          {
            env: opts.env as unknown as NodeJS.ProcessEnv,
            timeout: opts.timeoutMs,
            encoding: "buffer",
            maxBuffer: 16 * 1024 * 1024,
          },
          (err: Error | null, stdout: Buffer, stderr: Buffer) => {
            const e = err as {
              code?: unknown;
              signal?: unknown;
              killed?: unknown;
            } | null;
            const code = err
              ? typeof e?.code === "number"
                ? e.code
                : null
              : 0;
            resolve({
              code,
              stdout: Buffer.from(stdout ?? []),
              stderr: Buffer.from(stderr ?? []).toString("utf8"),
              signal: typeof e?.signal === "string" ? e.signal : null,
              timedOut: e?.killed === true,
            });
          }
        );
      }),
    home: process.env.AGENT_OS_HOME || path.join(os.homedir(), ".agent-os"),
    srcDir: helperSourceDir(),
    machineName,
    now: () => Date.now(),
    pid: process.pid,
    pidAlive: (pid) => {
      try {
        process.kill(pid, 0); // signal 0: only asks whether the pid exists
        return true;
      } catch (e) {
        return (e as NodeJS.ErrnoException).code === "EPERM";
      }
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}
