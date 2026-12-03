// The viewer's socket and picture bookkeeping, with a fake WebSocket and a
// fake clock: the reconnect schedule, the codes after which it stops, one
// ack per picture, the hidden page, and the pictures the helper recorded.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  BACKOFF_MS,
  GIVE_UP_MS,
  HIDDEN_CLOSE_MS,
  LOST_AFTER_MS,
  PING_MS,
  PONG_WAIT_MS,
  SimConnection,
  simSocketUrl,
  type Clock,
  type SocketLike,
} from "../../lib/sim/client/connection";
import {
  AckBook,
  ErrorWindow,
  chooseDecodePath,
  parsePicture,
} from "../../lib/sim/client/frames";
import * as W from "../../lib/sim/wire";
import {
  SIM_CLOSE,
  parseViewerMsg,
  viewerVideo,
  viewerVideoConfig,
  type ViewerHello,
} from "../../lib/sim/protocol";

// ---- a fake clock ----
class FakeClock implements Clock {
  t = 0;
  private q: { at: number; fn: () => void; id: number }[] = [];
  private n = 0;
  now = () => this.t;
  setTimeout = (fn: () => void, ms: number) => {
    const id = ++this.n;
    this.q.push({ at: this.t + ms, fn, id });
    return id;
  };
  clearTimeout = (id: unknown) => {
    this.q = this.q.filter((x) => x.id !== id);
  };
  advance(ms: number) {
    const end = this.t + ms;
    for (;;) {
      this.q.sort((a, b) => a.at - b.at);
      const next = this.q[0];
      if (!next || next.at > end) break;
      this.q.shift();
      this.t = next.at;
      next.fn();
    }
    this.t = end;
  }
  get pending() {
    return this.q.length;
  }
}

/** The machine's first answer to a hello */
const STATE = {
  t: "state",
  v: 1,
  device: {
    udid: "A27E077A-EB5C-4588-99A7-0567DA63FCEB",
    name: "iPhone Air",
    runtime: "iOS 27.1",
  },
  machine: "Mac Studio",
  mode: "live",
  live: true,
  driver: { kind: "none", you: false, label: "No one is driving", hint: null },
  viewers: 1,
  quality: null,
  input: { touch: true, keys: true, text: true, buttons: ["home"] },
  notice: null,
};

// ---- a fake socket ----
class FakeSocket implements SocketLike {
  binaryType = "blob";
  readyState = 0;
  sent: (string | Uint8Array)[] = [];
  closedWith: number | null = null;
  onopen: ((ev: unknown) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  constructor(readonly url: string) {}
  autoPong = false;
  send(d: string | Uint8Array) {
    this.sent.push(d);
    if (this.autoPong && typeof d === "string" && d.includes('"ping"'))
      this.text({ t: "pong", at: 1 });
  }
  close(code?: number) {
    this.closedWith = code ?? 1000;
    this.readyState = 3;
  }
  // the server side: it opens and (as the machine does) answers the hello
  accept(answer = true) {
    this.readyState = 1;
    this.onopen?.({});
    if (answer) this.text(STATE);
  }
  drop(code: number) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  text(o: unknown) {
    this.onmessage?.({ data: JSON.stringify(o) });
  }
  json() {
    return this.sent
      .filter((s): s is string => typeof s === "string")
      .map((s) => JSON.parse(s));
  }
}

const hello: ViewerHello = {
  t: "hello",
  v: 1,
  viewer: "abcdefghijklmnopq",
  codecs: ["h264", "jpeg"],
  h264Max: 0,
  screen: { w: 1400, h: 900, dpr: 1 },
  client: "desktop",
  pref: "auto",
  net: "wifi",
  visible: true,
};

function rig() {
  const clock = new FakeClock();
  const sockets: FakeSocket[] = [];
  const conn = new SimConnection({
    url: "wss://hub/m/m_0123456789ab/ws/sim?device=X",
    hello: () => hello,
    clock,
    open: (url) => {
      const s = new FakeSocket(url);
      sockets.push(s);
      return s;
    },
  });
  return { clock, sockets, conn, last: () => sockets[sockets.length - 1] };
}

test("hello first, then the state; the same viewer id on every connect", () => {
  const { conn, last, clock } = rig();
  conn.start();
  last().accept();
  const first = last().json()[0];
  assert.ok(parseViewerMsg(JSON.stringify(first)), "the machine takes it");
  assert.equal(first.t, "hello");
  assert.equal(conn.getSnapshot().status, "open");
  last().drop(1006);
  clock.advance(BACKOFF_MS[0]);
  last().accept();
  assert.equal(last().json()[0].viewer, first.viewer);
  conn.close();
});

test("reconnect schedule: 0.5, 1, 2, 4, 8, then 10 s; Reconnecting after 1 s, Lost after 15", () => {
  const { conn, sockets, clock } = rig();
  conn.start();
  sockets[0].accept();
  sockets[0].drop(1006);
  assert.equal(conn.getSnapshot().status, "reconnecting");
  assert.equal(conn.getSnapshot().showReconnecting, false);
  const at: number[] = [];
  let seen = sockets.length;
  for (let ms = 0; ms < 60_000; ms += 50) {
    clock.advance(50);
    if (sockets.length > seen) {
      at.push(clock.t);
      seen = sockets.length;
      sockets[seen - 1].drop(1006);
    }
    if (clock.t === 1000)
      assert.equal(conn.getSnapshot().showReconnecting, true);
  }
  const gaps = at.map((t, i) => t - (i ? at[i - 1] : 0));
  assert.deepEqual(
    gaps.slice(0, 7),
    [500, 1000, 2000, 4000, 8000, 10000, 10000]
  );
  assert.equal(conn.getSnapshot().status, "lost");
  assert.ok(LOST_AFTER_MS === 15000);
  // Two minutes in, it stops until Try again
  clock.advance(GIVE_UP_MS);
  const count = sockets.length;
  assert.equal(conn.getSnapshot().retrying, false);
  clock.advance(60_000);
  assert.equal(sockets.length, count, "no more tries");
  conn.retry();
  assert.equal(sockets.length, count + 1);
  assert.equal(conn.getSnapshot().status, "connecting");
  conn.close();
  assert.equal(clock.pending, 0, "no timers left");
});

test("no reconnect after 4403, 4404, 4409 or 4410; the machine's words are kept", () => {
  for (const code of [
    SIM_CLOSE.forbidden,
    SIM_CLOSE.gone,
    SIM_CLOSE.full,
    SIM_CLOSE.ended,
  ]) {
    const { conn, sockets, clock } = rig();
    conn.start();
    sockets[0].accept();
    if (code === SIM_CLOSE.ended)
      sockets[0].text({
        t: "ended",
        reason: "stopped",
        text: "iPhone 17 Pro was stopped on your phone.",
      });
    sockets[0].drop(code);
    clock.advance(30_000);
    assert.equal(sockets.length, 1, `${code}: no second socket`);
    const s = conn.getSnapshot();
    assert.equal(s.status, "final");
    assert.equal(s.closeCode, code);
    if (code === SIM_CLOSE.ended)
      assert.equal(s.ended?.text, "iPhone 17 Pro was stopped on your phone.");
    conn.close();
  }
  // Stalled (4408) and rate (4429) reconnect
  for (const code of [SIM_CLOSE.stalled, SIM_CLOSE.rate, 1006, 1001]) {
    const { conn, sockets, clock } = rig();
    conn.start();
    sockets[0].accept();
    sockets[0].drop(code);
    clock.advance(600);
    assert.equal(sockets.length, 2, `${code} reconnects`);
    conn.close();
  }
});

test("a machine's text is checked: junk is ignored, state is kept", () => {
  const { conn, sockets } = rig();
  conn.start();
  sockets[0].accept(false);
  sockets[0].onmessage?.({ data: "{nope" });
  sockets[0].text({ t: "state", v: 9 });
  assert.equal(conn.getSnapshot().state, null);
  sockets[0].text({
    t: "state",
    v: 1,
    device: {
      udid: "A27E077A-EB5C-4588-99A7-0567DA63FCEB",
      name: "iPhone 17 Pro",
      runtime: "iOS 27.1",
    },
    machine: "Mac Studio",
    mode: "live",
    live: true,
    driver: {
      kind: "none",
      you: false,
      label: "No one is driving",
      hint: null,
    },
    viewers: 1,
    quality: null,
    input: { touch: true, keys: true, text: true, buttons: ["home"] },
    notice: null,
  });
  assert.equal(conn.getSnapshot().state?.device.name, "iPhone 17 Pro");
  conn.close();
});

test("ping every 20 s; a missing pong reconnects", () => {
  const { conn, sockets, clock } = rig();
  conn.start();
  sockets[0].accept();
  clock.advance(PING_MS);
  assert.equal(sockets[0].json().at(-1).t, "ping");
  sockets[0].text({ t: "pong", at: clock.t });
  clock.advance(PONG_WAIT_MS);
  assert.equal(sockets.length, 1, "answered: stays");
  clock.advance(PING_MS - PONG_WAIT_MS);
  clock.advance(PONG_WAIT_MS);
  assert.equal(sockets[0].closedWith, 1000);
  clock.advance(BACKOFF_MS[0]);
  assert.equal(sockets.length, 2);
  conn.close();
});

test("hidden: visible:false at once, closed after a minute, back when shown", () => {
  const { conn, sockets, clock } = rig();
  conn.start();
  sockets[0].autoPong = true;
  sockets[0].accept();
  conn.setVisible(false, false);
  assert.deepEqual(sockets[0].json().at(-1), {
    t: "visible",
    visible: false,
    focused: false,
  });
  clock.advance(HIDDEN_CLOSE_MS - 1);
  assert.equal(sockets[0].closedWith, null);
  clock.advance(1);
  assert.equal(sockets[0].closedWith, 1000);
  assert.equal(conn.getSnapshot().status, "paused");
  clock.advance(60_000);
  assert.equal(sockets.length, 1, "no reconnect while hidden");
  conn.setVisible(true, true);
  assert.equal(sockets.length, 2);
  sockets[1].accept();
  assert.equal(sockets[1].json()[0].visible, true);
  conn.close();
  assert.equal(conn.pendingTimers, 0);
});

test("touches go as 16 bytes; nothing is sent while closed", () => {
  const { conn, sockets } = rig();
  conn.start();
  assert.equal(conn.send({ t: "sync" }), false);
  sockets[0].accept();
  const touch = new Uint8Array(16);
  touch[0] = 0x10;
  assert.equal(conn.sendBinary(touch), true);
  assert.equal((sockets[0].sent.at(-1) as Uint8Array).length, 16);
  conn.close();
  assert.equal(conn.send({ t: "sync" }), false);
});

test("simSocketUrl: an explicit /m/ path for a Mac, machine=hub for this server", () => {
  const udid = "A27E077A-EB5C-4588-99A7-0567DA63FCEB";
  assert.equal(
    simSocketUrl(
      { protocol: "https:", host: "hub.example" },
      { id: "m_0123456789ab", kind: "machine" },
      udid
    ),
    `wss://hub.example/m/m_0123456789ab/ws/sim?device=${udid}`
  );
  assert.equal(
    simSocketUrl(
      { protocol: "http:", host: "127.0.0.1:39211" },
      { id: "here", kind: "here" },
      udid
    ),
    `ws://127.0.0.1:39211/ws/sim?device=${udid}&machine=hub`
  );
});

// ---- pictures ----

const recorded = new W.FrameReader(W.SIM_MAX_OUT_BODY).push(
  new Uint8Array(
    fs.readFileSync(
      path.join(__dirname, "fixtures", "sim-helper", "session-27B52.bin")
    )
  )
);

test("parsePicture: every recorded config, H.264 and JPEG picture as the page gets it", () => {
  let configs = 0;
  let pictures = 0;
  for (const f of recorded) {
    if (f.type === W.SIM_T_VIDEO_CONFIG) {
      const c = W.parseVideoConfig(W.decodeJson(f))!;
      const p = parsePicture(viewerVideoConfig(c));
      assert.equal(p?.kind, "config");
      assert.deepEqual(p.kind === "config" && p.config, c);
      configs++;
    } else if (f.type === W.SIM_T_H264 || f.type === W.SIM_T_JPEG) {
      const v = W.decodeVideo(f)!;
      const p = parsePicture(viewerVideo(v))!;
      if (p.kind === "config") assert.fail("a picture, not a config");
      assert.equal(p.kind, v.stream);
      assert.equal(p.seq, v.seq);
      assert.equal(p.key, v.key);
      assert.deepEqual(p.data, v.data);
      pictures++;
    }
  }
  assert.ok(
    configs >= 2 && pictures >= 4,
    `${configs} configs, ${pictures} pictures`
  );
  assert.equal(parsePicture(new Uint8Array(3)), null);
  const junk = new Uint8Array(40);
  junk[0] = 0x99;
  assert.equal(parsePicture(junk), null);
});

test("AckBook: one ack per picture, drained on a reset", () => {
  const b = new AckBook();
  b.begin(1, 100);
  b.begin(2, 110);
  assert.equal(b.finish(1, 105), 5);
  assert.equal(b.finish(1, 106), null, "never twice");
  assert.equal(b.pending, 1);
  assert.deepEqual(b.drain(130), [{ seq: 2, ms: 20 }]);
  assert.equal(b.pending, 0);
  b.begin(3, 0);
  assert.equal(b.finish(3, 99_999), 10000, "capped as the machine takes it");
});

test("ErrorWindow: three decoder errors in ten seconds", () => {
  const w = new ErrorWindow();
  assert.equal(w.add(0), false);
  assert.equal(w.add(5000), false);
  assert.equal(w.add(11000), false, "the first one is over ten seconds old");
  assert.equal(w.add(12000), true);
});

test("chooseDecodePath: H.264 only in a secure page whose decoder takes it", async () => {
  const yes = { isConfigSupported: async () => ({ supported: true }) };
  const halfOnly = {
    isConfigSupported: async (c: unknown) => ({
      supported: (c as { codedWidth: number }).codedWidth < 1000,
    }),
  };
  const no = { isConfigSupported: async () => ({ supported: false }) };
  const throws = {
    isConfigSupported: async () => {
      throw new Error("x");
    },
  };
  assert.deepEqual(
    await chooseDecodePath({ secure: true, decoder: yes, jpegOnly: false }),
    { codecs: ["h264", "jpeg"], h264Max: 0 }
  );
  assert.deepEqual(
    await chooseDecodePath({
      secure: true,
      decoder: halfOnly,
      jpegOnly: false,
    }),
    { codecs: ["h264", "jpeg"], h264Max: 1368 }
  );
  for (const env of [
    { secure: false, decoder: yes, jpegOnly: false },
    { secure: true, decoder: undefined, jpegOnly: false },
    { secure: true, decoder: no, jpegOnly: false },
    { secure: true, decoder: throws, jpegOnly: false },
    { secure: true, decoder: yes, jpegOnly: true },
  ])
    assert.deepEqual(await chooseDecodePath(env), {
      codecs: ["jpeg"],
      h264Max: 0,
    });
});

test("the page's viewer id is one the machine takes", async () => {
  const { makeViewerId } = await import("../../lib/sim/client/live");
  const { parseViewerMsg } = await import("../../lib/sim/protocol");
  for (let i = 0; i < 20; i++) {
    const viewer = makeViewerId();
    const hello = parseViewerMsg(
      JSON.stringify({
        t: "hello",
        v: 1,
        viewer,
        codecs: ["jpeg"],
        h264Max: 0,
        screen: { w: 1400, h: 900, dpr: 1 },
        client: "desktop",
        pref: "auto",
        net: "unknown",
        visible: true,
      })
    );
    assert.ok(hello, viewer);
  }
});

test("open counts at the machine's first answer: a socket that opens and drops keeps backing off", () => {
  const { conn, sockets, clock } = rig();
  conn.start();
  sockets[0].accept(false);
  assert.equal(conn.getSnapshot().status, "connecting");
  sockets[0].text(STATE);
  assert.equal(conn.getSnapshot().status, "open");
  sockets[0].drop(1006);
  // Opens and drops at once, again and again: the gaps still grow
  const at: number[] = [];
  let seen = sockets.length;
  for (let ms = 0; ms < 8000; ms += 50) {
    clock.advance(50);
    if (sockets.length > seen) {
      at.push(clock.t);
      seen = sockets.length;
      sockets[seen - 1].accept(false);
      sockets[seen - 1].drop(1011);
    }
  }
  const gaps = at.map((t, i) => (i ? t - at[i - 1] : t));
  assert.deepEqual(gaps.slice(1, 4), [1000, 2000, 4000]);
  assert.equal(conn.getSnapshot().showReconnecting, true);
  assert.notEqual(conn.getSnapshot().status, "open");
  conn.close();
});

test("typed text goes in 50 ms pieces; a key, button or touch sent meanwhile goes after it", () => {
  const { conn, sockets, clock } = rig();
  conn.start();
  sockets[0].accept();
  const sent = () =>
    sockets[0].sent
      .filter((s) => typeof s !== "string" || JSON.parse(s).t !== "hello")
      .map((s) =>
        typeof s === "string"
          ? `${JSON.parse(s).t} ${JSON.parse(s).text ?? JSON.parse(s).usage ?? JSON.parse(s).name ?? ""}`
          : "touch"
      );
  conn.type("Hi");
  conn.type(" 1");
  assert.deepEqual(sent(), [], "held for 50 ms");
  conn.send({ t: "key", usage: 42, action: "press", mods: 0 });
  conn.send({ t: "key", usage: 40, action: "press", mods: 0 });
  assert.deepEqual(sent(), ["text Hi 1", "key 42", "key 40"]);
  conn.type("x".repeat(150));
  const touch = new Uint8Array(16);
  touch[0] = 0x10;
  conn.sendBinary(touch);
  conn.send({ t: "button", name: "home" });
  assert.deepEqual(sent().slice(3), [
    `text ${"x".repeat(100)}`,
    `text ${"x".repeat(50)}`,
    "touch",
    "button home",
  ]);
  conn.type("ok");
  clock.advance(50);
  assert.equal(sent().at(-1), "text ok");
  conn.close();
  assert.equal(conn.pendingTimers, 0);
});

test("a viewer's pause holds through hiding, showing and focus; release connects again", () => {
  const { conn, sockets, clock } = rig();
  conn.start();
  sockets[0].autoPong = true;
  sockets[0].accept();
  conn.hold();
  assert.equal(sockets[0].closedWith, 1000);
  assert.equal(conn.getSnapshot().status, "paused");
  conn.setVisible(false, false);
  conn.setVisible(true, true);
  clock.advance(5 * 60_000);
  assert.equal(sockets.length, 1, "nothing reconnects while held");
  assert.equal(conn.getSnapshot().status, "paused");
  conn.release();
  assert.equal(sockets.length, 2);
  sockets[1].accept();
  // not held any more: a hidden page pauses and a shown one comes back
  conn.pause();
  conn.setVisible(true, true);
  assert.equal(sockets.length, 3);
  conn.release();
  assert.equal(sockets.length, 3, "release without a hold does nothing");
  conn.close();
  assert.equal(conn.pendingTimers, 0);
});
