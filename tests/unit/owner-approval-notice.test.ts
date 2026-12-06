/**
 * Phone approval's notice to the owner's phone (lib/owner-approval/notice.ts):
 * one title-only ntfy message per challenge, a tap opening the iOS app's
 * Approve sheet, at most one every 5 s, and only with its switch on. ntfy
 * is a fake fetch here: nothing leaves the machine.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// push.json lives in the AgentOS folder: a fresh one for this file
const home = fs.mkdtempSync(path.join(os.tmpdir(), "agentos-notice-"));
process.env.AGENT_OS_HOME = home;

const ID = "00112233445566778899aabbccddeeff";
const OTHER = "ffeeddccbbaa99887766554433221100";

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: string;
}

/** ntfy on (a fake server), Apple off; returns what was "sent" */
async function withFakeNtfy(
  fn: () => Promise<void>,
  setup: (config: {
    events: { approval: boolean };
    titleOnly: boolean;
  }) => void = () => {}
): Promise<Sent[]> {
  const { readPushConfig, writePushConfig } =
    await import("../../lib/push/config");
  const config = readPushConfig();
  config.ntfy = {
    enabled: true,
    server: "https://ntfy.test",
    topic: "t",
    token: "",
  };
  config.apns.enabled = false;
  config.events.approval = true;
  config.titleOnly = false;
  setup(config);
  writePushConfig(config);
  const sent: Sent[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    assert.ok(String(url).startsWith("https://ntfy.test/"), String(url));
    sent.push({
      url: String(url),
      headers: init.headers as Record<string, string>,
      body: String(init.body),
    });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = realFetch;
  }
  return sent;
}

test("one notice: the title, no details, a tap opens the Approve sheet", async () => {
  const { noticeChallenge, resetNoticeGap, NOTICE_TITLE } =
    await import("../../lib/owner-approval/notice");
  const { TITLE_ONLY_BODY } = await import("../../lib/push/send");
  resetNoticeGap();
  let report: unknown;
  const sent = await withFakeNtfy(async () => {
    report = await noticeChallenge(ID, 1_000_000);
  });
  assert.deepEqual(report, { ntfy: "sent" });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].headers.Title, NOTICE_TITLE);
  assert.equal(NOTICE_TITLE, "AgentOS needs your approval");
  assert.equal(sent[0].body, TITLE_ONLY_BODY);
  assert.equal(sent[0].headers.Click, `agentos://approve?id=${ID}`);
  assert.equal(sent[0].headers.Actions, undefined);
  assert.equal(sent[0].headers.Priority, "high");
});

test("at most one notice every 5 s", async () => {
  const { noticeChallenge, resetNoticeGap } =
    await import("../../lib/owner-approval/notice");
  resetNoticeGap();
  const results: unknown[] = [];
  const sent = await withFakeNtfy(async () => {
    results.push(await noticeChallenge(ID, 2_000_000));
    results.push(await noticeChallenge(OTHER, 2_004_999));
    results.push(await noticeChallenge(OTHER, 2_005_000));
  });
  assert.equal(sent.length, 2);
  assert.equal(results[1], null);
  assert.equal(sent[1].headers.Click, `agentos://approve?id=${OTHER}`);
});

test("its switch off, or not a challenge id: nothing is sent", async () => {
  const { noticeChallenge, resetNoticeGap } =
    await import("../../lib/owner-approval/notice");
  resetNoticeGap();
  const off = await withFakeNtfy(
    async () => {
      assert.equal(await noticeChallenge(ID, 3_000_000), null);
    },
    (config) => {
      config.events.approval = false;
    }
  );
  assert.equal(off.length, 0);
  resetNoticeGap();
  const bad = await withFakeNtfy(async () => {
    assert.equal(await noticeChallenge("not-an-id", 4_000_000), null);
    assert.equal(await noticeChallenge(`${ID}?x=1`, 4_100_000), null);
  });
  assert.equal(bad.length, 0);
});

test("Title only on: still the same title and fixed line", async () => {
  const { noticeChallenge, resetNoticeGap, NOTICE_TITLE } =
    await import("../../lib/owner-approval/notice");
  const { TITLE_ONLY_BODY } = await import("../../lib/push/send");
  resetNoticeGap();
  const sent = await withFakeNtfy(
    async () => {
      await noticeChallenge(ID, 5_000_000);
    },
    (config) => {
      config.titleOnly = true;
    }
  );
  assert.equal(sent.length, 1);
  assert.equal(sent[0].headers.Title, NOTICE_TITLE);
  assert.equal(sent[0].body, TITLE_ONLY_BODY);
});

test("a push.json from before the switch reads it as on", async () => {
  const { readPushConfig } = await import("../../lib/push/config");
  // A push.json written before this switch existed reads it as on
  const file = path.join(home, "push.json");
  const stored = JSON.parse(fs.readFileSync(file, "utf8"));
  delete stored.events.approval;
  fs.writeFileSync(file, JSON.stringify(stored));
  assert.equal(readPushConfig().events.approval, true);
});
