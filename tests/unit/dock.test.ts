import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DOCK_DEFAULT,
  DOCK_TABS,
  changedFiles,
  dockShown,
  dockTabs,
  filePreviewKind,
  parseDock,
  pickDockTab,
} from "../../lib/dock";

const ids = (tabs: { id: string }[]) => tabs.map((t) => t.id).join(" ");

test("DOCK_TABS: Activity, Changes, Notes, Run, Simulator, Browser, Files and Work, sentence case, unique", () => {
  assert.equal(
    ids([...DOCK_TABS]),
    "activity changes notes run simulator browser files work"
  );
  assert.equal(new Set(DOCK_TABS.map((t) => t.id)).size, DOCK_TABS.length);
  for (const t of DOCK_TABS) {
    assert.equal(t.label[0], t.label[0].toUpperCase());
    assert.equal(t.label.slice(1), t.label.slice(1).toLowerCase());
  }
});

test("dockTabs: Changes and Files need a folder", () => {
  assert.equal(ids(dockTabs({ folder: true })), "activity changes files");
  assert.equal(ids(dockTabs({ folder: false })), "activity");
});

test("dockTabs: Notes only while the owner's marks are available", () => {
  assert.equal(
    ids(dockTabs({ folder: true, attention: true })),
    "activity changes notes files"
  );
  assert.equal(
    ids(dockTabs({ folder: false, attention: true })),
    "activity notes"
  );
  assert.equal(
    ids(dockTabs({ folder: true, attention: false })),
    "activity changes files"
  );
  // A saved Notes tab falls back when the marks go away (flag off)
  assert.equal(pickDockTab("notes", dockTabs({ folder: true })), "activity");
  assert.equal(
    pickDockTab("notes", dockTabs({ folder: true, attention: true })),
    "notes"
  );
});

test("dockTabs: Browser only while Labs' Browser for chats is on", () => {
  assert.equal(
    ids(
      dockTabs({
        folder: true,
        attention: true,
        simulator: true,
        browser: true,
      })
    ),
    "activity changes notes simulator browser files"
  );
  assert.equal(
    ids(dockTabs({ folder: false, browser: true })),
    "activity browser"
  );
  assert.equal(ids(dockTabs({ folder: false, browser: false })), "activity");
  assert.equal(pickDockTab("browser", dockTabs({ folder: true })), "activity");
  assert.equal(
    pickDockTab("browser", dockTabs({ folder: true, browser: true })),
    "browser"
  );
});

test("dockTabs: Work only for a coordinator chat", () => {
  assert.equal(
    ids(dockTabs({ folder: true, browser: true, coordinator: true })),
    "activity changes browser files work"
  );
  assert.equal(
    ids(dockTabs({ folder: false, coordinator: false })),
    "activity"
  );
  assert.equal(pickDockTab("work", dockTabs({ folder: true })), "activity");
  assert.equal(
    pickDockTab("work", dockTabs({ folder: true, coordinator: true })),
    "work"
  );
});

test("dockTabs: Simulator only while Labs' iOS Simulator is on", () => {
  assert.equal(
    ids(dockTabs({ folder: true, attention: true, simulator: true })),
    "activity changes notes simulator files"
  );
  assert.equal(
    ids(dockTabs({ folder: false, simulator: true })),
    "activity simulator"
  );
  assert.equal(
    ids(dockTabs({ folder: true, simulator: false })),
    "activity changes files"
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
    width: null,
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
    width: null,
  });
  assert.deepEqual(parseDock('{"open":1,"tab":"files"}'), {
    open: true,
    tab: "files",
    width: null,
  });
  assert.deepEqual(parseDock('{"open":1,"tab":"terminal"}'), {
    open: true,
    tab: null,
    width: null,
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

test("a dragged width is kept, and anything odd goes back to the usual", async () => {
  const { parseDock, clampDockWidth, DOCK_WIDTH_MIN } =
    await import("../../lib/dock");
  assert.equal(
    parseDock(JSON.stringify({ open: true, width: 512.4 })).width,
    512
  );
  for (const width of [12, -1, "500", null, 1e9, Number.NaN])
    assert.equal(parseDock(JSON.stringify({ open: true, width })).width, null);
  assert.equal(parseDock(null).width, null);
  // Never narrower than it reads at
  assert.equal(clampDockWidth(10, 1600), DOCK_WIDTH_MIN);
  // Never so wide the session has no room
  assert.equal(clampDockWidth(5000, 1600), 1600 - 380);
  assert.equal(clampDockWidth(700.6, 1600), 701);
  // A row too small for both: the dock stays at its least
  assert.equal(clampDockWidth(900, 500), DOCK_WIDTH_MIN);
});

test("dockTabs: Run only while Labs' Runs is on for a chat here", () => {
  assert.equal(
    ids(dockTabs({ folder: true, runs: true })),
    "activity changes run files"
  );
  assert.equal(ids(dockTabs({ folder: false, runs: true })), "activity run");
  assert.equal(
    ids(dockTabs({ folder: true, runs: false })),
    "activity changes files"
  );
  // A saved Run tab falls back when Runs goes off; Files without a folder
  assert.equal(pickDockTab("run", dockTabs({ folder: true })), "activity");
  assert.equal(
    pickDockTab("run", dockTabs({ folder: true, runs: true })),
    "run"
  );
  assert.equal(pickDockTab("files", dockTabs({ folder: false })), "activity");
  assert.equal(pickDockTab("files", dockTabs({ folder: true })), "files");
});

test("filePreviewKind: pictures by their extension, anything else as text", () => {
  assert.equal(filePreviewKind("/config/app/shot.PNG"), "image");
  assert.equal(filePreviewKind("a/b/photo.jpeg"), "image");
  assert.equal(filePreviewKind("src/index.ts"), "text");
  assert.equal(filePreviewKind("Makefile"), "text");
  assert.equal(filePreviewKind(".png"), "text");
  assert.equal(filePreviewKind("dir.png/readme"), "text");
});
