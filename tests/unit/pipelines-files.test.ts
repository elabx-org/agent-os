/**
 * Pipeline files in a code folder (lib/pipelines/files.ts): links out of
 * the folder are never followed, odd files are refused, the home folder and
 * AgentOS's own are refused, and a write is all or nothing.
 */

import test, { before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "agentos-plfiles-"))
);
process.env.HOME = path.join(tmp, "home");
process.env.AGENT_OS_HOME = path.join(tmp, "home", ".agent-os");
fs.mkdirSync(process.env.AGENT_OS_HOME, { recursive: true });

let files: typeof import("../../lib/pipelines/files");
let FILE_MAX = 0;
let R: typeof import("../../lib/pipelines/types").PIPELINE_REFUSALS;
before(async () => {
  files = await import("../../lib/pipelines/files");
  const types = await import("../../lib/pipelines/types");
  FILE_MAX = types.FILE_MAX;
  R = types.PIPELINE_REFUSALS;
});

let n = 0;
function project(): { root: string; dir: string } {
  const root = path.join(tmp, `p${n++}`);
  fs.mkdirSync(root, { recursive: true });
  return { root, dir: path.join(root, ".agent-os", "pipelines") };
}
const put = (dir: string, name: string, text: string) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), text);
};
const text = '{"version":1,"name":"A","steps":[{"name":"B","run":"x"}]}\n';

test("files are listed by name, read with their hash", () => {
  const { root, dir } = project();
  assert.deepEqual(files.listFiles(root), {
    folder: "ok",
    files: [],
    more: false,
    slugs: [],
  });
  put(dir, "b.json", text);
  put(dir, "a.json", "not json");
  // Names that aren't a slug are passed over
  put(dir, "Upper.json", text);
  put(dir, "x.yaml", text);
  put(dir, ".hidden.json", text);
  put(dir, "-a.json", text);
  const list = files.listFiles(root);
  assert.deepEqual(
    list.files.map((f) => f.slug),
    ["a", "b"]
  );
  const b = list.files[1];
  assert.equal(b.text, text);
  assert.equal(b.hash, files.sha256Hex(text));
  assert.equal(b.size, Buffer.byteLength(text));
  assert.equal(b.error, null);
  assert.equal(files.readOne(root, "b").file?.hash, b.hash);
  assert.equal(files.readOne(root, "nope").file, null);
  // A slug with path pieces is never a file
  assert.equal(files.readOne(root, "../b").file, null);
  assert.equal(files.readOne(root, "b.json").file, null);
});

test(".agent-os or pipelines as a link: nothing is read", () => {
  const outside = project();
  put(outside.dir, "a.json", text);
  const one = project();
  fs.symlinkSync(
    path.join(outside.root, ".agent-os"),
    path.join(one.root, ".agent-os")
  );
  assert.deepEqual(files.listFiles(one.root).files, []);
  assert.equal(files.readOne(one.root, "a").file, null);
  assert.ok(
    "refused" in files.writeOne(one.root, "c", text, { baseHash: null })
  );
  assert.equal(fs.existsSync(path.join(outside.dir, "c.json")), false);
  const two = project();
  fs.mkdirSync(path.join(two.root, ".agent-os"));
  fs.symlinkSync(outside.dir, two.dir);
  assert.deepEqual(files.listFiles(two.root).files, []);
  assert.ok(
    "refused" in files.writeOne(two.root, "c", text, { baseHash: null })
  );
  assert.equal(fs.existsSync(path.join(outside.dir, "c.json")), false);
});

test("a file that is a link, a pipe or too large can't be read", () => {
  const { root, dir } = project();
  fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync("/etc/hosts", path.join(dir, "hosts.json"));
  execFileSync("mkfifo", [path.join(dir, "pipe.json")]);
  fs.mkdirSync(path.join(dir, "folder.json"));
  put(dir, "big.json", "x".repeat(FILE_MAX + 1));
  put(dir, "edge.json", "x".repeat(FILE_MAX));
  put(
    dir,
    "bad-utf.json",
    Buffer.from([0x7b, 0xff, 0xfe, 0x7d]).toString("latin1")
  );
  fs.writeFileSync(
    path.join(dir, "bad-utf.json"),
    Buffer.from([0x7b, 0xff, 0x7d])
  );
  const t = Date.now();
  const list = files.listFiles(root);
  // A pipe is never waited on
  assert.ok(Date.now() - t < 2000);
  const by = Object.fromEntries(list.files.map((f) => [f.slug, f]));
  assert.equal(by.hosts.error, R.unreadable);
  assert.equal(by.hosts.text, null);
  assert.equal(by.pipe.error, R.unreadable);
  assert.equal(by.folder.error, R.unreadable);
  assert.equal(by.big.error, R.too_big);
  assert.equal(by.big.text, null);
  assert.equal(by.edge.error, null);
  assert.equal(by["bad-utf"].error, R.unreadable);
  assert.ok(by["bad-utf"].hash);
});

test("more than 20 files: the first 20, and more", () => {
  const { root, dir } = project();
  for (let i = 0; i < 25; i++)
    put(dir, `p${String(i).padStart(2, "0")}.json`, text);
  const list = files.listFiles(root);
  assert.equal(list.files.length, 20);
  assert.equal(list.more, true);
  assert.equal(list.files[0].slug, "p00");
  assert.equal(list.slugs.length, 25);
});

test("the home folder, /, and folders that are or hold AgentOS's own are refused", () => {
  assert.equal(files.pipelineFolderCheck(process.env.HOME).state, "refused");
  assert.equal(files.pipelineFolderCheck("/").state, "refused");
  assert.equal(
    files.pipelineFolderCheck(process.env.AGENT_OS_HOME).state,
    "refused"
  );
  assert.equal(
    files.pipelineFolderCheck(path.join(process.env.AGENT_OS_HOME!, ".."))
      .state,
    "refused"
  );
  const insideAos = path.join(process.env.AGENT_OS_HOME!, "proj");
  fs.mkdirSync(insideAos, { recursive: true });
  assert.equal(files.pipelineFolderCheck(insideAos).state, "refused");
  // A folder whose .agent-os is a link to AgentOS's own
  const { root } = project();
  fs.symlinkSync(process.env.AGENT_OS_HOME!, path.join(root, ".agent-os"));
  assert.equal(files.pipelineFolderCheck(root).state, "refused");
  assert.equal(files.listFiles(root).folder, "refused");
  assert.equal(
    files.pipelineFolderCheck(path.join(tmp, "gone")).state,
    "missing"
  );
  assert.equal(files.pipelineFolderCheck(null).state, "missing");
  assert.ok(
    "refused" in files.writeOne(process.env.HOME, "a", text, { baseHash: null })
  );
  assert.equal(
    fs.existsSync(path.join(process.env.HOME!, ".agent-os", "pipelines")),
    false
  );
});

test("a write makes the folders, and is refused on a conflict", () => {
  const { root, dir } = project();
  const first = files.writeOne(root, "build", text, { baseHash: null });
  assert.deepEqual(first, { ok: true, hash: files.sha256Hex(text) });
  assert.equal(fs.readFileSync(path.join(dir, "build.json"), "utf8"), text);
  assert.equal(fs.statSync(path.join(dir, "build.json")).mode & 0o777, 0o644);
  // A new file by a name that is taken
  assert.deepEqual(files.writeOne(root, "build", text, { baseHash: null }), {
    ok: false,
    conflict: "taken",
  });
  // An edit of the version seen
  const next = text.replace('"A"', '"A2"');
  const edit = files.writeOne(root, "build", next, {
    baseHash: files.sha256Hex(text),
  });
  assert.ok(edit.ok);
  // An edit of a version no longer there
  assert.deepEqual(
    files.writeOne(root, "build", text, { baseHash: files.sha256Hex(text) }),
    { ok: false, conflict: "changed" }
  );
  assert.deepEqual(
    files.writeOne(root, "gone", text, { baseHash: files.sha256Hex(text) }),
    { ok: false, conflict: "changed" }
  );
  assert.equal(fs.readFileSync(path.join(dir, "build.json"), "utf8"), next);
  // A file there that is a link is replaced, never written through
  const victim = path.join(tmp, "victim.txt");
  fs.writeFileSync(victim, "keep me");
  fs.symlinkSync(victim, path.join(dir, "linked.json"));
  assert.deepEqual(files.writeOne(root, "linked", text, { baseHash: null }), {
    ok: false,
    conflict: "taken",
  });
  assert.equal(fs.readFileSync(victim, "utf8"), "keep me");
  // Too large, or a bad name
  assert.ok(
    "refused" in
      files.writeOne(root, "big", "x".repeat(FILE_MAX + 1), { baseHash: null })
  );
  assert.ok(
    "refused" in files.writeOne(root, "../x", text, { baseHash: null })
  );
  // No temporary file is left behind
  assert.deepEqual(
    fs.readdirSync(dir).filter((f) => f.endsWith(".tmp")),
    []
  );
});

test("a pipelines folder swapped for a link mid-write never gets a file outside", async () => {
  const { root, dir } = project();
  fs.mkdirSync(dir, { recursive: true });
  const outside = path.join(tmp, `outside${n++}`);
  fs.mkdirSync(outside);
  const real = path.join(root, ".agent-os", "pipelines-real");
  // Another process keeps swapping the folder and a link to `outside`
  const flipper = `
    const fs = require("fs");
    const [p, real, out, ms] = process.argv.slice(1);
    const end = Date.now() + Number(ms);
    while (Date.now() < end) {
      try { fs.renameSync(p, real); } catch {}
      try { fs.symlinkSync(out, p); } catch {}
      try { fs.unlinkSync(p); } catch {}
      try { fs.renameSync(real, p); } catch {}
    }`;
  const { spawn } = await import("node:child_process");
  const child = spawn(
    process.execPath,
    ["-e", flipper, dir, real, outside, "2500"],
    {
      stdio: "ignore",
    }
  );
  const text = `${JSON.stringify({ version: 1, name: "X", steps: [{ name: "S", run: "echo hi" }] })}\n`;
  let ok = 0;
  const end = Date.now() + 2000;
  for (let i = 0; Date.now() < end; i++) {
    if (files.writeOne(root, `p${i}`, text, { baseHash: null }).ok) ok++;
    if (i % 50 === 0) await new Promise((r) => setImmediate(r));
  }
  await new Promise((r) => child.on("exit", r));
  assert.deepEqual(fs.readdirSync(outside), [], "nothing landed outside");
  // Once the swapping stops, a write goes through as usual
  if (!fs.existsSync(dir) && fs.existsSync(real)) fs.renameSync(real, dir);
  if (fs.lstatSync(dir).isSymbolicLink()) fs.unlinkSync(dir);
  if (!fs.existsSync(dir) && fs.existsSync(real)) fs.renameSync(real, dir);
  assert.ok(files.writeOne(root, "after", text, { baseHash: null }).ok);
  ok++;
  // Every write that said ok is in the project, and no temp file is left
  const inside = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  const parked = fs.existsSync(real) ? fs.readdirSync(real) : [];
  assert.equal([...inside, ...parked].length, ok);
  assert.ok(![...inside, ...parked].some((f) => f.endsWith(".tmp")));
});
