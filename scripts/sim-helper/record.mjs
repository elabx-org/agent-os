#!/usr/bin/env node
// Mac-only: records the helper's own bytes for the hub's unit tests
// (tests/unit/fixtures/sim-helper/). Run by hand with Settings open on a
// booted simulator:
//
//   node scripts/sim-helper/record.mjs --bin <helper> --udid <UUID> --out <dir>
//
// It writes session-<xcode build>.bin (everything the helper wrote) and
// session-<xcode build>.stdin.bin (everything it was sent).
import { execFile, spawn } from "node:child_process";
import { registerHooks } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(spec, ctx, next) {
    if (/^\.\.?\//.test(spec) && !/\.[cm]?[jt]s$/.test(spec)) {
      try {
        return next(spec + ".ts", ctx);
      } catch {
        // fall through
      }
    }
    return next(spec, ctx);
  },
});
const here = path.dirname(fileURLToPath(import.meta.url));
const W = await import(path.join(here, "..", "..", "lib/sim/wire.ts"));

const argv = process.argv.slice(2);
const opt = (n) => argv[argv.indexOf(n) + 1];
const BIN = opt("--bin"),
  UDID = opt("--udid"),
  OUT = opt("--out");
if (!BIN || !UDID || !OUT) {
  console.error("usage: record.mjs --bin <helper> --udid <UUID> --out <dir>");
  process.exit(64);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dev = await new Promise((r) =>
  execFile("xcode-select", ["-p"], (e, o) => r(String(o).trim()))
);

const p = spawn(BIN, ["--proto", "1", "--udid", UDID, "--developer-dir", dev], {
  stdio: ["pipe", "pipe", "inherit"],
});
const outChunks = [];
const inChunks = [];
const reader = new W.FrameReader(W.SIM_MAX_OUT_BODY);
const frames = [];
let jpegAcks = 0;
const send = (b) => {
  inChunks.push(Buffer.from(b));
  p.stdin.write(b);
};
const waitFor = async (pred, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const f = frames.find(pred);
    if (f) return f;
    await sleep(20);
  }
  return null;
};
p.stdout.on("data", (d) => {
  outChunks.push(Buffer.from(d));
  for (const f of reader.push(new Uint8Array(d))) {
    frames.push(f);
    if (f.type === W.SIM_T_H264)
      send(W.encodeAck("h264", W.decodeVideo(f).seq));
    if (f.type === W.SIM_T_JPEG && jpegAcks < 2) {
      jpegAcks++;
      send(W.encodeAck("jpeg", W.decodeVideo(f).seq));
    }
  }
});
const exited = new Promise((r) => p.on("close", (code) => r(code)));

const hello = await waitFor((f) => f.type === W.SIM_T_HELLO);
const build = hello
  ? (W.parseHello(W.decodeJson(hello))?.xcode.build ?? "unknown")
  : "unknown";
send(
  W.encodeConfig(1, {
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
  })
);
await waitFor((f) => f.id === 1);
await sleep(1500); // the key frame and the refine passes on a still screen
send(
  W.encodeSwipe(2, {
    x1: 32768,
    y1: 52000,
    x2: 32768,
    y2: 30000,
    durationMs: 400,
    steps: 10,
  })
);
await waitFor((f) => f.id === 2);
await sleep(2000);
send(
  W.encodeConfig(3, {
    maxLongSide: 320,
    h264: false,
    maxFps: 10,
    bitrate: 300000,
    window: 3,
    encoder: "auto",
    refine: 0,
    forceKey: false,
    keyIntervalS: 0,
    jpeg: false,
    jpegFps: 2,
    jpegLongSide: 160,
    jpegQuality: 30,
    jpegWindow: 1,
  })
);
await waitFor((f) => f.id === 3);
send(W.encodeStill(4, { format: "jpeg", quality: 50, longSide: 160 }));
await waitFor((f) => f.id === 4);
send(W.encodeStill(5, { format: "png", longSide: 160 }));
await waitFor((f) => f.id === 5);
send(W.encodeStatus(6));
await waitFor((f) => f.id === 6);
const badCfg = W.encodeConfig(7, {
  maxLongSide: 320,
  h264: true,
  maxFps: 10,
  bitrate: 300000,
  window: 3,
  encoder: "auto",
  refine: 0,
  forceKey: false,
  keyIntervalS: 0,
  jpeg: false,
  jpegFps: 2,
  jpegLongSide: 160,
  jpegQuality: 30,
  jpegWindow: 1,
});
badCfg[12 + 3] = 0; // maxFps 0
send(badCfg);
await waitFor((f) => f.id === 7);
const unknown = new Uint8Array(12);
new DataView(unknown.buffer).setUint32(0, 8, true);
unknown[4] = 0x7f;
new DataView(unknown.buffer).setUint32(8, 8, true);
send(unknown);
await waitFor((f) => f.id === 8);
send(W.encodeText(9, "café"));
await waitFor((f) => f.id === 9);
send(W.encodeText(10, "Hello 42"));
await waitFor((f) => f.id === 10);
p.stdin.end();
const code = await exited;

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(
  path.join(OUT, `session-${build}.bin`),
  Buffer.concat(outChunks)
);
fs.writeFileSync(
  path.join(OUT, `session-${build}.stdin.bin`),
  Buffer.concat(inChunks)
);
const list = frames.map((f) => f.type.toString(16)).join(" ");
console.log(
  `RECORDED exit ${code} out ${Buffer.concat(outChunks).length} bytes in ${Buffer.concat(inChunks).length} bytes frames ${frames.length}: ${list}`
);
