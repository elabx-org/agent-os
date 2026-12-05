/**
 * Labs' Usage: the price list that ships with AgentOS, for ESTIMATES only.
 *
 * Anthropic's first-party API list prices in US dollars per million tokens
 * (MTok), as of 2026-11-03 (Anthropic's model and pricing tables as bundled
 * with Claude Code's claude-api reference). A Claude subscription (Pro,
 * Max) isn't billed per token, so for one these figures only say what the
 * same work would cost on the API. Not covered: batch and fast-mode rates,
 * partner clouds' prices, and Claude Haiku 5.5's higher rate for prompts
 * over 100K tokens ($0.50 / $2.50): its short-prompt rate is used.
 *
 * A model missing here is counted in tokens and its cost left out: never
 * guessed. No currency conversion: the page shows US dollars.
 */

import type { TokenCounts } from "./types";

export const PRICES_AS_OF = "2026-11-03";

export interface ModelPrice {
  input: number;
  output: number;
  /** A 5-minute cache write */
  cacheWrite: number;
  /** A 1-hour cache write */
  cacheWrite1h: number;
  cacheRead: number;
}

/** Writes at 1.25x and 2x the input rate, reads at the model's own rate */
const price = (input: number, output: number, cacheRead: number) => ({
  input,
  output,
  cacheWrite: input * 1.25,
  cacheWrite1h: input * 2,
  cacheRead,
});

export const PRICES: Readonly<Record<string, ModelPrice>> = {
  "claude-fable-5-2": price(8, 40, 0.2),
  "claude-mythos-5-2": price(8, 40, 0.2),
  "claude-fable-5-1": price(10, 50, 0.25),
  "claude-mythos-5-1": price(10, 50, 0.25),
  "claude-fable-5": price(10, 50, 1),
  "claude-mythos-5": price(10, 50, 1),
  "claude-opus-5-5": price(4, 20, 0.2),
  "claude-opus-5": price(5, 25, 0.5),
  "claude-opus-4-8": price(5, 25, 0.5),
  "claude-opus-4-7": price(5, 25, 0.5),
  "claude-opus-4-6": price(5, 25, 0.5),
  "claude-opus-4-5": price(5, 25, 0.5),
  "claude-opus-4-1": price(15, 75, 1.5),
  "claude-opus-4": price(15, 75, 1.5),
  "claude-sonnet-5-5": price(2, 10, 0.1),
  "claude-sonnet-5": price(2, 10, 0.2),
  "claude-sonnet-4-6": price(3, 15, 0.3),
  "claude-sonnet-4-5": price(3, 15, 0.3),
  "claude-sonnet-4": price(3, 15, 0.3),
  "claude-3-7-sonnet": price(3, 15, 0.3),
  "claude-haiku-5-5": price(0.1, 0.5, 0.01),
  "claude-haiku-4-5": price(1, 5, 0.1),
  "claude-3-5-haiku": price(0.8, 4, 0.08),
};

/**
 * The price list's key for a model id as a transcript names it: lower
 * case, without a "[1m]" style suffix or a date ("-20250514"); null when
 * the list has no price for it
 */
const keys = new Map<string, string | null>();

export function priceKey(model: string): string | null {
  const known = keys.get(model);
  if (known !== undefined) return known;
  const key = findKey(model);
  if (keys.size < 1000) keys.set(model, key);
  return key;
}

function findKey(model: string): string | null {
  const plain = model
    .trim()
    .toLowerCase()
    .replace(/\[[^\]]*\]$/, "")
    .replace(/-\d{8}$/, "")
    .replace(/-latest$/, "");
  return Object.prototype.hasOwnProperty.call(PRICES, plain) ? plain : null;
}

/** Estimated USD for these tokens, or null when the model has no price */
export function costOf(model: string, t: TokenCounts): number | null {
  const key = priceKey(model);
  if (!key) return null;
  const p = PRICES[key];
  const write5m = Math.max(0, t.cacheWrite - t.cacheWrite1h);
  return (
    (t.input * p.input +
      t.output * p.output +
      t.cacheRead * p.cacheRead +
      write5m * p.cacheWrite +
      t.cacheWrite1h * p.cacheWrite1h) /
    1_000_000
  );
}
