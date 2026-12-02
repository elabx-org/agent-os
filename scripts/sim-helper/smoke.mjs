#!/usr/bin/env node
// Mac-only end-to-end check of the simulator helper, through its real
// protocol. Run by hand on a Mac with Xcode and a booted simulator:
//
//   node scripts/sim-helper/smoke.mjs --udid <UUID> [--home <dir>] [--out <dir>] [--bin <path>] [scenario ...]
//
// It builds the helper with lib/sim/build.ts (into <home>/sim-helper; the
// default home is a temp folder, never ~/.agent-os), starts it with
// lib/sim/helper.ts, and serves its own test pages on 127.0.0.1 (a random
// port, closed on exit). Scenarios: errors stream idle slow input buttons
// abuse fuzz busy eof shutdown (shutdown shuts the device down, so it runs
// last). Default: errors stream idle slow input abuse busy eof.
// Output: one "RESULT <name> <json>" line per check, "IMG" lines with small
// JPEGs in base64, and files in --out.
import { execFile, spawn } from "node:child_process";
import { registerHooks } from "node:module";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// lib/sim imports its siblings without an extension, as the app's bundler
// does; Node's own loader needs ".ts" added.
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
const repo = path.resolve(here, "..", "..");
const W = await import(path.join(repo, "lib/sim/wire.ts"));
const { SimHelper, SimHelperStartError } = await import(
  path.join(repo, "lib/sim/helper.ts")
);
const B = await import(path.join(repo, "lib/sim/build.ts"));

// ---------- arguments ----------
const argv = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = argv.indexOf(name);
  if (i < 0) return dflt;
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
};
const UDID = opt("--udid");
const HOME = opt(
  "--home",
  fs.mkdtempSync(path.join(os.tmpdir(), "simhelper-home-"))
);
const OUT = opt(
  "--out",
  fs.mkdtempSync(path.join(os.tmpdir(), "simhelper-out-"))
);
let BIN = opt("--bin");
const scenarios = argv.length
  ? argv
  : ["errors", "stream", "idle", "slow", "input", "abuse", "busy", "eof"];
if (!UDID || !/^[0-9A-F-]{36}$/.test(UDID)) {
  console.error(
    "usage: smoke.mjs --udid <UUID> [--home dir] [--out dir] [--bin path] [scenario ...]"
  );
  process.exit(64);
}
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const result = (name, obj) =>
  console.log(`RESULT ${name} ${JSON.stringify(obj)}`);
const run = (file, args, input) =>
  new Promise((resolve) => {
    const c = execFile(
      file,
      args,
      { encoding: "buffer", timeout: 120000, maxBuffer: 64 << 20 },
      (err, stdout, stderr) =>
        resolve({
          code: err ? (typeof err.code === "number" ? err.code : null) : 0,
          stdout,
          stderr: String(stderr),
        })
    );
    if (input !== undefined) c.stdin.end(input);
  });
const simctl = (...a) => run("xcrun", ["simctl", ...a]);
let DEV = "";

function img(name, still) {
  const b64 = Buffer.from(still.data).toString("base64");
  const n = Math.ceil(b64.length / 1900);
  for (let i = 0; i < n; i++)
    console.log(
      `IMG ${name} ${i + 1}/${n} ${b64.slice(i * 1900, (i + 1) * 1900)}`
    );
}
const md5 = async (data) =>
  (await import("node:crypto"))
    .createHash("md5")
    .update(data)
    .digest("hex")
    .slice(0, 12);
const rss = async (pid) =>
  Number(
    String((await run("ps", ["-o", "rss=", "-p", String(pid)])).stdout).trim()
  ) || 0;

// ---------- the test pages ----------
const reports = [];
const PAGES = {
  "/anim": `<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><body style="margin:0;background:#fff">
<canvas id=c width=420 height=900 style="width:100%"></canvas><script>
const c=document.getElementById('c').getContext('2d');let n=0;(function d(){n++;c.fillStyle='hsl('+(n%360)+' 80% 50%)';c.fillRect(0,0,420,900);
c.fillStyle='#000';c.font='72px sans-serif';c.fillText(String(n),20+(n*7)%260,200+(n*3)%500);requestAnimationFrame(d)})();</script>`,
  "/type": `<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><style>body{margin:0;font:20px -apple-system}
input{position:absolute;left:0;top:200px;width:100%;height:200px;font-size:40px;box-sizing:border-box;background:#ffd}
#b{position:absolute;top:500px;left:0;width:100%;height:150px;background:#9cf}</style><input id=i autocomplete=off autocorrect=off autocapitalize=off spellcheck=false><div id=b>tap target</div><script>
const post=(k,d)=>fetch('/report',{method:'POST',body:JSON.stringify({kind:k,t:Date.now(),...d})}).catch(()=>{});
const i=document.getElementById('i');i.addEventListener('focus',()=>post('focus',{}));i.addEventListener('input',()=>post('input',{value:i.value}));
document.addEventListener('touchstart',e=>post('touchstart',{x:Math.round(e.touches[0].clientX),y:Math.round(e.touches[0].clientY)}));
document.getElementById('b').addEventListener('click',e=>post('click',{}));post('loaded',{w:innerWidth,h:innerHeight});</script>`,
  // A still page that reports every touch start and end.
  "/touch": `<!doctype html><meta name=viewport content="width=device-width,initial-scale=1,user-scalable=no"><body style="margin:0;height:100vh;background:#fff;touch-action:none"><script>
const post=(k,d)=>fetch('/report',{method:'POST',body:JSON.stringify({kind:k,t:Date.now(),...d})}).catch(()=>{});
document.addEventListener('touchstart',e=>post('touchstart',{n:e.touches.length}),{passive:false});
document.addEventListener('touchend',e=>post('touchend',{n:e.touches.length}));
document.addEventListener('touchmove',e=>e.preventDefault(),{passive:false});post('loaded',{});</script>`,
};
const server = http.createServer((req, res) => {
  if (req.method === "POST" && req.url === "/report") {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      try {
        reports.push(JSON.parse(body));
      } catch {}
      res.writeHead(204).end();
    });
    return;
  }
  const page = PAGES[req.url];
  res
    .writeHead(page ? 200 : 404, {
      "content-type": "text/html",
      "cache-control": "no-store",
    })
    .end(page ?? "");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const PORT = server.address().port;
const openPage = async (p, wait = 4000) => {
  await simctl("openurl", UDID, `http://127.0.0.1:${PORT}${p}`);
  await sleep(wait);
};
const openSettings = async (wait = 3000) => {
  await simctl("terminate", UDID, "com.apple.Preferences");
  await simctl("launch", UDID, "com.apple.Preferences");
  await sleep(wait);
};

// ---------- a raw driver, for bytes the TS encoders would refuse ----------
class Raw {
  constructor(args) {
    this.p = spawn(BIN, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
    });
    this.reader = new W.FrameReader(W.SIM_MAX_OUT_BODY);
    this.frames = [];
    this.waiters = [];
    this.stderr = "";
    this.exit = new Promise((r) =>
      this.p.on("close", (code, signal) => r({ code, signal, at: Date.now() }))
    );
    this.p.stderr.on(
      "data",
      (d) => (this.stderr = (this.stderr + d).slice(-20000))
    );
    this.p.stdin.on("error", () => {});
    this.p.stdout.on("data", (d) => {
      for (const f of this.reader.push(new Uint8Array(d))) {
        f.at = Date.now();
        this.frames.push(f);
        if (
          this.autoAck &&
          (f.type === W.SIM_T_H264 || f.type === W.SIM_T_JPEG)
        ) {
          const v = W.decodeVideo(f);
          this.send(W.encodeAck(v.stream, v.seq));
        }
        this.waiters = this.waiters.filter((w) => !w(f));
      }
    });
  }
  send(b) {
    if (!this.p.stdin.destroyed) this.p.stdin.write(b);
  }
  frame(type, id, flags, body) {
    const b = new Uint8Array(12 + body.length);
    const v = new DataView(b.buffer);
    v.setUint32(0, 8 + body.length, true);
    v.setUint8(4, type);
    v.setUint8(5, flags);
    v.setUint32(8, id, true);
    b.set(body, 12);
    return b;
  }
  wait(pred, ms = 5000) {
    const hit = this.frames.find(pred);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== fn);
        resolve(null);
      }, ms);
      const fn = (f) => {
        if (!pred(f)) return false;
        clearTimeout(t);
        resolve(f);
        return true;
      };
      this.waiters.push(fn);
    });
  }
  reply(id, ms) {
    return this.wait(
      (f) => f.id === id && f.type >= 0x82 && f.type !== W.SIM_T_EVENT,
      ms
    );
  }
}
const errOf = (f) => (f && f.type === W.SIM_T_ERROR ? W.decodeError(f) : null);
const helperArgs = (udid = UDID) => [
  "--proto",
  "1",
  "--udid",
  udid,
  "--developer-dir",
  DEV,
];

// ---------- the scenarios ----------
const HALF = {
  maxLongSide: 1368,
  h264: true,
  maxFps: 60,
  bitrate: 2_500_000,
  window: 3,
  encoder: "auto",
  refine: 0,
  forceKey: false,
  keyIntervalS: 0,
  jpeg: false,
  jpegFps: 15,
  jpegLongSide: 684,
  jpegQuality: 50,
  jpegWindow: 2,
};

async function start(extra = {}) {
  return SimHelper.start({ bin: BIN, udid: UDID, developerDir: DEV, ...extra });
}

// Streams with a viewer that acks every frame at once; returns numbers.
async function measure(h, name, cfg, secs) {
  const frames = [];
  const configs = [];
  const onV = (v) => {
    frames.push({
      at: Date.now(),
      seq: v.seq,
      key: v.key,
      bytes: v.data.length,
      enc: v.encodeUs,
      w: v.width,
      h: v.height,
      nals: v.stream === "h264" ? W.annexbNalTypes(v.data).join("") : "",
    });
    h.ack(v.stream, v.seq);
  };
  const onC = (c) => configs.push(c);
  h.on("video", onV);
  h.on("jpeg", onV);
  h.on("videoConfig", onC);
  const t0 = Date.now();
  await h.configure(cfg);
  await sleep(secs * 1000);
  const st = await h.status();
  const ps = await run("ps", ["-o", "%cpu=,rss=", "-p", String(h.pid)]);
  h.off("video", onV);
  h.off("jpeg", onV);
  h.off("videoConfig", onC);
  const span = (Date.now() - t0) / 1000;
  const late = frames.filter((f) => f.at - t0 > 2000); // after start-up
  const lateSpan = span - 2;
  const enc = frames.map((f) => f.enc / 1000).sort((a, b) => a - b);
  const r = {
    frames: frames.length,
    fps: +(late.length / lateSpan).toFixed(1),
    size: frames[0] ? `${frames[0].w}x${frames[0].h}` : null,
    firstKey: frames[0]?.key ?? null,
    firstNals: frames[0]?.nals ?? null,
    keyFrames: frames.filter((f) => f.key).length,
    encodeMsAvg: +(enc.reduce((a, b) => a + b, 0) / (enc.length || 1)).toFixed(
      2
    ),
    encodeMsP95: enc.length
      ? +enc[Math.floor(enc.length * 0.95)].toFixed(2)
      : null,
    kbitPerS: Math.round(
      (late.reduce((a, f) => a + f.bytes, 0) * 8) / lateSpan / 1000
    ),
    helperCpu: st.cpuPercent,
    psCpuRss: String(ps.stdout).trim(),
    status: {
      encoder: st.encoder,
      hardware: st.hardware,
      msPerFrame: st.msPerFrame,
      bytesPerSecond: st.bytesPerSecond,
      framesRead: st.framesRead,
      skippedFps: st.skippedFps,
      skippedWindow: st.skippedWindow,
      encoderDrops: st.encoderDrops,
      stream: st.stream,
    },
    configs: configs.map(
      (c) =>
        `${c.stream} ${c.codec} ${c.width}x${c.height} ${c.encoder ?? ""} hw=${c.hardware}`
    ),
  };
  result(name, r);
  return { r, frames };
}

async function scenarioErrors() {
  const v = await run(BIN, ["--version"]);
  result("version", { code: v.code, out: String(v.stdout).trim() });
  const read = (buf) => {
    const f = new W.FrameReader(W.SIM_MAX_OUT_BODY).push(
      new Uint8Array(buf)
    )[0];
    return f ? { type: f.type.toString(16), json: W.decodeJson(f) } : null;
  };
  const c = await run(BIN, ["--check", "--developer-dir", DEV]);
  const cj = read(c.stdout);
  result("check", {
    code: c.code,
    type: cj?.type,
    check: cj?.json?.check,
    xcode: cj?.json?.xcode,
    buttons: cj?.json?.input?.buttons,
  });
  // A developer dir with no SimulatorKit (a fake Xcode in the out folder).
  const fake = path.join(OUT, "Fake.app", "Contents", "Developer");
  fs.mkdirSync(fake, { recursive: true });
  fs.writeFileSync(
    path.join(OUT, "Fake.app", "Contents", "version.plist"),
    `<?xml version="1.0"?><plist><dict><key>CFBundleShortVersionString</key><string>99.0</string><key>ProductBuildVersion</key><string>99A1</string></dict></plist>`
  );
  const u = await run(BIN, ["--check", "--developer-dir", fake]);
  fs.writeFileSync(path.join(OUT, "check-unsupported.bin"), u.stdout);
  result("check-unsupported", { code: u.code, ...read(u.stdout)?.json });
  for (const [name, args] of [
    [
      "bad-udid-lower",
      ["--proto", "1", "--udid", UDID.toLowerCase(), "--developer-dir", DEV],
    ],
    ["bad-proto", ["--proto", "2", "--udid", UDID, "--developer-dir", DEV]],
    [
      "bad-devdir",
      [
        "--proto",
        "1",
        "--udid",
        UDID,
        "--developer-dir",
        "/tmp/../etc/Contents/Developer",
      ],
    ],
    [
      "unknown-flag",
      ["--proto", "1", "--udid", UDID, "--developer-dir", DEV, "--shell", "x"],
    ],
    [
      "repeated-flag",
      ["--proto", "1", "--udid", UDID, "--udid", UDID, "--developer-dir", DEV],
    ],
  ]) {
    const r = await run(BIN, args);
    result(name, { code: r.code, reason: read(r.stdout)?.json?.reason });
  }
  // A well-formed ID that no device has, and a device that is shut down.
  const list = JSON.parse(
    String((await simctl("list", "devices", "-j")).stdout)
  );
  const all = Object.values(list.devices).flat();
  const off = all.find((d) => d.state === "Shutdown" && d.isAvailable);
  for (const [name, udid] of [
    ["no-device", "00000000-1111-2222-3333-444444444444"],
    ["not-booted", off?.udid],
  ]) {
    if (!udid) continue;
    const t0 = Date.now();
    try {
      const h = await SimHelper.start({ bin: BIN, udid, developerDir: DEV });
      await h.stop();
      result(name, { unexpected: "started" });
    } catch (e) {
      result(name, {
        reason: e.reason,
        exitCode: e.exitCode,
        text: e.text,
        ms: Date.now() - t0,
        device: udid === off?.udid ? off.name : "none",
      });
    }
  }
}

async function scenarioStream() {
  await openPage("/anim");
  const h = await start();
  result("hello", h.hello);
  await measure(h, "h264-half-hardware", { ...HALF, encoder: "hardware" }, 10);
  await measure(
    h,
    "h264-full",
    { ...HALF, maxLongSide: 0, bitrate: 6_000_000 },
    10
  );
  await measure(
    h,
    "h264-half-lowlatency",
    { ...HALF, encoder: "lowlatency" },
    8
  );
  await measure(h, "h264-half-software", { ...HALF, encoder: "software" }, 8);
  await measure(
    h,
    "jpeg-half",
    {
      ...HALF,
      h264: false,
      jpeg: true,
      jpegFps: 30,
      jpegLongSide: 1368,
      jpegQuality: 60,
      jpegWindow: 2,
    },
    8
  );
  // Key frame on request, while the half-size stream runs.
  const got = [];
  const onV = (v) => {
    got.push({
      at: Date.now(),
      key: v.key,
      forced: v.forced,
      seq: v.seq,
      w: v.width,
    });
    h.ack("h264", v.seq);
  };
  h.on("video", onV);
  await h.configure(HALF);
  await sleep(1500);
  const t0 = Date.now();
  const kf = await h.keyFrame();
  await sleep(400);
  const k = got.find((g) => g.at >= t0 && g.key);
  const again = await h.keyFrame(); // within 500 ms: coalesced
  result("keyframe", {
    coalescedFirst: kf.coalesced,
    msToKey: k ? k.at - t0 : null,
    forced: k?.forced,
    secondCoalesced: again.coalesced,
  });
  // Size and bitrate change while running.
  const cfgs = [];
  const onC = (c) =>
    cfgs.push({ at: Date.now(), size: `${c.width}x${c.height}` });
  h.on("videoConfig", onC);
  const t1 = Date.now();
  await h.configure({
    ...HALF,
    maxLongSide: 912,
    bitrate: 1_200_000,
    maxFps: 30,
  });
  await sleep(2000);
  // Frames already on their way at the old size come first; the new
  // size starts with VIDEO_CONFIG and must start with a key frame.
  const afterSize = got.filter((g) => g.at >= t1 && g.w === 420);
  const t2 = Date.now();
  await h.configure({
    ...HALF,
    maxLongSide: 912,
    bitrate: 600_000,
    maxFps: 24,
  });
  await sleep(3000);
  const afterRate = got.filter((g) => g.at >= t2);
  const st = await h.status();
  result("change", {
    sizeConfigs: cfgs.map((c) => c.size),
    firstAfterSizeKey: afterSize[0]?.key,
    msToFirstAfterSize: afterSize[0] ? afterSize[0].at - t1 : null,
    keysAfterRateChange: afterRate.filter((g) => g.key).length,
    fpsAfterRateChange: +(afterRate.length / 3).toFixed(1),
    statusBitrate: st.bitrate,
    statusMaxFps: st.maxFps,
    stream: st.stream,
  });
  h.off("video", onV);
  h.off("videoConfig", onC);
  for (const [name, o] of [
    ["still-png", { format: "png" }],
    ["still-jpeg", { format: "jpeg", quality: 80 }],
    ["still-jpeg-small", { format: "jpeg", quality: 40, longSide: 240 }],
  ]) {
    const t = Date.now();
    const s = await h.still(o);
    fs.writeFileSync(path.join(OUT, `${name}.${s.format}`), s.data);
    result(name, {
      w: s.width,
      h: s.height,
      format: s.format,
      bytes: s.data.length,
      ms: Date.now() - t,
      magic: Buffer.from(s.data.subarray(0, 4)).toString("hex"),
    });
  }
  img("anim", await h.still({ format: "jpeg", quality: 40, longSide: 240 }));
  const ex = await h.stop();
  result("stop", ex);
}

// The main numbers again, quickly: half and full H.264, JPEG half, and 30 fps.
async function scenarioFps() {
  await openPage("/anim");
  const h = await start();
  await measure(h, "fps-h264-half", HALF, 10);
  await measure(
    h,
    "fps-h264-full",
    { ...HALF, maxLongSide: 0, bitrate: 6_000_000 },
    10
  );
  await measure(h, "fps-h264-half-30", { ...HALF, maxFps: 30 }, 6);
  await measure(
    h,
    "fps-jpeg-half",
    {
      ...HALF,
      h264: false,
      jpeg: true,
      jpegFps: 30,
      jpegLongSide: 1368,
      jpegQuality: 60,
      jpegWindow: 2,
    },
    8
  );
  await h.stop();
}

async function scenarioIdle() {
  await openSettings(4000);
  const h = await start();
  const frames = [];
  h.on("video", (v) => {
    frames.push({ at: Date.now(), refine: v.refine, key: v.key });
    h.ack("h264", v.seq);
  });
  await h.configure({ ...HALF, refine: 2 });
  await sleep(5000); // settle, and pass the 5 s CPU window
  const s0 = await h.status();
  const t0 = Date.now();
  const cpu0 = await run("ps", ["-o", "cputime=", "-p", String(h.pid)]);
  await sleep(20000);
  const s1 = await h.status();
  const cpu1 = await run("ps", ["-o", "cputime=", "-p", String(h.pid)]);
  result("idle-20s", {
    encodedIn20s: s1.encoded - s0.encoded,
    framesReadIn20s: s1.framesRead - s0.framesRead,
    refineTotal: frames.filter((f) => f.refine).length,
    framesBeforeIdle: frames.filter((f) => f.at < t0).length,
    cpuPercentLast5s: s1.cpuPercent,
    psCputime: [String(cpu0.stdout).trim(), String(cpu1.stdout).trim()],
    bytesPerSecond: s1.bytesPerSecond,
  });
  // Streams off: the helper stops listening for screen changes.
  await h.configure({ ...HALF, h264: false, jpeg: false });
  await sleep(6000);
  const s2 = await h.status();
  result("idle-off", {
    cpuPercentLast5s: s2.cpuPercent,
    bytesPerSecondLast5s: s2.bytesPerSecond,
  });
  await h.stop();
  // What the helper writes while the screen is still, streams on, read raw.
  const r = new Raw(helperArgs());
  r.autoAck = true;
  await r.wait((f) => f.type === W.SIM_T_HELLO);
  r.send(W.encodeConfig(1, HALF));
  await sleep(3000);
  const n0 = r.frames.length;
  await sleep(10000);
  const idleTypes = {};
  for (const f of r.frames.slice(n0)) {
    const k = `0x${f.type.toString(16)}`;
    idleTypes[k] = (idleTypes[k] ?? 0) + 8 + f.body.length;
  }
  r.p.stdin.end();
  await r.exit;
  result("idle-raw-10s", { bytesByType: idleTypes });
}

async function scenarioSlow() {
  await openPage("/anim");
  // 1. A viewer that stops acking: the helper stops at the window.
  const h = await start();
  let acking = true;
  const got = [];
  h.on("video", (v) => {
    got.push({ at: Date.now(), seq: v.seq, key: v.key, skipped: v.skipped });
    if (acking) h.ack("h264", v.seq);
  });
  await h.configure(HALF);
  await sleep(2000);
  acking = false;
  const tStop = Date.now();
  const sA = await h.status();
  await sleep(5000);
  const sB = await h.status();
  const during = got.filter((g) => g.at > tStop + 100).length;
  const last = got[got.length - 1].seq;
  const tAck = Date.now();
  acking = true;
  h.ack("h264", last);
  await sleep(1000);
  const after = got.filter((g) => g.at > tAck);
  result("no-acks-5s", {
    framesWhileNotAcking: during,
    inFlightDuring: sB.inFlight.h264,
    skippedWindowGrew: sB.skippedWindow - sA.skippedWindow,
    msToNextFrame: after[0] ? after[0].at - tAck : null,
    nextSkipped: after[0]?.skipped,
    fpsAfter: after.length,
  });
  await h.stop();
  // 2. A reader that stops reading stdout for 5 s.
  const r = new Raw(helperArgs());
  r.autoAck = true;
  await r.wait((f) => f.type === W.SIM_T_HELLO);
  r.send(W.encodeConfig(1, HALF));
  await sleep(2000);
  const rss0 = await rss(r.p.pid);
  const n0 = r.frames.length;
  r.p.stdout.pause();
  const tp = Date.now();
  await sleep(2500);
  const rssMid = await rss(r.p.pid);
  await sleep(2500);
  const rss1 = await rss(r.p.pid);
  r.p.stdout.resume();
  const tr = Date.now();
  await sleep(300);
  r.send(W.encodeKeyframe(2));
  const key = await r.wait(
    (f) => f.type === W.SIM_T_H264 && W.decodeVideo(f).key && f !== r.frames[0],
    3000
  );
  const tk = Date.now();
  await sleep(1500);
  r.send(W.encodeStatus(3));
  const st = W.parseStatus(W.decodeJson(await r.reply(3)));
  result("paused-reader-5s", {
    framesBefore: n0,
    pausedMs: tr - tp,
    rssKB: [rss0, rssMid, rss1, await rss(r.p.pid)],
    msFromResumeToKey: key ? tk - tr : null,
    skippedWindow: st?.skippedWindow,
    outQueueBytes: st?.outQueueBytes,
    alive: r.p.exitCode === null,
  });
  r.p.stdin.end();
  result("paused-reader-exit", await r.exit);
}

async function tapPoint(h, x, y) {
  h.touch("down", x, y);
  await sleep(60);
  h.touch("up", x, y);
}

async function scenarioInput() {
  // A tap into the page's text field, then typed text, checked by the page.
  await openPage("/type", 5000);
  const h = await start();
  const errs = [];
  h.on("inputError", (e) => errs.push(`${e.code}: ${e.message}`));
  const W2 = h.hello.surface.width,
    H2 = h.hello.surface.height;
  const scale = h.hello.surface.scale ?? 3;
  const pt = (px, py) => [
    W.toFraction(px, W2 / scale),
    W.toFraction(py, H2 / scale),
  ];
  reports.length = 0;
  const t0 = Date.now();
  await tapPoint(h, ...pt(210, 360));
  await sleep(1500);
  const touch = reports.find((r) => r.kind === "touchstart");
  await h.text("Hello 42");
  await sleep(1000);
  const typed = reports.filter((r) => r.kind === "input").pop();
  img("typed", await h.still({ format: "jpeg", quality: 40, longSide: 240 }));
  result("tap-and-type", {
    tapToPageMs: touch ? touch.t - t0 : null,
    touch,
    focus: !!reports.find((r) => r.kind === "focus"),
    value: typed?.value,
    errs,
  });
  // INPUT_CANCEL stops a long text.
  await h.key(42, "press", 8); // command-delete: clear the field
  await sleep(300);
  reports.length = 0;
  const long = h.text("a".repeat(400)).then(
    () => "done",
    (e) => `${e.code}: ${e.message}`
  );
  await sleep(150);
  await h.cancelInput();
  const longResult = await long;
  await sleep(800);
  const v = reports.filter((r) => r.kind === "input").pop()?.value ?? "";
  result("cancel", { longResult, typedBeforeCancel: v.length });
  // Unmappable text and the TS-side range checks.
  const un = await h.text("café").then(
    () => "typed",
    (e) => `${e.code}: ${e.message}`
  );
  let range = "";
  try {
    h.touch("down", 70000, 10);
  } catch (e) {
    range = e.message;
  }
  await sleep(100);
  result("refused", { unmappable: un, outside: range || errs.pop() });
  // Swipe and Home in Settings, with before and after stills.
  await openSettings(3000);
  const s1 = await h.still({ format: "jpeg", quality: 40, longSide: 240 });
  const ts = Date.now();
  await h.swipe({
    ...Object.fromEntries([
      ["x1", pt(210, 750)[0]],
      ["y1", pt(210, 750)[1]],
      ["x2", pt(210, 200)[0]],
      ["y2", pt(210, 200)[1]],
    ]),
    durationMs: 300,
    steps: 12,
  });
  const swipeMs = Date.now() - ts;
  await sleep(1200);
  const s2 = await h.still({ format: "jpeg", quality: 40, longSide: 240 });
  await h.button("home");
  await sleep(1500);
  const s3 = await h.still({ format: "jpeg", quality: 40, longSide: 240 });
  img("settings", s1);
  img("after-swipe", s2);
  img("after-home", s3);
  const st = await h.status();
  result("swipe-home", {
    swipeMs,
    changedBySwipe: (await md5(s1.data)) !== (await md5(s2.data)),
    changedByHome: (await md5(s2.data)) !== (await md5(s3.data)),
    input: st.input,
    errs,
  });
  // Tap delay: touch down to the page's touchstart, five times.
  await openPage("/type", 4000);
  const delays = [];
  for (let i = 0; i < 5; i++) {
    reports.length = 0;
    const t = Date.now();
    h.touch("down", ...pt(210, 560));
    await sleep(50);
    h.touch("up", ...pt(210, 560));
    await sleep(500);
    const ts2 = reports.find((r) => r.kind === "touchstart");
    if (ts2) delays.push(ts2.t - t);
  }
  result("tap-delay", {
    ms: delays,
    note: "touch sent to the page's touchstart, including the page's report round trip",
  });
  await h.stop();
}

async function scenarioButtons() {
  await openSettings(3000);
  const h = await start();
  result("buttons-listed", h.hello.input.buttons);
  const shot = async (name) => {
    const s = await h
      .still({ format: "jpeg", quality: 40, longSide: 240 })
      .catch((e) => ({ data: new Uint8Array(), err: e.code }));
    if (s.data.length) img(name, s);
    return s.data.length ? await md5(s.data) : `none (${s.err})`;
  };
  const out = { before: await shot("btn-before") };
  for (const b of ["lock", "side", "siri"]) {
    if (!h.hello.input.buttons.includes(b)) continue;
    try {
      await h.button(b, "press", b === "siri" ? 600 : 0);
      out[b] = "sent";
    } catch (e) {
      out[b] = `${e.code}: ${e.message}`;
    }
    await sleep(2000);
    out[`after-${b}`] = await shot(`btn-after-${b}`);
    await h.button("home").catch(() => {});
    await sleep(1500);
    out[`home-after-${b}`] = await shot(`btn-home-after-${b}`);
    // A locked screen wakes with a swipe up from the bottom edge.
    if (b !== "siri") {
      await h
        .swipe({
          x1: 32768,
          y1: 64800,
          x2: 32768,
          y2: 20000,
          durationMs: 300,
          steps: 12,
        })
        .catch(() => {});
      await sleep(1500);
      out[`swipe-up-after-${b}`] = await shot(`btn-swipe-after-${b}`);
    }
  }
  result("buttons", out);
  await h.stop();
}

async function scenarioAbuse() {
  await openPage("/type", 4000);
  const r = new Raw(helperArgs());
  await r.wait((f) => f.type === W.SIM_T_HELLO);
  const rss0 = await rss(r.p.pid);
  let id = 100;
  const ask = async (name, bytes, wantId = true) => {
    const my = wantId ? new DataView(bytes.buffer).getUint32(8, true) : 0;
    r.send(bytes);
    const f = wantId
      ? await r.reply(my, 3000)
      : await r.wait(
          (x) =>
            x.type === W.SIM_T_ERROR &&
            x.id === 0 &&
            !x.seen &&
            (x.seen = true),
          3000
        );
    const e = errOf(f);
    return [
      name,
      f
        ? e
          ? `${e.name}: ${e.text}`
          : `type 0x${f.type.toString(16)}`
        : "no reply",
    ];
  };
  const body = (n, fill = 0) => new Uint8Array(n).fill(fill);
  const cfg = (patch) => {
    const b = W.encodeConfig(++id, HALF);
    patch(new DataView(b.buffer));
    return b;
  };
  const results = [];
  results.push(await ask("unknown-type", r.frame(0x7f, ++id, 0, body(0))));
  results.push(
    await ask("config-short", r.frame(W.SIM_T_CONFIG, ++id, 0, body(23)))
  );
  results.push(
    await ask("flags-set", r.frame(W.SIM_T_STATUS, ++id, 1, body(0)))
  );
  results.push(
    await ask("status-no-id", r.frame(W.SIM_T_STATUS, 0, 0, body(0)), false)
  );
  results.push(
    await ask(
      "config-fps-0",
      cfg((v) => v.setUint8(12 + 3, 0))
    )
  );
  results.push(
    await ask(
      "config-bitrate-huge",
      cfg((v) => v.setUint32(12 + 4, 0xffffffff, true))
    )
  );
  results.push(
    await ask(
      "config-side-100",
      cfg((v) => v.setUint16(12, 100, true))
    )
  );
  results.push(
    await ask(
      "still-format-9",
      r.frame(W.SIM_T_STILL, ++id, 0, Uint8Array.of(9, 0, 0, 0))
    )
  );
  results.push(
    await ask("text-4001-bytes", r.frame(W.SIM_T_TEXT, ++id, 0, body(4001, 97)))
  );
  results.push(
    await ask("text-1001-chars", r.frame(W.SIM_T_TEXT, ++id, 0, body(1001, 97)))
  );
  results.push(
    await ask(
      "text-bad-utf8",
      r.frame(W.SIM_T_TEXT, ++id, 0, Uint8Array.of(0x61, 0xc3, 0x28))
    )
  );
  results.push(
    await ask(
      "text-nul",
      r.frame(W.SIM_T_TEXT, ++id, 0, Uint8Array.of(0x61, 0, 0x62))
    )
  );
  results.push(await ask("text-unmappable", W.encodeText(++id, "ok then é")));
  results.push(
    await ask(
      "button-9",
      r.frame(W.SIM_T_BUTTON, ++id, 0, Uint8Array.of(9, 1, 0, 0))
    )
  );
  results.push(
    await ask(
      "button-hold-1",
      r.frame(W.SIM_T_BUTTON, ++id, 0, Uint8Array.of(1, 1, 1, 0))
    )
  );
  results.push(
    await ask(
      "key-usage-300",
      r.frame(W.SIM_T_HIDKEY, ++id, 0, Uint8Array.of(0x2c, 1, 1, 0))
    )
  );
  results.push(
    await ask(
      "touch-phase-9",
      r.frame(W.SIM_T_TOUCH, ++id, 0, Uint8Array.of(9, 0, 0, 0, 0, 0, 0, 0))
    )
  );
  results.push(
    await ask(
      "touch-finger-1",
      r.frame(W.SIM_T_TOUCH, ++id, 0, Uint8Array.of(1, 1, 0, 0, 0, 0, 0, 0))
    )
  );
  results.push(
    await ask("move-without-down", W.encodeTouch(++id, "move", 100, 100))
  );
  results.push(
    await ask(
      "swipe-steps-1",
      r.frame(
        W.SIM_T_SWIPE,
        ++id,
        0,
        Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0, 100, 0, 1, 0)
      )
    )
  );
  results.push(
    await ask(
      "ack-bad-stream",
      r.frame(W.SIM_T_ACK, 0, 0, Uint8Array.of(7, 0, 0, 0, 1, 0, 0, 0)),
      false
    )
  );
  results.push(
    await ask(
      "ack-with-id",
      r.frame(W.SIM_T_ACK, ++id, 0, Uint8Array.of(1, 0, 0, 0, 1, 0, 0, 0))
    )
  );
  result("bad-messages", Object.fromEntries(results));
  // A flood: one finger down on the page's blank area, 10,000 moves, then
  // 2,000 quick taps on the tap target.
  const before = r.frames.length;
  const t0 = Date.now();
  r.send(W.encodeTouch(0, "down", 32768, 23000));
  const chunk = [];
  for (let i = 0; i < 10000; i++)
    chunk.push(W.encodeTouch(0, "move", 32768 + (i % 200), 23000 - (i % 300)));
  r.send(Buffer.concat(chunk));
  r.send(W.encodeTouch(0, "up", 32768, 23000));
  const taps = [];
  for (let i = 0; i < 2000; i++)
    taps.push(
      W.encodeTouch(0, "down", 32768, 41000),
      W.encodeTouch(0, "up", 32768, 41000)
    );
  r.send(Buffer.concat(taps));
  r.send(W.encodeStatus(9001));
  const st = await r.reply(9001, 30000);
  const ms = Date.now() - t0;
  await sleep(3000);
  r.send(W.encodeStatus(9002));
  const st2 = W.parseStatus(W.decodeJson(await r.reply(9002, 5000)));
  const errsBack = r.frames
    .slice(before)
    .filter((f) => f.type === W.SIM_T_ERROR)
    .map((f) => W.decodeError(f).name);
  const count = {};
  for (const e of errsBack) count[e] = (count[e] ?? 0) + 1;
  result("flood", {
    statusAnsweredAfterMs: st ? ms : null,
    errors: count,
    input: st2?.input,
    rssKB: [rss0, await rss(r.p.pid)],
    alive: r.p.exitCode === null,
  });
  // Too long: one frame over the limit ends the helper with exit 2.
  const big = new Uint8Array(12);
  new DataView(big.buffer).setUint32(0, 8 + 4097, true);
  r.send(big);
  const ex = await r.exit;
  const tail = r.frames
    .slice(-2)
    .map(
      (f) =>
        `0x${f.type.toString(16)} ${f.type === W.SIM_T_ERROR ? W.decodeError(f).name : JSON.stringify(W.decodeJson(f))}`
    );
  result("too-long", { code: ex.code, signal: ex.signal, last: tail });
}

async function scenarioFuzz() {
  await openSettings(2000);
  const r = new Raw(helperArgs());
  r.autoAck = true;
  await r.wait((f) => f.type === W.SIM_T_HELLO);
  let seed = 12345;
  const rnd = (n) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };
  const INPUT = new Set([0x10, 0x11, 0x12, 0x13, 0x14, 0x15]);
  const batch = [];
  for (let i = 0; i < 10000; i++) {
    let type =
      rnd(4) === 0
        ? rnd(256)
        : [1, 2, 3, 4, 5, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x7f][rnd(12)];
    if (type === W.SIM_T_BYE) type = 0x7e;
    const n = rnd(3) === 0 ? rnd(64) : [0, 4, 8, 12, 24, 25][rnd(6)];
    const b = new Uint8Array(n);
    for (let k = 0; k < n; k++) b[k] = rnd(256);
    // Input never reaches the simulator: every input frame is made invalid.
    const flags = INPUT.has(type) ? 1 + rnd(255) : rnd(8) === 0 ? rnd(256) : 0;
    batch.push(r.frame(type, rnd(4) ? rnd(1000) : 0, flags, b));
  }
  const t0 = Date.now();
  for (let i = 0; i < batch.length; i += 500) {
    r.send(Buffer.concat(batch.slice(i, i + 500)));
    await sleep(20);
  }
  r.send(W.encodeStatus(77777));
  const st = await r.reply(77777, 30000);
  const types = {};
  for (const f of r.frames)
    types[f.type.toString(16)] = (types[f.type.toString(16)] ?? 0) + 1;
  const big = new Uint8Array(12);
  new DataView(big.buffer).setUint32(0, 3, true);
  r.send(big);
  const ex = await r.exit;
  result("fuzz", {
    frames: 10000,
    ms: Date.now() - t0,
    statusAnswered: !!st,
    repliesByType: types,
    exit: ex.code,
    signal: ex.signal,
    stderrCrash: /fault|abort|exception/i.test(r.stderr),
  });
}

async function scenarioBusy() {
  const a = await start();
  const r = new Raw(helperArgs());
  const ex = await r.exit;
  const f = r.frames[0];
  fs.writeFileSync(
    path.join(OUT, "start-busy.bin"),
    Buffer.concat(r.frames.map((x) => Buffer.from(rebuild(x))))
  );
  result("second-helper", {
    code: ex.code,
    type: f?.type.toString(16),
    json: f ? W.decodeJson(f) : null,
  });
  try {
    await start();
  } catch (e) {
    result("second-helper-ts", { reason: e.reason, text: e.text });
  }
  await a.stop();
}

function rebuild(f) {
  const b = new Uint8Array(12 + f.body.length);
  const v = new DataView(b.buffer);
  v.setUint32(0, 8 + f.body.length, true);
  v.setUint8(4, f.type);
  v.setUint8(5, f.flags);
  v.setUint32(8, f.id, true);
  b.set(f.body, 12);
  return b;
}

async function scenarioEof() {
  await openPage("/anim");
  const r = new Raw(helperArgs());
  r.autoAck = true;
  await r.wait((f) => f.type === W.SIM_T_HELLO);
  r.send(W.encodeConfig(1, HALF));
  r.send(W.encodeTouch(0, "down", 32768, 23000)); // a finger left down
  await sleep(2000);
  const t0 = Date.now();
  r.p.stdin.end();
  const ex = await r.exit;
  const ended = r.frames
    .filter((f) => f.type === W.SIM_T_ENDED)
    .map((f) => W.decodeJson(f));
  result("stdin-closed", {
    code: ex.code,
    msToExit: ex.at - t0,
    ended,
    releasedFinger: /exit|ending/.test(r.stderr),
  });
}

async function scenarioShutdown() {
  await openPage("/anim");
  const h = await start();
  const events = [];
  h.on("event", (e) => events.push(e));
  h.on("video", (v) => h.ack("h264", v.seq));
  await h.configure(HALF);
  // Keys held down when the device goes: letting them go on the way out
  // must stay within its 200 ms budget.
  for (let u = 4; u < 40; u++) await h.key(u, "down");
  await sleep(2000);
  const t0 = Date.now();
  const sd = simctl("shutdown", UDID);
  const ex = await Promise.race([
    h.waitExit(),
    sleep(20000).then(() => ({ code: null, kind: "timeout", ended: null })),
  ]);
  if (ex.kind === "timeout") await h.stop();
  await Promise.race([sd, sleep(30000)]);
  result("device-shutdown", {
    msToExit: Date.now() - t0,
    exit: { code: ex.code, kind: ex.kind, ended: ex.ended },
    events,
    stderr: (ex.stderrTail ?? h.stderrTail ?? "").slice(-700),
  });
}

// A flood of CONFIGs that each rebuild the encoder, then STATUS, then a
// closed stdin: STATUS must answer at once and the helper must end at once.
async function scenarioConfigFlood() {
  await openPage("/anim", 3000);
  const r = new Raw(helperArgs());
  r.autoAck = true;
  await r.wait((f) => f.type === W.SIM_T_HELLO);
  const parts = [];
  for (let i = 0; i < 3000; i++)
    parts.push(
      W.encodeConfig(100 + i, { ...HALF, maxLongSide: i % 2 ? 320 : 1368 })
    );
  r.send(Buffer.concat(parts));
  const t0 = Date.now();
  r.send(W.encodeStatus(9000));
  const st = await r.reply(9000, 20000);
  await sleep(1000);
  const oks = r.frames.filter(
    (f) => f.type === W.SIM_T_OK && f.id >= 100 && f.id < 3100
  );
  const t1 = Date.now();
  r.p.stdin.end();
  const ex = await Promise.race([r.exit, sleep(20000).then(() => null)]);
  if (!ex) r.p.kill("SIGKILL");
  result("config-flood", {
    statusMs: st ? st.at - t0 : "no answer in 20 s",
    answered: new Set(oks.map((f) => f.id)).size,
    coalesced: oks.filter((f) => f.body.length).length,
    videoConfigs: r.frames.filter((f) => f.type === W.SIM_T_VIDEO_CONFIG)
      .length,
    eofToExitMs: ex ? ex.at - t1 : "not ended in 20 s",
    code: ex ? ex.code : null,
  });
}

// 200,000 STATUS requests in one write. One is answered at a time and the
// rest get a small busy error, so memory stays flat. Then the same flood with
// nobody reading the output: the helper ends itself well before the queue can
// grow without bound.
async function scenarioStatusFlood() {
  await openPage("/touch", 3000);
  const N = 200000;
  const flood = () => {
    const parts = [];
    for (let i = 0; i < N; i++) parts.push(W.encodeStatus(10 + i));
    return Buffer.concat(parts);
  };
  const r = new Raw(helperArgs());
  r.autoAck = true;
  await r.wait((f) => f.type === W.SIM_T_HELLO);
  r.send(W.encodeConfig(1, HALF));
  await sleep(500);
  const rss0 = await rss(r.p.pid);
  const t0 = Date.now();
  r.send(flood());
  let peak = rss0;
  const answered = () =>
    r.frames.filter(
      (f) =>
        f.id >= 10 &&
        (f.type === W.SIM_T_STATUS_OUT || f.type === W.SIM_T_ERROR)
    ).length;
  for (let i = 0; i < 40 && answered() < N; i++) {
    await sleep(250);
    peak = Math.max(peak, await rss(r.p.pid));
  }
  const ms = Date.now() - t0;
  const statuses = r.frames.filter(
    (f) => f.id >= 10 && f.type === W.SIM_T_STATUS_OUT
  ).length;
  const total = answered();
  r.send(W.encodeStatus(5));
  const after = await r.reply(5, 5000);
  const t1 = Date.now();
  r.p.stdin.end();
  const ex = await Promise.race([r.exit, sleep(10000).then(() => null)]);
  if (!ex) r.p.kill("SIGKILL");
  result("status-flood", {
    sent: N,
    answered: total,
    statuses,
    busyErrors: total - statuses,
    ms,
    rssKB: [rss0, peak],
    rssBounded: peak - rss0 < 100000,
    statusAfter: after ? after.type === W.SIM_T_STATUS_OUT : "no answer in 5 s",
    eofToExitMs: ex ? ex.at - t1 : "not ended in 10 s",
    code: ex ? ex.code : null,
  });

  const q = new Raw(helperArgs());
  await q.wait((f) => f.type === W.SIM_T_HELLO);
  q.p.stdout.pause();
  const t2 = Date.now();
  q.send(flood());
  q.send(flood());
  let peak2 = 0;
  let ex2 = null;
  for (let i = 0; i < 80 && !ex2; i++) {
    ex2 = await Promise.race([q.exit, sleep(500).then(() => null)]);
    if (!ex2) peak2 = Math.max(peak2, await rss(q.p.pid));
  }
  if (!ex2) q.p.kill("SIGKILL");
  result("status-flood-no-reader", {
    endedAfterMs: ex2 ? ex2.at - t2 : "not ended in 40 s",
    code: ex2 ? ex2.code : null,
    peakRssKB: peak2,
    rssBounded: peak2 < 200000,
  });
}

// KEYFRAME about 5,000 times a second on a still page at 10 fps: at most one
// forced key frame per 500 ms, and never past the fps cap.
async function scenarioKeyFlood() {
  await openPage("/touch", 3000);
  const r = new Raw(helperArgs());
  r.autoAck = true;
  await r.wait((f) => f.type === W.SIM_T_HELLO);
  r.send(W.encodeConfig(1, { ...HALF, maxFps: 10 }));
  await sleep(2000);
  const n0 = r.frames.length;
  let id = 10;
  const iv = setInterval(() => {
    for (let i = 0; i < 5; i++) r.send(W.encodeKeyframe(id++));
  }, 1);
  await sleep(5000);
  clearInterval(iv);
  await sleep(300);
  const v = r.frames
    .slice(n0)
    .filter((f) => f.type === W.SIM_T_H264)
    .map((f) => W.decodeVideo(f));
  r.p.stdin.end();
  await r.exit;
  result("keyframe-flood", {
    requests: id - 10,
    frames: v.length,
    keyFrames: v.filter((x) => x.key).length,
    kbytes: Math.round(v.reduce((a, x) => a + x.data.length, 0) / 1000),
  });
}

// 40 texts of 200 capital letters (about 17 s of typing each) at once,
// then a tap: queued input stays bounded, and the tap isn't stuck behind
// minutes of typing.
async function scenarioTextFlood() {
  await openPage("/touch", 3000);
  const r = new Raw(helperArgs());
  await r.wait((f) => f.type === W.SIM_T_HELLO);
  for (let i = 0; i < 40; i++) r.send(W.encodeText(500 + i, "A".repeat(200)));
  await sleep(500);
  const errs = r.frames
    .filter((f) => f.type === W.SIM_T_ERROR && f.id >= 500 && f.id < 540)
    .map((f) => errOf(f).name);
  r.send(W.encodeStatus(9000));
  const st = await r.reply(9000);
  const input = st ? W.decodeJson(st).input : null;
  const t0 = Date.now();
  r.send(W.encodeTouch(9001, "down", 30000, 30000));
  const tap = await r.reply(9001, 25000);
  r.send(W.encodeInputCancel(9002));
  const c = await r.reply(9002);
  r.send(W.encodeText(9004, "A".repeat(1000)));
  const big = await r.reply(9004);
  r.send(W.encodeTouch(9003, "up", 30000, 30000));
  await r.reply(9003);
  r.p.stdin.end();
  await r.exit;
  result("text-flood", {
    accepted: 40 - errs.length,
    refused: errs.reduce((m, e) => ({ ...m, [e]: (m[e] ?? 0) + 1 }), {}),
    queued: input,
    tapAnsweredMs: tap ? tap.at - t0 : "no answer in 25 s",
    cancel: c ? c.type.toString(16) : null,
    longText: big ? (errOf(big)?.text ?? big.type.toString(16)) : null,
  });
}

// A helper killed with a finger down, then a new helper: the new one lifts
// the old finger where it was, so its own first tap is a whole tap.
async function scenarioDeadFinger() {
  await openPage("/touch", 4000);
  reports.length = 0;
  const a = new Raw(helperArgs());
  await a.wait((f) => f.type === W.SIM_T_HELLO);
  a.send(W.encodeTouch(0, "down", 32768, 50000));
  for (let i = 0; i < 10; i++) {
    await sleep(20);
    a.send(W.encodeTouch(0, "move", 32768, 50000 - i * 1500));
  }
  await sleep(150);
  a.p.kill("SIGKILL");
  await a.exit;
  await sleep(500);
  const seenA = reports.map((x) => x.kind);
  reports.length = 0;
  const b = new Raw(helperArgs());
  await b.wait((f) => f.type === W.SIM_T_HELLO);
  await sleep(500);
  const atStart = reports.map((x) => x.kind);
  const taps = [];
  for (let k = 0; k < 2; k++) {
    reports.length = 0;
    b.send(W.encodeTouch(9100 + k * 2, "down", 20000, 20000));
    await b.reply(9100 + k * 2);
    await sleep(80);
    b.send(W.encodeTouch(9101 + k * 2, "up", 20000, 20000));
    await b.reply(9101 + k * 2);
    await sleep(600);
    taps.push(reports.map((x) => x.kind).join(","));
  }
  b.p.stdin.end();
  await b.exit;
  result("dead-helper-finger", {
    helperA: seenA.join(","),
    newHelperStart: atStart.join(","),
    taps,
    log: /left down by an earlier helper/.test(b.stderr),
  });
}

// The helper under a shell that is killed: it sees its parent go.
async function scenarioOrphan() {
  const sh = spawn(
    "/bin/bash",
    ["-c", `sleep 600 | "${BIN}" ${helperArgs().join(" ")} >/dev/null 2>&1`],
    { stdio: "ignore" }
  );
  await sleep(2500);
  const kids = String((await run("pgrep", ["-P", String(sh.pid)])).stdout)
    .trim()
    .split("\n")
    .filter(Boolean)
    .map(Number);
  let helper = null;
  for (const k of kids) {
    const c = String(
      (await run("ps", ["-o", "command=", "-p", String(k)])).stdout
    );
    if (c.includes("--proto")) helper = k;
  }
  const t0 = Date.now();
  process.kill(sh.pid, "SIGKILL");
  let gone = null;
  for (let i = 0; i < 60 && helper; i++) {
    await sleep(100);
    try {
      process.kill(helper, 0);
    } catch {
      gone = Date.now() - t0;
      break;
    }
  }
  for (const k of kids) {
    try {
      process.kill(k, "SIGKILL"); // the sleep, and the helper if it stayed
    } catch {}
  }
  result("orphan", { helper, endedMs: gone ?? "still running after 6 s" });
}

// ---------- main ----------
const dev = (await run("xcode-select", ["-p"])).stdout.toString().trim();
DEV = dev;
if (!BIN) {
  const t0 = Date.now();
  const built = await B.ensureHelper({
    ...B.realDeps("this Mac"),
    home: HOME,
    srcDir: here,
  });
  result("build", { ...built, ms: Date.now() - t0 });
  if (built.state !== "ready") process.exit(1);
  BIN = built.bin;
  const again = await B.ensureHelper({
    ...B.realDeps("this Mac"),
    home: HOME,
    srcDir: here,
  });
  result("build-cached", {
    state: again.state,
    built: again.built,
    same: again.bin === BIN,
  });
}
const table = {
  fps: scenarioFps,
  errors: scenarioErrors,
  stream: scenarioStream,
  idle: scenarioIdle,
  slow: scenarioSlow,
  input: scenarioInput,
  buttons: scenarioButtons,
  abuse: scenarioAbuse,
  fuzz: scenarioFuzz,
  busy: scenarioBusy,
  eof: scenarioEof,
  shutdown: scenarioShutdown,
  configflood: scenarioConfigFlood,
  statusflood: scenarioStatusFlood,
  keyflood: scenarioKeyFlood,
  textflood: scenarioTextFlood,
  deadfinger: scenarioDeadFinger,
  orphan: scenarioOrphan,
};
for (const s of scenarios) {
  if (!table[s]) {
    console.error(`unknown scenario ${s}`);
    continue;
  }
  const t0 = Date.now();
  try {
    await table[s]();
  } catch (e) {
    result(`${s}-failed`, { error: String(e?.stack ?? e).slice(0, 1500) });
  }
  console.log(`DONE ${s} ${Date.now() - t0} ms`);
}
server.close();
process.exit(0);
