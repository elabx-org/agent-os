// Building the helper on first use, with a fake Xcode tree and fake programs.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildArgs,
  ensureHelper,
  findXcode,
  helperDir,
  readCheckReply,
  readSources,
  sourceHash,
  type BuildDeps,
  type ExecResult,
} from "../../lib/sim/build";

const FX = path.join(__dirname, "fixtures", "sim-helper");
const SRC = path.join(__dirname, "..", "..", "scripts", "sim-helper");

function helloBytes(): Buffer {
  const b = fs.readFileSync(path.join(FX, "session-27B52.bin"));
  return b.subarray(0, 4 + b.readUInt32LE(0));
}

function fakeXcode(root: string, build = "27B52", simKit = true): string {
  const contents = path.join(root, "Xcode.app", "Contents");
  fs.mkdirSync(path.join(contents, "Developer"), { recursive: true });
  if (simKit) {
    const fw = path.join(
      contents,
      "SharedFrameworks",
      "SimulatorKit.framework"
    );
    fs.mkdirSync(fw, { recursive: true });
    fs.writeFileSync(path.join(fw, "SimulatorKit"), "");
  }
  fs.writeFileSync(
    path.join(contents, "version.plist"),
    `<plist><dict><key>CFBundleShortVersionString</key><string>27.2</string>` +
      `<key>ProductBuildVersion</key><string>${build}</string></dict></plist>`
  );
  return path.join(contents, "Developer");
}

interface Fake {
  deps: BuildDeps;
  calls: { file: string; args: string[]; env: Record<string, string> }[];
  home: string;
  dev: string;
}

function setup(
  o: {
    compile?: "ok" | "fail" | "license";
    check?: "hello" | "unsupported" | "junk";
    signed?: boolean;
    platform?: string;
    alive?: (pid: number) => boolean;
  } = {}
): Fake {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sim-build-"));
  const dev = fakeXcode(root);
  const home = path.join(root, "home");
  fs.mkdirSync(home);
  const calls: Fake["calls"] = [];
  let clock = 1_000_000;
  const res = (
    code: number,
    stdout: Buffer | string = "",
    stderr = ""
  ): ExecResult => ({
    code,
    stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout),
    stderr,
  });
  const deps: BuildDeps = {
    platform: o.platform ?? "darwin",
    home,
    srcDir: SRC,
    machineName: "Test Mac",
    pid: 4242,
    now: () => clock,
    pidAlive: o.alive ?? (() => false),
    sleep: async (ms) => {
      clock += ms;
    },
    exec: async (file, args, opts) => {
      calls.push({ file, args, env: opts.env });
      if (file === "xcode-select") return res(0, dev + "\n");
      if (file === "xcrun") {
        if (o.compile === "fail")
          return res(1, "", "main.m:1:1: error: boom\n");
        if (o.compile === "license")
          return res(
            69,
            "",
            "You have not agreed to the Xcode license agreements.\n"
          );
        fs.writeFileSync(args[args.indexOf("-o") + 1], "binary");
        return res(0);
      }
      if (file === "codesign")
        return res(args[0] === "--verify" && !o.signed ? 1 : 0);
      if (args[0] === "--check") {
        if (o.check === "unsupported")
          return res(
            3,
            fs.readFileSync(path.join(FX, "check-unsupported.bin"))
          );
        if (o.check === "junk") return res(0, "hello?");
        return res(0, helloBytes());
      }
      return res(127, "", "unknown program");
    },
  };
  return { deps, calls, home, dev };
}

test("buildArgs is exactly the design's command", () => {
  const args = buildArgs({
    srcFiles: ["/s/main.m", "/s/wire.h", "/s/device.m"],
    out: "/o/agentos-simhelper",
    hash: "0123456789abcdef",
  });
  assert.deepEqual(args, [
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
    '-DSIMHELPER_SOURCE="0123456789abcdef"',
    "-framework",
    "Foundation",
    "-framework",
    "IOSurface",
    "-framework",
    "VideoToolbox",
    "-framework",
    "CoreVideo",
    "-framework",
    "CoreMedia",
    "-framework",
    "ImageIO",
    "-framework",
    "CoreGraphics",
    "-o",
    "/o/agentos-simhelper",
    "/s/device.m",
    "/s/main.m",
  ]);
  assert.throws(
    () => buildArgs({ srcFiles: [], out: "/o", hash: "x; rm -rf /" }),
    RangeError
  );
});

test("the source hash covers names and bytes, not order, and skips dev scripts", () => {
  const a = { name: "a.m", bytes: Buffer.from("1") };
  const b = { name: "b.m", bytes: Buffer.from("2") };
  assert.equal(sourceHash([a, b]), sourceHash([b, a]));
  assert.notEqual(
    sourceHash([a, b]),
    sourceHash([a, { ...b, bytes: Buffer.from("3") }])
  );
  assert.notEqual(sourceHash([a]), sourceHash([{ ...a, name: "c.m" }]));
  assert.match(sourceHash([a]), /^[0-9a-f]{16}$/);
  const names = readSources(SRC).map((s) => s.name);
  assert.ok(names.includes("main.m") && names.includes("wire.h"));
  assert.ok(!names.some((n) => n.endsWith(".mjs")));
});

test("findXcode reads the selected Xcode, or says what is missing", async () => {
  const f = setup();
  assert.deepEqual(await findXcode(f.deps), {
    developerDir: f.dev,
    version: "27.2",
    build: "27B52",
  });
  const clt = {
    exec: async () => ({
      code: 0,
      stdout: Buffer.from("/Library/Developer/CommandLineTools\n"),
      stderr: "",
    }),
  };
  assert.ok("missing" in (await findXcode(clt)));
  const none = {
    exec: async () => ({ code: 2, stdout: Buffer.alloc(0), stderr: "" }),
  };
  assert.deepEqual(await findXcode(none), { missing: "Xcode" });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sim-build-"));
  const noKit = fakeXcode(root, "27B52", false);
  const r = await findXcode({
    exec: async () => ({ code: 0, stdout: Buffer.from(noKit), stderr: "" }),
  });
  assert.deepEqual(r, { missing: "Xcode's simulator support" });
});

test("builds once, checks, signs only when needed, then uses the cache", async () => {
  const f = setup();
  const r = await ensureHelper(f.deps);
  assert.equal(r.state, "ready");
  if (r.state !== "ready") return;
  assert.equal(r.built, true);
  const hash = sourceHash(readSources(SRC));
  assert.equal(
    r.bin,
    path.join(helperDir(f.home), `agentos-simhelper-${hash}-27B52`)
  );
  assert.ok(fs.existsSync(r.bin));
  assert.equal(fs.statSync(r.bin).mode & 0o777, 0o700);
  assert.equal(fs.statSync(helperDir(f.home)).mode & 0o777, 0o700);
  const xcrun = f.calls.find((c) => c.file === "xcrun")!;
  assert.equal(xcrun.env.DEVELOPER_DIR, f.dev);
  assert.deepEqual(
    f.calls.filter((c) => c.file === "codesign").map((c) => c.args[0]),
    ["--verify", "--force"]
  );
  assert.ok(f.calls.some((c) => c.args[0] === "--check"));
  assert.ok(!fs.existsSync(path.join(helperDir(f.home), "build.lock")));
  assert.ok(!fs.existsSync(path.join(helperDir(f.home), "build.4242")));

  const n = f.calls.length;
  const again = await ensureHelper(f.deps);
  assert.equal(again.state, "ready");
  assert.equal(again.state === "ready" && again.built, false);
  assert.equal(f.calls.length, n + 1); // only xcode-select
});

test("an already signed binary isn't signed again", async () => {
  const f = setup({ signed: true });
  await ensureHelper(f.deps);
  assert.deepEqual(
    f.calls.filter((c) => c.file === "codesign").map((c) => c.args[0]),
    ["--verify"]
  );
});

test("a failed build keeps its log; an unaccepted licence says so", async () => {
  const f = setup({ compile: "fail" });
  const r = await ensureHelper(f.deps);
  assert.equal(r.state, "failed");
  assert.match(r.state === "failed" ? r.logTail : "", /error: boom/);
  assert.match(
    fs.readFileSync(path.join(helperDir(f.home), "build.log"), "utf8"),
    /^\$ xcrun --sdk macosx clang/
  );
  assert.equal(
    r.state === "failed" && r.text,
    "AgentOS couldn't build its simulator helper on Test Mac. The build log is in Settings, Machines."
  );

  const l = setup({ compile: "license" });
  const lr = await ensureHelper(l.deps);
  assert.deepEqual(lr, {
    state: "license",
    text: "Open Xcode once on Test Mac and accept its license, then check again.",
  });
});

test("an unsupported Xcode is remembered for this source and build", async () => {
  const f = setup({ check: "unsupported" });
  const r = await ensureHelper(f.deps);
  assert.equal(r.state, "unsupported");
  assert.deepEqual(r.state === "unsupported" && r.missing, ["SimulatorKit"]);
  const builds = f.calls.filter((c) => c.file === "xcrun").length;
  const again = await ensureHelper(f.deps);
  assert.equal(again.state, "unsupported");
  assert.equal(f.calls.filter((c) => c.file === "xcrun").length, builds);
});

test("a check that answers nonsense fails the build", async () => {
  const f = setup({ check: "junk" });
  const r = await ensureHelper(f.deps);
  assert.equal(r.state, "failed");
  assert.match(r.state === "failed" ? r.logTail : "", /--check/);
});

test("not a Mac, or no Xcode", async () => {
  assert.deepEqual(await ensureHelper(setup({ platform: "linux" }).deps), {
    state: "not_mac",
    text: "The simulator needs a Mac.",
  });
  const f = setup();
  f.deps.exec = async () => ({ code: 1, stdout: Buffer.alloc(0), stderr: "" });
  const r = await ensureHelper(f.deps);
  assert.equal(r.state, "no_xcode");
});

test("a lock left by a dead process is taken over; a live one is waited for", async () => {
  const f = setup();
  const lock = path.join(helperDir(f.home), "build.lock");
  fs.mkdirSync(lock, { recursive: true });
  fs.writeFileSync(path.join(lock, "pid"), "999999");
  const r = await ensureHelper(f.deps);
  assert.equal(r.state, "ready");

  const g = setup({ alive: () => true });
  const glock = path.join(helperDir(g.home), "build.lock");
  fs.mkdirSync(glock, { recursive: true });
  fs.writeFileSync(path.join(glock, "pid"), "777");
  const wait = await ensureHelper(g.deps);
  assert.equal(wait.state, "failed");
  assert.match(wait.state === "failed" ? wait.logTail : "", /didn't finish/);
  assert.ok(!g.calls.some((c) => c.file === "xcrun"));
});

test("readCheckReply reads the one framed reply", () => {
  assert.deepEqual(readCheckReply(helloBytes()), { kind: "hello" });
  assert.deepEqual(
    readCheckReply(fs.readFileSync(path.join(FX, "check-unsupported.bin"))),
    {
      kind: "unsupported",
      missing: ["SimulatorKit"],
    }
  );
  assert.equal(readCheckReply(new Uint8Array(0)).kind, "other");
  assert.equal(
    readCheckReply(fs.readFileSync(path.join(FX, "start-busy.bin"))).kind,
    "other"
  );
});
