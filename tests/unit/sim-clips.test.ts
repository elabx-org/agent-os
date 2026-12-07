/**
 * Record a clip of the simulator: the page's rules (lib/sim/client/clip.ts:
 * which type, a minute at most, before it outgrows the limit, its upright
 * size), the server's (lib/sim/clips.ts: the body read up to the limit, the
 * facts checked, the newest 12 kept, 0600 files in a 0700 folder) and the
 * routes (/api/sim/clips, /api/sim/clips/save): the owner's page only, a
 * chat gets 403, and 404 with Labs' iOS Simulator off.
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-simclips-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(tmp, "home", ".agent-os");
process.env.HOME = path.join(tmp, "home");
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });
for (const key of [
  "OIDC_ISSUER",
  "OIDC_CLIENT_ID",
  "OIDC_CLIENT_SECRET",
  "AGENT_OS_PUBLIC_URL",
  "AUTH_SECRET",
])
  delete process.env[key];

import {
  CLIPS_KEPT,
  CLIP_BYTES_MAX,
  CLIP_MS_MAX,
  ClipStore,
  cleanClipMeta,
  clipFileName,
  clipType,
  keepClips,
  looksLikeClip,
  parseClipRecord,
  readClipBytes,
  type ClipRecord,
} from "../../lib/sim/clips";
import {
  CLIP_BITS_PER_S,
  chooseClipType,
  clipShouldStop,
  clipSize,
  clipTime,
} from "../../lib/sim/client/clip";
import { touchRow } from "../../lib/sim/client/touch-row";

const UDID = "B27E077A-EB5C-4588-99A7-0567DA63FCEB";
const WEBM = Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);
const MP4 = Uint8Array.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69]);

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("the page: MP4 first, then WebM; nothing when it can't record", () => {
  assert.equal(chooseClipType(null), null);
  assert.equal(
    chooseClipType(() => false),
    null
  );
  assert.equal(
    chooseClipType(() => true),
    "video/mp4;codecs=avc1"
  );
  assert.equal(
    chooseClipType((t) => t.startsWith("video/webm")),
    "video/webm;codecs=vp9"
  );
  assert.equal(
    chooseClipType((t) => {
      if (t.includes("mp4")) throw new Error("no");
      return t === "video/webm";
    }),
    "video/webm"
  );
});

test("the page: a minute at most, and it stops before the size limit", () => {
  assert.equal(clipTime(0), "0:00");
  assert.equal(clipTime(7_900), "0:07");
  assert.equal(clipTime(60_000), "1:00");
  assert.equal(clipShouldStop(59_000, 1000), false);
  assert.equal(clipShouldStop(CLIP_MS_MAX, 0), true);
  assert.equal(clipShouldStop(1000, CLIP_BYTES_MAX - 100), true);
  // at the bitrate, a whole minute fits well under the limit
  assert.ok((CLIP_BITS_PER_S / 8) * 61 < CLIP_BYTES_MAX);
  assert.equal(clipShouldStop(59_000, (CLIP_BITS_PER_S / 8) * 59), false);
});

test("the page: the recording is upright, even-sided, at most 1280 long", () => {
  assert.deepEqual(clipSize(1206, 2622, 0), { w: 588, h: 1280 });
  assert.deepEqual(clipSize(1206, 2622, 1), { w: 1280, h: 588 });
  assert.deepEqual(clipSize(401, 873, 2), { w: 402, h: 874 });
  const s = clipSize(3, 3, 3);
  assert.ok(s.w % 2 === 0 && s.h % 2 === 0);
});

test("touch: Record and Clips go under More, before Turn", () => {
  const plain = touchRow(["home"], { keyboard: false, width: 0 });
  assert.ok(!plain.more.includes("record") && !plain.more.includes("clips"));
  const r = touchRow(["home"], {
    keyboard: false,
    width: 0,
    record: true,
    clips: true,
  });
  assert.deepEqual(r.more, ["record", "clips", "turn", "pause", "stop"]);
});

test("the server: a clip's type, its facts and its bytes are checked", () => {
  assert.equal(clipType("video/webm;codecs=vp9"), "video/webm");
  assert.equal(clipType("VIDEO/MP4"), "video/mp4");
  for (const bad of [null, "", "video/quicktime", "text/html", "image/png"])
    assert.equal(clipType(bad), null, String(bad));
  assert.equal(looksLikeClip(WEBM, "video/webm"), true);
  assert.equal(looksLikeClip(MP4, "video/mp4"), true);
  assert.equal(looksLikeClip(MP4, "video/webm"), false);
  assert.equal(
    looksLikeClip(new TextEncoder().encode("<html>"), "video/mp4"),
    false
  );

  const q = (o: Record<string, string>) => new URLSearchParams(o);
  assert.deepEqual(
    cleanClipMeta(
      q({
        device: "iPhone Air",
        machine: "Mac Studio",
        udid: UDID,
        ms: "12000",
      })
    ),
    { device: "iPhone Air", machine: "Mac Studio", udid: UDID, ms: 12000 }
  );
  // a second's grace, kept as a minute
  assert.equal(cleanClipMeta(q({ ms: "60900" }))?.ms, CLIP_MS_MAX);
  assert.equal(cleanClipMeta(q({ ms: "61001" })), null);
  assert.equal(cleanClipMeta(q({ ms: "0" })), null);
  assert.equal(cleanClipMeta(q({ ms: "1e4" })), null);
  assert.equal(cleanClipMeta(q({ ms: "100", udid: "../x" })), null);
  // names are cut and cleaned; no name: "Simulator"
  const m = cleanClipMeta(
    q({ ms: "5", device: "  a\u0000b‮ " + "x".repeat(300) })
  )!;
  assert.ok(m.device.startsWith("ab x"));
  assert.equal(m.device.length, 120);
  assert.equal(cleanClipMeta(q({ ms: "5" }))?.device, "Simulator");
  assert.equal(cleanClipMeta(q({ ms: "5" }))?.udid, null);
});

test("the server: the body is read up to the limit, never past it", async () => {
  const body = (n: number, length?: number) =>
    new Request("https://x/", {
      method: "POST",
      body: new Uint8Array(n),
      headers: length !== undefined ? { "content-length": String(length) } : {},
    });
  assert.equal((await readClipBytes(body(10), 10))?.length, 10);
  assert.equal(await readClipBytes(body(11), 10), null);
  // a declared length over it: refused before reading
  assert.equal(await readClipBytes(body(5, 99), 10), null);
  // a stream with no length that grows past it
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < 5; i++) c.enqueue(new Uint8Array(4));
      c.close();
    },
  });
  const r = new Request("https://x/", {
    method: "POST",
    body: stream,
    duplex: "half",
  } as RequestInit);
  assert.equal(await readClipBytes(r, 10), null);
});

test("the server: the newest 12 kept, 0600 files in a 0700 folder", () => {
  const dir = path.join(tmp, "store", "clips");
  const store = new ClipStore(dir);
  assert.deepEqual(store.list(), []);
  const meta = {
    device: "iPhone Air",
    machine: "Mac Studio",
    udid: UDID,
    ms: 3000,
  };
  const made: ClipRecord[] = [];
  for (let i = 0; i < CLIPS_KEPT + 2; i++)
    made.push(
      store.add(
        WEBM,
        "video/webm",
        meta,
        1_000 + i,
        Buffer.from(i.toString(16).padStart(16, "0"), "hex")
      )
    );
  const list = store.list();
  assert.equal(list.length, CLIPS_KEPT);
  assert.equal(list[0].id, made.at(-1)!.id, "newest first");
  assert.ok(!list.some((r) => r.id === made[0].id), "the oldest went");
  assert.ok(!fs.existsSync(path.join(dir, `${made[0].id}.webm`)));
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.equal(
    fs.statSync(path.join(dir, `${made.at(-1)!.id}.webm`)).mode & 0o777,
    0o600
  );
  const got = store.get(made.at(-1)!.id);
  assert.deepEqual(new Uint8Array(got!.data), WEBM);
  assert.equal(store.get("clip_../../etc"), null);
  assert.equal(store.get(made[0].id), null);
  assert.equal(store.remove(made.at(-1)!.id), true);
  assert.equal(store.remove(made.at(-1)!.id), false);
  assert.equal(store.list().length, CLIPS_KEPT - 1);
  assert.throws(() =>
    store.add(new Uint8Array(0), "video/webm", meta, 1, Buffer.alloc(8))
  );
  // a hand-edited list: bad entries are dropped
  fs.writeFileSync(
    path.join(dir, "clips.json"),
    JSON.stringify([{ id: "x" }, list[1], { ...list[2], type: "text/html" }])
  );
  assert.deepEqual(
    store.list().map((r) => r.id),
    [list[1].id]
  );
  assert.equal(
    parseClipRecord({ ...list[1], bytes: CLIP_BYTES_MAX + 1 }),
    null
  );
  assert.equal(parseClipRecord({ ...list[1], udid: "x" }), null);
  assert.equal(keepClips([]).kept.length, 0);
  assert.match(
    clipFileName({ ...list[1], device: "iPhone/Air ✓" }),
    /^iPhoneAir clip \d{4}-\d\d-\d\d at \d\d\.\d\d\.\d\d\.webm$/
  );
});

// ---------- the routes ----------

const HOST = "agent.example.com";
type Post = (r: Request) => Promise<Response>;
let clips: Post;
let save: Post;
let flags: typeof import("../../lib/flags");
let cookie = "";

before(async () => {
  clips = (await import("../../app/api/sim/clips/route")).POST;
  save = (await import("../../app/api/sim/clips/save/route")).POST;
  flags = await import("../../lib/flags");
  const proof = await import("../../lib/user-proof");
  cookie = `${proof.USER_PROOF_COOKIE}=${proof.userSecret()}`;
});

const owner = (type = "application/json") => ({
  host: HOST,
  origin: `https://${HOST}`,
  "sec-fetch-site": "same-origin",
  "content-type": type,
  cookie,
});
const agent = (type = "application/json") => ({
  host: HOST,
  "content-type": type,
  "x-agentos-origin": "agent",
  "x-agentos-actor": "claude-s1",
});
const list = (h: Record<string, string>, body: unknown = { op: "list" }) =>
  clips(
    new Request(`https://${HOST}/api/sim/clips`, {
      method: "POST",
      headers: h,
      body: JSON.stringify(body),
    })
  );
const send = (
  h: Record<string, string>,
  data: Uint8Array,
  q = `device=iPhone%20Air&machine=Mac%20Studio&udid=${UDID}&ms=4000`
) =>
  save(
    new Request(`https://${HOST}/api/sim/clips/save?${q}`, {
      method: "POST",
      headers: h,
      body: data as BodyInit,
    })
  );

test("routes: a chat gets 403; with the simulator off, 404", async () => {
  flags.setFlags({ simulator: true, machines: true });
  assert.equal((await list(agent())).status, 403);
  assert.equal((await send(agent("video/webm"), WEBM)).status, 403);
  // another site's page, or no proof: 403 too
  assert.equal(
    (await list({ ...owner(), origin: "https://evil.example" })).status,
    403
  );
  assert.equal((await list({ ...owner(), cookie: "" })).status, 403);
  flags.setFlags({ simulator: false, machines: true });
  assert.equal((await list(owner())).status, 404);
  assert.equal((await send(owner("video/webm"), WEBM)).status, 404);
});

test("routes: the owner keeps, lists, plays and deletes a clip", async () => {
  flags.setFlags({ simulator: true, machines: true });
  const r = await send(owner("video/webm;codecs=vp9"), WEBM);
  assert.equal(r.status, 200);
  const { clip } = (await r.json()) as { clip: ClipRecord & { name: string } };
  assert.equal(clip.device, "iPhone Air");
  assert.equal(clip.ms, 4000);
  assert.equal(clip.bytes, WEBM.length);
  assert.match(clip.name, /\.webm$/);
  const listed = (await (await list(owner())).json()) as {
    clips: ClipRecord[];
  };
  assert.equal(listed.clips[0].id, clip.id);
  const got = await list(owner(), { op: "get", id: clip.id });
  assert.equal(got.status, 200);
  assert.equal(got.headers.get("content-type"), "video/webm");
  assert.match(got.headers.get("content-disposition") ?? "", /^attachment;/);
  assert.deepEqual(new Uint8Array(await got.arrayBuffer()), WEBM);
  assert.equal(
    (await list(owner(), { op: "delete", id: clip.id })).status,
    200
  );
  assert.equal((await list(owner(), { op: "get", id: clip.id })).status, 404);
});

test("routes: what isn't a clip, too long or too big is refused", async () => {
  flags.setFlags({ simulator: true, machines: true });
  assert.equal((await send(owner("text/html"), WEBM)).status, 415);
  assert.equal((await send(owner("video/mp4"), WEBM)).status, 415);
  assert.equal(
    (await send(owner("video/webm"), WEBM, "device=a&ms=90000")).status,
    400
  );
  const big = new Uint8Array(CLIP_BYTES_MAX + 1);
  big.set(WEBM);
  assert.equal((await send(owner("video/webm"), big)).status, 413);
  for (const body of [
    { op: "get" },
    { op: "get", id: "../x" },
    { op: "rename", id: "clip_0000000000000000" },
    { op: "list", id: "clip_0000000000000000" },
  ])
    assert.equal((await list(owner(), body)).status, 400, JSON.stringify(body));
  // a JSON body over the routes' bound
  assert.equal(
    (await list(owner(), { op: "list", pad: "x".repeat(3000) })).status,
    413
  );
});
