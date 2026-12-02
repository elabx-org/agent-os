import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ensurePrivateDir,
  saveTempUpload,
  tempUploadDir,
  writePrivateFile,
} from "../../lib/private-files";

// Before lib/video loads (in its test): its folder is fixed from
// os.tmpdir() then
const tmp = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "agentos-private-"))
);
process.env.TMPDIR = tmp;
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const mode = (p: string) => fs.statSync(p).mode & 0o777;

let n = 0;
const fresh = () => path.join(tmp, `case-${n++}`);

test("temp uploads go in agent-os-screenshots under the temp folder", () => {
  assert.equal(tempUploadDir(), path.join(tmp, "agent-os-screenshots"));
});

test("a new folder is 0700, even with a loose umask", () => {
  const dir = fresh();
  const old = process.umask(0);
  try {
    ensurePrivateDir(dir);
  } finally {
    process.umask(old);
  }
  assert.equal(mode(dir), 0o700);
});

test("a folder an older AgentOS left open is closed; its files stay", () => {
  const dir = fresh();
  fs.mkdirSync(dir, { mode: 0o755 });
  fs.chmodSync(dir, 0o755);
  fs.writeFileSync(path.join(dir, "old.png"), "x");
  ensurePrivateDir(dir);
  assert.equal(mode(dir), 0o700);
  assert.equal(fs.readFileSync(path.join(dir, "old.png"), "utf8"), "x");
});

test("a link or a file where the folder should be is refused", () => {
  const target = fresh();
  fs.mkdirSync(target);
  const link = fresh();
  fs.symlinkSync(target, link);
  assert.throws(() => ensurePrivateDir(link), /not a folder/);
  const file = fresh();
  fs.writeFileSync(file, "");
  assert.throws(() => ensurePrivateDir(file), /not a folder/);
});

test("a private file is 0600 from the start and never overwrites", () => {
  const dir = fresh();
  ensurePrivateDir(dir);
  const file = path.join(dir, "a.png");
  const old = process.umask(0);
  try {
    writePrivateFile(file, Buffer.from("one"));
  } finally {
    process.umask(old);
  }
  assert.equal(mode(file), 0o600);
  assert.throws(() => writePrivateFile(file, "two"), { code: "EEXIST" });
  assert.equal(fs.readFileSync(file, "utf8"), "one");
});

test("saveTempUpload: 0700 folder, 0600 file, names its own", () => {
  const dir = fresh();
  const a = saveTempUpload(Buffer.from("png"), "My shot.png", "image/png", dir);
  const b = saveTempUpload(Buffer.from("png"), "My shot.png", "image/png", dir);
  const c = saveTempUpload(Buffer.from("t"), "notes", "text/plain", dir);
  assert.notEqual(a, b);
  assert.equal(path.dirname(a), dir);
  assert.match(path.basename(a), /^\d+-[0-9a-f]{8}-My_shot\.png$/);
  assert.match(path.basename(c), /-notes\.plain$/);
  assert.equal(mode(dir), 0o700);
  for (const f of [a, b, c]) assert.equal(mode(f), 0o600);
  assert.equal(fs.readFileSync(a, "utf8"), "png");
});

test("a recording's folders are 0700 and its upload 0600", async () => {
  const { appendChunk, cancel, createJob, jobDir, VIDEO_ROOT } =
    await import("../../lib/video");
  assert.equal(VIDEO_ROOT, path.join(tmp, "agent-os-screenshots", "video"));
  const data = Buffer.from("not really a video");
  const job = createJob("clip.mov", data.length);
  try {
    for (const dir of [path.dirname(VIDEO_ROOT), VIDEO_ROOT, jobDir(job.id)])
      assert.equal(mode(dir), 0o700, dir);
    appendChunk(job, 0, data);
    assert.equal(mode(path.join(jobDir(job.id), "source.mov")), 0o600);
  } finally {
    cancel(job);
  }
});
