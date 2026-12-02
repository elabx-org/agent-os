import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DOCK_DEFAULT,
  DOCK_TABS,
  changedFiles,
  dockShown,
  dockTabs,
  parseDock,
  pickDockTab,
} from "../../lib/dock";

const ids = (tabs: { id: string }[]) => tabs.map((t) => t.id).join(" ");

test("DOCK_TABS: Activity, Changes, Notes, then Simulator, sentence case, unique", () => {
  assert.equal(ids([...DOCK_TABS]), "activity changes notes simulator");
  assert.equal(new Set(DOCK_TABS.map((t) => t.id)).size, DOCK_TABS.length);
  for (const t of DOCK_TABS) {
    assert.equal(t.label[0], t.label[0].toUpperCase());
    assert.equal(t.label.slice(1), t.label.slice(1).toLowerCase());
  }
});

test("dockTabs: Changes needs a folder", () => {
  assert.equal(ids(dockTabs({ folder: true })), "activity changes");
  assert.equal(ids(dockTabs({ folder: false })), "activity");
});

test("dockTabs: Notes only while the owner's marks are available", () => {
  assert.equal(
    ids(dockTabs({ folder: true, attention: true })),
    "activity changes notes"
  );
  assert.equal(
    ids(dockTabs({ folder: false, attention: true })),
    "activity notes"
  );
  assert.equal(
    ids(dockTabs({ folder: true, attention: false })),
    "activity changes"
  );
  // A saved Notes tab falls back when the marks go away (flag off)
  assert.equal(pickDockTab("notes", dockTabs({ folder: true })), "activity");
  assert.equal(
    pickDockTab("notes", dockTabs({ folder: true, attention: true })),
    "notes"
  );
});

test("dockTabs: Simulator only while Labs' iOS Simulator has a Mac to show", () => {
  assert.equal(
    ids(dockTabs({ folder: true, attention: true, simulator: true })),
    "activity changes notes simulator"
  );
  assert.equal(
    ids(dockTabs({ folder: false, simulator: true })),
    "activity simulator"
  );
  assert.equal(
    ids(dockTabs({ folder: true, simulator: false })),
    "activity changes"
  );
  // A saved Simulator tab falls back when the flag goes off, and is kept
  assert.equal(
    pickDockTab("simulator", dockTabs({ folder: true })),
    "activity"
  );
  assert.equal(
    pickDockTab("simulator", dockTabs({ folder: true, simulator: true })),
    "simulator"
  );
  assert.deepEqual(parseDock('{"open":true,"tab":"simulator"}'), {
    open: true,
    tab: "simulator",
  });
});

test("pickDockTab: the saved tab when offered, else the first", () => {
  const all = dockTabs({ folder: true });
  const noFolder = dockTabs({ folder: false });
  assert.equal(pickDockTab("changes", all), "changes");
  assert.equal(pickDockTab("changes", noFolder), "activity");
  assert.equal(pickDockTab(null, all), "activity");
  assert.equal(pickDockTab("run", all), "activity");
});

test("parseDock: tolerant", () => {
  assert.deepEqual(parseDock(null), DOCK_DEFAULT);
  assert.deepEqual(parseDock("nope"), DOCK_DEFAULT);
  assert.deepEqual(parseDock('{"open":false,"tab":"changes"}'), {
    open: false,
    tab: "changes",
  });
  assert.deepEqual(parseDock('{"open":1,"tab":"browser"}'), {
    open: true,
    tab: null,
  });
});

test("dockShown: room first, then the Mac inspector or the web choice", () => {
  const room = { room: true, mac: false, inspector: false, open: true };
  assert.equal(dockShown(room), true);
  assert.equal(dockShown({ ...room, open: false }), false);
  assert.equal(dockShown({ ...room, room: false }), false);
  assert.equal(dockShown({ ...room, mac: true, inspector: false }), false);
  assert.equal(
    dockShown({ ...room, mac: true, inspector: true, open: false }),
    true
  );
});

test("changedFiles: unique paths across staged, unstaged and new", () => {
  assert.equal(changedFiles(null).length, 0);
  assert.equal(
    changedFiles({
      staged: [{ path: "a" }],
      unstaged: [{ path: "a" }, { path: "b" }],
      untracked: [{ path: "c" }],
    }).length,
    3
  );
});
