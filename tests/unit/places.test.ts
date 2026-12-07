import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MOCKS_FROM,
  PLACES,
  matchPlaces,
  morePlaces,
  placeSlots,
  placesFor,
  type PlaceFlags,
} from "../../lib/places";
import { moreExtras, type MoreSources } from "../../lib/column-spec";
import { NAV_ACTIONS } from "../../lib/nav-actions";
import { columnIcon } from "../../components/ControlColumn/icons";
import { Circle } from "lucide-react";
import { PAGES } from "../../components/WorkspacePage/pages";

const OFF: PlaceFlags = { runs: false, running: false, runners: false };
const ids = (places: { id: string }[]) => places.map((p) => p.id).join(" ");

test("PLACES: the order, every nav an action, every page a page kind", () => {
  assert.equal(
    ids([...PLACES]),
    "now todos runs all running mocks library runners pullRequests automations"
  );
  for (const p of PLACES) {
    assert.ok((NAV_ACTIONS as readonly string[]).includes(p.nav), p.id);
    if (p.page) assert.ok(p.page in PAGES, p.id);
    assert.notEqual(columnIcon(p.icon), Circle, p.id);
    // Sentence case
    assert.equal(p.label[0], p.label[0].toUpperCase());
    assert.equal(p.label.slice(1), p.label.slice(1).toLowerCase());
  }
});

test("placesFor: each flag adds only its place", () => {
  assert.equal(ids(placesFor(OFF, "sidebar")), "now all mocks");
  assert.equal(
    ids(placesFor({ ...OFF, runs: true }, "sidebar")),
    "now runs all mocks"
  );
  assert.equal(
    ids(placesFor({ ...OFF, running: true }, "sidebar")),
    "now all running mocks"
  );
  assert.equal(
    ids(placesFor({ ...OFF, runners: true }, "sidebar")),
    "now all mocks runners"
  );
  assert.equal(
    ids(placesFor({ ...OFF, library: true }, "sidebar")),
    "now all mocks library"
  );
  const on = { runs: true, running: true, runners: true };
  assert.equal(
    ids(placesFor(on, "sidebar")),
    "now runs all running mocks runners"
  );
  // More never lists Now: the column has it
  assert.equal(ids(placesFor(on, "more")), "runs all running mocks runners");
  assert.equal(ids(placesFor(OFF, "palette")), "now all mocks");
});

test("the old sidebar's bottom rows are today's with the flags off", () => {
  const rows = (flags: PlaceFlags) =>
    ids(placesFor(flags, "sidebar").filter((p) => p.id !== "now"));
  assert.equal(rows(OFF), "all mocks");
  assert.equal(rows({ ...OFF, running: true }), "all running mocks");
  assert.equal(
    rows({ runs: false, running: true, runners: true }),
    "all running mocks runners"
  );
  assert.equal(
    rows({ runs: true, running: true, runners: true }),
    "runs all running mocks runners"
  );
});

/** Every input the HEAD fixture was captured with (moreExtras before places) */
const FIXTURE = JSON.parse(
  readFileSync(join(__dirname, "fixtures/more-extras-head.json"), "utf8")
) as Record<string, unknown>;

function sourceFrom(key: string, runs?: boolean): MoreSources {
  const [surface, running, runners, viewMode, shown, wide] = JSON.parse(key);
  return {
    surface,
    viewMode,
    shown,
    running,
    runners,
    preview: true,
    wide,
    session: { model: true, scripts: true, settle: true, copyId: true },
    ...(runs !== undefined && { runs }),
  };
}

test("moreExtras with Runs off is exactly HEAD's, every surface", () => {
  const keys = Object.keys(FIXTURE);
  assert.ok(keys.length > 500);
  for (const key of keys) {
    assert.deepEqual(moreExtras(sourceFrom(key)), FIXTURE[key], key);
    assert.deepEqual(moreExtras(sourceFrom(key, false)), FIXTURE[key], key);
  }
});

test("moreExtras with Runs on: Runs leads the places where More offers them", () => {
  for (const key of Object.keys(FIXTURE)) {
    const src = sourceFrom(key, true);
    const head = FIXTURE[key] as { id: string }[];
    const got = moreExtras(src);
    const offered = MOCKS_FROM.includes(src.surface);
    if (!offered) {
      assert.deepEqual(got, head, key);
      continue;
    }
    // Runs, then everything HEAD had, in HEAD's order
    assert.deepEqual(
      got.filter((it) => it.id !== "runs"),
      head,
      key
    );
    const at = got.findIndex((it) => it.id === "runs");
    assert.ok(at >= 0, key);
    const firstPlace = got.findIndex((it) =>
      ["running", "all", "mocks", "runners"].includes(it.id)
    );
    assert.equal(at, firstPlace - 1, key);
  }
});

test("morePlaces: Runs is not offered on its own page", () => {
  assert.equal(
    ids(
      morePlaces({ surface: "now", running: true, runners: true, runs: true })
    ),
    "runs running all mocks runners"
  );
  assert.equal(
    ids(morePlaces({ surface: "runs", running: true, runs: true })),
    "running"
  );
  assert.equal(ids(morePlaces({ surface: "running", running: true })), "");
});

test("placeSlots: Runs is a column choice only while its flag is on", () => {
  assert.deepEqual(placeSlots({ runs: false }), []);
  assert.deepEqual(placeSlots({ runs: true }), ["runs"]);
});

test("matchPlaces: labels and keywords, prefix first; nothing for no query", () => {
  const all = placesFor(
    { runs: true, running: true, runners: true },
    "palette"
  );
  assert.deepEqual(matchPlaces("", all), []);
  assert.deepEqual(matchPlaces("   ", all), []);
  assert.equal(ids(matchPlaces("run", all)), "runs running runners");
  assert.equal(ids(matchPlaces("RUNS", all)), "runs");
  assert.equal(ids(matchPlaces("jobs", all)), "runs runners");
  assert.equal(ids(matchPlaces("sessions", all)), "all");
  // A substring that starts no word comes after the prefixes
  assert.equal(ids(matchPlaces("ock", all)), "mocks");
  assert.equal(ids(matchPlaces("zzz", all)), "");
  // A place that's off isn't offered
  assert.equal(ids(matchPlaces("runs", placesFor(OFF, "palette"))), "");
});
