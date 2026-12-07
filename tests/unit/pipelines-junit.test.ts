/**
 * Test reports instead of logs (lib/pipelines/junit.ts, junit-find.ts):
 * JUnit XML from the usual tools read into counts, failures with their
 * messages and durations; hostile XML (entity expansion, external
 * entities, a huge file, endless tags) refused or cut short without
 * expanding anything; the files found in a run's copy only (no links out,
 * nothing older than the step, nothing too big); and the summary as
 * another machine says it, checked again.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  REPORT_FILE_MAX,
  TESTS_READ_MAX,
  cleanTestSummary,
  decodeText,
  failedTestsLine,
  parseTests,
  patternTest,
  readJunit,
  summarize,
  testCounts,
} from "../../lib/pipelines/junit";
import { findReports, readReports } from "../../lib/pipelines/junit-find";

const JEST = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="jest tests" tests="4" failures="1" time="1.5">
  <testsuite name="login" tests="4" failures="1" skipped="1" time="1.5">
    <testcase classname="login keeps the name" name="login keeps the name" time="0.25"/>
    <testcase classname="login" name="rejects a bad password" time="0.75">
      <failure message="expected 401 &amp; got 200">Error: expected 401 &amp; got 200
    at Object.&lt;anonymous&gt; (login.test.ts:12:5)</failure>
    </testcase>
    <testcase classname="login" name="slow path" time="0.5"/>
    <testcase classname="login" name="todo" time="0">
      <skipped/>
    </testcase>
  </testsuite>
</testsuites>`;

test("a jest report: counts, the failure with its message, durations", () => {
  const r = readJunit(JEST);
  assert.ok(r.ok);
  const t = summarize([{ path: "junit.xml", read: r }])!;
  assert.equal(t.passed, 2);
  assert.equal(t.failed, 1);
  assert.equal(t.skipped, 1);
  assert.equal(t.ms, 1500);
  assert.equal(t.failures.length, 1);
  assert.equal(t.failures[0].name, "rejects a bad password");
  assert.equal(t.failures[0].message, "expected 401 & got 200");
  assert.equal(t.failures[0].ms, 750);
  // The slowest of the passing ones first
  assert.deepEqual(
    t.slowest.map((c) => c.name),
    ["slow path", "login keeps the name"]
  );
  assert.deepEqual(t.files, ["junit.xml"]);
  assert.equal(testCounts(t), "2 passed, 1 failed, 1 skipped");
  assert.equal(failedTestsLine(t), "1 test failed: rejects a bad password");
});

test("a failure's body when it has no message, CDATA and errors too", () => {
  const xml = `<testsuite name="S">
    <testcase name="a"><error><![CDATA[Boom <b>raw</b>]]></error></testcase>
    <testcase name="b"><failure>  line one
      line two </failure></testcase>
    <testcase name="c"/><testcase name="d"/><testcase name="e"/>
  </testsuite>`;
  const t = summarize([{ path: "r.xml", read: readJunit(xml) }])!;
  assert.equal(t.failed, 2);
  assert.equal(t.failures[0].message, "Boom <b>raw</b>");
  assert.equal(t.failures[1].message, "line one line two");
  assert.equal(t.failures[0].suite, "S");
  t.failed = 5;
  assert.equal(failedTestsLine(t), "5 tests failed: a, b and 3 more");
  assert.equal(failedTestsLine({ ...t, failed: 0 }), null);
});

test("hostile XML: no DTD, no entity is ever expanded", () => {
  const billion = `<?xml version="1.0"?>
<!DOCTYPE lolz [
 <!ENTITY lol "lol">
 <!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">
 <!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">
]>
<testsuite><testcase name="&lol3;"/></testsuite>`;
  assert.deepEqual(readJunit(billion), { ok: false, why: "doctype" });
  const external = `<?xml version="1.0"?>
<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>
<testsuite><testcase name="&xxe;"/></testsuite>`;
  assert.deepEqual(readJunit(external), { ok: false, why: "doctype" });
  // In lower case, or any other declaration
  assert.equal(
    (readJunit(`<!doctype x><testsuite/>`) as { why: string }).why,
    "doctype"
  );
  assert.equal(
    (readJunit(`<testsuite><!ELEMENT x ANY></testsuite>`) as { why: string })
      .why,
    "doctype"
  );
  // An entity used without a declaration is left as its text
  const used = readJunit(
    `<testsuite><testcase name="&xxe; &lt;ok&gt;"/></testsuite>`
  );
  assert.ok(used.ok);
  assert.equal(used.cases[0].name, "&xxe; <ok>");
  assert.equal(decodeText("&#65;&#x42;&amp;&nope;&#0;"), "AB&&nope;");
});

test("a huge file, endless tags or tests: refused or cut short", () => {
  const huge = `<testsuite>${"<testcase name='x'/>".repeat(
    Math.ceil(REPORT_FILE_MAX / 18) + 10
  )}</testsuite>`;
  assert.deepEqual(readJunit(huge), { ok: false, why: "too_big" });
  // Many tests, under the size: read up to the most, and said so
  const many = `<testsuite>${"<testcase name='t'/>".repeat(
    TESTS_READ_MAX + 50
  )}</testsuite>`;
  const r = readJunit(many);
  assert.ok(r.ok);
  assert.equal(r.cases.length, TESTS_READ_MAX);
  assert.equal(r.partial, true);
  const t = summarize([{ path: "a.xml", read: r }])!;
  assert.equal(t.partial, true);
  // Not JUnit at all, or broken
  assert.deepEqual(readJunit("<html><body/></html>"), {
    ok: false,
    why: "not_junit",
  });
  assert.deepEqual(readJunit("<testsuite><testcase name='x'"), {
    ok: false,
    why: "broken",
  });
  assert.deepEqual(readJunit("<testsuite><!-- never ends"), {
    ok: false,
    why: "broken",
  });
  // A long message is cut
  const long = readJunit(
    `<testsuite><testcase name="a"><failure message="${"m".repeat(5000)}"/></testcase></testsuite>`
  );
  assert.ok(long.ok);
  assert.ok((long.cases[0].message ?? "").length <= 500);
  // No reports read: no summary
  assert.equal(summarize([]), null);
  assert.equal(
    summarize([{ path: "a.xml", read: { ok: false, why: "doctype" } }]),
    null
  );
});

test("patterns: ** for any folders, * within one", () => {
  const p = patternTest("test-results/**/*.xml");
  assert.ok(p("test-results/a.xml"));
  assert.ok(p("test-results/unit/deep/a.xml"));
  assert.ok(!p("other/test-results/a.xml"));
  const j = patternTest("**/junit*.xml");
  assert.ok(j("junit.xml"));
  assert.ok(j("packages/web/junit-web.xml"));
  assert.ok(!j("packages/web/report.xml"));
});

test("finding reports in a run's copy: inside it only, new, not too big", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-junit-"));
  const put = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  put("junit.xml", JEST);
  put(
    "test-results/unit/one.xml",
    `<testsuite><testcase name="u"/></testsuite>`
  );
  put("node_modules/pkg/junit.xml", JEST);
  put("old/junit-old.xml", JEST);
  const past = new Date(Date.now() - 3_600_000);
  fs.utimesSync(path.join(root, "old/junit-old.xml"), past, past);
  // A link out of the copy is never followed
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-junit-out-"));
  fs.writeFileSync(path.join(outside, "junit-secret.xml"), JEST);
  fs.symlinkSync(
    path.join(outside, "junit-secret.xml"),
    path.join(root, "junit-link.xml")
  );
  fs.symlinkSync(outside, path.join(root, "linked"));
  const since = Date.now() - 60_000;
  const found = await findReports(
    root,
    ["**/junit*.xml", "test-results/**/*.xml"],
    since
  );
  assert.deepEqual(found.sort(), ["junit.xml", "test-results/unit/one.xml"]);
  const t = (await readReports(root, null, since))!;
  assert.equal(t.passed, 3);
  assert.equal(t.failed, 1);
  assert.deepEqual(t.files.sort(), ["junit.xml", "test-results/unit/one.xml"]);
  // Named by the step
  const named = (await readReports(root, "test-results/**/*.xml", since))!;
  assert.equal(named.passed, 1);
  assert.deepEqual(named.files, ["test-results/unit/one.xml"]);
  // A file past the size is skipped, never read
  put("big/junit-big.xml", "x".repeat(REPORT_FILE_MAX + 1));
  const big = await readReports(root, "big/*.xml", since);
  assert.equal(big, null);
  // None there
  assert.equal(await readReports(root, "nothing/*.xml", since), null);
});

test("a summary as a machine says it is checked again", () => {
  const t = summarize([{ path: "junit.xml", read: readJunit(JEST) }])!;
  assert.deepEqual(cleanTestSummary(JSON.parse(JSON.stringify(t))), t);
  assert.deepEqual(parseTests(JSON.stringify(t)), t);
  assert.equal(parseTests("none"), null);
  assert.equal(parseTests(null), null);
  assert.equal(cleanTestSummary({ passed: -1, failed: 0, skipped: 0 }), null);
  assert.equal(cleanTestSummary([1, 2]), null);
  const odd = cleanTestSummary({
    passed: 1,
    failed: 1,
    skipped: 0,
    ms: 5,
    failures: [{ name: "x\u0007y", message: "m".repeat(9000) }, { nope: 1 }],
    slowest: "no",
    files: ["a.xml", 7],
    partial: "yes",
  })!;
  assert.equal(odd.failures.length, 1);
  assert.equal(odd.failures[0].name, "xy");
  assert.ok((odd.failures[0].message ?? "").length <= 500);
  assert.deepEqual(odd.slowest, []);
  assert.deepEqual(odd.files, ["a.xml"]);
  assert.equal(odd.partial, false);
});
