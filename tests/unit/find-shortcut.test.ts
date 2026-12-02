import { test } from "node:test";
import assert from "node:assert/strict";
import { claimsFindInChat } from "../../hooks/useViewShortcuts";

const key = (over: Partial<KeyboardEvent> = {}) =>
  ({
    key: "f",
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    target: null,
    ...over,
  }) as KeyboardEvent;

const chat = { newLook: true, viewMode: "chat", chat: true, covered: false };

test("⌘F on a Mac and Ctrl+F elsewhere open Find in chat in a chat", () => {
  assert.equal(claimsFindInChat(key({ metaKey: true }), true, chat), true);
  assert.equal(claimsFindInChat(key({ ctrlKey: true }), false, chat), true);
  assert.equal(
    claimsFindInChat(key({ key: "F", ctrlKey: true }), false, chat),
    true
  );
});

test("the browser keeps its find everywhere else", () => {
  // The flag off, no marks, the terminal, Settings or a dialog over it
  assert.equal(
    claimsFindInChat(key({ metaKey: true }), true, { ...chat, newLook: false }),
    false
  );
  assert.equal(
    claimsFindInChat(key({ metaKey: true }), true, { ...chat, chat: false }),
    false
  );
  assert.equal(
    claimsFindInChat(key({ metaKey: true }), true, {
      ...chat,
      viewMode: "terminal",
    }),
    false
  );
  assert.equal(
    claimsFindInChat(key({ metaKey: true }), true, { ...chat, covered: true }),
    false
  );
  // Other modifiers, other keys, the wrong platform's key
  assert.equal(
    claimsFindInChat(key({ metaKey: true, shiftKey: true }), true, chat),
    false
  );
  assert.equal(
    claimsFindInChat(key({ metaKey: true, altKey: true }), true, chat),
    false
  );
  assert.equal(claimsFindInChat(key({ ctrlKey: true }), true, chat), false);
  assert.equal(claimsFindInChat(key({ metaKey: true }), false, chat), false);
  assert.equal(
    claimsFindInChat(key({ key: "g", metaKey: true }), true, chat),
    false
  );
  assert.equal(claimsFindInChat(key({}), true, chat), false);
});
