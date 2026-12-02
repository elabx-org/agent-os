import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  agoText,
  nextSave,
  noteReduce,
  noteStart,
  noteStatus,
  noteStatusText,
  retryDelay,
  type NoteEvent,
  type NoteSave,
} from "../../lib/attention/note-save";

const run = (s: NoteSave, ...events: NoteEvent[]) =>
  events.reduce(noteReduce, s);

describe("note saving", () => {
  test("nothing is sent until a save is asked for", () => {
    const s = run(noteStart(), { type: "edit", text: "hello" });
    assert.equal(noteStatus(s), "editing");
    assert.equal(nextSave(s), null);
    assert.equal(nextSave(run(s, { type: "flush" })), "hello");
  });

  test("one save at a time; the latest text goes next", () => {
    let s = run(
      noteStart(),
      { type: "edit", text: "a" },
      { type: "flush" },
      { type: "sent", text: "a" }
    );
    assert.equal(noteStatus(s), "saving");
    s = run(s, { type: "edit", text: "ab" }, { type: "flush" });
    assert.equal(nextSave(s), null, "never two in flight");
    s = run(s, { type: "done", text: "a", at: 10 });
    assert.equal(nextSave(s), "ab");
    s = run(
      s,
      { type: "sent", text: "ab" },
      { type: "done", text: "ab", at: 20 }
    );
    assert.equal(noteStatus(s), "saved");
    assert.equal(nextSave(s), null);
    assert.equal(noteStatusText(s, 20), "Saved just now");
  });

  test("a failed save is tried again at 2, 5 and 15 seconds, then waits", () => {
    let s = run(noteStart(), { type: "edit", text: "x" }, { type: "flush" });
    const delays: (number | null)[] = [];
    for (let i = 0; i < 4; i++) {
      s = run(s, { type: "sent", text: "x" }, { type: "fail" });
      delays.push(retryDelay(s));
      if (retryDelay(s) !== null) s = run(s, { type: "retry" });
    }
    assert.deepEqual(delays, [2000, 5000, 15000, null]);
    assert.equal(noteStatus(s), "failed");
    assert.equal(noteStatusText(s, 0), "Couldn't save. Check the connection");
    // Retry by hand, and it works
    s = run(s, { type: "retry" });
    assert.equal(nextSave(s), "x");
    s = run(s, { type: "sent", text: "x" }, { type: "done", text: "x", at: 5 });
    assert.equal(noteStatus(s), "saved");
  });

  test("retrying reads as such", () => {
    const s = run(
      noteStart(),
      { type: "edit", text: "x" },
      { type: "flush" },
      { type: "sent", text: "x" },
      { type: "fail" }
    );
    assert.equal(noteStatusText(s, 0), "Couldn't save. Trying again");
  });

  test("too long is never sent", () => {
    const s = run(
      noteStart(),
      { type: "edit", text: "x".repeat(10_001) },
      { type: "flush" }
    );
    assert.equal(noteStatus(s), "tooLong");
    assert.equal(nextSave(s), null);
    assert.equal(noteStatusText(s, 0), "Too long: 10,000 characters at most");
  });

  test("the server's copy loads unless the owner has typed", () => {
    let s = run(noteStart(), { type: "load", text: "server", at: 3 });
    assert.equal(s.text, "server");
    assert.equal(noteStatus(s), "saved");
    s = run(
      s,
      { type: "edit", text: "mine" },
      { type: "load", text: "other", at: 4 }
    );
    assert.equal(s.text, "mine");
    assert.equal(noteStatus(noteStart()), "empty");
  });

  test("ago in words", () => {
    assert.equal(agoText(0, 30_000), "just now");
    assert.equal(agoText(0, 60_000), "1 minute ago");
    assert.equal(agoText(0, 3 * 3_600_000), "3 hours ago");
  });
});
