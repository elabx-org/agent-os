import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ensurePrivateDir,
  fallbackUploadDir,
  isOwnDir,
  PrivateDirError,
  recentUploadImages,
  saveTempUpload,
  tempUploadDir,
  trustedUploadDirs,
  uploadDir,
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

const me = process.getuid!();
const someoneElse = me + 1;

/** Runs `fn` with its own temp folder and AgentOS folder */
async function withFolders<T>(
  fn: (temp: string, home: string) => T | Promise<T>
): Promise<T> {
  const base = fresh();
  const temp = path.join(base, "tmp");
  const home = path.join(base, "agent-os");
  fs.mkdirSync(temp, { recursive: true });
  const saved = { TMPDIR: process.env.TMPDIR, HOME: process.env.AGENT_OS_HOME };
  process.env.TMPDIR = temp;
  process.env.AGENT_OS_HOME = home;
  try {
    return await fn(temp, home);
  } finally {
    process.env.TMPDIR = saved.TMPDIR;
    if (saved.HOME === undefined) delete process.env.AGENT_OS_HOME;
    else process.env.AGENT_OS_HOME = saved.HOME;
  }
}

test("isOwnDir: only a real folder of this user's", () => {
  const dir = fresh();
  fs.mkdirSync(dir);
  const link = fresh();
  fs.symlinkSync(dir, link);
  assert.equal(isOwnDir(dir), true);
  assert.equal(isOwnDir(dir, someoneElse), false);
  assert.equal(isOwnDir(link), false);
  assert.equal(isOwnDir(fresh()), false);
});

test("another user's folder is refused, saying so plainly", () => {
  const dir = fresh();
  fs.mkdirSync(dir);
  assert.throws(
    () => ensurePrivateDir(dir, someoneElse),
    (error: Error) =>
      error instanceof PrivateDirError &&
      /belongs to another user on this machine/.test(error.message)
  );
});

test("uploads use the temp folder when it is ours", () =>
  withFolders(() => {
    assert.equal(uploadDir(), tempUploadDir());
    assert.deepEqual(trustedUploadDirs(), [tempUploadDir()]);
  }));

test("a temp folder taken by a link: uploads go to AgentOS's folder, private", () =>
  withFolders((temp) => {
    const planted = path.join(temp, "planted");
    fs.mkdirSync(planted, { mode: 0o777 });
    fs.symlinkSync(planted, tempUploadDir());
    const file = saveTempUpload(Buffer.from("png"), "a.png", "image/png");
    assert.equal(path.dirname(file), fallbackUploadDir());
    assert.equal(mode(fallbackUploadDir()), 0o700);
    assert.equal(mode(file), 0o600);
    assert.deepEqual(fs.readdirSync(planted), []);
    assert.deepEqual(trustedUploadDirs(), [fallbackUploadDir()]);
  }));

test("a temp folder of another user's: uploads go to AgentOS's folder", () =>
  withFolders(() => {
    // Made here, but this user is told it is someone else's
    fs.mkdirSync(tempUploadDir());
    fs.chmodSync(tempUploadDir(), 0o777);
    assert.equal(uploadDir(someoneElse), fallbackUploadDir());
    // Left as it is: not AgentOS's to change
    assert.equal(mode(tempUploadDir()), 0o777);
  }));

test("recent pictures skip a folder that isn't ours, and links in ours", () =>
  withFolders(async (temp) => {
    const planted = path.join(temp, "planted");
    fs.mkdirSync(planted);
    fs.writeFileSync(path.join(planted, "theirs.png"), "x");
    fs.symlinkSync(planted, tempUploadDir());
    const mine = saveTempUpload(Buffer.from("png"), "mine.png", "image/png");
    fs.symlinkSync(
      path.join(planted, "theirs.png"),
      path.join(fallbackUploadDir(), "link.png")
    );
    const images = await recentUploadImages(12);
    assert.deepEqual(
      images.map((i) => i.path),
      [mine]
    );
    // Another user's temp folder: none of its pictures are offered
    fs.unlinkSync(tempUploadDir());
    fs.mkdirSync(tempUploadDir());
    fs.writeFileSync(path.join(tempUploadDir(), "other.png"), "x");
    const asOther = await recentUploadImages(12, someoneElse);
    assert.deepEqual(asOther, []);
  }));
