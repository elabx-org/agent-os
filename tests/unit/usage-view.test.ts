import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { HourRow } from "../../lib/usage/scan";
import { summarize, type ProjectOf } from "../../lib/usage/summary";
import type { UsageAnswer, UsageRange } from "../../lib/usage/types";
import {
  formatCost,
  formatTokens,
  gridLevel,
  limitState,
  mergeUsage,
  modelName,
  monthLabels,
} from "../../lib/usage/view";
import {
  ActivityCard,
  ProjectsCard,
  TotalsCard,
} from "../../components/Usage/UsagePage";

const NOW = Date.parse("2026-12-05T12:00:00.000Z");
const H = 3600_000;
const row = (
  iso: string,
  chat: string,
  cwd: string,
  model = "claude-opus-5-5"
): HourRow => ({
  hour: Math.floor(Date.parse(iso) / H) * H,
  cwd,
  model,
  chat,
  input: 1_000_000,
  output: 100_000,
  cacheRead: 0,
  cacheWrite: 0,
  cacheWrite1h: 0,
  messages: 2,
});
const projectOf: ProjectOf = (cwd) => ({
  key: cwd,
  name: cwd.split("/").pop()!,
  projectId: null,
});

function answer(rows: HourRow[], range: UsageRange = "7d"): UsageAnswer {
  return {
    ...summarize({ rows, range, now: NOW, timeZone: "UTC", projectOf }),
    limits: null,
    scan: { lastPassAt: NOW, files: 1, behind: false },
    pricesAsOf: "2026-11-03",
  };
}

const HERE = answer([
  row("2026-12-05T09:00:00Z", "a", "/w/agent-os"),
  row("2026-12-03T09:00:00Z", "b", "/w/stacks", "claude-future-9"),
]);
const MAC = answer([
  row("2026-12-05T08:00:00Z", "m1", "/Users/me/feather"),
  row("2026-12-05T10:00:00Z", "m2", "/Users/me/feather"),
]);

test("this server and a machine add up; chats stay each machine's own", () => {
  const view = mergeUsage([
    { id: "hub", name: "This server", summary: HERE },
    { id: "m_0123456789ab", name: "Mac Studio", summary: MAC },
  ])!;
  assert.equal(view.totals.chats, 4);
  assert.equal(view.totals.tokens, 4 * 1_100_000);
  assert.equal(view.totals.unpriced, 1_100_000);
  // 3 priced Opus 5.5 rows at $6 each
  assert.ok(Math.abs(view.totals.cost - 18) < 1e-9);
  assert.equal(view.days.find((d) => d.day === "2026-12-05")!.chats, 3);
  assert.equal(view.grid.find((d) => d.day === "2026-12-05")!.chats, 3);
  assert.equal(view.busiest?.day, "2026-12-05");
  assert.deepEqual(
    view.rows.map((r) => [r.name, r.machine]),
    [
      ["feather", "Mac Studio"],
      ["agent-os", "This server"],
      ["stacks", "This server"],
    ]
  );
  assert.deepEqual(view.machines, ["This server", "Mac Studio"]);
  assert.equal(mergeUsage([]), null);
});

test("words and numbers", () => {
  assert.equal(formatTokens(950), "950");
  assert.equal(formatTokens(12_400), "12K");
  assert.equal(formatTokens(1_500), "1.5K");
  assert.equal(formatTokens(29_000_000), "29.0M");
  assert.equal(formatCost(120.4), "$120.40");
  assert.equal(formatCost(0.004), "<$0.01");
  assert.equal(formatCost(0), "$0.00");
  assert.equal(formatCost(1234.5), "$1,234.50");
  assert.equal(modelName("claude-opus-5-5[1m]"), "Opus 5.5");
  assert.equal(modelName("claude-sonnet-4-6-20260101"), "Sonnet 4.6");
  assert.equal(modelName("claude-opus-5"), "Opus 5");
  assert.equal(modelName("claude-3-5-haiku"), "Haiku 3.5");
  assert.equal(modelName("gpt-x"), "gpt-x");
  assert.equal(modelName(null), "");
  assert.equal(limitState(31, 27), "plenty");
  assert.equal(limitState(85, 10), "low");
  assert.equal(limitState(100, 41), "limit");
  assert.equal(limitState(null, null), "plenty");
  assert.equal(gridLevel(0, 5), 0);
  assert.equal(gridLevel(1, 8), 1);
  assert.equal(gridLevel(8, 8), 4);
  const months = monthLabels(HERE.activity.days);
  assert.equal(months.length, 12);
  assert.equal(months[0], "Sep");
  assert.deepEqual(months.filter(Boolean), ["Sep", "Oct", "Nov", "Dec"]);
});

test("the cards draw in every range, empty too, with the mock's words", () => {
  for (const range of ["today", "7d", "30d"] as const) {
    const a = answer(
      [
        row("2026-12-05T09:00:00Z", "a", "/w/agent-os"),
        row("2026-12-02T09:00:00Z", "b", "/w/stacks", "claude-future-9"),
      ],
      range
    );
    const view = mergeUsage([{ id: "hub", name: "This server", summary: a }])!;
    const html = renderToStaticMarkup(
      createElement("div", null, [
        createElement(ActivityCard, { key: 1, view }),
        createElement(TotalsCard, { key: 2, view, range, answer: a }),
        createElement(ProjectsCard, { key: 3, view, range }),
      ])
    );
    assert.match(html, /last 12 weeks, chats per day/);
    assert.match(html, /Estimated cost/);
    assert.match(html, /agent-os/);
    assert.match(html, /Share of cost/);
    if (range !== "today") {
      assert.match(html, /Busiest day/);
      // A model with no price: counted, its cost unknown
      assert.match(html, /Unknown/);
      assert.match(html, /aren(&#x27;|')t in the cost/);
    }
  }
  const none = answer([], "30d");
  const empty = mergeUsage([
    { id: "hub", name: "This server", summary: none },
  ])!;
  const html = renderToStaticMarkup(
    createElement("div", null, [
      createElement(ActivityCard, { key: 1, view: empty }),
      createElement(TotalsCard, {
        key: 2,
        view: empty,
        range: "30d",
        answer: none,
      }),
      createElement(ProjectsCard, { key: 3, view: empty, range: "30d" }),
    ])
  );
  assert.match(html, /No Claude chats in this range/);
  assert.match(html, /No chats yet/);
  assert.doesNotMatch(html, /Share of cost/);
});
