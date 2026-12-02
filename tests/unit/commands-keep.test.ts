/**
 * The keep list and kept-file reports (lib/commands/keep.ts): paths inside
 * the code only, the machine's word checked against what was asked, and
 * the names a download gets.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  KEEP_ERRORS,
  KEEP_MS,
  cleanKeepList,
  cleanKeptReport,
  keepFromText,
  keptName,
  keptStateText,
  keptView,
  parseKeep,
  sizeText,
  whyText,
} from "../../lib/commands/keep";

const SHA = "a".repeat(64);

test("a keep list of paths inside the code", () => {
  assert.deepEqual(cleanKeepList(["build/Feather.app", "./out//x.txt"]), {
    ok: true,
    paths: ["build/Feather.app", "out/x.txt"],
  });
  assert.deepEqual(cleanKeepList(undefined), { ok: true, paths: [] });
  assert.deepEqual(cleanKeepList(["a", "a", "./a"]), {
    ok: true,
    paths: ["a"],
  });
  assert.deepEqual(keepFromText("build/App.app\n\n  TestResults.xcresult \n"), {
    ok: true,
    paths: ["build/App.app", "TestResults.xcresult"],
  });
});

test("paths that climb out, are absolute, odd or too many are refused", () => {
  const bad = [
    "../secret",
    "a/../../b",
    "a/..",
    "/etc/passwd",
    "~/.ssh/id_rsa",
    ".",
    "",
    "   ",
    "a\\b",
    "a\u0000b",
    "a\nb",
    "a‮b",
    "build/*.app",
    "x?",
    "{a,b}",
    "x".repeat(301),
  ];
  for (const p of bad) {
    const check = cleanKeepList([p]);
    assert.equal(check.ok, false, JSON.stringify(p));
    if (!check.ok)
      assert.equal(check.error, KEEP_ERRORS.path, JSON.stringify(p));
  }
  assert.deepEqual(cleanKeepList([".git/config"]), {
    ok: false,
    error: KEEP_ERRORS.git,
  });
  assert.deepEqual(cleanKeepList(["a/.git"]), {
    ok: false,
    error: KEEP_ERRORS.git,
  });
  assert.deepEqual(cleanKeepList(["1", "2", "3", "4", "5", "6"]), {
    ok: false,
    error: KEEP_ERRORS.count,
  });
  assert.equal(cleanKeepList("build").ok, false);
  assert.equal(cleanKeepList([42]).ok, false);
  assert.deepEqual(parseKeep('["../x"]'), []);
  assert.deepEqual(parseKeep("not json"), []);
  assert.deepEqual(parseKeep('["a"]'), ["a"]);
});

test("a download's name is the path's last part, made plain", () => {
  assert.equal(keptName("build/Feather.app", true), "Feather.app.tar.gz");
  assert.equal(keptName("out/report.txt", false), "report.txt");
  assert.equal(keptName('a/"evil";\r\nx.txt', false), "_evil____x.txt");
  assert.equal(keptName("a/.env", false), "_env");
  assert.equal(keptName("a/über.txt", false), "_ber.txt");
  assert.equal(keptName("a/日本", false, 3), "kept-3");
  assert.ok(keptName(`a/${"n".repeat(300)}`, true).length <= 120);
  assert.ok(keptName(`a/${"n".repeat(300)}`, true).endsWith(".tar.gz"));
});

test("a machine's report: only paths asked for, each once, numbers in bounds", () => {
  const asked = ["build/App.app", "out.txt", "missing.txt"];
  const r = cleanKeptReport(
    {
      state: "done",
      expiresAt: 1000,
      items: [
        {
          n: 0,
          path: "build/App.app",
          kind: "folder",
          size: 10,
          sha256: SHA,
          leftOut: 2,
        },
        {
          n: 1,
          path: "out.txt",
          kind: "file",
          size: 5,
          sha256: SHA,
          changed: true,
        },
        { path: "missing.txt", why: "missing" },
        // Not asked for: a machine can't add one
        { n: 2, path: "/etc/shadow", kind: "file", size: 1, sha256: SHA },
        // The same n twice, a bad hash, a bad why
        { n: 1, path: "out.txt", kind: "file", size: 5, sha256: SHA },
        { n: 3, path: "missing.txt", kind: "file", size: 5, sha256: "zz" },
        { path: "out.txt", why: "because" },
      ],
    },
    asked
  )!;
  assert.equal(r.items.length, 3);
  assert.deepEqual(r.items[0], {
    n: 0,
    path: "build/App.app",
    kind: "folder",
    size: 10,
    sha256: SHA,
    leftOut: 2,
  });
  assert.equal(r.expiresAt, 1000);
  assert.equal(cleanKeptReport({ state: "nope", items: [] }, asked), null);
  assert.equal(cleanKeptReport(null, asked), null);
  const big = cleanKeptReport(
    {
      state: "done",
      items: [
        { n: 0, path: "out.txt", kind: "file", size: 2 ** 41, sha256: SHA },
      ],
    },
    asked
  )!;
  assert.equal(big.items.length, 0);
  const n9 = cleanKeptReport(
    {
      state: "done",
      items: [{ n: 9, path: "out.txt", kind: "file", size: 1, sha256: SHA }],
    },
    asked
  )!;
  assert.equal(n9.items.length, 0);
});

test("the view: names from the hub, no hashes, expiry and the older machine", () => {
  const rec = {
    state: "done" as const,
    expiresAt: 5_000 + KEEP_MS,
    items: [
      {
        n: 0,
        path: "build/App.app",
        kind: "folder" as const,
        size: 10,
        sha256: SHA,
      },
      { path: "x", why: "link" as const },
    ],
  };
  const v = keptView(["build/App.app", "x"], rec, "Mac Studio", 5_000);
  assert.equal(v.state, "done");
  assert.equal(JSON.stringify(v).includes(SHA), false);
  assert.equal((v.items[0] as { name: string }).name, "App.app.tar.gz");
  assert.equal(
    keptView(["a"], rec, "Mac Studio", 5_000 + KEEP_MS).state,
    "expired"
  );
  assert.equal(keptView([], null, "M", 0).state, "none");
  assert.equal(keptView(["a"], null, "M", 0).state, "pending");
  const old = keptView(
    ["a"],
    { state: "unsupported", items: [], expiresAt: null },
    "Mac Studio",
    0
  );
  assert.match(keptStateText(old, false)!, /runs an older AgentOS/);
});

test("words", () => {
  assert.equal(sizeText(48_200_000), "48.2 MB");
  assert.equal(sizeText(1), "1 byte");
  assert.equal(sizeText(999), "999 bytes");
  assert.equal(sizeText(312_000), "312 KB");
  assert.match(
    whyText("machine_full", "Mac Studio"),
    /^Mac Studio already keeps/
  );
  assert.equal(
    whyText("link", "M"),
    "It is a link, and links aren't followed."
  );
});

test("a machine can't set the kept date past what this server would keep", () => {
  const now = Date.UTC(2026, 11, 2);
  const rep = cleanKeptReport(
    {
      state: "done",
      items: [
        { n: 0, path: "a.bin", kind: "file", size: 1, sha256: "a".repeat(64) },
      ],
      expiresAt: 1e300,
    },
    ["a.bin"],
    now
  )!;
  assert.ok(rep.expiresAt! <= now + KEEP_MS + 24 * 60 * 60 * 1000);
  assert.doesNotThrow(() => new Date(rep.expiresAt!).toISOString());
});
