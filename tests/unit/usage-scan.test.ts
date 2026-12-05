import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  parseUsageLine,
  scanPass,
  type FileState,
  type HourRow,
  type ScanStore,
} from "../../lib/usage/scan";
import { costOf, priceKey, PRICES } from "../../lib/usage/prices";

const FIXTURES = path.join(__dirname, "..", "fixtures", "usage", "projects");
const NOW = Date.parse("2026-12-05T12:00:00.000Z");
const A = "0b9e6a52-1111-4aaa-8bbb-000000000001";
const B = "0b9e6a52-2222-4aaa-8bbb-000000000002";
const tmpRoots: string[] = [];

after(() => {
  for (const dir of tmpRoots) fs.rmSync(dir, { recursive: true, force: true });
});

/** A copy of the fixtures, every file written at `NOW` */
function copyFixtures(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-usage-scan-"));
  tmpRoots.push(root);
  fs.cpSync(FIXTURES, root, { recursive: true });
  touchAll(root, NOW);
  return root;
}

function touchAll(dir: string, at: number) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) touchAll(full, at);
    else fs.utimesSync(full, at / 1000, at / 1000);
  }
}

/** The store as a map, adding rows as the SQL upsert does */
function memoryStore() {
  const files = new Map<string, FileState>();
  const rows = new Map<string, HourRow>();
  const store: ScanStore & { rows: () => HourRow[]; fileMap: typeof files } = {
    files: () =>
      new Map(
        [...files].map(([k, v]) => [k, { ...structuredClone(v), recent: [] }])
      ),
    recent: (p) => structuredClone(files.get(p)?.recent ?? []),
    commit(add, changed, gone) {
      for (const r of add) {
        const id = [r.hour, r.cwd, r.model, r.chat].join("|");
        const have = rows.get(id);
        if (!have) rows.set(id, { ...r });
        else
          for (const k of [
            "input",
            "output",
            "cacheRead",
            "cacheWrite",
            "cacheWrite1h",
            "messages",
          ] as const)
            have[k] += r[k];
      }
      for (const f of changed) files.set(f.path, structuredClone(f));
      for (const p of gone) files.delete(p);
    },
    rows: () => [...rows.values()],
    fileMap: files,
  };
  return store;
}

const sum = (rows: HourRow[], k: keyof HourRow) =>
  rows.reduce((n, r) => n + (r[k] as number), 0);
const tokens = (rows: HourRow[]) =>
  sum(rows, "input") +
  sum(rows, "output") +
  sum(rows, "cacheRead") +
  sum(rows, "cacheWrite");

test("parseUsageLine reads only the counts, model, time, folder and chat", () => {
  const line = JSON.stringify({
    type: "assistant",
    timestamp: "2026-12-01T10:00:05.000Z",
    sessionId: A,
    cwd: "/work/harbor",
    message: {
      id: "msg_1",
      model: "claude-opus-5-5",
      content: [{ type: "text", text: "never kept" }],
      usage: {
        input_tokens: 3,
        output_tokens: 4,
        cache_read_input_tokens: 5,
        cache_creation_input_tokens: 6,
        cache_creation: { ephemeral_1h_input_tokens: 9 },
      },
    },
  });
  const entry = parseUsageLine(line, { chat: "f", cwd: "unknown" });
  assert.deepEqual(entry, {
    at: Date.parse("2026-12-01T10:00:05.000Z"),
    cwd: "/work/harbor",
    model: "claude-opus-5-5",
    chat: A,
    key: "msg_1",
    input: 3,
    output: 4,
    cacheRead: 5,
    cacheWrite: 6,
    // never more than the writes it is part of
    cacheWrite1h: 6,
  });
  assert.ok(!JSON.stringify(entry).includes("never kept"));
});

test("parseUsageLine skips what isn't an assistant message with counts", () => {
  const fb = { chat: "f", cwd: "unknown" };
  assert.equal(parseUsageLine("{not json", fb), null);
  assert.equal(parseUsageLine("[]", fb), null);
  assert.equal(parseUsageLine("null", fb), null);
  const base = {
    type: "assistant",
    timestamp: "2026-12-01T10:00:00Z",
    message: { model: "claude-opus-5-5", usage: { input_tokens: 1 } },
  };
  assert.ok(parseUsageLine(JSON.stringify(base), fb));
  assert.equal(
    parseUsageLine(JSON.stringify({ ...base, type: "user" }), fb),
    null
  );
  assert.equal(
    parseUsageLine(
      JSON.stringify({
        ...base,
        message: { model: "<synthetic>", usage: { input_tokens: 1 } },
      }),
      fb
    ),
    null
  );
  assert.equal(
    parseUsageLine(
      JSON.stringify({
        ...base,
        message: { model: "claude-opus-5-5", usage: { input_tokens: 0 } },
      }),
      fb
    ),
    null
  );
  assert.equal(
    parseUsageLine(JSON.stringify({ ...base, timestamp: "soon" }), fb),
    null
  );
  assert.equal(
    parseUsageLine(
      JSON.stringify({
        ...base,
        message: { model: "claude-opus-5-5", usage: { input_tokens: -5 } },
      }),
      fb
    ),
    null
  );
  // No chat id or folder on the line: the file's name and "unknown"
  const bare = parseUsageLine(JSON.stringify(base), fb)!;
  assert.equal(bare.chat, "f");
  assert.equal(bare.cwd, "unknown");
  // A relative folder isn't taken
  const rel = parseUsageLine(JSON.stringify({ ...base, cwd: "work" }), fb)!;
  assert.equal(rel.cwd, "unknown");
});

test("a pass sums each hour, counts a message written twice once, and skips bad lines", async () => {
  const root = copyFixtures();
  const store = memoryStore();
  const pass = await scanPass({ root, store, now: NOW });
  assert.equal(pass.files, 3);
  assert.equal(pass.read, 3);
  assert.equal(pass.more, false);
  const rows = store.rows();
  assert.equal(tokens(rows), 7824);
  assert.equal(sum(rows, "messages"), 6);
  assert.deepEqual(new Set(rows.map((r) => r.chat)), new Set([A, B]));

  const first = rows.find(
    (r) => r.model === "claude-opus-5-5" && r.cwd === "/work/harbor"
  )!;
  assert.equal(first.hour, Date.parse("2026-12-01T10:00:00.000Z"));
  // The second line of msg_a1 added only the output that grew
  assert.equal(first.output, 50);
  assert.equal(first.input, 100);
  assert.equal(first.cacheWrite1h, 500);
  assert.equal(first.messages, 1);

  // The sub-agent's file counts toward its chat, by the line's sessionId
  const sub = rows.find((r) => r.model === "claude-haiku-5-5")!;
  assert.equal(sub.chat, A);
  // Same hour, folder and chat as msg_a1 but another model: its own row
  assert.equal(sub.hour, first.hour);

  // Nothing of what the chats said is in the rows or the file state
  const kept = JSON.stringify({ rows, files: [...store.fileMap.values()] });
  assert.ok(!kept.includes("SECRET-PHRASE"));
  assert.ok(!kept.includes("Synthetic"));
});

test("a second pass reads only what was added, and a half-written line waits", async () => {
  const root = copyFixtures();
  const store = memoryStore();
  await scanPass({ root, store, now: NOW });
  const again = await scanPass({ root, store, now: NOW });
  assert.equal(again.read, 0);
  assert.equal(again.bytes, 0);

  const file = path.join(root, "-work-sandbox", `${B}.jsonl`);
  const line = JSON.stringify({
    type: "assistant",
    timestamp: "2026-12-05T11:00:00.000Z",
    sessionId: B,
    cwd: "/work/sandbox",
    message: {
      id: "msg_b3",
      model: "claude-sonnet-4-6",
      usage: { input_tokens: 7, output_tokens: 3 },
    },
  });
  const half = line.slice(0, 40);
  fs.appendFileSync(file, half);
  const partial = await scanPass({ root, store, now: NOW });
  assert.equal(partial.read, 1);
  assert.equal(partial.messages, 0);
  assert.equal(tokens(store.rows()), 7824);

  fs.appendFileSync(file, line.slice(40) + "\n");
  const rest = await scanPass({ root, store, now: NOW });
  assert.equal(rest.read, 1);
  // From the start of the half line, not the file's start
  assert.equal(rest.bytes, line.length + 1);
  assert.equal(rest.messages, 1);
  assert.equal(tokens(store.rows()), 7834);
});

test("a small budget spreads the reading over passes with the same totals", async () => {
  const root = copyFixtures();
  const store = memoryStore();
  let passes = 0;
  let more = true;
  while (more && passes < 50) {
    const p = await scanPass({ root, store, now: NOW, budgetBytes: 300 });
    more = p.more;
    passes += 1;
  }
  assert.ok(passes > 2, `took ${passes} passes`);
  assert.equal(more, false);
  assert.equal(tokens(store.rows()), 7824);
  assert.equal(sum(store.rows(), "messages"), 6);
});

test("old files are noted without being read; a shorter file isn't counted twice; gone files are forgotten", async () => {
  const root = copyFixtures();
  const old = path.join(root, "-work-sandbox", `${B}.jsonl`);
  const longAgo = NOW - 200 * 24 * 3600_000;
  fs.utimesSync(old, longAgo / 1000, longAgo / 1000);
  const store = memoryStore();
  const pass = await scanPass({ root, store, now: NOW });
  assert.equal(pass.read, 2);
  assert.ok(!store.rows().some((r) => r.chat === B));
  assert.equal(store.fileMap.get(old)?.offset, fs.statSync(old).size);

  const main = path.join(root, "-work-harbor", `${A}.jsonl`);
  const before = tokens(store.rows());
  fs.writeFileSync(main, "");
  fs.utimesSync(main, NOW / 1000, NOW / 1000);
  await scanPass({ root, store, now: NOW });
  assert.equal(tokens(store.rows()), before);
  assert.equal(store.fileMap.get(main)?.offset, 0);

  fs.rmSync(old);
  await scanPass({ root, store, now: NOW });
  assert.equal(store.fileMap.has(old), false);
});

test("lines older than what is kept are left out; a missing root is no files", async () => {
  const root = copyFixtures();
  const store = memoryStore();
  await scanPass({ root, store, now: NOW, keepMs: 2 * 24 * 3600_000 });
  // Only the 4 Dec chat is within two days of 5 Dec noon
  assert.deepEqual(new Set(store.rows().map((r) => r.chat)), new Set([B]));
  const none = await scanPass({
    root: path.join(root, "nothing-here"),
    store: memoryStore(),
    now: NOW,
  });
  assert.deepEqual(none, {
    files: 0,
    read: 0,
    bytes: 0,
    messages: 0,
    more: false,
  });
});

test("prices: ids with a context suffix or a date find their price, unknown ones none", () => {
  assert.equal(priceKey("claude-opus-5-5[1m]"), "claude-opus-5-5");
  assert.equal(priceKey("Claude-Sonnet-5-5-20261001"), "claude-sonnet-5-5");
  assert.equal(priceKey("claude-future-9"), null);
  assert.equal(priceKey("<synthetic>"), null);
  assert.equal(
    costOf("claude-future-9", {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      cacheWrite1h: 0,
    }),
    null
  );
  // 1M of each at Opus 5.5: 4 + 20 + 0.20 + 5 (5-minute writes)
  const c = costOf("claude-opus-5-5", {
    input: 1e6,
    output: 1e6,
    cacheRead: 1e6,
    cacheWrite: 1e6,
    cacheWrite1h: 0,
  })!;
  assert.ok(Math.abs(c - 29.2) < 1e-9);
  // 1-hour writes at twice the input rate
  const h = costOf("claude-opus-5-5", {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 1e6,
    cacheWrite1h: 1e6,
  })!;
  assert.ok(Math.abs(h - 8) < 1e-9);
  for (const [model, p] of Object.entries(PRICES)) {
    assert.ok(p.input > 0 && p.output > p.input, model);
    assert.ok(p.cacheRead < p.input && p.cacheWrite > p.input, model);
  }
});
