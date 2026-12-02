import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SETTINGS_LABEL,
  matchItems,
  paletteItems,
  quickItems,
  settingsSections,
  type PaletteInput,
} from "../../lib/palette-actions";

const base: PaletteInput = {
  projects: [
    { id: "p1", name: "agent-os" },
    { id: "uncategorized", name: "Uncategorized" },
    { id: "p2", name: "feather-builder" },
  ],
  machines: [{ id: "m1", name: "Mac Studio" }],
  onMachine: false,
  hubName: "Unraid",
  settings: settingsSections({ machines: false, labs: false, keys: false }),
  mode: "dark",
  dock: true,
  split: false,
  focus: false,
};

const ids = (items: { id: string }[]) => items.map((i) => i.id).join(" ");
const sentence = (s: string) => s[0] === s[0].toUpperCase() && !/[—]/.test(s);

test("settingsSections: Settings' order, Keys, Machines and Labs only when offered", () => {
  assert.equal(
    settingsSections({ machines: false, labs: false, keys: false }).join(" "),
    "notifications display column claude uploads sessions devices usage"
  );
  assert.equal(
    settingsSections({ machines: true, labs: true, keys: true }).join(" "),
    "notifications display keys column claude uploads sessions devices machines labs usage"
  );
});

test("paletteItems: projects (no Uncategorized), Settings, then actions", () => {
  const items = paletteItems(base);
  assert.equal(
    ids(items.filter((i) => i.group === "projects")),
    "project:p1 project:p2"
  );
  assert.equal(
    items.filter((i) => i.group === "goto").length,
    base.settings.length
  );
  assert.equal(
    ids(items.filter((i) => i.group === "actions")),
    "new split dock focus appearance:light appearance:system machine:m1 settings"
  );
  for (const i of items) {
    // Project names are the person's own
    if (i.group !== "projects") assert.ok(sentence(i.label), i.label);
    assert.ok(i.icon, i.id);
  }
  // "iPhone Duo" keeps its own spelling
  for (const [section, label] of Object.entries(SETTINGS_LABEL))
    if (section !== "duo") assert.ok(sentence(label), section);
});

test("paletteItems: wording follows the state", () => {
  const on = paletteItems({ ...base, split: true, dock: false, focus: true });
  const label = (id: string) => on.find((i) => i.id === id)?.label;
  assert.equal(label("split"), "Show one view at a time");
  assert.equal(label("dock"), "Show side panel");
  assert.equal(label("focus"), "Leave Focus");
  const off = paletteItems(base);
  assert.equal(
    off.find((i) => i.id === "split")?.label,
    "Show chat and terminal side by side"
  );
  assert.equal(off.find((i) => i.id === "dock")?.label, "Hide side panel");
});

test("paletteItems: no split or dock where the layout has none", () => {
  const items = paletteItems({ ...base, split: null, dock: null });
  assert.ok(!items.some((i) => i.id === "split" || i.id === "dock"));
});

test("paletteItems: on a linked machine, the way back to this server", () => {
  const items = paletteItems({ ...base, onMachine: true, machines: [] });
  const back = items.find((i) => i.id === "machine:hub");
  assert.equal(back?.label, "Switch to Unraid");
  assert.deepEqual(back?.run, { kind: "machine", machine: null });
  assert.ok(!paletteItems(base).some((i) => i.id === "machine:hub"));
});

test("paletteItems: the two appearance modes that are not current", () => {
  const items = paletteItems({ ...base, mode: "system" });
  assert.equal(
    ids(items.filter((i) => i.id.startsWith("appearance:"))),
    "appearance:dark appearance:light"
  );
});

test("matchItems: word starts first, then substrings, then keywords", () => {
  const items = paletteItems(base);
  assert.deepEqual(matchItems("", items), []);
  assert.deepEqual(matchItems("   ", items), []);
  const side = matchItems("side", items);
  assert.equal(side[0].id, "split");
  assert.equal(side[1].id, "dock");
  // "builder" is a substring of a project name
  assert.equal(matchItems("builder", items)[0].id, "project:p2");
  // A keyword: "theme" finds Display and the appearance actions
  const theme = ids(matchItems("theme", items, 10));
  assert.match(theme, /settings:display/);
  assert.match(theme, /appearance:light/);
  assert.equal(matchItems("SETTINGS", items, 1)[0].id, "settings");
  assert.equal(matchItems("zzz", items).length, 0);
  assert.equal(matchItems("s", items, 3).length, 3);
});

test("quickItems: New session, side by side, side panel, Settings", () => {
  assert.equal(ids(quickItems(paletteItems(base))), "new split dock settings");
  assert.equal(
    ids(quickItems(paletteItems({ ...base, split: null, dock: null }))),
    "new settings"
  );
});

// Find's model with these rows (components/Search)
import {
  EMPTY_SECTIONS,
  itemResults,
  paletteRows,
  resultKey,
} from "../../components/Search/palette-model";
import { openSteps } from "../../components/Search/open-result";

test("itemResults: nothing at all while New look is off", () => {
  const items = paletteItems(base);
  const none = { projects: [], goto: [], apps: [], appsFirst: false };
  assert.deepEqual(itemResults("", items, false), none);
  assert.deepEqual(itemResults("side", items, false), none);
});

test("itemResults: quick actions with nothing typed, matches by group", () => {
  const items = paletteItems(base);
  const empty = itemResults("", items, true);
  assert.equal(empty.projects.length, 0);
  assert.equal(empty.goto.length, 0);
  assert.equal(
    empty.apps.map(resultKey).join(" "),
    "item:new item:split item:dock item:settings"
  );
  const agent = itemResults("agent", items, true);
  assert.equal(agent.projects.map(resultKey).join(" "), "item:project:p1");
  const display = itemResults("display", items, true);
  assert.equal(display.goto.map(resultKey).join(" "), "item:settings:display");
});

test("paletteRows: sessions stay first, the new rows add around the old order", () => {
  const row = (k: string) => ({ kind: "place", placeId: k, label: k }) as never;
  const sections = {
    ...EMPTY_SECTIONS,
    sessions: [row("s")],
    projects: [row("p")],
    places: [row("g")],
    files: [row("f")],
    apps: [row("a")],
  };
  assert.deepEqual(
    paletteRows(sections).map((r) => (r as { placeId: string }).placeId),
    ["s", "p", "g", "f", "a"]
  );
  // With the new sections empty, the order is the old one
  const old = { ...sections, projects: [], apps: [] };
  assert.deepEqual(
    paletteRows(old).map((r) => (r as { placeId: string }).placeId),
    ["s", "g", "f"]
  );
  // An action named by its own words leads the Go to rows
  assert.deepEqual(
    paletteRows({ ...sections, appsFirst: true }).map(
      (r) => (r as { placeId: string }).placeId
    ),
    ["s", "p", "a", "g", "f"]
  );
});

test("itemResults: 'light' puts Use light appearance before Display", () => {
  const items = paletteItems({ ...base, mode: "dark" });
  const light = itemResults("light", items, true);
  assert.equal(light.appsFirst, true);
  assert.equal(resultKey(light.apps[0]), "item:appearance:light");
  // A section named by its own title keeps Go to first
  assert.equal(itemResults("display", items, true).appsFirst, false);
});

test("itemResults: a two-letter query doesn't list every Settings section", () => {
  const items = paletteItems(base);
  const se = itemResults("se", items, true);
  assert.ok(
    se.goto.every((r) => r.kind === "item" && /^se|\sse/i.test(r.item.label))
  );
  // Three letters of the word do
  assert.ok(itemResults("set", items, true).goto.length > 1);
});

test("openSteps: an item runs what it carries", () => {
  const item = paletteItems(base).find((i) => i.id === "split")!;
  assert.deepEqual(openSteps({ kind: "item", item }, {}), [
    { kind: "item", run: { kind: "split" } },
  ]);
  assert.deepEqual(openSteps({ kind: "item", item }, {}, { beside: true }), [
    { kind: "item", run: { kind: "split" } },
  ]);
});

test("paletteItems: the focused session's marks only while they're on (1E)", () => {
  const ids = (session: PaletteInput["session"]) =>
    paletteItems({ ...base, session })
      .filter((i) => i.id.startsWith("session:"))
      .map((i) => i.label);
  assert.deepEqual(ids(undefined), []);
  assert.deepEqual(ids(null), []);
  assert.deepEqual(
    ids({ unread: false, snoozed: false, pinned: false, chat: true }),
    [
      "Find in chat",
      "Export chat",
      "Notes and pins",
      "Mark as unread",
      "Snooze this session",
      "Pin this session",
    ]
  );
  assert.deepEqual(
    ids({ unread: true, snoozed: true, pinned: true, chat: false }),
    ["Notes and pins", "Mark as read", "End snooze", "Unpin this session"]
  );
  const find = paletteItems({
    ...base,
    session: { unread: false, snoozed: false, pinned: false, chat: true },
  }).find((i) => i.id === "session:findInChat");
  assert.deepEqual(find?.run, { kind: "session", action: "findInChat" });
  assert.equal(find?.group, "actions");
});
