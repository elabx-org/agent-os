/**
 * A tool's pictures in the chat (lib/tool-images.ts): the parser keeps
 * them as references, never bytes; GET /api/sessions/[id]/tool-image
 * serves one by (entry, tool call, index) as the type its own bytes say,
 * refuses a bad index, a non-picture and one over the cap, and, with Labs'
 * "Owner-only terminal and files" on, another chat's caller. The run card's
 * thumbnails: the first four kept pictures and a count of the rest.
 */

import test, { before, after, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

// lib/db reads DB_PATH when it loads, so the env is set before the imports
const tmp = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "agentos-toolimg-"))
);
const HOME = path.join(tmp, "home");
const PROJ = path.join(HOME, "proj");
fs.mkdirSync(PROJ, { recursive: true });
process.env.HOME = HOME;
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.AGENT_OS_HOME = path.join(HOME, ".agent-os");
process.env.AGENTOS_DISABLE_PUSH = "1";
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, "claude");
// No tmux server of ours: ended chats are read by their stored id anyway
delete process.env.TMUX;
delete process.env.TMUX_PANE;
process.env.TMUX_TMPDIR = path.join(tmp, "tmux");
fs.mkdirSync(process.env.TMUX_TMPDIR);
for (const key of [
  "OIDC_ISSUER",
  "OIDC_CLIENT_ID",
  "OIDC_CLIENT_SECRET",
  "AGENT_OS_PUBLIC_URL",
  "AUTH_SECRET",
]) {
  delete process.env[key];
}

const HOST = "localhost:3011";
const SID = "0f6c2b3a-1d2e-4f50-8a9b-0c1d2e3f4a5b";
const E_SHOT = "11111111-2222-4333-8444-555555555555";
const E_READ = "21111111-2222-4333-8444-555555555555";
const E_SVG = "31111111-2222-4333-8444-555555555555";
const E_BIG = "41111111-2222-4333-8444-555555555555";

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(24, 7),
]);
const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.alloc(16),
]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

const tuse = (id: string, name: string, input: unknown) => ({
  type: "assistant",
  uuid: `a-${id}`.padEnd(36, "0").slice(0, 36),
  timestamp: "2026-12-07T10:00:00.000Z",
  message: {
    role: "assistant",
    content: [{ type: "tool_use", id, name, input }],
  },
});

const lines = [
  tuse("toolu_shot1", "mcp__agent-os__simulator_screenshot", {}),
  {
    type: "user",
    uuid: E_SHOT,
    timestamp: "2026-12-07T10:00:01.000Z",
    message: {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_shot1",
          content: [
            {
              type: "image",
              source: {
                type: "base64",
                // Claims PNG; it is a JPEG: served as what it is
                media_type: "image/png",
                data: JPEG.toString("base64"),
              },
            },
            { type: "text", text: '{"scale":3}' },
          ],
        },
      ],
    },
  },
  tuse("toolu_read1", "Read", { file_path: `${PROJ}/shot.png` }),
  {
    type: "user",
    uuid: E_READ,
    timestamp: "2026-12-07T10:00:02.000Z",
    message: {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_read1",
          content: [
            {
              type: "image",
              source: {
                type: "base64",
                media_type: "image/png",
                data: PNG.toString("base64"),
              },
            },
          ],
        },
      ],
    },
    toolUseResult: {
      type: "image",
      file: {
        base64: PNG.toString("base64"),
        type: "image/png",
        originalSize: PNG.length,
        dimensions: { displayWidth: 932, displayHeight: 1356 },
      },
    },
  },
  tuse("toolu_svg1", "mcp__other__render", {}),
  {
    type: "user",
    uuid: E_SVG,
    timestamp: "2026-12-07T10:00:03.000Z",
    message: {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_svg1",
          content: [
            // An MCP block as the server sent it
            {
              type: "image",
              data: SVG.toString("base64"),
              mimeType: "image/png",
            },
          ],
        },
      ],
    },
  },
];

let file = "";
let GET: (
  r: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) => Promise<Response>;
let setFlags: (patch: Record<string, boolean>) => unknown;
let cookie = "";

before(async () => {
  const { projectDirFor } = await import("../../lib/claude-transcript");
  const dir = path.join(
    process.env.CLAUDE_CONFIG_DIR!,
    "projects",
    projectDirFor(PROJ)
  );
  fs.mkdirSync(dir, { recursive: true });
  file = path.join(dir, `${SID}.jsonl`);
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");

  const { getDb } = await import("../../lib/db");
  const db = getDb();
  const add = db.prepare(
    `INSERT INTO sessions (id, name, tmux_name, agent_type, working_directory, claude_session_id, settled_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  add.run("s-chat", "chat", "claude-s-chat", "claude", PROJ, SID, Date.now());
  add.run("s-other", "other", "claude-s-other", "claude", PROJ, null, null);
  ({ GET } =
    (await import("../../app/api/sessions/[id]/tool-image/route")) as never);
  ({ setFlags } = (await import("../../lib/flags")) as never);
  const { userSecret, USER_PROOF_COOKIE } =
    await import("../../lib/user-proof");
  cookie = `${USER_PROOF_COOKIE}=${userSecret()}`;
});

after(() => {
  setFlags?.({ ownerDoors: false });
  fs.rmSync(tmp, { recursive: true, force: true });
});

const get = (
  id: string,
  q: Record<string, string>,
  headers: Record<string, string> = { host: HOST }
) =>
  GET(
    new NextRequest(
      `http://${HOST}/api/sessions/${id}/tool-image?${new URLSearchParams(q)}`,
      { headers }
    ),
    { params: Promise.resolve({ id }) }
  );

describe("the parser", () => {
  test("keeps a tool's pictures as references, never bytes", async () => {
    const { readTranscript } = await import("../../lib/claude-transcript");
    const chunk = readTranscript(file, SID, PROJ);
    const results = chunk.items.filter((i) => i.kind === "result");
    const shot = results.find(
      (r) => r.kind === "result" && r.toolUseId === "toolu_shot1"
    );
    assert.ok(shot && shot.kind === "result");
    assert.deepEqual(shot.images, [
      { entry: E_SHOT, tool: "toolu_shot1", n: 0, bytes: JPEG.length },
    ]);
    // Its text still reads
    assert.match(shot.preview, /scale/);
    const read = results.find(
      (r) => r.kind === "result" && r.toolUseId === "toolu_read1"
    );
    assert.ok(read && read.kind === "result");
    // A Read of an image: its size from the transcript, one picture only
    assert.deepEqual(read.images, [
      {
        entry: E_READ,
        tool: "toolu_read1",
        n: 0,
        bytes: PNG.length,
        w: 932,
        h: 1356,
      },
    ]);
    const json = JSON.stringify(chunk);
    for (const b of [PNG, JPEG, SVG])
      assert.ok(!json.includes(b.toString("base64")), "no picture bytes");
  });

  test("a subagent's file gives no picture references", async () => {
    const { readTranscript } = await import("../../lib/claude-transcript");
    const chunk = readTranscript(file, SID, PROJ, undefined, undefined, true);
    assert.ok(
      chunk.items.every((i) => i.kind !== "result" || !i.images),
      "none"
    );
  });

  test("odd ids give no references", async () => {
    const { imageRefs } = await import("../../lib/tool-images");
    const part = {
      content: [{ type: "image", source: { type: "base64", data: "AAAA" } }],
    };
    assert.deepEqual(imageRefs(part, null, "not-a-uuid", "toolu_1"), []);
    assert.deepEqual(imageRefs(part, null, E_SHOT, "../x"), []);
    assert.equal(imageRefs(part, null, E_SHOT, "toolu_1").length, 1);
  });
});

describe("sniffing", () => {
  test("only PNG, JPEG, GIF and WebP by their first bytes", async () => {
    const { sniffImage } = await import("../../lib/tool-images");
    assert.equal(sniffImage(PNG), "image/png");
    assert.equal(sniffImage(JPEG), "image/jpeg");
    assert.equal(sniffImage(Buffer.from("GIF89a....")), "image/gif");
    assert.equal(
      sniffImage(Buffer.from("RIFF\u0000\u0000\u0000\u0000WEBPVP8 ")),
      "image/webp"
    );
    assert.equal(sniffImage(SVG), null);
    assert.equal(sniffImage(Buffer.from("<!doctype html><p>hi")), null);
    assert.equal(sniffImage(Buffer.alloc(0)), null);
  });
});

describe("GET /api/sessions/[id]/tool-image", () => {
  test("serves the picture as its bytes say, private and nosniff", async () => {
    setFlags({ ownerDoors: false });
    const res = await get("s-chat", {
      entry: E_SHOT,
      tool: "toolu_shot1",
      n: "0",
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/jpeg");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.match(res.headers.get("cache-control") ?? "", /^private/);
    assert.match(res.headers.get("content-security-policy") ?? "", /sandbox/);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), JPEG);
    const read = await get("s-chat", {
      entry: E_READ,
      tool: "toolu_read1",
      n: "0",
    });
    assert.equal(read.status, 200);
    assert.equal(read.headers.get("content-type"), "image/png");
  });

  test("a bad index, tool or entry is not found; odd input is refused", async () => {
    setFlags({ ownerDoors: false });
    const q = { entry: E_SHOT, tool: "toolu_shot1" };
    assert.equal((await get("s-chat", { ...q, n: "1" })).status, 404);
    assert.equal(
      (await get("s-chat", { ...q, tool: "toolu_read1", n: "0" })).status,
      404
    );
    assert.equal(
      (await get("s-chat", { ...q, entry: E_BIG, n: "0" })).status,
      404
    );
    assert.equal((await get("s-chat", { ...q, n: "-1" })).status, 400);
    assert.equal((await get("s-chat", { ...q, n: "x" })).status, 400);
    assert.equal(
      (await get("s-chat", { ...q, entry: "../../etc", n: "0" })).status,
      400
    );
    assert.equal(
      (await get("s-chat", { ...q, tool: "a/b", n: "0" })).status,
      400
    );
    // A chat with no transcript
    assert.equal((await get("s-other", { ...q, n: "0" })).status, 404);
    assert.equal((await get("s-none", { ...q, n: "0" })).status, 404);
  });

  test("an SVG (or anything not a picture) is refused, whatever it claims", async () => {
    setFlags({ ownerDoors: false });
    const res = await get("s-chat", {
      entry: E_SVG,
      tool: "toolu_svg1",
      n: "0",
    });
    assert.equal(res.status, 415);
    assert.match(res.headers.get("content-type") ?? "", /json/);
  });

  test("over 10 MB is refused as too large, and the parser says so", async () => {
    setFlags({ ownerDoors: false });
    const { TOOL_IMAGE_MAX } = await import("../../lib/tool-images");
    const big = Buffer.concat([PNG, Buffer.alloc(TOOL_IMAGE_MAX)]);
    fs.appendFileSync(
      file,
      JSON.stringify(
        tuse("toolu_big1", "mcp__agent-os__browser_screenshot", {})
      ) +
        "\n" +
        JSON.stringify({
          type: "user",
          uuid: E_BIG,
          timestamp: "2026-12-07T10:00:04.000Z",
          message: {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: "toolu_big1",
                content: [
                  {
                    type: "image",
                    source: {
                      type: "base64",
                      media_type: "image/png",
                      data: big.toString("base64"),
                    },
                  },
                ],
              },
            ],
          },
        }) +
        "\n"
    );
    const res = await get("s-chat", {
      entry: E_BIG,
      tool: "toolu_big1",
      n: "0",
    });
    assert.equal(res.status, 413);
    const { readTranscriptTail } = await import("../../lib/claude-transcript");
    const { items } = readTranscriptTail(file, PROJ, 20_000_000);
    const r = items.find(
      (i) => i.kind === "result" && i.toolUseId === "toolu_big1"
    );
    assert.ok(r && r.kind === "result" && r.images);
    assert.ok(r.images[0].bytes > TOOL_IMAGE_MAX);
  });

  test("owner-only on: the owner's page and the chat itself, not another chat", async () => {
    const q = { entry: E_SHOT, tool: "toolu_shot1", n: "0" };
    setFlags({ ownerDoors: true });
    try {
      // The owner's page: an <img> is same-origin with the proof cookie
      const owner = await get("s-chat", q, {
        host: HOST,
        "sec-fetch-site": "same-origin",
        cookie,
      });
      assert.equal(owner.status, 200);
      // The chat itself, naming its own session
      const own = await get("s-chat", q, {
        host: HOST,
        "x-agentos-origin": "agent",
        "x-agentos-actor": "claude-s-chat",
      });
      assert.equal(own.status, 200);
      // Another chat
      const other = await get("s-chat", q, {
        host: HOST,
        "x-agentos-origin": "agent",
        "x-agentos-actor": "claude-s-other",
      });
      assert.equal(other.status, 403);
      assert.equal(
        ((await other.json()) as { error: string }).error,
        "user_only"
      );
      // A bare loopback caller
      assert.equal((await get("s-chat", q)).status, 403);
    } finally {
      setFlags({ ownerDoors: false });
    }
    // Off: as the transcript, no check here
    assert.equal((await get("s-chat", q)).status, 200);
  });
});

describe("the run card's thumbnails", () => {
  const file = (n: number, p: string, kind: "file" | "folder" = "file") => ({
    n,
    path: p,
    name: p,
    kind,
    size: 1000,
    changed: false,
    leftOut: 0,
  });

  test("the first four kept pictures, then +N; other files left out", async () => {
    const { cardThumbs } = await import("../../lib/commands/keep");
    const items = [
      file(0, "build/log.txt"),
      file(1, ".agentos-screenshots/step-1/01-home.png"),
      file(2, "shots/a.PNG"),
      file(3, "shots/b.jpg"),
      file(4, "shots/c.webp"),
      file(5, "shots/d.gif"),
      file(6, "shots/e.png"),
      file(7, "shots", "folder"),
      file(8, "page.svg"),
    ];
    const { shown, more } = cardThumbs(items);
    assert.deepEqual(
      shown.map((i) => i.n),
      [1, 2, 3, 4]
    );
    assert.equal(more, 2);
    assert.deepEqual(cardThumbs([file(0, "a.txt")]), { shown: [], more: 0 });
  });

  test("a kept picture over the cap or empty isn't one", async () => {
    const { isKeptPicture, KEPT_PICTURE_MAX } =
      await import("../../lib/commands/keep");
    assert.equal(isKeptPicture({ kind: "file", path: "a.png", size: 1 }), true);
    assert.equal(
      isKeptPicture({ kind: "file", path: "a.png", size: 0 }),
      false
    );
    assert.equal(
      isKeptPicture({
        kind: "file",
        path: "a.png",
        size: KEPT_PICTURE_MAX + 1,
      }),
      false
    );
    assert.equal(
      isKeptPicture({ kind: "file", path: "a.svg", size: 9 }),
      false
    );
    assert.equal(
      isKeptPicture({ kind: "folder", path: "a.png", size: 9 }),
      false
    );
  });
});

describe("the chat's tool lines", () => {
  test("carry their calls' pictures, reads grouped together", async () => {
    const { toolLines } = await import("../../components/Chat/rows");
    const tool = (id: string, name: string, summary = "") => ({
      kind: "tool" as const,
      id,
      name,
      summary,
      ts: "2026-12-07T10:00:00.000Z",
    });
    const result = (toolUseId: string, n: number) => ({
      kind: "result" as const,
      id: `r-${toolUseId}`,
      toolUseId,
      isError: false,
      preview: "",
      images: Array.from({ length: n }, (_, k) => ({
        entry: E_SHOT,
        tool: toolUseId,
        n: k,
        bytes: 10,
      })),
    });
    const lines = toolLines(
      [
        tool("t1", "Read", "a.png"),
        tool("t2", "Read", "b.png"),
        tool("t3", "mcp__agent-os__simulator_screenshot"),
        tool("t4", "Bash", "ls"),
      ],
      new Map([
        ["t1", result("t1", 1)],
        ["t2", result("t2", 1)],
        ["t3", result("t3", 2)],
        ["t4", result("t4", 0)],
      ])
    );
    assert.equal(lines.length, 3);
    assert.deepEqual(
      lines[0].images?.map((i) => [i.tool, i.toolName]),
      [
        ["t1", "Read"],
        ["t2", "Read"],
      ]
    );
    assert.equal(lines[1].images?.length, 2);
    assert.equal(
      lines[1].images?.[0].toolName,
      "mcp__agent-os__simulator_screenshot"
    );
    assert.equal(lines[2].images, undefined);
  });

  test("names the tool and builds the address", async () => {
    const { toolLabel, toolImageUrl, thumbAspect } =
      await import("../../lib/tool-images");
    assert.equal(
      toolLabel("mcp__agent-os__simulator_screenshot"),
      "simulator screenshot"
    );
    assert.equal(toolLabel("Read"), "Read");
    assert.equal(
      toolImageUrl("s-1", { entry: E_SHOT, tool: "toolu_x", n: 2, bytes: 1 }),
      `/api/sessions/s-1/tool-image?entry=${E_SHOT}&tool=toolu_x&n=2`
    );
    assert.equal(thumbAspect({}), 4 / 3);
    assert.equal(thumbAspect({ w: 100, h: 1000 }), 0.5);
    assert.equal(thumbAspect({ w: 3000, h: 100 }), 2);
  });
});
