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
  default:
    process.stderr.write(`unknown mode ${mode}\n`);
    process.exit(64);
}
