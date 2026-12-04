// A stand-in for the Mac's simulator helper, for unit tests on any machine.
// It replays bytes the real helper wrote on a Mac (session-27B52.bin) and
// answers each request with the recorded answer for the same id.
//
//   node fake-helper.mjs <mode> [helper arguments...]
//
// Modes:
//   replay     HELLO, then answers by id; stdin end or BYE writes the rest
//   crash      HELLO, then dies by SIGKILL on the first request
//   hang       never says anything
//   early      writes the recorded START_FAILED (unsupported) and exits 3
//   busy       writes the recorded START_FAILED (busy) and exits 5
//   proto2     HELLO with protocol 2, then waits
//   noread     HELLO, then never reads its input
//   garbage    HELLO, then a frame with an impossible length
//   otherudid  a valid HELLO that names another device, then waits
//   hangterm   never says anything and ignores SIGTERM
//   silent     HELLO, then answers nothing; logs "got <type> <id>" to stderr
//   reserved   HELLO, then an OK whose reserved header bytes aren't 0
//   stream     a working helper for the stream tests and the Linux rig:
//              HELLO for the asked device, OK to every request, and the
//              recorded H.264 and JPEG pictures in a loop (each loop starts
//              at the recorded key frame) at the configured fps, honouring
//              the ack window, each picture padded to the configured bitrate
//              with a filler NAL. "stream still": a still screen (pictures
//              only after a CONFIG or a KEYFRAME). Input is logged to
//              stderr as "in <what>" (typed text only as its length).
//              A swipe answers after its own duration and typed text after
//              2 ms a character; an input cancel answers every one still
//              going with the helper's "cancelled" error and logs "cancel".
//              "stream pose": a foldable's pose and turn buttons too;
//              "stream pose duo": also a wider surface on --screen 3.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const mode = process.argv[2];
const out = (b) => process.stdout.write(b);

function frames(buf) {
  const list = [];
  let o = 0;
  while (o + 4 <= buf.length) {
    const n = buf.readUInt32LE(o);
    list.push({
      type: buf[o + 4],
      id: buf.readUInt32LE(o + 8),
      bytes: buf.subarray(o, o + 4 + n),
    });
    o += 4 + n;
  }
  return list;
}

const session = frames(fs.readFileSync(path.join(here, "session-27B52.bin")));
const hello = session[0];

function readInput(onFrame, onEnd) {
  let buf = Buffer.alloc(0);
  process.stdin.on("data", (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) {
      const n = buf.readUInt32LE(0);
      onFrame(buf[4], buf.readUInt32LE(8));
      buf = buf.subarray(4 + n);
    }
  });
  process.stdin.on("end", onEnd);
}

switch (mode) {
  case "replay": {
    let next = 1;
    const flushTo = (i) => {
      for (; next <= i && next < session.length; next++)
        out(session[next].bytes);
    };
    const finish = () => {
      flushTo(session.length - 1);
      process.stdout.end(() => process.exit(0));
    };
    out(hello.bytes);
    readInput((type, id) => {
      if (type === 0x06) return finish();
      if (id === 0) return;
      // Everything up to and including the last recorded answer for this id.
      let last = -1;
      for (let i = next; i < session.length; i++) {
        if (
          session[i].id === id &&
          session[i].type >= 0x82 &&
          session[i].type <= 0x88
        )
          last = i;
      }
      if (last >= 0) flushTo(last);
    }, finish);
    break;
  }
  case "crash":
    out(hello.bytes);
    readInput(
      () => process.kill(process.pid, "SIGKILL"),
      () => process.exit(0)
    );
    break;
  case "hang":
    setInterval(() => {}, 1000);
    break;
  case "early":
    out(fs.readFileSync(path.join(here, "check-unsupported.bin")));
    process.stdout.end(() => process.exit(3));
    break;
  case "busy":
    out(fs.readFileSync(path.join(here, "start-busy.bin")));
    process.stdout.end(() => process.exit(5));
    break;
  case "proto2": {
    const json = JSON.parse(hello.bytes.subarray(12).toString("utf8"));
    json.proto = 2;
    const body = Buffer.from(JSON.stringify(json));
    const head = Buffer.alloc(12);
    head.writeUInt32LE(8 + body.length, 0);
    head[4] = 0x80;
    out(Buffer.concat([head, body]));
    readInput(
      () => {},
      () => process.exit(0)
    );
    break;
  }
  case "noread":
    out(hello.bytes);
    process.stdin.pause();
    setInterval(() => {}, 1000);
    break;
  case "garbage": {
    out(hello.bytes);
    const bad = Buffer.alloc(12);
    bad.writeUInt32LE(0xffffffff, 0);
    setTimeout(() => out(bad), 50);
    readInput(
      () => {},
      () => process.exit(0)
    );
    break;
  }
  case "otherudid": {
    const json = JSON.parse(hello.bytes.subarray(12).toString("utf8"));
    json.device.udid = "00000000-0000-0000-0000-000000000000";
    json.device.name = "Another phone";
    const body = Buffer.from(JSON.stringify(json));
    const head = Buffer.alloc(12);
    head.writeUInt32LE(8 + body.length, 0);
    head[4] = 0x80;
    out(Buffer.concat([head, body]));
    readInput(
      () => {},
      () => process.exit(0)
    );
    break;
  }
  case "hangterm":
    process.on("SIGTERM", () => {});
    setInterval(() => {}, 1000);
    break;
  case "silent":
    out(hello.bytes);
    readInput(
      (type, id) => process.stderr.write(`got ${type} ${id}\n`),
      () => process.exit(0)
    );
    break;
  case "reserved": {
    out(hello.bytes);
    const ok = Buffer.alloc(12);
    ok.writeUInt32LE(8, 0);
    ok[4] = 0x82;
    ok.writeUInt16LE(0xbeef, 6);
    setTimeout(() => out(ok), 50);
    readInput(
      () => {},
      () => process.exit(0)
    );
    break;
  }
  case "stream":
    stream();
    break;
  default:
    process.stderr.write(`unknown mode ${mode}\n`);
    process.exit(64);
}

function stream() {
  const args = process.argv.slice(3);
  const still = args[0] === "still";
  const udidAt = args.indexOf("--udid");
  const udid = udidAt >= 0 ? args[udidAt + 1] : null;
  const started = process.hrtime.bigint();
  const nowUs = () => Number((process.hrtime.bigint() - started) / 1000n);
  const frameOut = (type, id, body) => {
    const head = Buffer.alloc(12);
    head.writeUInt32LE(8 + body.length, 0);
    head[4] = type;
    head.writeUInt32LE(id >>> 0, 8);
    out(Buffer.concat([head, body]));
  };
  const json = (o) => Buffer.from(JSON.stringify(o));
  const helloJson = JSON.parse(hello.bytes.subarray(12).toString("utf8"));
  // A third word "pose": a foldable's buttons, which the recorded hello lacks
  if (process.argv[3] === "pose")
    helloJson.input.buttons.push(
      "pose-closed",
      "pose-book",
      "pose-open",
      "turn-portrait",
      "turn-right",
      "turn-left"
    );
  // A fourth word "duo": started on screen 3 (an iPhone Duo's inner screen,
  // as devicectl names it) its surface is the inner one's, 820 × 1180 points
  const screenAt = args.indexOf("--screen");
  if (
    process.argv[4] === "duo" &&
    screenAt >= 0 &&
    args[screenAt + 1] === "3" &&
    helloJson.surface
  )
    helloJson.surface = { ...helloJson.surface, width: 2460, height: 3540 };
  if (udid && helloJson.device) helloJson.device.udid = udid;
  frameOut(0x80, 0, json(helloJson));

  const rec = (type) => session.filter((f) => f.type === type);
  const configs = rec(0x84).map((f) =>
    JSON.parse(f.bytes.subarray(12).toString("utf8"))
  );
  const h264Config = configs.find((c) => c.stream === "h264");
  const jpegConfig = configs.find((c) => c.stream === "jpeg");
  const h264 = rec(0x85).map((f) => f.bytes.subarray(12));
  const jpegs = rec(0x86).map((f) => f.bytes.subarray(12));
  const stillOut = rec(0x87);
  const statusOut = rec(0x88)[0];

  let cfg = null;
  const st = {
    h264: { seq: 0, acked: 0, next: 0, key: true, timer: null, last: 0 },
    jpeg: { seq: 0, acked: 0, next: 0, key: true, timer: null, last: 0 },
  };
  let encoded = 0;
  const FILLER_MAX = 400000;

  function videoBody(name, src, seq, key) {
    const hdr = Buffer.from(src.subarray(0, 24));
    hdr.writeUInt32LE(seq, 0);
    hdr[4] = key ? 1 : hdr[4] & ~1;
    hdr[5] = 0;
    hdr.writeUInt16LE(0, 6);
    const cap = nowUs();
    hdr.writeUInt32LE(cap % 4294967296, 8);
    hdr.writeUInt32LE(Math.floor(cap / 4294967296), 12);
    let data = src.subarray(24);
    if (name === "h264" && cfg) {
      const want = Math.min(
        FILLER_MAX,
        Math.floor(cfg.bitrate / 8 / Math.max(1, cfg.maxFps))
      );
      if (want > data.length + 6) {
        const pad = Buffer.alloc(want - data.length);
        pad.writeUInt32BE(1, 0);
        pad[4] = 0x0c; // filler data NAL
        pad.fill(0xff, 5, pad.length - 1);
        pad[pad.length - 1] = 0x80; // rbsp trailing bits
        data = Buffer.concat([data, pad]);
      }
    }
    return Buffer.concat([hdr, data]);
  }

  function emit(name) {
    const s = st[name];
    const on = name === "h264" ? cfg?.h264 : cfg?.jpeg;
    if (!on) return;
    const win = name === "h264" ? cfg.window : cfg.jpegWindow;
    if (s.seq - s.acked >= win) return;
    if (still && !s.key) return;
    const list = name === "h264" ? h264 : jpegs;
    if (s.key) s.next = 0;
    const src = list[s.next % list.length];
    s.next = (s.next + 1) % list.length;
    s.seq += 1;
    const key = s.key || (name === "h264" ? (src[4] & 1) === 1 : true);
    s.key = false;
    encoded++;
    frameOut(
      name === "h264" ? 0x85 : 0x86,
      0,
      videoBody(name, src, s.seq, key)
    );
  }

  function schedule(name) {
    const s = st[name];
    if (s.timer) clearInterval(s.timer);
    s.timer = null;
    const on = name === "h264" ? cfg?.h264 : cfg?.jpeg;
    if (!on) return;
    const fps = name === "h264" ? cfg.maxFps : cfg.jpegFps;
    s.timer = setInterval(
      () => emit(name),
      Math.max(5, Math.round(1000 / fps))
    );
  }

  function configure(body, id) {
    const b = Buffer.from(body);
    const was = cfg;
    cfg = {
      maxLongSide: b.readUInt16LE(0),
      h264: b[2] === 1,
      maxFps: b[3],
      bitrate: b.readUInt32LE(4),
      window: b[8],
      forceKey: b[11] === 1,
      jpeg: b[14] === 1,
      jpegFps: b[15],
      jpegLongSide: b.readUInt16LE(16),
      jpegQuality: b[18],
      jpegWindow: b[19],
    };
    frameOut(0x82, id, Buffer.alloc(0));
    if (cfg.h264 && (!was?.h264 || was.maxLongSide !== cfg.maxLongSide)) {
      frameOut(0x84, 0, json(h264Config));
      st.h264.key = true;
    }
    if (cfg.jpeg && (!was?.jpeg || was.jpegLongSide !== cfg.jpegLongSide)) {
      frameOut(0x84, 0, json(jpegConfig));
      st.jpeg.key = true;
    }
    if (cfg.forceKey) st.h264.key = true;
    schedule("h264");
    schedule("jpeg");
    if (cfg.h264) setImmediate(() => emit("h264"));
    if (cfg.jpeg) setImmediate(() => emit("jpeg"));
  }

  let buf = Buffer.alloc(0);
  const log = (s) => process.stderr.write(`in ${s}\n`);
  const ok = (id, ms = 0) =>
    setTimeout(() => frameOut(0x82, id, Buffer.alloc(0)), ms);
  // Input still going (a swipe or typed text): a cancel ends it
  const going = new Map();
  const later = (id, type, ms) => {
    const timer = setTimeout(() => {
      going.delete(id);
      frameOut(0x82, id, Buffer.alloc(0));
    }, ms);
    going.set(id, { timer, type });
  };
  const cancelled = (id, type) => {
    const text = Buffer.from("cancelled");
    const body = Buffer.alloc(4 + text.length);
    body.writeUInt16LE(9, 0); // input_failed, as input.m replies
    body[2] = type;
    text.copy(body, 4);
    frameOut(0x83, id, body);
  };
  process.stdin.on("data", (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) {
      const n = buf.readUInt32LE(0);
      const type = buf[4];
      const id = buf.readUInt32LE(8);
      const body = buf.subarray(12, 4 + n);
      buf = buf.subarray(4 + n);
      switch (type) {
        case 0x01:
          configure(body, id);
          break;
        case 0x02:
          st.h264.key = true;
          st.jpeg.key = true;
          frameOut(0x82, id, json({ coalesced: false }));
          setImmediate(() => {
            emit("h264");
            emit("jpeg");
          });
          break;
        case 0x03: {
          const name = body[0] === 1 ? "h264" : "jpeg";
          const seq = body.readUInt32LE(4);
          if (seq > st[name].acked && seq <= st[name].seq) st[name].acked = seq;
          break;
        }
        case 0x04: {
          const want = body[0] === 1 ? 1 : 2;
          const f =
            stillOut.find((x) => x.bytes[12 + 4] === want) ?? stillOut[0];
          frameOut(0x87, id, f.bytes.subarray(12));
          break;
        }
        case 0x05: {
          const s = JSON.parse(statusOut.bytes.subarray(12).toString("utf8"));
          s.encoded = encoded;
          s.inFlight = {
            h264: st.h264.seq - st.h264.acked,
            jpeg: st.jpeg.seq - st.jpeg.acked,
          };
          frameOut(0x88, id, json(s));
          break;
        }
        case 0x06:
          frameOut(0x8a, 0, json({ reason: "bye", text: "Asked to stop." }));
          process.stdout.end(() => process.exit(0));
          return;
        case 0x10:
          log(
            `touch ${body[0]} ${body.readUInt16LE(2)} ${body.readUInt16LE(4)}`
          );
          break;
        case 0x12:
          log(`button ${body[0]}`);
          ok(id, 5);
          break;
        case 0x13:
          log(`key ${body.readUInt16LE(0)} ${body[3]}`);
          ok(id, 5);
          break;
        case 0x14:
          log(`text ${Array.from(body.toString("utf8")).length}`);
          later(id, type, 2 * Array.from(body.toString("utf8")).length);
          break;
        case 0x11:
          log(
            `swipe ${body.readUInt16LE(0)} ${body.readUInt16LE(2)} ${body.readUInt16LE(4)} ${body.readUInt16LE(6)} ${body.readUInt16LE(8)}`
          );
          later(id, type, body.readUInt16LE(8));
          break;
        case 0x15:
          log(`cancel ${going.size}`);
          for (const [gid, g] of going) {
            clearTimeout(g.timer);
            cancelled(gid, g.type);
          }
          going.clear();
          ok(id, 5);
          break;
        default:
          if (id) frameOut(0x82, id, Buffer.alloc(0));
      }
    }
  });
  process.stdin.on("end", () => {
    frameOut(
      0x8a,
      0,
      json({
        reason: "stdin_closed",
        text: "The parent closed the helper's input.",
      })
    );
    process.stdout.end(() => process.exit(0));
  });
}
