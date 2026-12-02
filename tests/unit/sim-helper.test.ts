// SimHelper, the process wrapper, driven against a fake helper that replays
// bytes the real one wrote on a Mac.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  SimHelper,
  SimHelperError,
  SimHelperStartError,
  validDeveloperDir,
} from "../../lib/sim/helper";
import type { StreamConfig, VideoFrame } from "../../lib/sim/types";

const FAKE = path.join(__dirname, "fixtures", "sim-helper", "fake-helper.mjs");
const UDID = "A27E077A-EB5C-4588-99A7-0567DA63FCEB";
const DEV = "/Applications/Xcode.app/Contents/Developer";

/** Starts the fake in a mode, passing it the arguments SimHelper chose. */
function fakeSpawn(mode: string, seen?: string[][]): typeof spawn {
  return ((_bin: string, args: string[], opts: object) => {
    seen?.push(args);
    return spawn(process.execPath, [FAKE, mode, ...args], opts);
  }) as unknown as typeof spawn;
}

function start(mode: string, extra: object = {}, seen?: string[][]) {
  return SimHelper.start({
    bin: "/opt/agentos-simhelper",
    udid: UDID,
    developerDir: DEV,
    startTimeoutMs: 3000,
    spawn: fakeSpawn(mode, seen),
    ...extra,
  });
}

const CONFIG: StreamConfig = {
  maxLongSide: 320,
  h264: true,
  maxFps: 10,
  bitrate: 300000,
  window: 3,
  encoder: "auto",
  refine: 2,
  forceKey: false,
  keyIntervalS: 0,
  jpeg: true,
  jpegFps: 2,
  jpegLongSide: 160,
  jpegQuality: 30,
  jpegWindow: 1,
};

test("starts, streams, answers requests by id and ends normally", async () => {
  const seen: string[][] = [];
  const h = await start("replay", {}, seen);
  assert.deepEqual(seen[0], [
    "--proto",
    "1",
    "--udid",
    UDID,
    "--developer-dir",
    DEV,
  ]);
  assert.equal(h.hello.xcode.build, "27B52");
  assert.equal(h.hello.device?.name, "iPhone Air");

  const video: VideoFrame[] = [];
  const jpeg: VideoFrame[] = [];
  const configs: string[] = [];
  h.on("video", (v: VideoFrame) => video.push(v));
  h.on("jpeg", (v: VideoFrame) => jpeg.push(v));
  h.on("videoConfig", (c: { stream: string }) => configs.push(c.stream));

  await h.configure(CONFIG);
  await h.swipe({
    x1: 32768,
    y1: 52000,
    x2: 32768,
    y2: 30000,
    durationMs: 400,
    steps: 10,
  });
  assert.deepEqual(configs, ["jpeg", "h264"]);
  assert.equal(video.length, 3);
  assert.equal(video[0].key, true);
  assert.equal(jpeg.length, 2);

  await h.configure({ ...CONFIG, h264: false, jpeg: false, refine: 0 });
  const still = await h.still({ format: "jpeg", quality: 50, longSide: 160 });
  assert.equal(still.format, "jpeg");
  const png = await h.still({ format: "png", longSide: 160 });
  assert.equal(png.format, "png");
  const status = await h.status();
  assert.equal(status.bitrate, 300000);

  // The recorded answer to id 7 was an ERROR: the request rejects with it.
  await assert.rejects(h.configure(CONFIG), (e: unknown) => {
    assert.ok(e instanceof SimHelperError);
    assert.equal(e.code, "bad_value");
    assert.equal(e.message, "maxFps: 1..60");
    return true;
  });
  // ids 8 and 9 answered with ERRORs too; 10 with OK.
  await assert.rejects(
    h.key(4),
    (e: unknown) => (e as SimHelperError).code === "unknown_type"
  );
  await assert.rejects(
    h.text("café"),
    (e: unknown) => (e as SimHelperError).code === "text_unmappable"
  );
  await h.text("Hello 42");

  const exit = await h.stop();
  assert.equal(exit.kind, "normal");
  assert.equal(exit.code, 0);
  assert.equal(exit.ended?.reason, "stdin_closed");
  assert.equal(h.exited, exit);
  await assert.rejects(h.status(), /stopped/);
});

test("arguments are checked before anything is started", async () => {
  const seen: string[][] = [];
  for (const o of [
    { udid: UDID.toLowerCase() },
    { udid: "not-a-udid" },
    {
      developerDir:
        "/Applications/Xcode.app/Contents/Developer/../x/Contents/Developer",
    },
    { developerDir: "relative/Contents/Developer" },
    { bin: "agentos-simhelper" },
  ]) {
    await assert.rejects(start("replay", o, seen), (e: unknown) => {
      assert.ok(e instanceof SimHelperStartError);
      assert.equal(e.reason, "bad_args");
      return true;
    });
  }
  assert.equal(seen.length, 0);
  assert.equal(validDeveloperDir(DEV), true);
  assert.equal(validDeveloperDir("/Library/Developer/CommandLineTools"), false);
  assert.equal(validDeveloperDir("/a//b/Contents/Developer"), false);
});

test("START_FAILED is reported with the helper's reason and words", async () => {
  await assert.rejects(start("busy"), (e: unknown) => {
    assert.ok(e instanceof SimHelperStartError);
    assert.equal(e.reason, "busy");
    assert.equal(e.text, "Another helper is already streaming this simulator.");
    return true;
  });
  await assert.rejects(start("early"), (e: unknown) => {
    assert.ok(e instanceof SimHelperStartError);
    assert.equal(e.reason, "unsupported");
    assert.deepEqual(e.missing, ["SimulatorKit"]);
    return true;
  });
});

test("a helper that never says hello times out and is stopped", async () => {
  const t0 = Date.now();
  await assert.rejects(start("hang", { startTimeoutMs: 300 }), (e: unknown) => {
    assert.ok(e instanceof SimHelperStartError);
    assert.equal(e.reason, "timeout");
    return true;
  });
  assert.ok(Date.now() - t0 < 2500);
});

test("another protocol version is refused", async () => {
  await assert.rejects(start("proto2"), (e: unknown) => {
    assert.ok(e instanceof SimHelperStartError);
    assert.equal(e.reason, "proto");
    return true;
  });
});

test("a missing binary is a spawn error", async () => {
  await assert.rejects(
    SimHelper.start({
      bin: "/nonexistent/agentos-simhelper",
      udid: UDID,
      developerDir: DEV,
    }),
    (e: unknown) => {
      assert.ok(e instanceof SimHelperStartError);
      assert.equal(e.reason, "spawn");
      return true;
    }
  );
});

test("a crash rejects what is waiting and is classed as a crash", async () => {
  const h = await start("crash");
  await assert.rejects(h.status(), /stopped/);
  const exit = await h.waitExit();
  assert.equal(exit.kind, "crash");
  assert.equal(exit.signal, "SIGKILL");
});

test("unreadable output ends the helper", async () => {
  const h = await start("garbage");
  const exit = await h.waitExit();
  assert.notEqual(exit.kind, "normal");
});

test("a helper that stops reading: moves coalesce, other messages queue up to a cap", async () => {
  const h = await start("noread");
  const inputErrors: unknown[] = [];
  h.on("inputError", (e) => inputErrors.push(e));
  // Far more than a pipe holds.
  for (let i = 0; i < 20_000; i++) h.touch("move", i % 65536, 100);
  assert.deepEqual(inputErrors, []);
  const results = await Promise.allSettled(
    Array.from({ length: 300 }, () =>
      h.status().catch((e: unknown) => {
        throw e;
      })
    ).map((p) =>
      Promise.race([p, new Promise((r) => setTimeout(() => r("waiting"), 200))])
    )
  );
  const busy = results.filter(
    (r) =>
      r.status === "rejected" && (r.reason as SimHelperError).code === "busy"
  ).length;
  assert.ok(busy > 0, "some requests were refused as busy");
  assert.ok(busy < 300, "some requests were queued");
  const exit = await h.stop(100);
  assert.equal(exit.kind, "normal");
});
