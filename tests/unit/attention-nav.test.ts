import { test } from "node:test";
import assert from "node:assert/strict";
import {
  registerAttentionNav,
  runNav,
  type AttentionNav,
} from "../../lib/nav-actions";
import { placesStore } from "../../stores/places";
import { runningStore } from "../../stores/running";
import { mobileNavStore } from "../../stores/mobileNav";

const ACTIONS: AttentionNav[] = [
  "notes",
  "findInChat",
  "exportChat",
  "markRead",
  "markUnread",
  "snooze",
  "pin",
];

test("the owner's session actions reach the screen only under the new look", () => {
  const calls: AttentionNav[] = [];
  const stop = registerAttentionNav((a) => calls.push(a));
  try {
    runningStore.sessionId = "s1";
    placesStore.newLook = false;
    for (const a of ACTIONS) runNav(a);
    assert.deepEqual(calls, []);

    placesStore.newLook = true;
    runningStore.sessionId = null;
    runNav("notes");
    assert.deepEqual(calls, [], "no focused session, nothing to act on");

    runningStore.sessionId = "s1";
    for (const a of ACTIONS) runNav(a);
    assert.deepEqual(calls, ACTIONS);
  } finally {
    stop();
    placesStore.newLook = false;
    runningStore.sessionId = null;
  }
});

test("find in chat shows the chat first", () => {
  const stop = registerAttentionNav(() => {});
  try {
    placesStore.newLook = true;
    runningStore.sessionId = "s1";
    mobileNavStore.viewMode = "terminal";
    mobileNavStore.request = null;
    runNav("findInChat");
    const request = mobileNavStore.request as { mode: string } | null;
    assert.equal(request?.mode, "chat");
  } finally {
    stop();
    placesStore.newLook = false;
    runningStore.sessionId = null;
  }
});

test("after its cleanup, a handler is no longer called", () => {
  let n = 0;
  const stop = registerAttentionNav(() => n++);
  stop();
  placesStore.newLook = true;
  runningStore.sessionId = "s1";
  runNav("pin");
  placesStore.newLook = false;
  runningStore.sessionId = null;
  assert.equal(n, 0);
});
