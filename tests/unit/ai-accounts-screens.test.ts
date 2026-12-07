/**
 * Labs' "Several AI accounts", the screens: with the flag off every one of
 * them renders as it did (no chip, no tile, no Carry on); with it on and
 * two accounts, Settings' AI accounts, the usage pill, the model chip and
 * the limit card say which account, as the approved mock draws them.
 * Rendered to markup with the queries seeded: nothing is fetched.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Session } from "../../lib/db";
import type { AiAccount } from "../../lib/ai-accounts/types";
import type { UsageData } from "../../components/UsageMonitor";
import { UsagePill } from "../../components/UsagePill";
import { ModelChip } from "../../components/Session/ModelChip";
import { LimitCards } from "../../components/Limits/LimitCards";
import { AccountsSection } from "../../components/Settings/AccountsSection";
import { pickedAccount } from "../../components/New/AccountChoice";
import {
  defaultForNewChats,
  otherAccountsOf,
  sessionAccountOf,
} from "../../data/ai-accounts";

const NOW = Date.now();

function usage(session: number, week: number, plan = "Max"): UsageData {
  return {
    five_hour: {
      utilization: session,
      resets_at: new Date(NOW + 2 * 3600_000).toISOString(),
    },
    seven_day: {
      utilization: week,
      resets_at: new Date(NOW + 3 * 86_400_000).toISOString(),
    },
    seven_day_sonnet: null,
    seven_day_opus: null,
    extra_usage: {
      is_enabled: false,
      utilization: null,
      used_credits: null,
      monthly_limit: null,
    },
    plan,
  };
}

const account = (
  id: string,
  label: string,
  more: Partial<AiAccount> = {}
): AiAccount => ({
  id,
  label,
  provider: "claude",
  isDefault: id === "default",
  forNewChats: id === "default",
  dir: id === "default" ? null : `/home/x/.claude-accounts/${id}`,
  signedIn: "yes",
  createdAt: 1,
  chats: 0,
  ...more,
});

const PERSONAL = account("default", "Personal", { chats: 3 });
const WORK = account("work", "Work", { chats: 1 });

function render(
  node: ReactElement,
  opts: { on: boolean; accounts?: AiAccount[] }
): string {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["preferences", "flags"], {
    accounts: opts.on,
    limitCard: true,
  });
  client.setQueryData(["claude-usage"], usage(62, 40));
  client.setQueryData(["claude-usage", "account", "default"], usage(62, 40));
  client.setQueryData(
    ["claude-usage", "account", "work"],
    usage(8, 21, "Team")
  );
  if (opts.accounts) client.setQueryData(["ai-accounts"], opts.accounts);
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, node)
  );
}

function chat(more: Record<string, unknown> = {}): Session {
  return {
    id: "s12",
    name: "Session 12",
    tmux_name: "claude-s12",
    agent_type: "claude",
    working_directory: "/w/harbor",
    model: "sonnet",
    ...more,
  } as unknown as Session;
}

test("flag off: the usage pill, model chip and limit card are as before", () => {
  const onChat = chat({ aiAccount: { id: "work", label: "Work" } });
  const limited = chat({
    limited_at: NOW - 60_000,
    limited_until: NOW + 3600_000,
    limit_kind: "session",
    aiAccount: { id: "default", label: "Personal" },
    otherAccounts: [{ id: "work", label: "Work", limited: false }],
  });
  const views: [string, ReactElement][] = [
    ["pill", createElement(UsagePill, { variant: "wide", session: onChat })],
    [
      "chip",
      createElement(ModelChip, { session: onChat, open: false, onOpen() {} }),
    ],
    [
      "card",
      createElement(LimitCards, {
        entries: [{ session: limited, title: "Session 12" }],
      }),
    ],
  ];
  for (const [name, view] of views) {
    // Off, with accounts stored, is what the page drew before them
    const before = render(view, { on: false });
    const off = render(view, { on: false, accounts: [PERSONAL, WORK] });
    assert.equal(off, before, name);
    assert.doesNotMatch(off, /Work|Carry on/, name);
  }
});

test("on with one account: nothing changes in chats", () => {
  const onChat = chat({ aiAccount: { id: "default", label: "Personal" } });
  const pill = createElement(UsagePill, { variant: "wide", session: onChat });
  assert.equal(
    render(pill, { on: true, accounts: [PERSONAL] }),
    render(pill, { on: false })
  );
});

test("the usage pill: the chat's account inside a chat, else the default", () => {
  const accounts = [PERSONAL, WORK];
  const inWork = render(
    createElement(UsagePill, {
      variant: "wide",
      session: chat({ aiAccount: { id: "work", label: "Work" } }),
    }),
    { on: true, accounts }
  );
  assert.match(inWork, /aria-label="Work: Claude usage: session 8%/);
  assert.match(inWork, />W</);
  const elsewhere = render(createElement(UsagePill, { variant: "wide" }), {
    on: true,
    accounts,
  });
  assert.match(elsewhere, /aria-label="Personal: Claude usage: session 62%/);
  // The default for new chats is the owner's choice, not Claude's own
  const chosen = render(createElement(UsagePill, { variant: "wide" }), {
    on: true,
    accounts: [
      { ...PERSONAL, forNewChats: false },
      { ...WORK, forNewChats: true },
    ],
  });
  assert.match(chosen, /aria-label="Work: Claude usage/);
});

test("the model chip names the chat's account", () => {
  const html = render(
    createElement(ModelChip, {
      session: chat({ aiAccount: { id: "work", label: "Work" } }),
      open: false,
      onOpen() {},
    }),
    { on: true, accounts: [PERSONAL, WORK] }
  );
  assert.match(html, /aria-label="Agent and model: Claude, [^"]*, Work"/);
  assert.match(html, />Work</);
});

test("the limit card offers the account with room, asked each time", () => {
  const limited = chat({
    limited_at: NOW - 60_000,
    limited_until: NOW + 3600_000,
    limit_kind: "session",
    aiAccount: { id: "default", label: "Personal" },
    otherAccounts: [{ id: "work", label: "Work", limited: false }],
  });
  const html = render(
    createElement(LimitCards, {
      entries: [{ session: limited, title: "Session 12" }],
    }),
    { on: true, accounts: [PERSONAL, WORK] }
  );
  assert.match(html, /Work has room<\/b>/);
  assert.match(html, /\(5-hour 8%, week 21%\)/);
  assert.match(html, /It picks up this same conversation/);
  assert.match(html, /Carry on with Work/);
  // Continue when it resets stays as it was
  assert.match(html, /Continue when it resets/);

  // The other one at its limit too, or signed out: no offer
  for (const [others, accounts] of [
    [[{ id: "work", label: "Work", limited: true }], [PERSONAL, WORK]],
    [
      [{ id: "work", label: "Work", limited: false }],
      [PERSONAL, { ...WORK, signedIn: "no" as const }],
    ],
  ] as const) {
    const none = render(
      createElement(LimitCards, {
        entries: [
          {
            session: chat({ ...limited, otherAccounts: others }),
            title: "Session 12",
          },
        ],
      }),
      { on: true, accounts: [...accounts] }
    );
    assert.doesNotMatch(none, /Carry on/);
  }
});

test("Settings, AI accounts: cards, default, sign-in, actions, add", () => {
  const html = render(createElement(AccountsSection), {
    on: true,
    accounts: [PERSONAL, { ...WORK, signedIn: "no" }],
  });
  assert.match(html, /Shared by every account:/);
  assert.match(html, /Max plan/);
  assert.match(html, />Signed in</);
  assert.match(html, />Signed out</);
  assert.match(html, /used by 3 chats/);
  assert.match(html, />Default</);
  assert.match(html, /5-hour/);
  assert.match(html, /This week/);
  assert.match(html, /Sign in again/);
  assert.match(html, /Make default/);
  assert.match(html, /Add account/);
  // Claude's own config can't be removed; the other can
  assert.equal((html.match(/>Remove</g) ?? []).length, 1);
  assert.doesNotMatch(html, /config dir|CLAUDE_CONFIG_DIR/i);

  const one = render(createElement(AccountsSection), {
    on: true,
    accounts: [PERSONAL],
  });
  assert.match(one, /Have another Claude plan\?/);
});

test("New and the chat's account read the API's fields", () => {
  const accounts = [PERSONAL, WORK];
  assert.equal(pickedAccount(accounts, null)?.id, "default");
  assert.equal(pickedAccount(accounts, "work")?.id, "work");
  assert.equal(
    defaultForNewChats([
      { ...PERSONAL, forNewChats: false },
      { ...WORK, forNewChats: true },
    ])?.id,
    "work"
  );
  assert.equal(sessionAccountOf(chat()), null);
  assert.deepEqual(otherAccountsOf(chat()), []);
});
